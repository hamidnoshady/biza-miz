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
 * V18/V19/V20 skin: every surface here is a shared primitive
 * (`V18Panel`, `V18Button`, `V18Pill`, `V18Field`, `V18Alert`, `V18Skeleton`,
 * `V18SlideOver`) inside a `.v18-surface-root`, so the library carries the
 * tokens whether the workspace shell is on the V18 skin or still legacy.
 * The detail view is the shared left-edge RTL slide-over — never a centre
 * modal — with its built-in inert/aria-hidden closed state, focus trap,
 * Escape handling and scroll lock.
 *
 * Two behaviours from the pre-migration fixes are load-bearing and kept
 * intact:
 *
 * - **Preflight stability (238fb10cf):** typing in a text field never fires a
 *   preflight — only select/checkbox changes and blur do — so a slow
 *   round-trip cannot clobber the input being typed (and the runaway
 *   `POST /api/playbooks` loop it caused).
 * - **Heading + deep links (9d94e7392):** the featured heading stays a
 *   semantic `<h2>` inside its labelled region, the gallery honours
 *   `?template=<key>` deep links and Back/Forward, and a deep-link open
 *   clears `openerRef` so focus never returns to a stale card.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, SearchIcon, SparklesIcon } from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";
import type { PlaybookTemplate, Preflight } from "@/lib/playbooks/types";
import type { TemplateEligibility } from "@/lib/playbooks/eligibility";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18Panel,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import styles from "./playbook-library.module.css";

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

/* Persian labels for instance states — the raw backend enum (e.g. `running`)
   never reaches the UI. An unrecognised state reads as نامشخص, not the token. */
const INSTANCE_STATE_LABEL_FA: Record<string, string> = {
  draft: "پیش‌نویس",
  pending_approval: "در انتظار تأیید",
  scheduled: "زمان‌بندی‌شده",
  running: "در حال اجرا",
  paused: "متوقف‌شده",
  completed: "تکمیل‌شده",
  failed: "ناموفق",
  canceled: "لغوشده",
};

const CHANNEL_LABEL_FA: Record<string, string> = {
  sms: "پیامک",
  email: "ایمیل",
};

const STATE_TONE: Record<string, "positive" | "neutral" | "warn" | "danger"> = {
  available: "positive",
  requires_setup: "warn",
  unavailable: "danger",
  coming_later: "neutral",
};

function SetupMinutes({ minutes }: { minutes: number | null }) {
  if (minutes === null) return <span className={styles.meta}>زمان راه‌اندازی: نامشخص</span>;
  return <span className={styles.meta}>حدود {toPersianDigits(minutes)} دقیقه راه‌اندازی</span>;
}

/** A signed (negative) money figure keeps its sign at the left edge in RTL. */
function SignedFigure({ text }: { text: string }) {
  return text.includes("-") ? <bdi dir="ltr">{text}</bdi> : <>{text}</>;
}

function TemplateCard({ row, onOpen }: { row: CatalogRow; onOpen: (key: string, opener: HTMLButtonElement) => void }) {
  const available = row.eligibility.launchable;
  return (
    <div className={styles.card}>
      <div className={styles.cardTop}>
        <div className="min-w-0">
          <p className={styles.outcome}>{row.localized.outcomeFa}</p>
          <h3 className={styles.cardTitle}>{row.localized.titleFa}</h3>
        </div>
        <V18Pill tone={STATE_TONE[row.eligibility.state] ?? "neutral"}>
          {STATE_LABEL[row.eligibility.state] ?? "نامشخص"}
        </V18Pill>
      </div>
      <p className={styles.summary}>{row.localized.summaryFa}</p>
      <ol className={styles.steps}>
        {row.stepsFa.map((step, i) => (
          <li key={i}>
            <span className={styles.stepIndex}>{toPersianDigits(i + 1)}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className={styles.cardFoot}>
        <SetupMinutes minutes={row.setupMinutes} />
        <div className={styles.cardFootActions}>
          {row.activeInstances > 0 ? (
            <span className={styles.meta}>{toPersianDigits(row.activeInstances)} مورد فعال</span>
          ) : null}
          <V18Button
            variant={available ? "primary" : "default"}
            size="sm"
            onClick={(event) => onOpen(row.key, event.currentTarget)}
          >
            {available ? "پیش‌نمایش و اجرا" : "مشاهده پیش‌نیازها"}
          </V18Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The detail drawer body + footer, inside the shared `V18SlideOver`.
 *
 * Both callers key the drawer by the selected template (or no selection).
 * It still renders a closed, inert slide-over, but inputs and launch state
 * cannot be painted under another template's title, even for one frame.
 */
function PlaybookDetail({
  row,
  open,
  onClose,
}: {
  row: CatalogRow | null;
  open: boolean;
  onClose: () => void;
}) {
  const money = useMoney();
  const fieldIdPrefix = useId().replace(/:/g, "");
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [loading, setLoading] = useState(true);
  const [approval, setApproval] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<LaunchResponse | null>(null);
  const pendingPreflight = useRef<AbortController | null>(null);
  const [idempotencyKey] = useState(() =>
    globalThis.crypto?.randomUUID?.() ?? `pb-${Date.now()}`,
  );

  // Only simple fields are asked for; optional member/branch/segment ids are
  // left to the API's authorized defaults rather than exposing raw ids.
  const fields = useMemo(
    () => (row?.quickInputSchema.fields ?? []).filter((f) => !["member", "branch", "segment", "schedule", "date"].includes(f.type)),
    [row?.quickInputSchema.fields],
  );

  const runPreflight = useCallback(
    async (next: Record<string, string>) => {
      if (!row) return;
      pendingPreflight.current?.abort();
      const controller = new AbortController();
      pendingPreflight.current = controller;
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
          signal: controller.signal,
          body: JSON.stringify({ op: "preflight", key: row.key, inputs: parsed, hasOnline: true }),
        });
        const body = (await res.json().catch(() => ({}))) as PreflightResponse;
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setError(body.error === "not_found" ? "این قالب برای شما در دسترس نیست." : "پیش‌بررسی انجام نشد. دوباره تلاش کنید.");
          setPreflight(null);
        } else {
          setPreflight(body.preflight ?? null);
        }
      } catch {
        if (!controller.signal.aborted) setError("اتصال برقرار نشد؛ پیش‌بررسی انجام نشد.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [fields, money, row],
  );

  useEffect(() => {
    if (!open || !row) return;
    void runPreflight({});
    return () => pendingPreflight.current?.abort();
  }, [open, row, runPreflight]);

  async function launch() {
    if (!row) return;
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
    <V18SlideOver
      open={open}
      onClose={onClose}
      title={row?.localized.titleFa ?? "قالب آماده"}
      eyebrow={row?.localized.outcomeFa}
      width="md"
      footer={
        <>
          <V18Button
            variant="primary"
            busy={launching}
            busyLabel="در حال اجرا…"
            disabled={loading || Boolean(preflight?.blocked) || !row?.eligibility.launchable}
            onClick={() => void launch()}
          >
            اجرا
          </V18Button>
          <V18Button variant="ghost" onClick={onClose}>
            بستن
          </V18Button>
        </>
      }
    >
      {row ? (
        <div className={styles.detailStack}>
          <p className={styles.detailSummary}>{row.localized.summaryFa}</p>

          <section aria-labelledby="pb-steps" className={styles.detailSection}>
            <h3 id="pb-steps" className={styles.sectionTitle}>چه اتفاقی می‌افتد</h3>
            <ol className={styles.steps}>
              {row.stepsFa.map((s, i) => (
                <li key={i}><span className={styles.stepIndex}>{toPersianDigits(i + 1)}.</span><span>{s}</span></li>
              ))}
            </ol>
          </section>

          {fields.length > 0 ? (
            <section aria-labelledby="pb-inputs" className={styles.detailSection}>
              <h3 id="pb-inputs" className={styles.sectionTitle}>ورودی‌های لازم</h3>
              {fields.map((f) => {
                const fieldId = `${fieldIdPrefix}-${f.key}`;
                const labelText = `${f.labelFa}${f.type === "money_rial" ? ` (${money.unitLabel})` : ""}${f.required ? "" : " — اختیاری"}`;
                return (
                  <V18Field key={f.key} label={labelText} htmlFor={fieldId} hint={f.helpFa}>
                    {f.type === "boolean" ? (
                      <label className={styles.checkboxRow}>
                        <input
                          id={fieldId}
                          type="checkbox"
                          checked={inputs[f.key] === "true"}
                          onChange={(e) => { const next = { ...inputs, [f.key]: e.target.checked ? "true" : "false" }; setInputs(next); void runPreflight(next); }}
                        />
                        <span>فعال‌سازی</span>
                      </label>
                    ) : f.type === "enum" || f.type === "channel" ? (
                      <select
                        id={fieldId}
                        className="v18-select"
                        value={inputs[f.key] ?? ""}
                        onChange={(e) => { const next = { ...inputs, [f.key]: e.target.value }; setInputs(next); void runPreflight(next); }}
                      >
                        <option value="">انتخاب کنید</option>
                        {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.labelFa}</option>)}
                      </select>
                    ) : (
                      <input
                        id={fieldId}
                        className="v18-input"
                        inputMode={["number", "duration_days", "money_rial"].includes(f.type) ? "numeric" : "text"}
                        value={inputs[f.key] ?? ""}
                        onChange={(e) => setInputs({ ...inputs, [f.key]: e.target.value })}
                        onBlur={() => void runPreflight(inputs)}
                      />
                    )}
                  </V18Field>
                );
              })}
            </section>
          ) : null}

          <section aria-labelledby="pb-preflight" className={styles.preflight}>
            <h3 id="pb-preflight" className={styles.preflightTitle}>بررسی ایمنی و هزینه</h3>
            {loading ? (
              <div className={styles.preflightBody} aria-live="polite">
                <p>در حال بررسی…</p>
              </div>
            ) : preflight ? (
              <div className={styles.preflightBody}>
                <p>
                  مخاطب واجد شرایط: {preflight.audience.reachable === null ? "نامشخص" : toPersianDigits(preflight.audience.reachable)}
                  {preflight.audience.totalMatched !== null ? ` از ${toPersianDigits(preflight.audience.totalMatched)}` : ""}
                </p>
                <p>
                  هزینه تخمینی: {preflight.cost.estimatedRial === null ? "نامشخص" : <SignedFigure text={money.format(preflight.cost.estimatedRial)} />}
                </p>
                {preflight.kpiSummaryFa.length > 0 ? (
                  <p>سنجه‌ها: {preflight.kpiSummaryFa.join("، ")}</p>
                ) : null}
                {preflight.blocked ? (
                  <ul className={styles.blockedList}>
                    {preflight.blockedReasonsFa.map((r, i) => <li key={i}>{r}</li>)}
                  </ul>
                ) : (
                  <p className={styles.okText}>پیش‌نیازهای اجرا کامل است.</p>
                )}
              </div>
            ) : (
              <div className={styles.preflightBody}>
                <p>پیش‌بررسی در دسترس نیست.</p>
              </div>
            )}
          </section>

          {preflight?.requiresApproval ? (
            <label className={`${styles.checkboxRow} ${styles.approvalRow}`}>
              <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} />
              <span>تأیید می‌کنم این اجرا مجاز است و پیام/هزینه/تغییرات آن را می‌پذیرم.</span>
            </label>
          ) : null}

          {error ? (
            <V18Alert tone="danger" title="اجرا یا پیش‌بررسی انجام نشد">
              {error}
            </V18Alert>
          ) : null}

          {result?.instance ? (
            <div className={styles.resultBox} role="status">
              <p className={styles.resultTitle}>
                {result.duplicate ? "این درخواست قبلاً ثبت شده بود؛ اجرای تکراری انجام نشد." : "درخواست ثبت شد."}
              </p>
              <p>وضعیت: {INSTANCE_STATE_LABEL_FA[result.instance.status] ?? "نامشخص"}</p>
              {result.execution ? <p>{result.execution.summaryFa}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </V18SlideOver>
  );
}

export function PlaybookLibrarySkeleton({ variant = "gallery" }: { variant?: "featured" | "gallery" }) {
  return variant === "featured" ? (
    <div className="v18-surface-root">
      <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری اطلاعات" className="v18-panel">
        <div className="v18-panel-head" aria-hidden="true">
          <V18Skeleton style={{ width: 160, height: 18 }} />
        </div>
        <div className="v18-panel-body">
          <div className={styles.grid} aria-hidden="true">
            <V18Skeleton style={{ height: 150 }} />
            <V18Skeleton style={{ height: 150 }} />
            <V18Skeleton style={{ height: 150 }} />
          </div>
        </div>
      </div>
    </div>
  ) : (
    <div className={`v18-surface-root ${styles.galleryStack}`} role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری کتابخانه قالب‌ها">
      <div className={styles.skeletonStack} aria-hidden="true">
        <V18Skeleton style={{ height: 64 }} />
        <V18Skeleton style={{ height: 220 }} />
        <V18Skeleton style={{ height: 220 }} />
      </div>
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
    // Safari does not focus a button on tap; focus the opener first so the
    // shared slide-over captures it and returns focus here on close.
    opener.focus({ preventScroll: true });
    setOpenKey(key);
  }, []);
  const close = useCallback(() => {
    setOpenKey(null);
    openerRef.current = null;
  }, []);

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

  if (error) {
    return (
      <div className="v18-surface-root">
        <V18Alert tone="danger" title="قالب‌های آماده بارگذاری نشد." />
      </div>
    );
  }
  if (rows === null) return <PlaybookLibrarySkeleton variant="featured" />;

  const selected = rows.find((r) => r.key === openKey) ?? null;
  const title = (
    <>
      <SparklesIcon size={16} aria-hidden="true" style={{ color: "var(--v18-primary)" }} />
      قالب‌های آماده
    </>
  );

  return (
    <div className="v18-surface-root" role="region" aria-labelledby={titleId}>
      <V18Panel
        title={title}
        titleId={titleId}
        titleLevel="h2"
        description="کارهای آماده و قابل اجرا برای همین کسب‌وکار؛ فقط قالب‌هایی که پیش‌نیازشان کامل است دکمه اجرا دارند."
        actions={
          <Link className={styles.viewAll} href={viewAllHref}>
            نمایش همه
            <ArrowLeftIcon size={14} aria-hidden="true" />
          </Link>
        }
      >
        {rows.length === 0 ? (
          <div className={styles.empty}>
            <strong>هنوز قالبی برای شما آماده نیست</strong>
            <p>با افزودن مشتری و تکمیل تنظیمات، قالب‌های مناسب کسب‌وکار شما اینجا نمایش داده می‌شوند.</p>
          </div>
        ) : (
          <div className={styles.grid}>
            {rows.map((row) => <TemplateCard key={row.key} row={row} onOpen={open} />)}
          </div>
        )}
      </V18Panel>
      <PlaybookDetail key={selected?.key} row={selected} open={Boolean(selected)} onClose={close} />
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
  const searchId = useId();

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
  // A URL-driven open has no opener card, so any stale opener is cleared —
  // closing a deep-linked sheet must not try to refocus a card that never
  // opened it.
  useEffect(() => {
    const fromUrl = () => {
      const key = new URLSearchParams(window.location.search).get("template");
      openerRef.current = null;
      setOpenKey(key);
    };
    fromUrl();
    window.addEventListener("popstate", fromUrl);
    return () => window.removeEventListener("popstate", fromUrl);
  }, []);

  const open = useCallback((key: string, opener: HTMLButtonElement) => {
    openerRef.current = opener;
    opener.focus({ preventScroll: true });
    setOpenKey(key);
    const url = new URL(window.location.href);
    url.searchParams.set("template", key);
    window.history.pushState({ playbook: key }, "", url.toString());
  }, []);

  const close = useCallback(() => {
    setOpenKey(null);
    openerRef.current = null;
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

  if (error) {
    return (
      <div className="v18-surface-root">
        <V18Alert tone="danger" title="کتابخانه قالب‌ها بارگذاری نشد." />
      </div>
    );
  }
  if (rows === null) return <PlaybookLibrarySkeleton />;

  const selected = filtered.find((r) => r.key === openKey) ?? rows.find((r) => r.key === openKey) ?? null;

  return (
    <div className={`v18-surface-root ${styles.galleryStack}`}>
      <div className={styles.toolbar}>
        <V18Field label="جستجوی قالب" htmlFor={searchId} className={styles.searchWrap}>
          <div className={styles.searchFieldInner}>
            <SearchIcon size={16} aria-hidden="true" />
            <input
              id={searchId}
              type="search"
              className={`v18-input ${styles.searchInput}`}
              value={query}
              placeholder="جستجو در قالب‌ها…"
              aria-label="جستجوی قالب"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </V18Field>
        <p className={styles.countLabel}>{toPersianDigits(filtered.length)} قالب</p>
      </div>

      <div className={styles.filterRow} role="group" aria-label="دسته‌بندی نتیجه">
        <button type="button" className={styles.chip} aria-pressed={goal === "all"} onClick={() => setGoal("all")}>همه</button>
        {goals.map(([key, label]) => (
          <button key={key} type="button" className={styles.chip} aria-pressed={goal === key} onClick={() => setGoal(key)}>{label}</button>
        ))}
      </div>

      <div className={styles.filterRow} role="group" aria-label="فیلترها">
        <button type="button" className={styles.chip} aria-pressed={onlyReady} onClick={() => setOnlyReady((v) => !v)}>فقط آماده اجرا</button>
        {channels.length > 0 ? <button type="button" className={styles.chip} aria-pressed={channel === "all"} onClick={() => setChannel("all")}>همه کانال‌ها</button> : null}
        {channels.map((c) => (
          <button key={c} type="button" className={styles.chip} aria-pressed={channel === c} onClick={() => setChannel(c)}>{CHANNEL_LABEL_FA[c] ?? "کانال دیگر"}</button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className={styles.empty}>
          <strong>قالبی با این فیلترها پیدا نشد</strong>
          <p>فیلترها را ساده‌تر کنید یا همه قالب‌ها را ببینید.</p>
        </div>
      ) : (
        <div className={styles.grid}>
          {filtered.map((row) => <TemplateCard key={row.key} row={row} onOpen={open} />)}
        </div>
      )}

      <PlaybookDetail key={selected?.key} row={selected} open={Boolean(selected)} onClose={close} />
    </div>
  );
}
