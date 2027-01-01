"use client";

/**
 * «ارز و تسعیر» — the multicurrency workspace (issue #863).
 *
 * One section, five tabs, because these five things are one job done in
 * sequence: configure the currencies and their rates, post a foreign
 * document, settle it later at a different rate, restate what is still open,
 * and read the results. Splitting them across five menu entries would hide
 * the sequence; one screen keeps it visible.
 *
 * The arithmetic on this screen is the SERVER's arithmetic: the document
 * preview and the settlement preview run through the same pure functions the
 * posting service uses (`@/lib/multicurrency`), so what the person confirms
 * is what the ledger books — the preview cannot drift from the posting
 * because they are the same code.
 */

import Link from "next/link";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import styles from "./multicurrency.module.css";
import { DataTable, DataTableHead, Td, Th } from "@/app/dashboard/data-table";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { reviewedRevaluation } from "@/lib/multicurrency";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useMoney } from "@/components/money/money-context";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { formatPersianNumericText, toPersianDigits } from "@/lib/digits";
import { formatJalali, todayIsoDate } from "@/lib/jalali";
import { ExportButtons } from "@/app/dashboard/reports/export-buttons";
import type { ExportRequest } from "@/app/dashboard/reports/report-ui";
import {
  EMPTY_MULTICURRENCY_REPORT_FILTERS,
  MULTICURRENCY_REPORTS,
  applyMulticurrencyFilterSupport,
  buildMulticurrencyReportParams,
  describeMulticurrencyReportFilters,
  formatMulticurrencyCellForScreen,
  isMulticurrencyReportKind,
  multicurrencyReportRowCount,
  multicurrencyReportMeta,
  reportColumnLabel,
  sectionTotalsMatchColumns,
  shapeMulticurrencyReport,
  type MulticurrencyReportColumn,
  type MulticurrencyReportFilters,
  type MulticurrencyReportKind,
  type MulticurrencyReportSection,
  type MulticurrencyReportView,
} from "@/lib/multicurrency-report-view";
import {
  buildMulticurrencyDocument,
  consumeOpenLots,
  convertToBaseMinor,
  minorToMajorText,
  planSettlementLots,
  type ForeignOpenLot,
  type MulticurrencyLineInput,
} from "@/lib/multicurrency";
import { errorMessage } from "./accounting-errors";
import { buildSettlementReviewCopy } from "./multicurrency-review";
import type { MulticurrencyCapabilities } from "./multicurrency-capabilities";
import type { AccountRow, Runner } from "./accounting-manager";

type TabKey = "settings" | "documents" | "settlement" | "revaluation" | "reports";

const ActiveFxPanel = createContext(false);

const TABS: { key: TabKey; label: string }[] = [
  { key: "settings", label: "ارزها و نرخ‌ها" },
  { key: "documents", label: "سند ارزی" },
  { key: "settlement", label: "تسویه ارزی" },
  { key: "revaluation", label: "تجدید ارزیابی" },
  { key: "reports", label: "گزارش‌های ارزی" },
];

interface CurrencyRecord {
  code: string;
  name: string;
  symbol: string | null;
  precision: number;
  isActive: boolean;
}

interface BusinessCurrencyConfig {
  baseCurrencyCode: string;
  baseCurrency: CurrencyRecord | null;
  transactionCurrencies: (CurrencyRecord & { allowed: boolean })[];
}

interface RateRecord {
  id: string;
  currencyCode: string;
  rate: string;
  effectiveFrom: string;
  source: string;
  voidedAt: string | null;
}

interface OpenLot {
  lineId: string;
  entryId: string;
  entryDate: string;
  foreignRemaining: string;
  baseRemaining: string;
}

interface RevaluationPreview {
  rateId: string;
  expiresAt: number;
  reviewVersion: string;
  currencyCode: string;
  asOf: string;
  rate: string;
  totalGain: string;
  totalLoss: string;
  lines: {
    accountId: string;
    foreignBalance: string;
    bookBaseBalance: string;
    newBaseValue: string;
    difference: string;
  }[];
}

/** Foreign major-unit text (`120.50`, Persian digits tolerated) → minor text, or null. */
function majorToMinorText(input: string, precision: number): string | null {
  const trimmed = input.trim().replace(/,/g, "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  if (!new RegExp(`^(0|[1-9]\\d*)(\\.\\d{1,${Math.max(precision, 1)}})?$`).test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  return (whole + frac.padEnd(precision, "0").slice(0, precision)) || "0";
}

/** JSON transport for the workspace routes; never retries a mutation. */
async function requestFx<T extends object>(url: string, init?: RequestInit): Promise<{ ok: boolean; data: T & { error?: string } }> {
  const headers = new Headers(init?.headers);
  if (init?.body != null) headers.set("Content-Type", "application/json");
  const method = init?.method ?? "GET";
  const deadline = method === "GET" ? AbortSignal.timeout(15_000) : undefined;
  const signal = deadline && init?.signal ? AbortSignal.any([deadline, init.signal]) : (deadline ?? init?.signal);
  const failed = (error: string) => ({ ok: false, data: { error } as T & { error?: string } });
  try {
    const response = await fetch(url, { ...init, headers, signal });
    const body: unknown = await response.json().catch(() => null);
    if (deadline?.aborted) return failed("timeout");
    let data = body && typeof body === "object" && !Array.isArray(body) ? body as T & { error?: string } : null;
    if ((response.status === 401 || response.status === 403) && typeof data?.error !== "string") {
      data = { ...data, error: response.status === 401 ? "unauthorized" : "forbidden" } as T & { error?: string };
    }
    if (response.status === 401 && data?.error === "unauthorized") {
      window.dispatchEvent(new CustomEvent("biza:session-expired"));
    }
    if (!data) return failed(response.ok ? "malformed_response" : "network_error");
    return { ok: response.ok, data };
  } catch {
    return failed(deadline?.aborted ? "timeout" : "network_error");
  }
}

function FxTable({ caption, children, mobileReport = false }: { caption: string; children: React.ReactNode; mobileReport?: boolean }) {
  return (
    <DataTable
      caption={caption}
      className={`v19-table ${styles.tableFrame} ${mobileReport ? styles.reportTableFrame : ""}`}
      tableRole="table"
    >
      {children}
    </DataTable>
  );
}

function FxCell({ label, numeric, children }: { label: string; numeric?: boolean; children?: React.ReactNode }) {
  return <Td role="cell" data-label={label} numeric={numeric}>{children}</Td>;
}

/** One shared loader: the catalogue + this business's currency configuration. */
function useCurrencyCatalogue() {
  const [currencies, setCurrencies] = useState<CurrencyRecord[]>([]);
  const [config, setConfig] = useState<BusinessCurrencyConfig | null>(null);
  const [rateRevision, setRateRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    requestFx<{ currencies: CurrencyRecord[]; config: BusinessCurrencyConfig }>("/api/currencies")
      .then((res) => {
        if (!alive) return;
        if (!res.ok) {
          setFailed(true);
          return;
        }
        setCurrencies(res.data.currencies);
        setConfig(res.data.config);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);
  return { currencies, config, failed, setConfig, rateRevision, setRateRevision };
}

type CurrencyCatalogue = ReturnType<typeof useCurrencyCatalogue>;

/** The latest live rate for one currency, as state (null until loaded). */
function useLatestRate(currencyCode: string | null, revision: number) {
  const [result, setResult] = useState<{ code: string; revision: number; record: RateRecord | null } | null>(null);
  useEffect(() => {
    setResult(null);
    if (!currencyCode) return;
    const controller = new AbortController();
    requestFx<{ rates: RateRecord[] }>(`/api/currencies/rates?currency=${encodeURIComponent(currencyCode)}&limit=50`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        const now = Date.now();
        const record = res.ok ? res.data.rates.find((rate) => !rate.voidedAt && Date.parse(rate.effectiveFrom) <= now) : null;
        setResult({ code: currencyCode, revision, record: record ?? null });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ code: currencyCode, revision, record: null });
      });
    return () => controller.abort();
  }, [currencyCode, revision]);
  const current = result?.code === currencyCode && result.revision === revision ? result : null;
  return {
    rate: current?.record?.rate ?? null,
    rateId: current?.record?.id ?? null,
    loading: Boolean(currencyCode && !current),
  };
}

export function MulticurrencySection({
  accounts,
  busy,
  run,
  capabilities,
}: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
  capabilities: MulticurrencyCapabilities;
}) {
  const [tab, setTab] = useState<TabKey>("settings");
  const [visited, setVisited] = useState<Set<string>>(new Set());
  useEffect(() => {
    const restore = () => {
      const key = new URLSearchParams(window.location.search).get("fx");
      const restored = TABS.find((item) => item.key === key)?.key ?? "settings";
      setVisited((previous) => new Set([...previous, restored]));
      setTab(restored);
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const catalogue = useCurrencyCatalogue();
  const panels = {
    settings: <SettingsTab catalogue={catalogue} busy={busy} run={run} capabilities={capabilities} />,
    documents: <DocumentsTab catalogue={catalogue} active={tab === "documents"} accounts={accounts} busy={busy} run={run} canPost={capabilities.post} />,
    settlement: <SettlementTab catalogue={catalogue} active={tab === "settlement"} accounts={accounts} busy={busy} run={run} canPost={capabilities.post} />,
    revaluation: <RevaluationTab catalogue={catalogue} active={tab === "revaluation"} accounts={accounts} busy={busy} run={run} canPost={capabilities.post} />,
    reports: <ReportsTab accounts={accounts} catalogue={catalogue} canExportReports={capabilities.exportReports} />,
  };
  return (
    <Tabs dir="rtl" value={tab} className={`v18-surface-root min-w-0 gap-4 ${styles.workspace}`} onValueChange={(key) => {
      const url = new URL(window.location.href);
      url.searchParams.set("fx", key);
      window.history.pushState(null, "", url);
      setVisited((previous) => new Set([...previous, key]));
      setTab(key as TabKey);
    }}>
      <div className="overflow-x-auto p-1">
        <TabsList aria-label="بخش‌های ارز و تسعیر" className={styles.fxTabsList}>
          {TABS.map(({ key, label }) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}
        </TabsList>
      </div>
      {TABS.map(({ key }) => (
        <TabsContent key={key} value={key} forceMount hidden={key !== tab} inert={key !== tab} className="min-w-0">
          <ActiveFxPanel.Provider value={key === tab}>
            {key === tab || (visited.has(key) && key !== "reports") ? panels[key] : null}
          </ActiveFxPanel.Provider>
        </TabsContent>
      ))}
    </Tabs>
  );
}

/**
 * Reversal for an FX document/settlement this screen just produced: the API
 * endpoint exists (`POST /entries/[id]/reverse`) but no surface called it, so
 * a mistaken posting or settlement was only correctable from raw API calls.
 * Succeeding replaces the control with the reversal's own entry id.
 */
function ReverseEntryButton({
  entryId,
  busy,
  label,
  onReversed,
}: {
  entryId: string;
  busy: boolean;
  label: string;
  onReversed?: (reversalEntryId: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [reversal, setReversal] = useState<{ entryId: string; reversalId: string } | null>(null);
  const reverse = () => {
    setError(null);
    return (async () => {
      const res = await requestFx<{ entryId: string; error?: string }>(`/api/ledger/multicurrency/entries/${entryId}/reverse`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setReversal({ entryId, reversalId: res.data.entryId });
        onReversed?.(res.data.entryId);
      }
      else setError(errorMessage((res.data as { error?: string }).error));
    })().catch(() => setError(errorMessage("network_error")));
  };
  if (reversal?.entryId === entryId) return <V18Pill tone="positive">سند برگشت ثبت شد: <bdi>{reversal.reversalId}</bdi></V18Pill>;
  return (
    <div className="inline-flex flex-col gap-1">
      <ReviewAction destructive disabled={busy} onConfirm={reverse} details={`برای سند \u2066${entryId}\u2069 سند معکوس ثبت می‌شود و اثر مالی آن برگشت می‌خورد.`}>
        {label}
      </ReviewAction>
      {error ? (
        <span role="alert" className="text-xs text-red-700 dark:text-red-300">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return <V18Alert tone="positive" title="ارز و تسعیر">{children}</V18Alert>;
}

function ErrorBox({ children }: { children: React.ReactNode }) {
  return <V18Alert tone="danger" title="عملیات انجام نشد">{children}</V18Alert>;
}

function LoadingRows({ rows }: { rows: number }) {
  return <div role="status" aria-label="در حال دریافت" className="grid gap-2">
    {Array.from({ length: rows }, (_, i) => <V18Skeleton key={i} className="h-10 w-full" />)}
  </div>;
}

function ReviewAction({ children, details, disabled, onConfirm, destructive = false, reviewKey, blockedReason }: {
  children: string;
  details: React.ReactNode;
  disabled: boolean;
  onConfirm: () => unknown;
  destructive?: boolean;
  reviewKey?: string;
  blockedReason?: string;
}) {
  const active = useContext(ActiveFxPanel);
  const key = reviewKey ?? (typeof details === "string" ? details : "");
  const [review, setReview] = useState<{ key: string; summary: React.ReactNode } | null>(null);
  const changed = review !== null && review.key !== key;
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  useEffect(() => {
    if (!active) setReview(null);
  }, [active]);
  const close = () => { if (!locked.current) setReview(null); };
  const submit = async () => {
    if (!active || disabled || locked.current || !review || changed) return;
    locked.current = true;
    setPending(true);
    try {
      await onConfirm();
    } finally {
      locked.current = false;
      setPending(false);
      setReview(null);
    }
  };
  return <>
    <V18Button variant={destructive ? "danger" : "primary"} disabled={disabled || pending} onClick={() => setReview({ key, summary: details })}>{children}</V18Button>
    {active && review !== null ? <V18SlideOver open onClose={close} title={children} width="sm" footer={<>
      <V18Button disabled={pending} onClick={close}>انصراف</V18Button>
      <V18Button variant={destructive ? "danger" : "primary"} disabled={disabled || changed} busy={pending} onClick={() => void submit()}>تأیید و ثبت</V18Button>
    </>}>
      <V18Alert tone={destructive ? "warn" : "info"} title="پیش از ثبت بررسی کنید">
        <bdi className="break-words">{review.summary}</bdi>
      </V18Alert>
      {blockedReason || changed ? <ErrorBox>{blockedReason ?? "اطلاعات تغییر کرده است. دوباره بررسی کنید."}</ErrorBox> : null}
    </V18SlideOver> : null}
  </>;
}

// ---------------------------------------------------------------------------
// Settings & rates
// ---------------------------------------------------------------------------

function SettingsTab({ busy, run, catalogue, capabilities }: { busy: boolean; run: Runner; catalogue: CurrencyCatalogue; capabilities: MulticurrencyCapabilities }) {
  const { config, failed, setConfig, setRateRevision } = catalogue;
  const [ratesCurrency, setRatesCurrency] = useState("");
  const [rates, setRates] = useState<RateRecord[]>([]);
  const [newRate, setNewRate] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (config && !config.transactionCurrencies.some((c) => c.allowed && c.code === ratesCurrency)) {
      setRatesCurrency(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, ratesCurrency]);

  const rateSequence = useRef(0);
  const [ratesFailed, setRatesFailed] = useState(false);
  const [loadingRates, setLoadingRates] = useState(false);
  const loadRates = useCallback(async (code: string) => {
    const request = ++rateSequence.current;
    setRates([]);
    setRatesFailed(false);
    setLoadingRates(Boolean(code));
    if (!code) return;
    try {
      const res = await requestFx<{ rates: RateRecord[] }>(`/api/currencies/rates?currency=${code}&limit=50`);
      if (request !== rateSequence.current) return;
      if (res.ok) setRates(res.data.rates);
      else setRatesFailed(true);
    } catch {
      if (request === rateSequence.current) setRatesFailed(true);
    } finally {
      if (request === rateSequence.current) setLoadingRates(false);
    }
  }, []);

  useEffect(() => {
    void loadRates(ratesCurrency);
  }, [ratesCurrency, loadRates]);

  if (failed) return <ErrorBox>تنظیمات ارز بارگیری نشد.</ErrorBox>;
  if (!config) return <LoadingRows rows={4} />;

  const toggleCurrency = (code: string, allowed: boolean) => {
    const next = config.transactionCurrencies
      .filter((c) => (c.code === code ? allowed : c.allowed))
      .map((c) => c.code);
    setNotice(null);
    return run(async () => {
      const res = await requestFx<BusinessCurrencyConfig & { error?: string }>("/api/currencies/settings", {
        method: "PUT",
        body: JSON.stringify({ baseCurrencyCode: config.baseCurrencyCode, transactionCurrencyCodes: next }),
      });
      if (res.ok) {
        setConfig(res.data);
        setNotice(allowed ? `${code} فعال شد.` : `${code} خاموش شد؛ سابقهٔ اسناد آن باقی می‌ماند.`);
      }
      return res;
    });
  };

  const recordRate = () => {
    if (!ratesCurrency || !newRate.trim()) return;
    setNotice(null);
    return run(async () => {
      const res = await requestFx<{ rate: RateRecord; error?: string }>("/api/currencies/rates", {
        method: "POST",
        body: JSON.stringify({ currencyCode: ratesCurrency, rate: newRate.trim() }),
      });
      if (res.ok) {
        setNewRate("");
        setNotice("نرخ ثبت شد. پیش از ثبت سند یا تسویه، نرخ تازه را در پیش‌نمایش بررسی کنید.");
        setRateRevision((n) => n + 1);
        await loadRates(ratesCurrency);
      }
      return res;
    });
  };

  const voidRate = (id: string) => {
    setNotice(null);
    return run(async () => {
      const res = await requestFx<{ rate: RateRecord; error?: string }>(`/api/currencies/rates/${id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: "ابطال دستی" }),
      });
      if (res.ok) {
        setNotice("نرخ باطل شد؛ اسناد ثبت‌شده با همان نرخ باقی می‌مانند.");
        setRateRevision((n) => n + 1);
        await loadRates(ratesCurrency);
      }
      return res;
    });
  };

  return (
    <div className="space-y-4">
      {notice ? <Notice>{notice}</Notice> : null}
      {!capabilities.manageSettings || !capabilities.post ? (
        <V18Alert tone="info" title="دسترسی فقط مشاهده">
          {!capabilities.manageSettings && !capabilities.post
            ? "شما فقط اجازهٔ مشاهدهٔ ارزها و نرخ‌ها را دارید؛ تغییر ارزهای معامله و ثبت یا ابطال نرخ برای شما مجاز نیست."
            : !capabilities.manageSettings
              ? "تغییر ارزهای معامله برای شما مجاز نیست."
              : "ثبت و ابطال نرخ برای شما مجاز نیست."}
        </V18Alert>
      ) : null}

      <V18Panel title="ارز پایه">
        <p className="text-sm text-muted-foreground">
          همهٔ دفاتر به <strong>{config.baseCurrency?.name ?? config.baseCurrencyCode}</strong> («
          {config.baseCurrencyCode}») نگه‌داری می‌شوند. با سابقهٔ اسناد ارزی، تغییر ارز پایه قفل است و تاریخ
          بازنویسی نمی‌شود.
        </p>
      </V18Panel>

      <V18Panel title="ارزهای معامله">
        <ul className="divide-y divide-border">
          {config.transactionCurrencies.map((c) => (
            <li key={c.code} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm">
                <strong>{c.code}</strong> — {c.name}
                <span className="ms-2 text-xs text-muted-foreground">دقت: {toPersianDigits(c.precision)} رقم اعشار</span>
              </span>
              <span className="flex items-center gap-2 text-sm">
                {capabilities.manageSettings ? (
                  <Switch
                    checked={c.allowed}
                    disabled={busy}
                    onCheckedChange={(checked) => void toggleCurrency(c.code, checked)}
                    aria-label={`فعال بودن ${c.code}`}
                  />
                ) : null}
                {c.allowed ? "فعال" : "خاموش"}
              </span>
            </li>
          ))}
        </ul>
      </V18Panel>

      <V18Panel title="نرخ‌های تسعیر">
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <V18Field label="ارز" htmlFor="fx-rate-currency">
            <SearchableSelect id="fx-rate-currency" className="v18-input" ariaLabel="ارز نرخ" value={ratesCurrency} onChange={setRatesCurrency}
              options={config.transactionCurrencies.filter((c) => c.allowed).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </V18Field>
          {capabilities.post ? (
            <>
              <V18Field label="نرخ جدید (ریال به ازای هر واحد ارز)" htmlFor="fx-rate">
                <Input id="fx-rate"
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  value={newRate}
                  onChange={(e) => setNewRate(e.target.value)}
                  placeholder="مثلاً 600000"
                  aria-label="نرخ جدید"
                />
              </V18Field>
              <V18Button variant="primary" onClick={recordRate} disabled={busy || !ratesCurrency || !newRate.trim()}>
                ثبت نرخ
              </V18Button>
            </>
          ) : null}
        </div>
        {ratesFailed ? <V18Alert tone="danger" title="دریافت نرخ‌ها ناموفق بود" action={<V18Button onClick={() => void loadRates(ratesCurrency)}>تلاش دوباره</V18Button>} />
          : loadingRates ? <LoadingRows rows={3} /> : <FxTable caption="نرخ‌های تسعیر ثبت‌شده">
          <DataTableHead>
            <Th>نرخ (ریال)</Th>
            <Th>از لحظه</Th>
            <Th>منبع</Th>
            <Th>وضعیت</Th>
            <Th>کنش</Th>
          </DataTableHead>
          <tbody role="rowgroup">
            {rates.map((r) => (
              <tr role="row" key={r.id}>
                <FxCell label="نرخ (ریال)" numeric>
                  <span dir="ltr">{toPersianDigits(r.rate)}</span>
                </FxCell>
                <FxCell label="از لحظه">{formatJalali(r.effectiveFrom.slice(0, 10))}</FxCell>
                <FxCell label="منبع">{r.source === "manual" ? "دستی" : r.source}</FxCell>
                <FxCell label="وضعیت">
                  <V18Pill tone={r.voidedAt ? "danger" : "positive"}>{r.voidedAt ? "باطل‌شده" : "معتبر"}</V18Pill>
                </FxCell>
                <FxCell label="کنش">
                  {!r.voidedAt && capabilities.post ? (
                    <ReviewAction destructive onConfirm={() => voidRate(r.id)} disabled={busy} details={`نرخ \u2066${r.rate}\u2069 برای ${ratesCurrency} از ${formatJalali(r.effectiveFrom.slice(0, 10))} باطل می‌شود. اسناد قبلی تغییر نمی‌کنند.`}>
                      ابطال
                    </ReviewAction>
                  ) : null}
                </FxCell>
              </tr>
            ))}
            {rates.length === 0 ? (
              <tr role="row">
                <td role="cell" colSpan={5}>هنوز نرخی برای این ارز ثبت نشده است.</td>
              </tr>
            ) : null}
          </tbody>
        </FxTable>}
      </V18Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Foreign documents
// ---------------------------------------------------------------------------

interface DocLineDraft {
  accountId: string;
  side: "debit" | "credit";
  amount: string;
}

const EMPTY_LINES: DocLineDraft[] = [
  { accountId: "", side: "debit", amount: "" },
  { accountId: "", side: "credit", amount: "" },
];

function DocumentsTab({
  accounts,
  busy,
  run,
  active,
  catalogue,
  canPost,
}: {
  active: boolean;
  catalogue: CurrencyCatalogue;
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
  canPost: boolean;
}) {
  const money = useMoney();
  const { currencies, config, failed, rateRevision } = catalogue;
  const [currencyCode, setCurrencyCode] = useState("");
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<DocLineDraft[]>(EMPTY_LINES);
  const [posted, setPosted] = useState<{ entryId: string; currencyCode: string; precision: number; foreignTotal: string; baseTotal: string } | null>(null);
  // The invoice's party — the settlement screen resolves open items through
  // the party attribution on the A/R (or A/P) line, so a document posted
  // without one can never be settled. The field stamps every CONTROL line
  // (the 1200/2100 legs); revenue/expense legs stay unattributed.
  const [partyId, setPartyId] = useState("");

  useEffect(() => {
    if (config && !config.transactionCurrencies.some((c) => c.allowed && c.code === currencyCode)) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const allowed = config?.transactionCurrencies.filter((c) => c.allowed) ?? [];
  const { rate, rateId, loading: rateLoading } = useLatestRate(active && allowed.some((c) => c.code === currencyCode) ? currencyCode : null, rateRevision);
  const currency = currencies.find((c) => c.code === currencyCode);
  const precision = currency?.precision ?? 2;

  /** The live preview — the server's own builder over the typed lines. */
  const preview = useMemo(() => {
    if (!currency) return { state: "waiting" as const };
    if (!rate) return { state: rateLoading ? ("waiting" as const) : ("no_rate" as const) };
    const inputs: MulticurrencyLineInput[] = [];
    for (const line of lines) {
      if (!line.accountId && !line.amount) continue;
      const minor = majorToMinorText(line.amount, precision);
      if (minor === null) return { state: "amount" as const };
      if (!line.accountId) return { state: "account" as const };
      inputs.push({ accountId: line.accountId, side: line.side, foreignMinor: BigInt(minor) });
    }
    if (inputs.length === 0) return { state: "waiting" as const };
    const built = buildMulticurrencyDocument(inputs, rate, precision);
    if (!built.ok) return { state: "problem" as const, problem: built.problem };
    return { state: "ok" as const, value: built.value, rate };
  }, [lines, currency, rate, rateLoading, precision]);

  const post = () => {
    if (!active || !entryDate || !rateId || preview.state !== "ok" || busy) return;
    setPosted(null);
    return run(async () => {
      const res = await requestFx<{ entryId: string; foreignTotal: string; baseTotal: string; error?: string }>(
        "/api/ledger/multicurrency/entries",
        {
          method: "POST",
          body: JSON.stringify({
            currencyCode,
            rateId,
            entryDate,
            memo,
            lines: postLines(),
          }),
        },
      );
      if (res.ok) {
        setPosted({ entryId: res.data.entryId, currencyCode, precision, foreignTotal: res.data.foreignTotal, baseTotal: res.data.baseTotal });
        setLines(EMPTY_LINES);
        setMemo("");
        setPartyId("");
      }
      return res;
    });
  };

  const postable = accounts.filter((a) => a.is_postable !== false);
  // Control accounts are the ones whose balance IS somebody's open item.
  const CONTROL_CODES = new Set(["1200", "2100"]);
  const postLines = () =>
    lines
      .filter((l) => l.accountId && l.amount)
      .map((l) => ({
        accountId: l.accountId,
        side: l.side,
        foreignAmount: majorToMinorText(l.amount, precision),
        // `code` rides only for the attribution decision below.
        ...(CONTROL_CODES.has(accounts.find((a) => a.id === l.accountId)?.code ?? "") && partyId
          ? { partyId }
          : {}),
      }));

  if (failed) return <ErrorBox>دریافت فهرست ارزها ناموفق بود.</ErrorBox>;
  if (!config) return <LoadingRows rows={3} />;
  if (!allowed.length) return <V18Alert title="ارزی برای معامله فعال نیست">ابتدا در بخش ارزها و نرخ‌ها یک ارز معامله را فعال کنید.</V18Alert>;

  return (
    <div className="space-y-4">
      {!canPost ? (
        <V18Alert tone="info" title="دسترسی فقط مشاهده">
          ثبت سند ارزی و برگشت سند برای شما مجاز نیست؛ فقط پیش‌نمایش و سابقه نمایش داده می‌شود.
        </V18Alert>
      ) : null}
      {posted ? (
        <Notice>
          سند ثبت شد — ارزی {toPersianDigits(minorToMajorText(BigInt(posted.foreignTotal), posted.precision))}{" "}
          {posted.currencyCode}، معادل {money.formatText(posted.baseTotal, { withUnit: true })}.{" "}
          {canPost ? (
            <ReverseEntryButton
              entryId={posted.entryId}
              busy={busy}
              label="برگشت سند"
            />
          ) : null}
        </Notice>
      ) : null}

      <V18Panel title="سند ارزی">
        <div className="mb-3 flex flex-wrap gap-3">
          <V18Field label="ارز سند" htmlFor="fx-doc-currency">
            <SearchableSelect id="fx-doc-currency" className="v18-input" ariaLabel="ارز سند" value={currencyCode} onChange={setCurrencyCode}
              options={allowed.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </V18Field>
          <V18Field label="تاریخ سند" htmlFor="fx-doc-date">
            <JalaliDatePicker id="fx-doc-date" className="v19-date-trigger" popoverClass="v19-calendar" value={entryDate} onChange={setEntryDate} />
          </V18Field>
          <div className="text-sm">
            <span className="mb-1 block">طرف حساب (اختیاری — برای اقلام باز)</span>
            <PartyPicker value={partyId} onPick={setPartyId} direction="document" />
          </div>
          <V18Field label="شرح" htmlFor="fx-memo">
            <Input id="fx-memo"
              className="v18-input"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="مثلاً: فروش ارزی به شرکت آلفا"
            />
          </V18Field>
        </div>

        <FxTable caption="سطرهای سند ارزی">
          <DataTableHead>
            <Th>حساب</Th><Th>بدهکار / بستانکار</Th><Th>مبلغ ({currencyCode || "ارز"})</Th><Th>حذف</Th>
          </DataTableHead>
          <tbody role="rowgroup">
            {lines.map((line, i) => (
              <tr role="row" key={i}>
                <FxCell label="حساب">
                  <SearchableSelect className="v18-input"
                    value={line.accountId}
                    onChange={(v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, accountId: v } : l)))}
                    options={postable.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
                    placeholder="انتخاب حساب"
                    ariaLabel={`حساب سطر ${toPersianDigits(i + 1)}`}
                  />
                </FxCell>
                <FxCell label="بدهکار / بستانکار">
                  <SearchableSelect className="v18-input" value={line.side} ariaLabel={`سمت سطر ${toPersianDigits(i + 1)}`}
                    options={[{ value: "debit", label: "بدهکار" }, { value: "credit", label: "بستانکار" }]}
                    onChange={(side) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, side: side === "debit" ? "debit" : "credit" } : l))} />
                </FxCell>
                <FxCell label={`مبلغ (${currencyCode || "ارز"})`}>
                  <Input
                    className="v18-input"
                    dir="ltr"
                    inputMode="decimal"
                    value={line.amount}
                    onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, amount: e.target.value } : l)))}
                    aria-label={`مبلغ سطر ${toPersianDigits(i + 1)}`}
                  />
                </FxCell>
                <FxCell label="حذف">
                  {canPost && lines.length > 2 ? (
                    <V18Button
                      type="button"
                      variant="danger" size="sm"
                      onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                      aria-label={`حذف سطر ${toPersianDigits(i + 1)}`}
                    >
                      حذف
                    </V18Button>
                  ) : null}
                </FxCell>
              </tr>
            ))}
          </tbody>
        </FxTable>
        {canPost ? (
          <V18Button
            type="button"
            variant="soft" className="mt-2"
            onClick={() => setLines((ls) => [...ls, { accountId: "", side: "credit", amount: "" }])}
          >
            افزودن سطر
          </V18Button>
        ) : null}

        <div className="mt-3 rounded-lg bg-muted p-3 text-sm" aria-live="polite">
          {preview.state === "waiting" ? (
            <span className="text-muted-foreground">ارز، نرخ و سطرها را کامل کنید تا پیش‌نمایش محاسبه شود.</span>
          ) : preview.state === "no_rate" ? (
            <span className="text-amber-700 dark:text-amber-300">
              برای این ارز نرخ فعالی ثبت نشده است — نخست در «ارزها و نرخ‌ها» نرخ ثبت کنید.
            </span>
          ) : preview.state === "amount" ? (
            <span className="text-amber-700 dark:text-amber-300">مبلغ سطرها معتبر نیست.</span>
          ) : preview.state === "account" ? (
            <span className="text-amber-700 dark:text-amber-300">حساب سطرها را انتخاب کنید.</span>
          ) : preview.state === "ok" && preview.value ? (
            <span>
              جمع ارزی {toPersianDigits(minorToMajorText(preview.value.foreignTotal, precision))} {currencyCode} ·
              معادل {money.formatText(preview.value.baseTotal.toString(), { withUnit: true })} · نرخ{" "}
              <span dir="ltr">{toPersianDigits(preview.rate)}</span>
              {preview.value.roundingDelta !== 0n
                ? ` · اختلاف گرد کردن ${money.formatText(preview.value.roundingDelta.toString())}`
                : ""}
            </span>
          ) : null}
        </div>

        {canPost ? (
          <div className="mt-3">
            <ReviewAction onConfirm={post} reviewKey={JSON.stringify([rateId, currencyCode, entryDate, memo, partyId, lines])} details={preview.state === "ok" ? `سند ${currencyCode} در ${formatJalali(entryDate)}، معادل \u2068${money.formatText(preview.value.baseTotal.toString(), { withUnit: true })}\u2069 با نرخ \u2066${preview.rate}\u2069` : ""} disabled={!active || busy || !entryDate || preview.state !== "ok"}>
              ثبت سند ارزی
            </ReviewAction>
          </div>
        ) : null}
      </V18Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

function SettlementTab({
  accounts,
  busy,
  run,
  active,
  catalogue,
  canPost,
}: {
  active: boolean;
  catalogue: CurrencyCatalogue;
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
  canPost: boolean;
}) {
  const money = useMoney();
  const { currencies, config, failed, rateRevision } = catalogue;
  const [direction, setDirection] = useState<"receivable" | "payable">("receivable");
  const [partyId, setPartyId] = useState("");
  const [currencyCode, setCurrencyCode] = useState("");
  const [lots, setLots] = useState<OpenLot[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [amount, setAmount] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [memo, setMemo] = useState("");
  const [done, setDone] = useState<{ entryId: string; difference: string } | null>(null);
  const lotsSequence = useRef(0);
  const [lotsError, setLotsError] = useState(false);
  const [loadedFor, setLoadedFor] = useState("");
  const selection = `${direction}:${currencyCode}:${partyId}`;
  const [loadingLots, setLoadingLots] = useState(false);

  useEffect(() => {
    if (config && !config.transactionCurrencies.some((c) => c.allowed && c.code === currencyCode)) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const allowed = config?.transactionCurrencies.filter((c) => c.allowed) ?? [];
  const { rate, rateId, loading: rateLoading } = useLatestRate(active && allowed.some((c) => c.code === currencyCode) ? currencyCode : null, rateRevision);
  const precision = currencies.find((c) => c.code === currencyCode)?.precision ?? 2;
  const postable = accounts.filter((a) => a.is_postable !== false);
  const amountMode = amount.trim() !== "";

  const loadLots = useCallback(async () => {
    const request = ++lotsSequence.current;
    setLotsError(false);
    setLoadedFor("");
    setSelected(new Set());
    setLots([]);
    if (!partyId || !currencyCode) {
      setLoadingLots(false);
      setLots([]);
      return;
    }
    setLoadingLots(true);
    try {
      const res = await requestFx<{ lots: OpenLot[] }>(
        `/api/ledger/multicurrency/settlements/lots?direction=${direction}&currency=${currencyCode}&partyId=${partyId}`,
      );
      if (request !== lotsSequence.current) return;
      if (!res.ok) { setLotsError(true); return; }
      setLots(res.data.lots);
      setLoadedFor(selection);
    } catch {
      if (request === lotsSequence.current) setLotsError(true);
    } finally {
      if (request === lotsSequence.current) setLoadingLots(false);
    }
  }, [direction, currencyCode, partyId, selection]);

  useEffect(() => {
    loadLots();
  }, [loadLots]);

  /** The exact settlement preview — the server's own lot consumer. */
  const preview = useMemo(() => {
    if (!rate) return { state: rateLoading ? ("waiting" as const) : ("no_rate" as const) };
    if (lots.length === 0) return { state: "waiting" as const };
    const plan = planSettlementLots(lots, selected, amountMode);
    const chosen = amountMode
      ? majorToMinorText(amount, precision)
      : [...selected].reduce(
          (sum, id) => sum + BigInt(lots.find((l) => l.lineId === id)?.foreignRemaining ?? "0"),
          0n,
        );
    if (chosen === null) return { state: "amount" as const };
    const chosenMinor = typeof chosen === "string" ? BigInt(chosen) : chosen;
    const lotInputs: ForeignOpenLot[] = plan.lots
      .map((l) => ({
        lineId: l.lineId,
        entryId: l.entryId,
        entryDate: l.entryDate,
        foreignRemaining: BigInt(l.foreignRemaining),
        baseRemaining: BigInt(l.baseRemaining),
      }));
    const consumed = consumeOpenLots(lotInputs, chosenMinor);
    if (!consumed.ok) return { state: "problem" as const, problem: consumed.problem };
    const foreignApplied = consumed.value.reduce((s, a) => s + a.foreignApplied, 0n);
    const booked = consumed.value.reduce((s, a) => s + a.baseApplied, 0n);
    const settled = convertToBaseMinor(foreignApplied, rate, precision);
    // The obligation view — the same sign the server books.
    const difference = direction === "receivable" ? settled - booked : booked - settled;
    return {
      state: "ok" as const,
      foreignApplied: foreignApplied.toString(),
      booked: booked.toString(),
      settled: settled.toString(),
      difference: difference.toString(),
      // A typed amount settles lots oldest-first even with no boxes checked;
      // the confirmation must show exactly what will actually be applied.
      appliedCount: consumed.value.length,
      applications: consumed.value.map((a) => ({
        lineId: a.lineId,
        entryId: a.entryId,
        foreignApplied: a.foreignApplied.toString(),
      })),
    };
  }, [amount, amountMode, selected, lots, rate, rateLoading, precision, direction]);

  const settlementReview = preview.state === "ok"
    ? buildSettlementReviewCopy({
        amountMode,
        currencyCode,
        precision,
        foreignApplied: preview.foreignApplied,
        booked: preview.booked,
        settled: preview.settled,
        difference: preview.difference,
        rate: rate ?? "",
        applications: preview.applications,
        formatMoney: money.formatText,
      })
    : null;

  const submit = () => {
    if (!active || !rateId || preview.state !== "ok" || !bankAccountId || loadedFor !== selection || loadingLots || rateLoading || busy) return;
    setDone(null);
    return run(async () => {
      /* Two submission modes, matching the API's XOR: an explicit amount goes
         as `autoAmount` (FIFO across the selection); an empty amount settles
         each selected lot IN FULL, which the wire expresses as per-lot
         `items` — sending both empty used to be a guaranteed 400, so the
         «empty = whole selection» mode advertised by the field could never
         actually submit. */
      const settleItems =
        amountMode
          ? []
          : [...selected].map((lineId) => {
              const lot = lots.find((l) => l.lineId === lineId);
              return { entryId: lot?.entryId ?? lineId, amount: lot?.foreignRemaining ?? "0" };
            });
      const res = await requestFx<{ entryId: string; realizedDifference: string; error?: string }>(
        "/api/ledger/multicurrency/settlements", {
        method: "POST",
        body: JSON.stringify({
          direction,
          partyId,
          currencyCode,
          rateId,
          settlementAccountId: bankAccountId,
          autoAmount: amountMode ? majorToMinorText(amount, precision) : null,
          items: settleItems,
          entryDate: null,
          memo,
        }),
      });
      if (res.ok) {
        setDone({ entryId: res.data.entryId, difference: res.data.realizedDifference });
        setAmount("");
        setMemo("");
        await loadLots();
      }
      return res;
    });
  };

  if (failed) return <ErrorBox>دریافت فهرست ارزها ناموفق بود.</ErrorBox>;
  if (!config) return <LoadingRows rows={3} />;
  if (!allowed.length) return <V18Alert title="ارزی برای معامله فعال نیست">ابتدا در بخش ارزها و نرخ‌ها یک ارز معامله را فعال کنید.</V18Alert>;

  return (
    <div className="space-y-4">
      {!canPost ? (
        <V18Alert tone="info" title="دسترسی فقط مشاهده">
          ثبت تسویه و برگشت آن برای شما مجاز نیست؛ فقط اقلام باز و پیش‌نمایش نمایش داده می‌شود.
        </V18Alert>
      ) : null}
      {done ? (
        <Notice>
          تسویه ثبت شد —{" "}
          {done.difference.startsWith("-")
            ? `زیان تسعیر ${money.formatText(done.difference.slice(1), { withUnit: true })}`
            : done.difference !== "0"
              ? `سود تسعیر ${money.formatText(done.difference, { withUnit: true })}`
              : "بدون اثر تسعیر"}
          .{" "}
          {canPost ? (
            <ReverseEntryButton
              entryId={done.entryId}
              busy={busy}
              label="برگشت تسویه"
              onReversed={() => {
                // The reversal re-opens the settled lot server-side; reload so
                // the open-items table shows it instead of the stale settled view.
                void loadLots();
              }}
            />
          ) : null}
        </Notice>
      ) : null}

      <V18Panel title="تسویه ارزی">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <V18Field label="جهت" htmlFor="fx-settle-direction">
            <SearchableSelect id="fx-settle-direction" className="v18-input" value={direction} ariaLabel="جهت تسویه"
              options={[{ value: "receivable", label: "دریافت از مشتری" }, { value: "payable", label: "پرداخت به تأمین‌کننده" }]}
              onChange={(next) => { setPartyId(""); setDirection(next === "receivable" ? "receivable" : "payable"); }} />
          </V18Field>
          <V18Field label="ارز" htmlFor="fx-settlement-currency">
            <SearchableSelect id="fx-settlement-currency" className="v18-input" ariaLabel="ارز تسویه" value={currencyCode} onChange={setCurrencyCode}
              options={allowed.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </V18Field>
          <div className="text-sm">
            <span className="mb-1 block">طرف حساب</span>
            <PartyPicker key={direction} value={partyId} onPick={setPartyId} direction={direction} />
          </div>
          <div className="text-sm">
            <span className="mb-1 block">حساب تسویه (بانک / صندوق)</span>
            <SearchableSelect className="v18-input"
              value={bankAccountId}
              onChange={setBankAccountId}
              options={postable.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
              placeholder="انتخاب حساب"
              ariaLabel="حساب تسویه"
            />
          </div>
        </div>

        {partyId && currencyCode ? (
          lotsError ? (
            <div className="space-y-2">
              <ErrorBox>دریافت اقلام باز ناموفق بود.</ErrorBox>
              <V18Button onClick={() => void loadLots()}>تلاش دوباره</V18Button>
            </div>
          ) : loadingLots || loadedFor !== selection ? (
            <LoadingRows rows={2} />
          ) : lots.length === 0 ? (
            <p className="text-sm text-muted-foreground">قلم باز ارزی برای این طرف حساب در این ارز وجود ندارد.</p>
          ) : (
            <>
              <FxTable caption="اقلام باز ارزی">
                <DataTableHead>
                  <Th>انتخاب</Th>
                  <Th>سند</Th>
                  <Th>تاریخ</Th>
                  <Th>باقیمانده ارزی</Th>
                  <Th>مانده به نرخ ثبت</Th>
                </DataTableHead>
                <tbody role="rowgroup">
                  {lots.map((l) => (
                    <tr role="row" key={l.lineId}>
                      <FxCell label="انتخاب">
                        <label className={styles.lotCheck} data-disabled={amountMode ? "true" : undefined}>
                          <Checkbox
                            className={styles.lotCheckbox}
                            checked={!amountMode && selected.has(l.lineId)}
                            disabled={amountMode || !canPost}
                            onCheckedChange={(checked) =>
                              setSelected((prev) => {
                                const next = new Set(prev);
                                if (checked === true) next.add(l.lineId);
                                else next.delete(l.lineId);
                                return next;
                              })
                            }
                          />
                          <span className={styles.lotCheckLabel}>انتخاب سند <span dir="ltr">{l.entryId.slice(0, 8)}</span></span>
                        </label>
                      </FxCell>
                      <FxCell label="سند">
                        <span dir="ltr">{l.entryId.slice(0, 8)}</span>
                      </FxCell>
                      <FxCell label="تاریخ">{formatJalali(l.entryDate)}</FxCell>
                      <FxCell label="باقیمانده ارزی" numeric>
                        <span dir="ltr">{toPersianDigits(minorToMajorText(BigInt(l.foreignRemaining), precision))}</span>
                      </FxCell>
                      <FxCell label="مانده به نرخ ثبت" numeric>{money.formatText(l.baseRemaining)}</FxCell>
                    </tr>
                  ))}
                </tbody>
              </FxTable>
              <V18Field label="مبلغ تسویه (خالی = کل انتخاب‌شده‌ها)" htmlFor="fx-settlement-amount" className="mt-2">
                <Input id="fx-settlement-amount"
                  className="v18-input"
                  dir="ltr"
                  inputMode="decimal"
                  value={amount}
                  disabled={!canPost}
                  onChange={(e) => {
                    const next = e.target.value;
                    setAmount(next);
                    if (next.trim() !== "") setSelected(new Set());
                  }}
                  aria-label="مبلغ تسویه"
                />
              </V18Field>
              {amountMode ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  مبلغ واردشده از قدیمی‌ترین قلم شروع می‌شود و تا پایان مبلغ به اقلام باز بعدی تخصیص می‌یابد. انتخاب دستی غیرفعال است.
                </p>
              ) : null}
              <V18Field label="شرح" htmlFor="fx-settlement-memo" className="mt-2">
                <Input id="fx-settlement-memo"
                  className="v18-input"
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  aria-label="شرح تسویه"
                />
              </V18Field>
              <div className="mt-3 rounded-lg bg-muted p-3 text-sm" aria-live="polite">
                {preview.state === "waiting" ? (
                  <span className="text-muted-foreground">انتخاب یا مبلغ را مشخص کنید.</span>
                ) : preview.state === "no_rate" ? (
                  <span className="text-amber-700 dark:text-amber-300">برای این ارز نرخ فعالی ثبت نشده است.</span>
                ) : preview.state === "amount" ? (
                  <span className="text-amber-700 dark:text-amber-300">مبلغ معتبر نیست.</span>
                ) : preview.state === "ok" && preview.foreignApplied ? (
                  <span>
                    تسویهٔ ارزی {formatPersianNumericText(minorToMajorText(BigInt(preview.foreignApplied), precision))}{" "}
                    {currencyCode} · به نرخ ثبت: {money.formatText(preview.booked)} · به نرخ امروز:{" "}
                    {money.formatText(preview.settled)} ·{" "}
                    {preview.difference.startsWith("-")
                      ? `زیان ${money.formatText(preview.difference.slice(1))}`
                      : preview.difference !== "0"
                        ? `سود ${money.formatText(preview.difference)}`
                        : "بدون اثر"}
                  </span>
                ) : null}
              </div>
              {canPost ? (
                <div className="mt-3">
                  <ReviewAction
                    onConfirm={submit}
                    reviewKey={JSON.stringify([rateId, selection, bankAccountId, amount, memo, [...selected]])}
                    details={settlementReview ? (
                      <div className={styles.reviewSummary}>
                        <p>{settlementReview.heading}</p>
                        <ul>
                          {settlementReview.allocations.map((allocation) => (
                            <li key={allocation.key}>
                              {allocation.amount} از سند <span dir="ltr">{allocation.entryId}</span>
                            </li>
                          ))}
                        </ul>
                        <p>{settlementReview.totals}</p>
                      </div>
                    ) : ""}
                    disabled={!active || busy || preview.state !== "ok" || !bankAccountId || loadedFor !== selection || loadingLots}
                  >
                    ثبت تسویه
                  </ReviewAction>
                </div>
              ) : null}
            </>
          )
        ) : (
          <p className="text-sm text-muted-foreground">طرف حساب و ارز را انتخاب کنید تا اقلام باز بیاید.</p>
        )}
      </V18Panel>
    </div>
  );
}

function PartyPicker({
  value,
  onPick,
  direction,
}: {
  value: string;
  onPick: (id: string) => void;
  direction: "receivable" | "payable" | "document";
}) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const [picked, setPicked] = useState<{ value: string; label: string }>();
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    const t = setTimeout(() => {
      requestFx<{ parties?: { id: string; name: string }[]; items?: { id: string; name: string }[] }>(
        `/api/parties?q=${encodeURIComponent(query)}`,
      )
        .then((res) => {
          if (!alive) return;
          if (!res.ok) throw new Error();
          setFailed(false);
          const rows = res.data.parties ?? res.data.items ?? [];
          setOptions(rows.map((p) => ({ value: p.id, label: p.name })));
        })
        .catch(() => { if (alive) { setOptions([]); setFailed(true); } })
        .finally(() => alive && setLoading(false));
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [query, retry]);

  return (<>
    <SearchableSelect className="v18-input"
      value={value}
      onChange={(v) => {
        setPicked(options.find((option) => option.value === v));
        onPick(v);
      }}
      onQueryChange={setQuery}
      options={picked && picked.value === value && !options.some((option) => option.value === value) ? [picked, ...options] : options}
      loading={loading}
      placeholder="انتخاب طرف حساب"
      searchPlaceholder="نام طرف حساب…"
      emptyText={failed ? "دریافت نتایج ناموفق بود" : "یافت نشد"}
      ariaLabel={direction === "document" ? "طرف حساب سند" : "طرف حساب تسویه"}
    />
    {failed ? <V18Alert tone="danger" title="جست‌وجوی طرف حساب ناموفق بود" action={<V18Button onClick={() => setRetry((n) => n + 1)}>تلاش دوباره</V18Button>} /> : null}
  </>
  );
}

// ---------------------------------------------------------------------------
// Revaluation
// ---------------------------------------------------------------------------

function RevaluationTab({ accounts, busy, run, active, catalogue, canPost }: { active: boolean; accounts: AccountRow[]; busy: boolean; run: Runner; catalogue: CurrencyCatalogue; canPost: boolean }) {
  const money = useMoney();
  const { config, failed } = catalogue;
  const [currencyCode, setCurrencyCode] = useState("");
  const [asOf, setAsOf] = useState(todayIsoDate());
  const [preview, setPreview] = useState<(RevaluationPreview & { idempotencyKey: string }) | null>(null);
  const [expired, setExpired] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (config && !config.transactionCurrencies.some((c) => c.allowed && c.code === currencyCode)) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const sequence = useRef(0);
  const posting = useRef(false);
  useEffect(() => {
    if (!active) {
      sequence.current++;
      setPreview(null);
      setLoading(false);
      setError(null);
    }
  }, [active]);
  const invalidate = () => {
    sequence.current++;
    setPreview(null);
    setError(null);
    setDone(null);
    setLoading(false);
  };
  useEffect(() => {
    if (!preview) return;
    const timeout = window.setTimeout(() => {
      setExpired(true);
    }, Math.max(0, preview.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [preview]);

  const loadPreview = useCallback(async () => {
    if (!active || !currencyCode || !asOf || busy || posting.current) return;
    const request = ++sequence.current;
    setDone(null);
    setLoading(true);
    setError(null);
    setExpired(false);
    setPreview(null);
    try {
      const res = await requestFx<RevaluationPreview & { error?: string }>(
        `/api/ledger/multicurrency/revaluations/preview?currency=${currencyCode}&asOf=${asOf}`,
      );
      if (request !== sequence.current) return;
      if (res.ok && res.data.currencyCode === currencyCode && res.data.asOf === asOf && res.data.reviewVersion && res.data.expiresAt > Date.now()) {
        setPreview({ ...res.data, idempotencyKey: crypto.randomUUID() });
      } else setError(res.ok ? "پیش‌نمایش با انتخاب فعلی سازگار نیست." : errorMessage(res.data.error));
    } catch {
      if (request === sequence.current) setError(errorMessage("network_error"));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [active, currencyCode, asOf, busy]);

  const confirm = () => {
    if (!active || !preview || busy || posting.current || loading) return;
    const request = reviewedRevaluation(preview, currencyCode, asOf, Date.now());
    if (!request) { invalidate(); setError("مهلت یا اعتبار بررسی پایان یافت. دوباره پیش‌نمایش بگیرید."); return; }

    posting.current = true;
    setDone(null);
    return run(async () => {
      const res = await requestFx<{ entryId: string | null; totalGain: string; totalLoss: string; error?: string }>(
        "/api/ledger/multicurrency/revaluations",
        {
          method: "POST",
          body: JSON.stringify(request),
        },
      );
      if (res.data?.error === "stale_revaluation_preview") {
        setPreview(null);
        setError("نرخ یا مانده‌ها تغییر کرده‌اند. دوباره پیش‌نمایش بگیرید.");
      }
      if (res.ok) {
        setError(null);
        setDone(
          res.data.entryId
            ? `تجدید ارزیابی ثبت شد — سود ${money.formatText(res.data.totalGain, { withUnit: true })}، زیان ${money.formatText(res.data.totalLoss, { withUnit: true })}.`
            : "در این تاریخ چیزی برای بازارزش‌گذاری نبود؛ سندی ثبت نشد.",
        );
        setPreview(null);
      }
      return res;
    }).finally(() => { posting.current = false; });
  };

  if (failed) return <ErrorBox>دریافت فهرست ارزها ناموفق بود.</ErrorBox>;
  if (!config) return <LoadingRows rows={3} />;
  if (!config.transactionCurrencies.some((c) => c.allowed)) return <Notice>ابتدا یک ارز معامله را فعال کنید.</Notice>;

  return (
    <div className="space-y-4">
      {!canPost ? (
        <V18Alert tone="info" title="دسترسی فقط مشاهده">
          ثبت تجدید ارزیابی برای شما مجاز نیست؛ فقط پیش‌نمایش قابل مشاهده است.
        </V18Alert>
      ) : null}
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {done ? <Notice>{done}</Notice> : null}
      {expired && preview ? <V18Alert tone="warn" title="مهلت بررسی پایان یافت">دوباره پیش‌نمایش بگیرید.</V18Alert> : null}
      <V18Panel title="تجدید ارزیابی">
        <p className="mb-3 text-sm text-muted-foreground">
          ماندهٔ حساب‌های ارزی تا پایان تاریخ انتخاب‌شده به نرخ همان روز بازارزش‌گذاری می‌شود؛ تفاوت از طریق سود
          (۴۹۳۵) و زیان (۵۸۷۵) تسعیر تحقق‌نیافته ثبت می‌گردد. اسناد قبلی هرگز بازنویسی نمی‌شوند.
        </p>
        <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
          <div className="text-sm">
            <span className="mb-1 block">ارز</span>
            <SearchableSelect className="v18-input" ariaLabel="ارز تجدید ارزیابی" value={currencyCode}
              options={(config?.transactionCurrencies ?? []).filter((c) => c.allowed).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))}
              onChange={(code) => { invalidate(); setCurrencyCode(code); }} />
          </div>
          <V18Field label="تا تاریخ" htmlFor="fx-reval-date">
            <JalaliDatePicker id="fx-reval-date" className="v19-date-trigger" popoverClass="v19-calendar" value={asOf} onChange={(date) => { invalidate(); setAsOf(date); }} />
          </V18Field>
          <V18Button onClick={() => void loadPreview()} disabled={busy || loading || !currencyCode || !asOf}>
            پیش‌نمایش
          </V18Button>
        </fieldset>

        {loading ? <LoadingRows rows={3} /> : null}
        {preview ? (
          preview.lines.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">در این تاریخ چیزی برای بازارزش‌گذاری نیست.</p>
          ) : (
            <>
              <div className="my-3 grid gap-3 rounded-lg bg-muted p-3 text-sm sm:grid-cols-3">
                <span>نرخ {preview.currencyCode} · <bdi>{toPersianDigits(preview.rate)}</bdi></span>
                <span>جمع سود: {money.formatText(preview.totalGain, { withUnit: true })}</span>
                <span>جمع زیان: {money.formatText(preview.totalLoss, { withUnit: true })}</span>
              </div>
              <FxTable caption="پیش‌نمایش تجدید ارزیابی">
                <DataTableHead>
                  <Th>حساب</Th>
                  <Th>مانده ارزی</Th>
                  <Th>ارزش دفتری</Th>
                  <Th>ارزش جدید</Th>
                  <Th>اثر</Th>
                </DataTableHead>
                <tbody role="rowgroup">
                  {preview.lines.map((l) => (
                    <tr role="row" key={l.accountId}>
                      <FxCell label="حساب">
                        {accounts.find((a) => a.id === l.accountId)?.code} · {accounts.find((a) => a.id === l.accountId)?.name ?? l.accountId}
                      </FxCell>
                      <FxCell label="مانده ارزی" numeric>
                        <span dir="ltr">{toPersianDigits(minorToMajorText(BigInt(l.foreignBalance), config?.transactionCurrencies.find((c) => c.code === preview.currencyCode)?.precision ?? 2))}</span>
                      </FxCell>
                      <FxCell label="ارزش دفتری" numeric>{money.formatText(l.bookBaseBalance)}</FxCell>
                      <FxCell label="ارزش جدید" numeric>{money.formatText(l.newBaseValue)}</FxCell>
                      <FxCell label="اثر" numeric>
                        {l.difference.startsWith("-") ? (
                          <span className="text-red-700 dark:text-red-300">
                            زیان {money.formatText(l.difference.slice(1))}
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            سود {money.formatText(l.difference)}
                          </span>
                        )}
                      </FxCell>
                    </tr>
                  ))}
                </tbody>
              </FxTable>
              {canPost ? (
                <div className="mt-3">
                  <ReviewAction onConfirm={confirm} reviewKey={preview.idempotencyKey} details={`تجدید ارزیابی ${preview.currencyCode} تا ${formatJalali(preview.asOf)} با نرخ \u2066${preview.rate}\u2069؛ سود \u2068${money.formatText(preview.totalGain, { withUnit: true })}\u2069، زیان \u2068${money.formatText(preview.totalLoss, { withUnit: true })}\u2069`} blockedReason={expired ? "مهلت بررسی پایان یافت. دوباره پیش‌نمایش بگیرید." : undefined} disabled={!active || expired || busy || loading || preview.currencyCode !== currencyCode || preview.asOf !== asOf}>
                    ثبت تجدید ارزیابی
                  </ReviewAction>
                </div>
              ) : null}
            </>
          )
        ) : null}
      </V18Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------
function isNumericReportColumn(column: MulticurrencyReportColumn): boolean {
  return column.kind === "foreign" || column.kind === "base" || column.kind === "signedBase" || column.kind === "rate";
}

function reportCellHref(columnKey: string, row: Record<string, unknown>): string | undefined {
  if (columnKey === "entryDate" || columnKey === "memo") {
    return typeof row.__entryHref === "string" ? row.__entryHref : undefined;
  }
  if (columnKey === "partyName") {
    return typeof row.__partyHref === "string" ? row.__partyHref : undefined;
  }
  if (columnKey === "name") {
    return typeof row.__accountHref === "string" ? row.__accountHref : undefined;
  }
  return undefined;
}

function ReportSectionTable({
  section,
  caption,
  money,
  precisionFor,
}: {
  section: MulticurrencyReportSection;
  caption: string;
  money: ReturnType<typeof useMoney>;
  precisionFor: (currencyCode: string) => number;
}) {
  const cell = (columnDescriptor: MulticurrencyReportColumn, row: Record<string, unknown>) => {
    const text = formatMulticurrencyCellForScreen(columnDescriptor, row, money, precisionFor);
    const href = reportCellHref(columnDescriptor.key, row);
    if (!href) return <bdi>{text}</bdi>;
    return (
      <Link href={href} className="text-primary underline underline-offset-4 hover:text-primary/80">
        <bdi>{text}</bdi>
      </Link>
    );
  };
  const totalsMatch = sectionTotalsMatchColumns(section);
  return (
    <div className="space-y-2">
      {section.title ? <h3 className="text-sm font-semibold">{section.title}</h3> : null}
      {section.rows.length === 0 && section.totals.length === 0 ? (
        <p className="text-sm text-muted-foreground">{section.emptyText}</p>
      ) : (
        <FxTable caption={caption} mobileReport>
          <DataTableHead>
            {section.columns.map((columnDescriptor) => (
              <Th key={columnDescriptor.key} numeric={isNumericReportColumn(columnDescriptor)}>
                {reportColumnLabel(columnDescriptor, money.unitLabel)}
              </Th>
            ))}
          </DataTableHead>
          <tbody role="rowgroup">
            {section.rows.map((row, index) => (
              <tr role="row" key={`${section.key}-${index}`}>
                {section.columns.map((columnDescriptor) => (
                  <FxCell
                    key={columnDescriptor.key}
                    label={reportColumnLabel(columnDescriptor, money.unitLabel)}
                    numeric={isNumericReportColumn(columnDescriptor)}
                  >
                    {cell(columnDescriptor, row)}
                  </FxCell>
                ))}
              </tr>
            ))}
            {totalsMatch
              ? section.totals.map((row, index) => (
                  <tr role="row" key={`${section.key}-total-${index}`} className="bg-muted/40 font-semibold">
                    {section.columns.map((columnDescriptor) => (
                      <FxCell
                        key={columnDescriptor.key}
                        label={reportColumnLabel(columnDescriptor, money.unitLabel)}
                        numeric={isNumericReportColumn(columnDescriptor)}
                      >
                        <bdi>{formatMulticurrencyCellForScreen(columnDescriptor, row, money, precisionFor)}</bdi>
                      </FxCell>
                    ))}
                  </tr>
                ))
              : null}
          </tbody>
        </FxTable>
      )}
      {!totalsMatch && section.totals.length > 0 ? (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">جمع به تفکیک ارز</h4>
          <FxTable caption={`جمع ${caption}`} mobileReport>
            <DataTableHead>
              {section.totalsColumns.map((columnDescriptor) => (
                <Th key={columnDescriptor.key} numeric={isNumericReportColumn(columnDescriptor)}>
                  {reportColumnLabel(columnDescriptor, money.unitLabel)}
                </Th>
              ))}
            </DataTableHead>
            <tbody role="rowgroup">
              {section.totals.map((row, index) => (
                <tr role="row" key={`${section.key}-totals-${index}`} className="bg-muted/40 font-semibold">
                  {section.totalsColumns.map((columnDescriptor) => (
                    <FxCell
                      key={columnDescriptor.key}
                      label={reportColumnLabel(columnDescriptor, money.unitLabel)}
                      numeric={isNumericReportColumn(columnDescriptor)}
                    >
                      <bdi>{formatMulticurrencyCellForScreen(columnDescriptor, row, money, precisionFor)}</bdi>
                    </FxCell>
                  ))}
                </tr>
              ))}
            </tbody>
          </FxTable>
        </div>
      ) : null}
    </div>
  );
}

function ReportsTab({
  accounts,
  catalogue,
  canExportReports,
}: {
  accounts: AccountRow[];
  catalogue: CurrencyCatalogue;
  canExportReports: boolean;
}) {
  const money = useMoney();
  const [kind, setKind] = useState<MulticurrencyReportKind>("trial_balance");
  const [filters, setFilters] = useState<MulticurrencyReportFilters>(EMPTY_MULTICURRENCY_REPORT_FILTERS);
  const [view, setView] = useState<MulticurrencyReportView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const reportSequence = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const meta = multicurrencyReportMeta(kind);
  const supported = useMemo(() => applyMulticurrencyFilterSupport(kind, filters), [kind, filters]);
  const query = buildMulticurrencyReportParams(kind, filters).toString();
  const needsAccount = kind === "statement" && !supported.accountId;

  const precisionMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const currency of catalogue.currencies) map.set(currency.code, currency.precision);
    return map;
  }, [catalogue.currencies]);
  const precisionFor = useCallback((code: string) => precisionMap.get(code) ?? 2, [precisionMap]);

  useEffect(() => {
    const request = ++reportSequence.current;
    abortRef.current?.abort();
    abortRef.current = null;
    setView(null);
    setError(null);
    if (needsAccount) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    requestFx<Record<string, unknown> & { error?: string }>(
      `/api/ledger/multicurrency/reports?${query}`,
      { signal: controller.signal },
    )
      .then((res) => {
        if (request !== reportSequence.current || controller.signal.aborted) return;
        if (!res.ok) {
          setError(errorMessage(res.data?.error));
          setView(null);
          return;
        }
        setView(shapeMulticurrencyReport(kind, res.data));
      })
      .catch(() => {
        if (request !== reportSequence.current || controller.signal.aborted) return;
        setError(errorMessage("network_error"));
        setView(null);
      })
      .finally(() => {
        if (request === reportSequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [kind, query, needsAccount, reloadKey]);

  const resetAnd = (change: () => void) => {
    reportSequence.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    setView(null);
    setError(null);
    setLoading(false);
    change();
  };
  const setFilter = (patch: Partial<MulticurrencyReportFilters>) => {
    resetAnd(() => setFilters((previous) => ({ ...previous, ...patch })));
  };
  const changeKind = (next: string) => {
    if (!isMulticurrencyReportKind(next) || next === kind) return;
    resetAnd(() => {
      setKind(next);
      setFilters(EMPTY_MULTICURRENCY_REPORT_FILTERS);
    });
  };

  const accountLabel = useMemo(() => {
    if (!supported.accountId) return "";
    const account = accounts.find((candidate) => candidate.id === supported.accountId);
    return account ? `${account.code} — ${account.name}` : "";
  }, [accounts, supported.accountId]);
  const filterSummary = describeMulticurrencyReportFilters(kind, supported, { accountLabel });

  const currencyOptions = useMemo(
    () => [
      { value: "", label: "همهٔ ارزها" },
      ...catalogue.currencies
        .filter((currency) => currency.isActive || currency.code === supported.currency)
        .map((currency) => ({ value: currency.code, label: `${currency.code} — ${currency.name}` })),
    ],
    [catalogue.currencies, supported.currency],
  );
  const directionOptions = [
    { value: "both", label: "دریافتنی و پرداختنی" },
    { value: "receivable", label: "دریافتنی" },
    { value: "payable", label: "پرداختنی" },
  ];
  const accountOptions = useMemo(
    () => accounts.map((account) => ({ value: account.id, label: `${account.code} — ${account.name}` })),
    [accounts],
  );

  const exportRequest: Omit<ExportRequest, "format"> = {
    kind: "multicurrency_report",
    title: meta.title,
    reportKind: kind,
    dateFrom: supported.dateFrom || undefined,
    dateTo: supported.dateTo || undefined,
    currency: supported.currency || undefined,
    direction: supported.direction,
    accountId: supported.accountId || undefined,
  };
  const exportDisabled =
    loading || Boolean(error) || needsAccount || !view || multicurrencyReportRowCount(view) === 0;

  return (
    <div className="space-y-4">
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <V18Panel title={meta.title} description={meta.definition}>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <V18Field label="گزارش" htmlFor="fx-report-kind">
            <SearchableSelect
              id="fx-report-kind"
              className="v18-input"
              ariaLabel="گزارش ارزی"
              value={kind}
              onChange={changeKind}
              options={MULTICURRENCY_REPORTS.map((report) => ({ value: report.key, label: report.title }))}
            />
          </V18Field>
          {meta.filters.account ? (
            <V18Field label="حساب" htmlFor="fx-report-account">
              <SearchableSelect
                id="fx-report-account"
                className="v18-input"
                ariaLabel="حساب صورت‌حساب"
                value={supported.accountId}
                onChange={(next) => setFilter({ accountId: next })}
                options={accountOptions}
                placeholder="انتخاب حساب"
              />
            </V18Field>
          ) : null}
          {meta.filters.currency ? (
            <V18Field label="ارز" htmlFor="fx-report-currency">
              <SearchableSelect
                id="fx-report-currency"
                className="v18-input"
                ariaLabel="ارز گزارش"
                value={supported.currency}
                onChange={(next) => setFilter({ currency: next })}
                options={currencyOptions}
              />
            </V18Field>
          ) : null}
          {meta.filters.direction ? (
            <V18Field label="جهت" htmlFor="fx-report-direction">
              <SearchableSelect
                id="fx-report-direction"
                className="v18-input"
                ariaLabel="جهت مانده"
                value={supported.direction}
                onChange={(next) => setFilter({ direction: next === "receivable" || next === "payable" ? next : "both" })}
                options={directionOptions}
              />
            </V18Field>
          ) : null}
          {meta.filters.dateRange ? (
            <>
              <V18Field label="از تاریخ" htmlFor="fx-report-from">
                <JalaliDatePicker
                  id="fx-report-from"
                  ariaLabel="از تاریخ گزارش"
                  value={supported.dateFrom}
                  onChange={(next) => setFilter({ dateFrom: next })}
                />
              </V18Field>
              <V18Field label="تا تاریخ" htmlFor="fx-report-to">
                <JalaliDatePicker
                  id="fx-report-to"
                  ariaLabel="تا تاریخ گزارش"
                  value={supported.dateTo}
                  onChange={(next) => setFilter({ dateTo: next })}
                />
              </V18Field>
            </>
          ) : null}
          {canExportReports ? (
            <ExportButtons request={exportRequest} disabled={exportDisabled} />
          ) : (
            <p className="text-xs text-muted-foreground">خروجی گزارش برای شما مجاز نیست.</p>
          )}
        </div>

        <p className="mb-3 text-xs text-muted-foreground" data-report-filters>
          فیلتر فعال: {filterSummary}
        </p>

        {loading ? (
          <LoadingRows rows={4} />
        ) : error ? (
          <V18Button onClick={() => setReloadKey((value) => value + 1)}>تلاش دوباره</V18Button>
        ) : needsAccount ? (
          <p className="text-sm text-muted-foreground">برای صورت‌حساب، نخست حساب را انتخاب کنید.</p>
        ) : view ? (
          <div className="space-y-4">
            {view.meta.footnote ? (
              <p className="text-xs text-muted-foreground">{view.meta.footnote}</p>
            ) : null}
            {view.sections.map((section) => (
              <ReportSectionTable
                key={section.key}
                section={section}
                caption={section.title ? `${meta.title} — ${section.title}` : meta.title}
                money={money}
                precisionFor={precisionFor}
              />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{meta.footnote}</p>
        )}
      </V18Panel>
    </div>
  );
}
