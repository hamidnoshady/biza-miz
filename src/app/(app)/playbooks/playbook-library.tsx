"use client";

/**
 * Shared ready-to-run playbook UI for CRM and Growth (issue #1590 / ESH-233).
 *
 * One component, two apps: it reads the canonical `/api/playbooks` catalog and
 * shows featured cards (`variant="featured"`) or the full gallery
 * (`variant="gallery"`). It never invents a metric: audience/cost come from the
 * preflight endpoint (which renders unknown as نامشخص), and a template that
 * cannot run shows its prerequisite instead of a Run button.
 *
 * Composes the dashboard primitives (`SectionCard`, `EmptyState`,
 * `Button`, `SearchField`, `FilterChip`) instead of re-deriving chrome.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, SparklesIcon, XIcon } from "lucide-react";
import {
  CardEyebrow,
  EmptyState,
  SectionCard,
  SectionCardSkeleton,
  StatusBadge,
  cardClass,
} from "@/app/dashboard/page-chrome";
import { Button } from "@/components/ui/button";
import { FilterChip, FilterChipRow, SearchField } from "@/app/dashboard/filters";
import { ErrorBox, inputClass } from "@/app/dashboard/ui";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";
import type { PlaybookTemplate } from "@/lib/playbooks/types";
import type { TemplateEligibility } from "@/lib/playbooks/eligibility";
import type { Preflight } from "@/lib/playbooks/types";

type App = "crm" | "growth";

interface CatalogRow extends PlaybookTemplate {
  eligibility: TemplateEligibility;
  reasonsFa: string[];
  activeInstances: number;
}

interface CatalogResponse {
  templates?: CatalogRow[];
  error?: string;
}

interface PreflightResponse {
  preflight?: Preflight;
  eligibility?: TemplateEligibility;
  error?: string;
}

interface LaunchResponse {
  instance?: { id: string; status: string; templateKey: string; templateVersion: string };
  duplicate?: boolean;
  execution?: { ok: boolean; summaryFa: string; affected: number; error?: string };
  error?: string;
  blockedReasonsFa?: string[];
  detail?: string;
}

const STATE_LABEL: Record<string, string> = {
  available: "آماده اجرا",
  requires_setup: "نیاز به تکمیل تنظیمات",
  unavailable: "در دسترس نیست",
  coming_later: "به‌زودی",
};

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const STATE_TONE: Record<string, "positive" | "neutral" | "danger"> = {
  available: "positive",
  requires_setup: "neutral",
  unavailable: "danger",
  coming_later: "neutral",
};

function SetupMinutes({ minutes }: { minutes: number | null }) {
  if (minutes === null) return <span className="text-xs text-muted-foreground">زمان راه‌اندازی: نامشخص</span>;
  return <span className="text-xs text-muted-foreground">حدود {toPersianDigits(minutes)} دقیقه راه‌اندازی</span>;
}

function TemplateCard({ row, onOpen }: { row: CatalogRow; onOpen: (key: string, opener: HTMLButtonElement) => void }) {
  const available = row.eligibility.launchable;
  return (
    <div className={`${cardClass} flex h-full flex-col gap-3 p-4`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <CardEyebrow>{row.localized.outcomeFa}</CardEyebrow>
          <h3 className="mt-1 text-sm font-semibold leading-6 text-foreground">{row.localized.titleFa}</h3>
        </div>
        <StatusBadge tone={STATE_TONE[row.eligibility.state] ?? "neutral"}>{STATE_LABEL[row.eligibility.state] ?? row.eligibility.state}</StatusBadge>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">{row.localized.summaryFa}</p>
      <ol className="space-y-1 text-xs leading-5 text-muted-foreground">
        {row.stepsFa.map((step, i) => (
          <li key={i} className="flex gap-2">
            <span className="font-medium text-foreground">{toPersianDigits(i + 1)}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <SetupMinutes minutes={row.setupMinutes} />
        <div className="flex items-center gap-2">
          {row.activeInstances > 0 ? (
            <span className="text-xs text-foreground">{toPersianDigits(row.activeInstances)} مورد فعال</span>
          ) : null}
          <Button type="button" variant={available ? "default" : "outline"} size="sm" className="min-h-10" onClick={(event) => onOpen(row.key, event.currentTarget)}>
            {available ? "پیش‌نمایش و اجرا" : "مشاهده پیش‌نیازها"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function PlaybookDetail({
  row,
  onClose,
  returnFocusTo,
}: {
  row: CatalogRow;
  onClose: () => void;
  returnFocusTo?: HTMLButtonElement | null;
}) {
  const money = useMoney();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [loading, setLoading] = useState(true);
  const [approval, setApproval] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<LaunchResponse | null>(null);
  const idempotencyKey = useMemo(() => (globalThis.crypto?.randomUUID?.() ?? `pb-${row.key}-${Date.now()}`), [row.key]);

  // Only simple fields are asked for; optional member/branch/segment ids are
  // left to the API's authorized defaults rather than exposing raw ids.
  const fields = useMemo(
    () => row.quickInputSchema.fields.filter((f) => !["member", "branch", "segment", "schedule", "date"].includes(f.type)),
    [row.quickInputSchema.fields],
  );

  const runPreflight = useCallback(
    async (next: Record<string, string>) => {
      setLoading(true);
      setError("");
      try {
        const parsed: Record<string, unknown> = {};
        for (const f of fields) {
          const v = next[f.key];
          if (v === undefined || v === "") continue;
          parsed[f.key] = f.type === "money_rial" ? money.parse(v) ?? v : f.type === "number" || f.type === "duration_days" ? Number(v) : v;
        }
        const res = await fetch("/api/playbooks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "preflight", key: row.key, inputs: parsed, hasOnline: true }),
        });
        const body = (await res.json().catch(() => ({}))) as PreflightResponse;
        if (!res.ok) {
          setError(body.error === "not_found" ? "این قالب برای شما در دسترس نیست." : "پیش‌بررسی انجام نشد. دوباره تلاش کنید.");
          setPreflight(null);
        } else {
          setPreflight(body.preflight ?? null);
        }
      } catch {
        setError("اتصال برقرار نشد؛ پیش‌بررسی انجام نشد.");
      } finally {
        setLoading(false);
      }
    },
    [fields, money, row.key],
  );

  useEffect(() => {
    void runPreflight({});
  }, [runPreflight]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = returnFocusTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    closeRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const outside = !active || active === dialog || !dialog.contains(active);
      if (e.shiftKey) {
        if (outside || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (outside || active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previous;
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, [onClose, returnFocusTo]);

  async function launch() {
    setLaunching(true);
    setError("");
    const parsed: Record<string, unknown> = {};
    for (const f of fields) {
      const v = inputs[f.key];
      if (v === undefined || v === "") continue;
      parsed[f.key] = f.type === "money_rial" ? money.parse(v) ?? v : f.type === "number" || f.type === "duration_days" ? Number(v) : v;
    }
    try {
      const res = await fetch("/api/playbooks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ op: "launch", key: row.key, inputs: parsed, approval, idempotencyKey }),
      });
      const body = (await res.json().catch(() => ({}))) as LaunchResponse;
      if (!res.ok) {
        setError(
          body.error === "approval_required"
            ? "برای اجرا باید تأیید را فعال کنید."
            : body.error === "preflight_blocked"
              ? "پیش‌نیازها کامل نیست؛ اجرا انجام نشد."
              : body.error === "invalid_inputs"
                ? "ورودی‌ها کامل یا معتبر نیستند."
                : "اجرا انجام نشد.",
        );
        return;
      }
      setResult(body);
    } catch {
      setError("اتصال برقرار نشد؛ اجرا انجام نشد.");
    } finally {
      setLaunching(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/30 p-0 sm:items-stretch sm:justify-start sm:p-0" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="playbook-detail-title"
        tabIndex={-1}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border border-border/80 bg-card sm:max-h-none sm:h-full sm:w-[min(32rem,100%)] sm:rounded-none sm:rounded-s-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-border/80 p-4">
          <div className="min-w-0">
            <CardEyebrow>{row.localized.outcomeFa}</CardEyebrow>
            <h2 id="playbook-detail-title" className="mt-1 text-base font-semibold text-foreground">{row.localized.titleFa}</h2>
          </div>
          <Button ref={closeRef} type="button" variant="ghost" size="icon" aria-label="بستن" onClick={onClose}>
            <XIcon aria-hidden="true" className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <p className="text-sm leading-6 text-muted-foreground">{row.localized.summaryFa}</p>

          <section aria-labelledby="pb-steps">
            <h3 id="pb-steps" className="text-xs font-semibold text-foreground">چه اتفاقی می‌افتد</h3>
            <ol className="mt-2 space-y-1.5 text-xs leading-5 text-muted-foreground">
              {row.stepsFa.map((s, i) => (
                <li key={i} className="flex gap-2"><span className="font-medium text-foreground">{toPersianDigits(i + 1)}.</span><span>{s}</span></li>
              ))}
            </ol>
          </section>

          {fields.length > 0 ? (
            <section aria-labelledby="pb-inputs" className="space-y-3">
              <h3 id="pb-inputs" className="text-xs font-semibold text-foreground">ورودی‌های لازم</h3>
              {fields.map((f) => (
                <label key={f.key} className="block space-y-1.5">
                  <span className="text-xs font-medium text-foreground">
                    {f.labelFa}{f.type === "money_rial" ? ` (${money.unitLabel})` : ""}{f.required ? "" : " — اختیاری"}
                  </span>
                  {f.type === "boolean" ? (
                    <input type="checkbox" className="size-4" checked={inputs[f.key] === "true"} onChange={(e) => { const next = { ...inputs, [f.key]: e.target.checked ? "true" : "false" }; setInputs(next); void runPreflight(next); }} />
                  ) : f.type === "enum" || f.type === "channel" ? (
                    <select
                      className={inputClass}
                      value={inputs[f.key] ?? ""}
                      onChange={(e) => { const next = { ...inputs, [f.key]: e.target.value }; setInputs(next); void runPreflight(next); }}
                    >
                      <option value="">انتخاب کنید</option>
                      {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.labelFa}</option>)}
                    </select>
                  ) : (
                    <input
                      className={inputClass}
                      inputMode={["number", "duration_days", "money_rial"].includes(f.type) ? "numeric" : "text"}
                      value={inputs[f.key] ?? ""}
                      onChange={(e) => setInputs({ ...inputs, [f.key]: e.target.value })}
                      onBlur={() => void runPreflight(inputs)}
                    />
                  )}
                  {f.helpFa ? <span className="block text-xs text-muted-foreground">{f.helpFa}</span> : null}
                </label>
              ))}
            </section>
          ) : null}

          <section aria-labelledby="pb-preflight" className="rounded-xl border border-border/80 bg-muted/40 p-3">
            <h3 id="pb-preflight" className="text-xs font-semibold text-foreground">بررسی ایمنی و هزینه</h3>
            {loading ? (
              <p className="mt-2 text-xs text-muted-foreground">در حال بررسی…</p>
            ) : preflight ? (
              <div className="mt-2 space-y-1.5 text-xs leading-5">
                <p className="text-muted-foreground">
                  مخاطب واجد شرایط: {preflight.audience.reachable === null ? "نامشخص" : toPersianDigits(preflight.audience.reachable)}
                  {preflight.audience.totalMatched !== null ? ` از ${toPersianDigits(preflight.audience.totalMatched)}` : ""}
                </p>
                <p className="text-muted-foreground">
                  هزینه تخمینی: {preflight.cost.estimatedRial === null ? "نامشخص" : money.format(preflight.cost.estimatedRial)}
                </p>
                {preflight.kpiSummaryFa.length > 0 ? (
                  <p className="text-muted-foreground">سنجه‌ها: {preflight.kpiSummaryFa.join("، ")}</p>
                ) : null}
                {preflight.blocked ? (
                  <ul className="space-y-1 text-destructive">
                    {preflight.blockedReasonsFa.map((r, i) => <li key={i}>{r}</li>)}
                  </ul>
                ) : (
                  <p className="text-emerald-700 dark:text-emerald-400">پیش‌نیازهای اجرا کامل است.</p>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">پیش‌بررسی در دسترس نیست.</p>
            )}
          </section>

          {preflight?.requiresApproval ? (
            <label className="flex items-start gap-2 text-xs leading-5 text-foreground">
              <input type="checkbox" className="mt-0.5 size-4" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
              <span>تأیید می‌کنم این اجرا مجاز است و پیام/هزینه/تغییرات آن را می‌پذیرم.</span>
            </label>
          ) : null}

          {error ? <ErrorBox>{error}</ErrorBox> : null}

          {result?.instance ? (
            <div className="rounded-xl border border-emerald-300/60 bg-emerald-50 p-3 text-xs leading-5 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
              <p className="font-medium">
                {result.duplicate ? "این درخواست قبلاً ثبت شده بود؛ اجرای تکراری انجام نشد." : "درخواست ثبت شد."}
              </p>
              <p>وضعیت: {result.instance.status}</p>
              {result.execution ? <p>{result.execution.summaryFa}</p> : null}
            </div>
          ) : null}
        </div>

        <div className="flex items-center gap-2 border-t border-border/80 p-3">
          <Button type="button" className="min-h-11 flex-1" disabled={launching || loading || Boolean(preflight?.blocked) || !row.eligibility.launchable} onClick={() => void launch()}>
            {launching ? "در حال اجرا…" : "اجرا"}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>بستن</Button>
        </div>
      </div>
    </div>
  );
}

export function PlaybookLibrarySkeleton({ variant = "gallery" }: { variant?: "featured" | "gallery" }) {
  return variant === "featured" ? <SectionCardSkeleton rows={3} /> : (
    <div className="space-y-4">
      <SectionCardSkeleton rows={2} />
      <SectionCardSkeleton rows={4} />
    </div>
  );
}

export function PlaybookFeaturedSection({ app, viewAllHref }: { app: App; viewAllHref: string }) {
  const [rows, setRows] = useState<CatalogRow[] | null>(null);
  const [error, setError] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const titleId = useId();
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const open = useCallback((key: string, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    setOpenKey(key);
  }, []);
  const close = useCallback(() => setOpenKey(null), []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/playbooks?app=${app}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as CatalogResponse;
        if (!res.ok) throw new Error(body.error ?? "failed");
        return body.templates ?? [];
      })
      .then((templates) => { if (!cancelled) setRows(templates.slice(0, 6)); })
      .catch(() => { if (!cancelled) setError("قالب‌های آماده بارگذاری نشد."); });
    return () => { cancelled = true; };
  }, [app]);

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (rows === null) return <SectionCardSkeleton rows={3} />;
  const title = (
    <h2 id={titleId} className="flex items-center gap-2">
      <SparklesIcon aria-hidden="true" className="size-4 text-primary" />
      قالب‌های آماده
    </h2>
  );
  if (rows.length === 0) {
    return (
      <div role="region" aria-labelledby={titleId}>
        <SectionCard title={title}>
          <EmptyState title="هنوز قالبی برای شما آماده نیست">با افزودن مشتری و تکمیل تنظیمات، قالب‌های مناسب کسب‌وکار شما اینجا نمایش داده می‌شوند.</EmptyState>
        </SectionCard>
      </div>
    );
  }

  const selected = rows.find((r) => r.key === openKey) ?? null;
  return (
    <div role="region" aria-labelledby={titleId}>
      <SectionCard
        title={title}
        description="کارهای آماده و قابل اجرا برای همین کسب‌وکار؛ فقط قالب‌هایی که پیش‌نیازشان کامل است دکمه اجرا دارند."
        actions={<Button asChild variant="ghost" size="sm"><Link href={viewAllHref}>نمایش همه<ArrowLeftIcon aria-hidden="true" className="ms-1 size-4" /></Link></Button>}
      >
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) => <TemplateCard key={row.key} row={row} onOpen={open} />)}
        </div>
        {selected ? <PlaybookDetail row={selected} onClose={close} returnFocusTo={openerRef.current} /> : null}
      </SectionCard>
    </div>
  );
}

export function PlaybookGallery({ app }: { app: App }) {
  const [rows, setRows] = useState<CatalogRow[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [goal, setGoal] = useState<string>("all");
  const [onlyReady, setOnlyReady] = useState(false);
  const [channel, setChannel] = useState<string>("all");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/playbooks?app=${app}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as CatalogResponse;
        if (!res.ok) throw new Error(body.error ?? "failed");
        return body.templates ?? [];
      })
      .then((templates) => { if (!cancelled) setRows(templates); })
      .catch(() => { if (!cancelled) setError("کتابخانه قالب‌ها بارگذاری نشد."); });
    return () => { cancelled = true; };
  }, [app]);

  // Deep link + browser Back/Forward: `?template=<key>` opens the sheet.
  useEffect(() => {
    const fromUrl = () => {
      const key = new URLSearchParams(window.location.search).get("template");
      setOpenKey(key);
    };
    fromUrl();
    window.addEventListener("popstate", fromUrl);
    return () => window.removeEventListener("popstate", fromUrl);
  }, []);

  const open = useCallback((key: string, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    setOpenKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set("template", key);
    window.history.pushState({ playbook: key }, "", url.toString());
  }, []);

  const close = useCallback(() => {
    setOpenKey(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has("template")) {
      url.searchParams.delete("template");
      window.history.pushState({}, "", url.toString());
    }
  }, []);

  const goals = useMemo(() => {
    const set = new Map<string, string>();
    for (const r of rows ?? []) set.set(r.category, r.localized.outcomeFa);
    return [...set.entries()];
  }, [rows]);

  const channels = useMemo(() => [...new Set((rows ?? []).flatMap((r) => r.channels))], [rows]);

  const filtered = (rows ?? []).filter((r) => {
    if (onlyReady && !r.eligibility.launchable) return false;
    if (goal !== "all" && r.category !== goal) return false;
    if (channel !== "all" && !r.channels.includes(channel)) return false;
    const q = query.trim();
    if (q && !`${r.localized.titleFa} ${r.localized.summaryFa} ${r.localized.outcomeFa} ${r.tags.join(" ")}`.includes(q)) return false;
    return true;
  });

  if (error) return <ErrorBox>{error}</ErrorBox>;
  if (rows === null) return <PlaybookLibrarySkeleton />;

  const selected = filtered.find((r) => r.key === openKey) ?? rows.find((r) => r.key === openKey) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchField value={query} onChange={setQuery} label="جستجوی قالب" placeholder="جستجو در قالب‌ها…" className="sm:max-w-sm" />
        <p className="text-xs text-muted-foreground">{toPersianDigits(filtered.length)} قالب</p>
      </div>

      <FilterChipRow label="دسته‌بندی نتیجه">
        <FilterChip selected={goal === "all"} onClick={() => setGoal("all")}>همه</FilterChip>
        {goals.map(([key, label]) => (
          <FilterChip key={key} selected={goal === key} onClick={() => setGoal(key)}>{label}</FilterChip>
        ))}
      </FilterChipRow>

      <FilterChipRow label="فیلترها">
        <FilterChip selected={onlyReady} onClick={() => setOnlyReady((v) => !v)}>فقط آماده اجرا</FilterChip>
        {channels.length > 0 ? <FilterChip selected={channel === "all"} onClick={() => setChannel("all")}>همه کانال‌ها</FilterChip> : null}
        {channels.map((c) => (
          <FilterChip key={c} selected={channel === c} onClick={() => setChannel(c)}>{c === "sms" ? "پیامک" : c === "email" ? "ایمیل" : c}</FilterChip>
        ))}
      </FilterChipRow>

      {filtered.length === 0 ? (
        <EmptyState title="قالبی با این فیلترها پیدا نشد">فیلترها را ساده‌تر کنید یا همه قالب‌ها را ببینید.</EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((row) => <TemplateCard key={row.key} row={row} onOpen={open} />)}
        </div>
      )}

      {selected ? <PlaybookDetail row={selected} onClose={close} returnFocusTo={openerRef.current} /> : null}
    </div>
  );
}
