"use client";

/**
 * V19 Accounting cockpit — `/accounting/overview`.
 *
 * Every figure on this page is a field of a real API response:
 *
 *   GET /api/ledger/overview?asOf=…&fiscalYear=…
 *     balances, P&L, ledger integrity, cost coverage and recent entries
 *   GET /api/ledger/shift-sales
 *     the current business-day/shift channel split for the cockpit
 *   GET /api/ledger/fiscal-years
 *     the period selector and the setup task
 *   GET /api/ledger/fiscal-readiness
 *     whether today is covered and whether any entry sits outside a period
 *   GET /api/ledger/entries?limit=… (&sourceType=… | &kind=manual)
 *     the recent-journal table and its real source filters
 *   GET /api/ledger/entries/:id
 *     the slide-over inspector's document and lines
 *   POST /api/ledger/fiscal-years { year }
 *     the setup task's mutation
 *
 * Nothing is invented. A read that fails renders its own Persian error and a
 * retry; a missing capability renders the API's own refusal rather than a
 * zero. The fiscal-year API accepts only a Jalali year (its twelve periods are
 * derived server-side), so the modal chooses the year through the shared
 * Jalali date picker and shows the exact range the server will create instead
 * of pretending to accept free start/end dates.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  BookOpenIcon,
  CalculatorIcon,
  CalendarDaysIcon,
  ChartNoAxesCombinedIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  CoinsIcon,
  FileTextIcon,
  LandmarkIcon,
  PlusIcon,
  PrinterIcon,
  RefreshCwIcon,
  ScaleIcon,
  SparklesIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { api } from "@/app/dashboard/ui";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { toPersianDigits } from "@/lib/digits";
import {
  formatJalali,
  isoDateToJalali,
  jalaliMonthLength,
  jalaliToIsoDate,
  todayJalali,
} from "@/lib/jalali";
import { ledgerSourceLabel } from "@/lib/ledger-source-labels";
import {
  DEFAULT_LEDGER_OVERVIEW_FILTERS,
  ledgerOverviewApiQuery,
  ledgerOverviewUrlParams,
  parseLedgerOverviewFilters,
  type LedgerOverviewFilters,
} from "@/lib/ledger-overview-filters";
import { AI_ASK_EVENT } from "@/lib/dashboard-events";
import { BRANCH_CHANGED_EVENT } from "@/app/dashboard/branch-switcher";
import { ACCOUNTING_WORKSPACE_HREFS } from "@/lib/app-routes";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { accountingSectionHref } from "../accounting-routes";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18Kpi,
  V18Panel,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";

/* ------------------------------------------------------------------ */
/* API payloads                                                        */
/* ------------------------------------------------------------------ */

interface LedgerOverview {
  balanced: boolean;
  totalDebit: string;
  totalCredit: string;
  journalEntryCount: number;
  journalLineCount: number;
  unbalancedEntryCount: number;
  invalidEntryCount: number;
  balanceDifference: string;
  cashAndBank: string;
  liquidity: { cash: string; bank: string; pettyCash: string };
  paymentClearing: string;
  receivables: string;
  otherReceivables: string;
  vatReceivable: string;
  payables: string;
  revenue: string;
  expenses: string;
  netIncome: string;
  openReceivableCheques: number;
  openPayableCheques: number;
  costCoverage: {
    uncostedLines: number;
    uncostedOrders: number;
    uncostedNetRial: string;
    provisional: boolean;
    affected: {
      orderId: string;
      orderNumber: string | null;
      orderItemId: string;
      sourceType: string;
      costStatus: string;
      outstandingNetRial: string;
    }[];
  };
  scope: {
    period: "fiscal_year" | "all_time_operational";
    periodFrom: string | null;
    periodTo: string;
    fiscalYearId: string | null;
    fiscalYearLabel: string | null;
    branches: "all";
    asOf: string;
    asOfDate: string;
  };
  recentEntries: { id: string; date: string; memo: string | null; sourceType: string | null; total: string }[];
}

interface ShiftSales {
  since: string;
  lastShiftEndedAt: string | null;
  hasOpenShift: boolean;
  summary: {
    orderCount: number;
    grossTotal: number;
    cashTotal: number;
    cardTotal: number;
    onlineTotal: number;
    creditTotal: number;
  };
}

interface FiscalYear {
  id: string;
  label: string;
  startsOn: string;
  endsOn: string;
  closedAt: string | null;
}

interface FiscalReadiness {
  ready: boolean;
  issues: string[];
  hasFiscalYear: boolean;
  fiscalYearCount: number;
  today: string;
  todayCovered: boolean;
  uncovered: { count: number; earliest: string | null; latest: string | null };
  closableYearLabels: string[];
  canClose: boolean;
}

interface JournalEntryRow {
  id: string;
  entryDate: string;
  postedAt: string;
  memo: string | null;
  sourceType: string | null;
  totalDebit: string;
  reversedAt?: string | null;
}

interface JournalLine {
  id: string;
  accountCode: string;
  accountName: string;
  financialAccount: { name: string; bankName?: string | null } | null;
  debit: number;
  credit: number;
}

interface JournalEntryDetail {
  id: string;
  entryDate: string;
  memo: string | null;
  sourceType: string | null;
  locationName: string | null;
  createdByName: string | null;
  postedAt: string;
  reversesEntryId: string | null;
  reversedAt: string | null;
  lines: JournalLine[];
}

type EntryFilter = "all" | "woocommerce_order" | "manual";

const ENTRY_FILTERS: readonly { key: EntryFilter; label: string }[] = [
  { key: "all", label: "همه" },
  { key: "woocommerce_order", label: "سفارش ووکامرس" },
  { key: "manual", label: "سند دستی" },
];

const COST_STATUS_LABELS: Record<string, string> = {
  known: "ثبت‌شده",
  partial: "بخشی",
  missing: "ثبت‌نشده",
  not_applicable: "نیازمند نیست",
};

const OVERVIEW_ERRORS: Record<string, string> = {
  fiscal_year_not_found: "دورهٔ مالی انتخاب‌شده پیدا نشد؛ فهرست را تازه کنید.",
  invalid_overview_filter: "بازهٔ انتخاب‌شده معتبر نیست؛ تاریخ یا دوره را دوباره انتخاب کنید.",
  unauthorized: "برای دیدن نمای مالی دوباره وارد شوید.",
  forbidden: "مجوز خواندن دفتر برای این حساب فعال نیست.",
  timeout: "پاسخ سرویس حسابداری به‌موقع نرسید؛ دوباره تلاش کنید.",
};

const FISCAL_ERRORS: Record<string, string> = {
  invalid_year: "سال شمسی انتخاب‌شده معتبر نیست.",
  fiscal_year_exists: "این سال مالی قبلاً تعریف شده است.",
  fiscal_period_overlap: "بازهٔ این سال با یک دورهٔ مالی موجود هم‌پوشانی دارد.",
  unauthorized: "برای تعریف سال مالی وارد شوید.",
  forbidden: "مجوز «بستن دورهٔ مالی» برای این حساب فعال نیست.",
  bad_request: "درخواست معتبر نبود؛ دوباره تلاش کنید.",
  request_failed: "ارتباط با سرویس حسابداری برقرار نشد؛ اتصال را بررسی کنید.",
  timeout: "پاسخ سرویس به‌موقع نرسید؛ دوباره تلاش کنید.",
};

function errorFor(code: string | undefined, table: Record<string, string>, fallback: string): string {
  return table[code ?? ""] ?? fallback;
}

function big(value: string | undefined | null): bigint {
  if (!value) return 0n;
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}

function isNonZero(value: string): boolean {
  return big(value) !== 0n;
}

function percentOf(part: bigint, total: bigint): number {
  if (total <= 0n) return 0;
  const basis = Number((part * 10_000n) / total);
  return Math.max(0, Math.min(100, basis / 100));
}

function ask(text: string) {
  window.dispatchEvent(new CustomEvent(AI_ASK_EVENT, { detail: { text } }));
}

function dateLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return formatJalali(iso);
  } catch {
    return "—";
  }
}

function moneyText(money: ReturnType<typeof useMoney>, value: string, withUnit = false): string {
  try {
    const text = money.formatText(value, { withUnit });
    // A negative amount in an RTL line otherwise puts the minus on the visual
    // right edge of the number. Unicode isolates pin the whole amount to LTR,
    // so «-۲۹٬۱۰۰٬۰۰۰» reads with the sign on the left exactly as written.
    return text.includes("-") ? `\u2066${text}\u2069` : text;
  } catch {
    return "—";
  }
}

function CountPill({ tone, children }: { tone?: "neutral" | "positive" | "warn" | "danger"; children: ReactNode }) {
  return <V18Pill tone={tone}>{children}</V18Pill>;
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export function AccountingOverviewV19({
  canManageFiscal,
  aiEnabled,
}: {
  canManageFiscal: boolean;
  aiEnabled: boolean;
}) {
  const money = useMoney();
  const searchParams = useSearchParams();
  const initial = useMemo(
    () => parseLedgerOverviewFilters(new URLSearchParams(searchParams.toString())).filters,
    [searchParams],
  );
  const [filters, setFilters] = useState<LedgerOverviewFilters>(
    initial.asOf === null && initial.period === "auto" ? DEFAULT_LEDGER_OVERVIEW_FILTERS : initial,
  );
  const [overview, setOverview] = useState<LedgerOverview | null>(null);
  const [shift, setShift] = useState<ShiftSales | null>(null);
  const [fiscalYears, setFiscalYears] = useState<FiscalYear[]>([]);
  const [readiness, setReadiness] = useState<FiscalReadiness | null>(null);
  const [entries, setEntries] = useState<JournalEntryRow[]>([]);
  const [entriesTotal, setEntriesTotal] = useState<number | null>(null);
  const [entryFilter, setEntryFilter] = useState<EntryFilter>("all");

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [entriesError, setEntriesError] = useState("");
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [cogsOpen, setCogsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [fiscalOpen, setFiscalOpen] = useState(false);
  const [fiscalDate, setFiscalDate] = useState(() => {
    const today = todayJalali();
    return jalaliToIsoDate(today.jy, 1, 1);
  });
  const [fiscalBusy, setFiscalBusy] = useState(false);
  const [fiscalError, setFiscalError] = useState("");
  const [fiscalNotice, setFiscalNotice] = useState("");

  const [entryId, setEntryId] = useState<string | null>(null);
  const [entryDetail, setEntryDetail] = useState<JournalEntryDetail | null>(null);
  const [entryDetailError, setEntryDetailError] = useState("");
  const [entryDetailLoading, setEntryDetailLoading] = useState(false);

  const overviewRequest = useRef<AbortController | null>(null);
  const entriesRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);

  const query = useMemo(() => ledgerOverviewApiQuery(filters), [filters]);

  // The address bar stays shareable without a full RSC navigation: the same
  // parser the API uses produced these values, so a pasted link cannot widen
  // the scope silently (#912 item 13).
  useEffect(() => {
    // Keep every unrelated query parameter (`?demo=` and campaign links among
    // them); only the two filters this screen owns are rewritten.
    const params = new URLSearchParams(window.location.search);
    params.delete("asOf");
    params.delete("period");
    for (const [key, value] of ledgerOverviewUrlParams(filters)) params.set(key, value);
    const queryString = params.toString();
    const url = `/accounting/overview${queryString ? `?${queryString}` : ""}`;
    window.history.replaceState(window.history.state, "", url);
  }, [filters]);

  const loadOverview = useCallback(
    async (soft: boolean) => {
      overviewRequest.current?.abort();
      const controller = new AbortController();
      overviewRequest.current = controller;
      if (soft) setRefreshing(true);
      else setLoading(true);
      setError("");
      const [overviewResult, shiftResult, yearsResult, readinessResult] = await Promise.all([
        api<{ overview?: LedgerOverview; error?: string }>(`/api/ledger/overview${query}`, {
          signal: controller.signal,
          cache: "no-store",
        }),
        api<{ shiftSales?: ShiftSales | null }>("/api/ledger/shift-sales", {
          signal: controller.signal,
          cache: "no-store",
        }),
        api<{ fiscalYears?: FiscalYear[] }>("/api/ledger/fiscal-years", {
          signal: controller.signal,
          cache: "no-store",
        }),
        api<{ readiness?: FiscalReadiness }>("/api/ledger/fiscal-readiness", {
          signal: controller.signal,
          cache: "no-store",
        }),
      ]);
      if (controller.signal.aborted) return;
      if (!overviewResult.ok || !overviewResult.data.overview) {
        setError(
          errorFor(overviewResult.data.error, OVERVIEW_ERRORS, "دریافت نمای مالی ناموفق بود؛ دوباره تلاش کنید."),
        );
        setLoading(false);
        setRefreshing(false);
        return;
      }
      setOverview(overviewResult.data.overview);
      setShift(shiftResult.ok ? shiftResult.data.shiftSales ?? null : null);
      setFiscalYears(yearsResult.ok && Array.isArray(yearsResult.data.fiscalYears) ? yearsResult.data.fiscalYears : []);
      setReadiness(readinessResult.ok ? readinessResult.data.readiness ?? null : null);
      setLoading(false);
      setRefreshing(false);
    },
    [query],
  );

  const loadEntries = useCallback(
    async (filter: EntryFilter, soft = false) => {
      entriesRequest.current?.abort();
      const controller = new AbortController();
      entriesRequest.current = controller;
      if (!soft) {
        setEntriesLoading(true);
        setEntriesTotal(null);
      }
      setEntriesError("");
      const params = new URLSearchParams({ limit: "8" });
      if (filter === "manual") params.set("kind", "manual");
      if (filter === "woocommerce_order") params.set("sourceType", filter);
      const result = await api<{
        entries?: JournalEntryRow[];
        totalCount?: number | null;
        error?: string;
      }>(`/api/ledger/entries?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (controller.signal.aborted) return;
      if (!result.ok) {
        setEntries([]);
        setEntriesTotal(null);
        setEntriesError("دریافت دفتر روزنامه ناموفق بود؛ دوباره تلاش کنید.");
        setEntriesLoading(false);
        return;
      }
      setEntries(Array.isArray(result.data.entries) ? result.data.entries : []);
      setEntriesTotal(typeof result.data.totalCount === "number" ? result.data.totalCount : null);
      setEntriesLoading(false);
    },
    [],
  );

  useEffect(() => {
    void loadOverview(false);
    return () => overviewRequest.current?.abort();
  }, [loadOverview, reloadKey]);

  useEffect(() => {
    void loadEntries(entryFilter);
    return () => entriesRequest.current?.abort();
  }, [loadEntries, entryFilter, reloadKey]);

  // A branch switch changes every ledger read (the routes are business-wide,
  // the shift box and several balances are branch-scoped). The rail already
  // broadcasts the real switch; reload instead of showing the previous
  // branch's numbers until the next manual refresh.
  useEffect(() => {
    const onBranch = () => {
      void loadOverview(true);
      void loadEntries(entryFilter, true);
    };
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranch);
    return () => window.removeEventListener(BRANCH_CHANGED_EVENT, onBranch);
  }, [entryFilter, loadEntries, loadOverview]);

  const refresh = useCallback(() => {
    setReloadKey((key) => key + 1);
  }, []);

  const refreshSoft = useCallback(() => {
    void loadOverview(true);
    void loadEntries(entryFilter, true);
  }, [entryFilter, loadEntries, loadOverview]);

  useEffect(() => {
    if (!entryId) return;
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    setEntryDetail(null);
    setEntryDetailError("");
    setEntryDetailLoading(true);
    void api<{ entry?: JournalEntryDetail; error?: string }>(`/api/ledger/entries/${entryId}`, {
      signal: controller.signal,
      cache: "no-store",
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok || !result.data.entry) {
        setEntryDetailError("این سند خوانده نشد؛ ممکن است حذف شده باشد.");
      } else {
        setEntryDetail(result.data.entry);
      }
      setEntryDetailLoading(false);
    });
    return () => controller.abort();
  }, [entryId]);

  const openFiscalYear = fiscalYears[0] ?? null;
  const nextFiscalStart = useCallback(() => {
    const today = todayJalali().jy;
    const latest = fiscalYears.reduce((max, year) => {
      const jy = isoDateToJalali(year.startsOn)?.jy ?? 0;
      return Math.max(max, jy);
    }, 0);
    const year = latest >= today ? latest + 1 : today;
    return jalaliToIsoDate(year, 1, 1);
  }, [fiscalYears]);
  const fiscalPreview = useMemo(() => {
    const jalali = isoDateToJalali(fiscalDate);
    if (!jalali) return null;
    const start = jalaliToIsoDate(jalali.jy, 1, 1);
    const end = jalaliToIsoDate(jalali.jy, 12, jalaliMonthLength(jalali.jy, 12));
    return { year: jalali.jy, start, end };
  }, [fiscalDate]);

  const createFiscalYear = useCallback(async () => {
    if (!fiscalPreview || fiscalBusy) return;
    setFiscalBusy(true);
    setFiscalError("");
    try {
      const result = await api<{ fiscalYear?: { id: string; label: string }; error?: string }>(
        "/api/ledger/fiscal-years",
        { method: "POST", body: JSON.stringify({ year: fiscalPreview.year }) },
      );
      if (!result.ok || !result.data.fiscalYear) {
        setFiscalError(
          errorFor(result.data.error, FISCAL_ERRORS, "تعریف سال مالی انجام نشد؛ دوباره تلاش کنید."),
        );
        return;
      }
      setFiscalOpen(false);
      setFiscalNotice(`سال مالی ${toPersianDigits(result.data.fiscalYear.label)} تعریف شد و بازهٔ مالی از همین حالا قابل انتخاب است.`);
      refresh();
    } catch {
      setFiscalError("ارتباط با سرویس حسابداری برقرار نشد؛ اتصال را بررسی کنید.");
    } finally {
      setFiscalBusy(false);
    }
  }, [fiscalBusy, fiscalPreview, refresh]);

  const channelRows = useMemo(() => {
    if (!shift) return [];
    const summary = shift.summary;
    return [
      { key: "cash", label: "نقدی", value: summary.cashTotal, className: "is-cash" },
      { key: "card", label: "کارتخوان", value: summary.cardTotal, className: "is-card" },
      { key: "online", label: "آنلاین", value: summary.onlineTotal, className: "is-online" },
      { key: "credit", label: "نسیه", value: summary.creditTotal, className: "is-credit" },
    ];
  }, [shift]);

  const channelTotal = channelRows.reduce((sum, row) => sum + Math.max(0, row.value), 0);
  const liquid = big(overview?.cashAndBank);
  const inTransit = big(overview?.paymentClearing);
  const liquidityTotal = liquid + inTransit;
  const liquidShare = percentOf(liquid, liquidityTotal);
  const transitShare = liquidityTotal > 0n ? 100 - liquidShare : 0;

  const entryLinesTotal = useMemo(() => {
    if (!entryDetail) return { debit: 0n, credit: 0n, balanced: true };
    let debit = 0n;
    let credit = 0n;
    for (const line of entryDetail.lines) {
      debit += big(String(line.debit));
      credit += big(String(line.credit));
    }
    return { debit, credit, balanced: debit === credit };
  }, [entryDetail]);

  if (loading && !overview) {
    return <OverviewSkeleton />;
  }

  if (error && !overview) {
    return (
      <div className="v18-page-content">
        <div className="v18-panel" style={{ padding: 24 }}>
          <V18Alert tone="danger" title="نمای مالی خوانده نشد" action={<V18Button variant="soft" icon={RefreshCwIcon} onClick={() => void loadOverview(false)}>تلاش دوباره</V18Button>}>
            {error}
          </V18Alert>
        </div>
      </div>
    );
  }

  if (!overview) return null;

  const healthTone = overview.journalEntryCount === 0 ? "neutral" : overview.balanced ? "positive" : "danger";
  const costGap = overview.costCoverage.uncostedLines > 0;
  const coverageKnown = readiness !== null;
  const todayCovered = readiness?.todayCovered ?? null;
  const uncovered = readiness?.uncovered.count ?? 0;
  const hasFiscalYear = fiscalYears.length > 0;
  const fiscalNeedsAction = !hasFiscalYear || !todayCovered || uncovered > 0;
  const triageCount = (fiscalNeedsAction ? 1 : 0) + (costGap ? 1 : 0);
  const revenueTotal = big(overview.revenue);
  const uncostedRevenue = big(overview.costCoverage.uncostedNetRial);
  const knownRevenue = revenueTotal > uncostedRevenue ? revenueTotal - uncostedRevenue : 0n;
  const knownRevenueShare = percentOf(knownRevenue, revenueTotal);
  const uncostedRevenueShare = revenueTotal > 0n ? 100 - knownRevenueShare : 0;

  return (
    <div className="v19-page">
      <div className="v18-page-content">
        {/* ---------------------------------------------------------- */}
        {/* Compact command header                                      */}
        {/* ---------------------------------------------------------- */}
        <header className="v19-command">
          <div className="v19-command-top">
            <div className="v19-command-title">
              <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
                حسابداری
              </h1>
              <p>
                <span className="v19-live-dot" aria-hidden="true" />
                {overview.scope.asOf ? (
                  <>آخرین همگام‌سازی: {formatJalali(overview.scope.asOf, { withTime: true })}</>
                ) : (
                  "نمای زندهٔ دفتر"
                )}
                <span aria-hidden="true">·</span>
                <span>{overview.scope.branches === "all" ? "همهٔ شعبه‌ها" : "شعبهٔ فعال"}</span>
                {loading || refreshing ? (
                  <span className="v18-muted" aria-live="polite">
                    به‌روزرسانی…
                  </span>
                ) : null}
              </p>
            </div>

            <div className="v19-command-actions">
              {aiEnabled ? (
                <V18Button
                  variant="primary"
                  icon={SparklesIcon}
                  onClick={() =>
                    ask("وضعیت مالی امروز را از داده‌های همین صفحه تحلیل کن: فروش، نقدینگی، مطالبات و سود موقت را جمع‌بندی کن و سه اقدام اول را بگو.")
                  }
                >
                  از دستیار بپرس
                </V18Button>
              ) : null}
              <V18Button icon={RefreshCwIcon} busy={refreshing || loading} onClick={refreshSoft} busyLabel="به‌روزرسانی…">
                به‌روزرسانی
              </V18Button>
              <Link className="v18-btn" href="/accounting/cash-forecast">پیش‌بینی جریان نقدی</Link>
              <Link className="v18-btn" href="/knowledge">
                <BookOpenIcon size={15} aria-hidden="true" />
                آموزش
              </Link>
            </div>
          </div>

          <div className="v19-command-bottom">
            <div className="v19-command-controls">
              <div className="v19-control">
                <span id="v19-asof-label">تاریخ مبنا</span>
                <JalaliDatePicker
                  value={filters.asOf ?? ""}
                  onChange={(iso) => setFilters((current) => ({ ...current, asOf: iso || null }))}
                  ariaLabel="تاریخ مبنا"
                  labelledBy="v19-asof-label"
                  placeholder="امروز کسب‌وکار"
                  className="v19-date-trigger"
                  popoverClass="v19-calendar"
                />
              </div>
              <label className="v19-control">
                <span>دورهٔ مالی</span>
                <select
                  className="v18-select"
                  value={filters.period}
                  onChange={(event) => setFilters((current) => ({ ...current, period: event.target.value }))}
                >
                  <option value="auto">خودکار — سال مالیِ تاریخ مبنا</option>
                  <option value="all">همهٔ دوره‌ها</option>
                  {fiscalYears.map((year) => (
                    <option key={year.id} value={year.id}>
                      {toPersianDigits(year.label)}
                      {year.closedAt ? " (بسته‌شده)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <V18Pill>واحد: {money.unitLabel}</V18Pill>
            </div>

            <button
              type="button"
              className="v19-info-toggle"
              aria-expanded={infoOpen}
              aria-controls="v19-balance-info"
              onClick={() => setInfoOpen((open) => !open)}
            >
              <CalculatorIcon size={14} aria-hidden="true" />
              توضیح نحوهٔ محاسبهٔ مانده‌ها
            </button>
          </div>

          {infoOpen ? (
            <div id="v19-balance-info" className="v19-info-body">
              مانده‌ها از جمع بدهکار و بستانکارِ ردیف‌های دفتر روزنامه تا تاریخ مبنا خوانده می‌شوند و هر حساب با سمت
              طبیعی خودش نمایش داده می‌شود؛ دارایی و هزینه با ماندهٔ بدهکار، بدهی و درآمد با ماندهٔ بستانکار. سود و
              زیان فقط دورهٔ انتخاب‌شده را می‌بیند و سندهای اختتامیه در آن حساب نمی‌شوند. «همهٔ دوره‌ها» یعنی کل
              دوره‌های عملیاتی، نه یک سال مالی خاص.
            </div>
          ) : null}
        </header>

        {fiscalNotice ? (
          <div style={{ marginBottom: 16 }}>
            <V18Alert tone="positive" title={fiscalNotice} />
          </div>
        ) : null}

        {error ? (
          <div style={{ marginBottom: 16 }}>
            <V18Alert
              tone="danger"
              title="به‌روزرسانی نمای مالی ناموفق بود"
              action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={() => void loadOverview(true)}>تلاش دوباره</V18Button>}
            >
              {error} اعداد نمایش‌داده‌شده مربوط به آخرین خواندن موفق هستند.
            </V18Alert>
          </div>
        ) : null}

        {/* ---------------------------------------------------------- */}
        {/* Dark architectural cockpit                                  */}
        {/* ---------------------------------------------------------- */}
        <section className="v18-hero v19-cockpit" aria-label="نمای روز کاری">
          <span className="v18-crosshair tr" aria-hidden="true">+</span>
          <span className="v18-crosshair tl" aria-hidden="true">+</span>
          <span className="v18-crosshair br" aria-hidden="true">+</span>
          <span className="v18-crosshair bl" aria-hidden="true">+</span>

          <div className="v18-hero-main">
            <div className="v18-hero-kicker">
              <span className="v18-hero-badge">
                <CoinsIcon size={12} aria-hidden="true" />
                {shift?.hasOpenShift ? "شیفت جاری" : "روز کاری جاری"}
              </span>
              <span>{formatJalali(overview.scope.asOfDate, { withMonthName: true })}</span>
            </div>

            <div>
              <p style={{ fontSize: 12, marginBottom: 4 }}>فروش روز کاری جاری</p>
              <div className="v19-cockpit-sales">
                <strong>{shift ? moneyText(money, String(shift.summary.grossTotal), false) : "—"}</strong>
                <small>{shift ? money.unitLabel : "خوانده نشد"}</small>
              </div>
              <p style={{ fontSize: 11, marginTop: 4 }}>
                {shift
                  ? `از ${formatJalali(shift.since, { withTime: true })} · ${toPersianDigits(shift.summary.orderCount)} سفارش`
                  : "گزارش فروش این شعبه در دسترس نیست؛ مانده‌های دفتر مستقل از آن معتبرند."}
              </p>
            </div>

            <div className="v19-channel" aria-label="سهم کانال‌های پرداخت">
              <div className="v19-channel-bar" role="img" aria-label={channelRows.map((row) => `${row.label} ${toPersianDigits(Math.round(channelTotal > 0 ? (row.value / channelTotal) * 100 : 0))}٪`).join("، ")}>
                {channelRows.map((row) => (
                  <span
                    key={row.key}
                    className={row.className}
                    style={{ width: `${channelTotal > 0 ? Math.max(0, (row.value / channelTotal) * 100) : 0}%` }}
                  />
                ))}
              </div>
              <div className="v19-channel-legend">
                {channelRows.map((row) => (
                  <span key={row.key}>
                    <i className={row.className} aria-hidden="true" />
                    {row.label} {channelTotal > 0 ? `${toPersianDigits(Math.round((row.value / channelTotal) * 100))}٪` : "—"}
                  </span>
                ))}
              </div>
            </div>

            <div className="v18-hero-actions">
              <Link className="v18-hero-btn is-primary" href={`${ACCOUNTING_WORKSPACE_HREFS.orders}?mode=shift`}>
                دیدن سفارش‌ها
                <ArrowLeftIcon size={14} aria-hidden="true" />
              </Link>
              {shift && !shift.hasOpenShift ? (
                <span className="v18-hero-note">این شعبه شیفت ثبت نمی‌کند؛ بازه همان روز کاری است.</span>
              ) : null}
            </div>
          </div>

          <div className="v18-hero-side">
            <div className="v19-health">
              <div className="v19-health-head">
                <strong>
                  {overview.journalEntryCount === 0
                    ? "دفتر هنوز سندی ندارد"
                    : overview.balanced
                      ? "دفتر متوازن است"
                      : "دفتر نامتوازن است"}
                </strong>
                <V18Pill tone={healthTone}>
                  {overview.journalEntryCount === 0 ? null : overview.balanced ? (
                    <CheckCircle2Icon size={12} aria-hidden="true" />
                  ) : (
                    <AlertTriangleIcon size={12} aria-hidden="true" />
                  )}
                  {overview.journalEntryCount === 0 ? "خالی" : overview.balanced ? "سالم" : "نیازمند بررسی"}
                </V18Pill>
              </div>
              {overview.journalEntryCount === 0 ? (
                <p style={{ fontSize: 11, lineHeight: 1.8, color: "#b4b4b4" }}>
                  دفتر هنوز سند ثبت‌شده‌ای ندارد؛ صفر بودن جمع‌ها در دفتر خالی، توازن حسابداری نیست.
                </p>
              ) : (
                <>
                  <div className="v19-health-grid">
                    <div>
                      <small>سند / ردیف</small>
                      <b>
                        {toPersianDigits(overview.journalEntryCount)} / {toPersianDigits(overview.journalLineCount)}
                      </b>
                    </div>
                    <div>
                      <small>اختلاف</small>
                      <b>{moneyText(money, overview.balanceDifference.replace(/^-/, ""))}</b>
                    </div>
                    <div>
                      <small>جمع بدهکار</small>
                      <b>{moneyText(money, overview.totalDebit)}</b>
                    </div>
                    <div>
                      <small>جمع بستانکار</small>
                      <b>{moneyText(money, overview.totalCredit)}</b>
                    </div>
                  </div>
                  {!overview.balanced ? (
                    <p style={{ fontSize: 11, lineHeight: 1.8, color: "#f0b429" }}>
                      {toPersianDigits(overview.unbalancedEntryCount)} سند نامتوازن و {toPersianDigits(overview.invalidEntryCount)} سند
                      ناقص؛ پیش از بستن دوره، اسناد را بازبینی کنید.
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className="v19-health-link"
                    onClick={() =>
                      document.getElementById("v19-triage")?.scrollIntoView({ behavior: "smooth", block: "start" })
                    }
                  >
                    {triageCount > 0
                      ? `${toPersianDigits(triageCount)} اقدام باز پیش از بستن حساب`
                      : "همهٔ اقدام‌های پیش از بستن حساب بسته است"}
                    <ArrowDownIcon size={13} aria-hidden="true" />
                  </button>
                </>
              )}
            </div>
          </div>
        </section>

        {/* ---------------------------------------------------------- */}
        {/* Progressive-disclosure action triage                        */}
        {/* ---------------------------------------------------------- */}
        <section id="v19-triage" aria-label="اقدام‌های ضروری پیش از بستن حساب">
          <div className="v19-section-head">
            <div>
              <h2>اقدام‌های ضروری</h2>
              <p>مواردی که پیش از بستن دوره باید تعیین تکلیف شوند.</p>
            </div>
            <div className="v19-command-actions">
              <V18Pill tone={triageCount > 0 ? "warn" : "positive"}>
                {toPersianDigits(triageCount)} مورد
              </V18Pill>
              {aiEnabled ? (
                <button
                  type="button"
                  className="v19-info-toggle"
                  onClick={() => ask("همهٔ اقدام‌های باز حسابداری را اولویت‌بندی کن و برای هرکدام یک قدم مشخص پیشنهاد بده.")}
                >
                  <SparklesIcon size={14} aria-hidden="true" />
                  بررسی یکجا با دستیار
                </button>
              ) : null}
            </div>
          </div>
        <div className="v19-triage">
          <article className={`v19-action-card ${hasFiscalYear && todayCovered ? "is-primary" : "is-warn"}`}>
            <div className="v19-action-head">
              <strong>سال و دورهٔ مالی</strong>
              <V18Pill tone={!coverageKnown ? "neutral" : hasFiscalYear && todayCovered ? "positive" : "warn"}>
                <CalendarDaysIcon size={12} aria-hidden="true" />
                {!coverageKnown
                  ? "وضعیت پوشش نامشخص"
                  : hasFiscalYear
                    ? todayCovered
                      ? "پوشش کامل"
                      : "امروز پوشش ندارد"
                    : "تعریف‌نشده"}
              </V18Pill>
            </div>
            <p className="v19-action-copy">
              {!coverageKnown && !hasFiscalYear
                ? "وضعیت دوره‌های مالی خوانده نشد؛ فهرست سال‌ها را تازه کنید."
                : hasFiscalYear
                  ? openFiscalYear
                    ? `سال مالی ${toPersianDigits(openFiscalYear.label)} از ${dateLabel(openFiscalYear.startsOn)} تا ${dateLabel(openFiscalYear.endsOn)}${openFiscalYear.closedAt ? " (بسته‌شده)" : " باز است"}.`
                    : "سال مالی تعریف شده است."
                  : "برای ثبت سند و بستن دوره، سال مالی شمسی و دوازده دورهٔ آن باید تعریف شوند. تاریخ شروع را انتخاب کنید؛ سرور بازهٔ رسمی سال را می‌سازد."}
            </p>
            {uncovered > 0 ? (
              <p className="v19-action-copy" style={{ color: "var(--v18-warn)" }}>
                {toPersianDigits(uncovered)} سند بیرون از همهٔ دوره‌ها ثبت شده است
                {readiness?.uncovered.earliest ? ` (از ${dateLabel(readiness.uncovered.earliest)})` : ""}؛ برای بستن سال، دورهٔ آن تاریخ‌ها را تعریف کنید.
              </p>
            ) : null}
            <div className="v19-action-actions">
              {canManageFiscal ? (
                <V18Button variant="soft" size="sm" icon={PlusIcon} onClick={() => { setFiscalError(""); setFiscalDate(nextFiscalStart()); setFiscalOpen(true); }}>
                  تعریف سال مالی
                </V18Button>
              ) : (
                <span className="v18-muted" style={{ fontSize: 10.5 }}>
                  تعریف سال مالی به مجوز «بستن دورهٔ مالی» نیاز دارد.
                </span>
              )}
              <Link className="v18-btn is-sm" href={accountingSectionHref("fiscal-periods")}>
                دوره‌های مالی
              </Link>
            </div>
          </article>

          <article className={`v19-action-card ${costGap ? "is-warn" : "is-primary"}`}>
            <div className="v19-action-head">
              <strong>{costGap ? "سود خالص موقت است" : "سود و بهای تمام‌شده"}</strong>
              <V18Pill tone={costGap ? "warn" : "positive"}>
                {costGap ? <AlertTriangleIcon size={12} aria-hidden="true" /> : <CheckCircle2Icon size={12} aria-hidden="true" />}
                {costGap ? "بهای ناقص" : "کامل"}
              </V18Pill>
            </div>
            <p className="v19-action-value">
              {costGap ? moneyText(money, overview.costCoverage.uncostedNetRial) : moneyText(money, overview.netIncome)}
            </p>
            <p className="v19-action-copy">
              {costGap
                ? `${toPersianDigits(overview.costCoverage.uncostedOrders)} سفارش و ${toPersianDigits(overview.costCoverage.uncostedLines)} ردیف فروش، بهای تمام‌شدهٔ ثبت‌شده ندارند؛ سود این دوره موقت است.`
                : "همهٔ ردیف‌های فروش این دوره بهای تمام‌شده دارند و سود خالص دفتری قابل اتکاست."}
            </p>
            {costGap ? (
              <>
                <div className="v19-action-actions">
                  <V18Button size="sm" variant="soft" icon={ClipboardListIcon} onClick={() => setCogsOpen((open) => !open)} aria-expanded={cogsOpen}>
                    {cogsOpen ? "بستن فهرست سفارش‌ها" : "دیدن سفارش‌های بدون بهای تمام‌شده"}
                  </V18Button>
                  <Link className="v18-btn is-sm" href="/accounting/products/prices">
                    ثبت قیمت خرید
                  </Link>
                </div>
                {cogsOpen ? (
                  <div className="v19-inline-list" aria-label="سفارش‌های بدون بهای تمام‌شده">
                    {overview.costCoverage.affected.length < overview.costCoverage.uncostedOrders ? (
                      <p className="v18-muted" style={{ padding: "8px 12px", fontSize: 10.5 }}>
                        {toPersianDigits(overview.costCoverage.affected.length)} مورد آخر از{" "}
                        {toPersianDigits(overview.costCoverage.uncostedOrders)} سفارش نمایش داده شده است.
                      </p>
                    ) : null}
                    {overview.costCoverage.affected.map((row) => (
                      <Link
                        key={`${row.orderId}:${row.orderItemId}`}
                        href={`${ACCOUNTING_WORKSPACE_HREFS.orders}/${row.orderId}`}
                        className="v19-inline-list-row"
                      >
                        <span>
                          {row.orderNumber ? `سفارش ${toPersianDigits(row.orderNumber)}` : "سفارش بدون شماره"}
                          <small> · {ledgerSourceLabel(row.sourceType)}</small>
                        </span>
                        <span>
                          <V18Pill tone={row.costStatus === "partial" ? "warn" : "danger"}>
                            {COST_STATUS_LABELS[row.costStatus] ?? "وضعیت نامشخص"}
                          </V18Pill>
                          <b>{moneyText(money, row.outstandingNetRial)}</b>
                        </span>
                      </Link>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}
          </article>
        </div>
        </section>

        {/* ---------------------------------------------------------- */}
        {/* Asymmetric balance sheet                                    */}
        {/* ---------------------------------------------------------- */}
        <section aria-labelledby="v19-balance-title" style={{ marginBottom: 24 }}>
          <div className="v19-section-head">
            <div>
              <h2 id="v19-balance-title">نمای مالی و تراز</h2>
              <p>
                مانده‌های ترازنامه‌ای همهٔ شعبه‌ها تا {dateLabel(overview.scope.asOfDate)}؛ درآمد و هزینه برای{" "}
                {overview.scope.period === "fiscal_year" && overview.scope.fiscalYearLabel
                  ? `سال مالی ${toPersianDigits(overview.scope.fiscalYearLabel)}`
                  : "همهٔ دوره‌های عملیاتی"}{" "}
                و بدون اسناد بستن سال.
              </p>
            </div>
            <div className="v19-command-actions">
              <V18Pill tone={overview.balanced ? "positive" : "danger"}>
                <ScaleIcon size={12} aria-hidden="true" />
                {overview.balanced ? "دفتر متوازن" : "دفتر نامتوازن"}
              </V18Pill>
              <Link className="v18-btn is-sm" href={accountingSectionHref("trial-balance")}>
                مشاهدهٔ تراز آزمایشی
                <ArrowLeftIcon size={13} aria-hidden="true" />
              </Link>
            </div>
          </div>

          <div className="v19-balance-grid">
            <V18Kpi
              label="وجوه در راه (تسویه‌نشده)"
              value={moneyText(money, overview.paymentClearing, false)}
              unit={money.unitLabel}
              icon={LandmarkIcon}
              emphasis={isNonZero(overview.paymentClearing)}
              className={isNonZero(overview.paymentClearing) ? "is-emphasis" : "is-zero"}
              hint={
                <div className="v19-split-meter">
                  <div className="v19-split-meter-bar" aria-hidden="true">
                    <span className="is-liquid" style={{ width: `${liquidShare}%` }} />
                    <span className="is-transit" style={{ width: `${transitShare}%` }} />
                  </div>
                  <div className="v19-split-meter-legend">
                    <span>نقدینگی در دسترس {toPersianDigits(Math.round(liquidShare))}٪</span>
                    <span>در راه تسویه {toPersianDigits(Math.round(transitShare))}٪</span>
                  </div>
                </div>
              }
            />
            <V18Kpi
              label="نقدینگی قابل استفاده"
              value={moneyText(money, overview.cashAndBank, false)}
              unit={money.unitLabel}
              icon={WalletIcon}
              emphasis={isNonZero(overview.cashAndBank)}
              className={isNonZero(overview.cashAndBank) ? "" : "is-zero"}
              hint={
                <span className="v19-kpi-hint">
                  صندوق {moneyText(money, overview.liquidity.cash)} · بانک {moneyText(money, overview.liquidity.bank)} · تنخواه{" "}
                  {moneyText(money, overview.liquidity.pettyCash)}
                </span>
              }
            />
            <V18Kpi
              label="دریافتنی از مشتریان"
              value={moneyText(money, overview.receivables, false)}
              unit={money.unitLabel}
              icon={FileTextIcon}
              emphasis={isNonZero(overview.receivables)}
              className={isNonZero(overview.receivables) ? "" : "is-zero"}
              hint={<span className="v19-kpi-hint">{toPersianDigits(overview.openReceivableCheques)} چک دریافتنی باز · بدون طلب معوق</span>}
            />
            <V18Kpi
              label="پرداختنی به تأمین‌کنندگان"
              value={moneyText(money, overview.payables, false)}
              unit={money.unitLabel}
              icon={ClipboardListIcon}
              emphasis={isNonZero(overview.payables)}
              className={isNonZero(overview.payables) ? "" : "is-zero"}
              hint={<span className="v19-kpi-hint">{toPersianDigits(overview.openPayableCheques)} چک پرداختنی باز · بدون بدهی تجاری</span>}
            />
          </div>

          <div className="v19-income-grid">
            <article className="v19-income-card">
              <small>درآمد دوره</small>
              <strong>{moneyText(money, overview.revenue, false)}</strong>
              <span className="v18-muted" style={{ fontSize: 10.5 }}>{money.unitLabel} · فروش و سایر درآمدها</span>
              <Link className="v19-kpi-link" href={accountingSectionHref("trial-balance")}>تراز آزمایشی ←</Link>
            </article>
            <article className="v19-income-card">
              <small>هزینه‌ها و بهای تمام‌شده</small>
              <strong>{moneyText(money, overview.expenses, false)}</strong>
              <span className="v18-muted" style={{ fontSize: 10.5 }}>{money.unitLabel} · شامل هزینه‌های عملیاتی</span>
              <Link className="v19-kpi-link" href={accountingSectionHref("trial-balance")}>تراز آزمایشی ←</Link>
            </article>
            <article className="v19-income-card is-net">
              <small>سود (زیان) خالص {costGap ? "— موقت" : ""}</small>
              <strong style={{ color: big(overview.netIncome) < 0n ? "var(--v18-danger)" : "var(--v18-primary)" }}>
                {moneyText(money, overview.netIncome, false)}
              </strong>
              <span className="v18-muted" style={{ fontSize: 10.5 }}>
                {costGap
                  ? "بهای تمام‌شدهٔ بخشی از فروش ثبت نشده؛ این عدد موقت است."
                  : `${money.unitLabel} · پس از کسر هزینه‌ها`}
              </span>
              <Link className="v19-kpi-link" href={accountingSectionHref("trial-balance")}>تراز آزمایشی ←</Link>
            </article>
          </div>

          <div className="v19-cogs-bar" aria-label="درآمد با بهای تمام‌شدهٔ ثبت‌شده در برابر بهای نامشخص">
            <div className="v19-cogs-copy">
              <strong>درآمد با بهای ثبت‌شده در برابر بهای نامشخص</strong>
              <p>نسبت از کل درآمد دورهٔ انتخاب‌شده؛ ارقام از همین خواندن دفتر محاسبه شده‌اند.</p>
            </div>
            <div className="v19-cogs-legend">
              <span className="is-known">
                ● {moneyText(money, knownRevenue.toString())} با بهای ثبت‌شده ({toPersianDigits(Math.round(knownRevenueShare))}٪)
              </span>
              <span className="is-unknown">
                ▤ {moneyText(money, uncostedRevenue.toString())} بهای نامشخص ({toPersianDigits(Math.round(uncostedRevenueShare))}٪)
              </span>
              <span>هزینهٔ ثبت‌شده: {moneyText(money, overview.expenses)}</span>
            </div>
            <div className="v19-cogs-track" aria-hidden="true">
              <span className="is-known" style={{ width: `${knownRevenueShare}%` }} />
              <span className="is-unknown" style={{ width: `${uncostedRevenueShare}%` }} />
            </div>
          </div>

          <div className="v19-command-actions" style={{ marginTop: 12 }}>
            <Link className="v18-btn is-sm" href={accountingSectionHref("financial-reports")}>
              گزارش‌های مالی
              <ArrowLeftIcon size={13} aria-hidden="true" />
            </Link>
            {costGap ? (
              <Link className="v18-btn is-sm" href="/accounting/products/prices">
                ثبت بهای خرید کالاها
              </Link>
            ) : null}
          </div>
        </section>

        {/* ---------------------------------------------------------- */}
        {/* Recent journal + quick actions                              */}
        {/* ---------------------------------------------------------- */}
        <div className="v19-entry-grid">
          <V18Panel
            title="اسناد اخیر"
            description="برای بررسی ردیف‌های بدهکار و بستانکار، روی هر سند کلیک کنید."
            actions={
              <Link className="v18-btn is-sm" href={accountingSectionHref("entries")}>
                دفتر روزنامه
                <ArrowLeftIcon size={13} aria-hidden="true" />
              </Link>
            }
          >
            <div className="v19-filter-row" role="group" aria-label="فیلتر منبع سند">
              {ENTRY_FILTERS.map((filter) => (
                <button
                  key={filter.key}
                  type="button"
                  className="v19-filter-chip"
                  aria-pressed={entryFilter === filter.key}
                  onClick={() => setEntryFilter(filter.key)}
                >
                  {filter.label}
                  {entryFilter === filter.key && entriesTotal !== null
                    ? ` (${toPersianDigits(entriesTotal)})`
                    : ""}
                </button>
              ))}
            </div>

            {entriesError ? (
              <div style={{ marginTop: 12 }}>
                <V18Alert tone="danger" title="دفتر روزنامه خوانده نشد" action={<V18Button size="sm" icon={RefreshCwIcon} onClick={() => void loadEntries(entryFilter)}>تلاش دوباره</V18Button>}>
                  {entriesError}
                </V18Alert>
              </div>
            ) : entriesLoading && entries.length === 0 ? (
              <div style={{ marginTop: 12, display: "grid", gap: 6 }} aria-label="در حال خواندن اسناد">
                {[0, 1, 2, 3].map((row) => (
                  <div key={row} className="v18-skeleton" style={{ height: 42 }} />
                ))}
              </div>
            ) : entries.length === 0 ? (
              <p className="v19-empty">برای این فیلتر سندی ثبت نشده است.</p>
            ) : (
              <div style={{ marginTop: 12 }}>
                <DataTable caption="آخرین اسناد دفتر" className="v19-table">
                  <DataTableHead>
                    <Th>تاریخ</Th>
                    <Th>شرح</Th>
                    <Th>منبع</Th>
                    <Th numeric>مبلغ</Th>
                  </DataTableHead>
                  <DataTableBody>
                    {entries.map((entry) => (
                      <DataTableRow key={entry.id} onClick={() => setEntryId(entry.id)}>
                        <Td nowrap>{dateLabel(entry.entryDate)}</Td>
                        <Td>{entry.memo?.trim() || "بدون شرح"}</Td>
                        <Td>
                          <CountPill>{ledgerSourceLabel(entry.sourceType)}</CountPill>
                        </Td>
                        <Td numeric nowrap>{moneyText(money, entry.totalDebit)}</Td>
                      </DataTableRow>
                    ))}
                  </DataTableBody>
                </DataTable>
              </div>
            )}
          </V18Panel>

          <V18Panel title="اقدام‌های سریع" description="هشت مقصد پرکاربرد، بدون گم شدن در منو.">
            <div className="v19-quick-grid">
              {[
                { label: "اشخاص", href: accountingSectionHref("directory"), icon: UsersIcon },
                { label: "حساب‌های دریافتنی", href: accountingSectionHref("receivables"), icon: WalletIcon },
                { label: "حساب‌های پرداختنی", href: accountingSectionHref("payables"), icon: ClipboardListIcon },
                { label: "ثبت سند دستی", href: accountingSectionHref("manual"), icon: PlusIcon },
                { label: "دفتر روزنامه", href: accountingSectionHref("entries"), icon: FileTextIcon },
                { label: "چک‌ها", href: accountingSectionHref("cheques"), icon: CalendarDaysIcon },
                { label: "تطبیق بانکی", href: accountingSectionHref("reconciliation"), icon: LandmarkIcon },
                { label: "گزارش‌های مالی", href: accountingSectionHref("financial-reports"), icon: ChartNoAxesCombinedIcon },
              ].map((action) => {
                const Icon = action.icon;
                return (
                  <Link key={action.href} className="v19-quick-link" href={action.href}>
                    <Icon size={16} aria-hidden="true" />
                    <span>{action.label}</span>
                  </Link>
                );
              })}
            </div>
          </V18Panel>
        </div>

        <footer className="v19-footer">
          <span>بیزامیز · نمای مالی حسابداری</span>
          <span>
            آخرین خواندن: {overview.scope.asOf ? formatJalali(overview.scope.asOf, { withTime: true }) : "—"}
          </span>
        </footer>
      </div>

      {/* ------------------------------------------------------------ */}
      {/* Fiscal-year drawer (the shared left-edge slide-over)          */}
      {/* ------------------------------------------------------------ */}
      <V18SlideOver
        open={fiscalOpen}
        onClose={() => { if (!fiscalBusy) setFiscalOpen(false); }}
        title="تعریف سال مالی"
        eyebrow="دورهٔ مالی"
        width="md"
        footer={
          <>
            <V18Button variant="primary" busy={fiscalBusy} busyLabel="در حال تعریف…" onClick={() => void createFiscalYear()}>
              تعریف سال مالی
            </V18Button>
            <V18Button variant="ghost" disabled={fiscalBusy} onClick={() => setFiscalOpen(false)}>
              انصراف
            </V18Button>
          </>
        }
      >
        <div style={{ display: "grid", gap: 16 }}>
          <p className="v18-muted" style={{ fontSize: 12, lineHeight: 1.9 }}>
            سال شمسی را انتخاب کنید. سرور دوازده دورهٔ ماهانه و بازهٔ رسمی سال را می‌سازد.
          </p>
          <V18Field
            label="تاریخ شروع سال مالی"
            htmlFor="v19-fiscal-start"
            hint="روز شروع را از تقویم شمسی انتخاب کنید؛ سال از همان تاریخ شناسایی می‌شود."
          >
            <JalaliDatePicker
              id="v19-fiscal-start"
              value={fiscalDate}
              onChange={setFiscalDate}
              ariaLabel="تاریخ شروع سال مالی"
              className="v19-date-trigger"
              popoverClass="v19-calendar"
              clearable={false}
            />
          </V18Field>

          {fiscalPreview ? (
            <div className="v19-info-body">
              سال مالی <b>{toPersianDigits(fiscalPreview.year)}</b> از{" "}
              <b>{formatJalali(fiscalPreview.start, { withMonthName: true })}</b> تا{" "}
              <b>{formatJalali(fiscalPreview.end, { withMonthName: true })}</b> تعریف می‌شود؛ دوازده دورهٔ ماهانه
              به‌صورت خودکار ساخته می‌شوند.
            </div>
          ) : null}

          {fiscalError ? <V18Alert tone="danger" title="تعریف سال مالی انجام نشد">{fiscalError}</V18Alert> : null}

          {!hasFiscalYear ? (
            <p className="v18-muted" style={{ fontSize: 11, lineHeight: 1.8 }}>
              تا زمانی که سال مالی تعریف نشود، ثبت سند جدید رد می‌شود؛ اسناد موجود دست‌نخورده می‌مانند.
            </p>
          ) : null}
        </div>
      </V18SlideOver>

      {/* ------------------------------------------------------------ */}
      {/* RTL slide-over entry inspector                                */}
      {/* ------------------------------------------------------------ */}
      <V18SlideOver
        open={Boolean(entryId)}
        onClose={() => setEntryId(null)}
        title={entryDetail?.memo?.trim() || "سند دفتر"}
        eyebrow="بازبین سند حسابداری"
        width="lg"
        footer={
          <>
            <V18Button variant="soft" icon={PrinterIcon} onClick={() => window.print()} disabled={!entryDetail}>
              چاپ سند
            </V18Button>
            {aiEnabled ? (
              <V18Button
                icon={SparklesIcon}
                disabled={!entryDetail}
                onClick={() => {
                  if (!entryDetail) return;
                  ask(
                    `سند «${entryDetail.memo || "بدون شرح"}» با تاریخ ${formatJalali(entryDetail.entryDate)} و جمع بدهکار ${moneyText(money, String(entryLinesTotal.debit))} را تحلیل کن: آیا متوازن است، چه حساب‌هایی را حرکت داده و چه ریسکی دارد؟`,
                  );
                  setEntryId(null);
                }}
              >
                پرسش از دستیار
              </V18Button>
            ) : null}
            <V18Button variant="ghost" onClick={() => setEntryId(null)}>
              بستن
            </V18Button>
          </>
        }
      >
        {entryDetailLoading ? (
          <div style={{ display: "grid", gap: 8 }} aria-label="در حال خواندن سند">
            {[0, 1, 2].map((row) => (
              <div key={row} className="v18-skeleton" style={{ height: 56 }} />
            ))}
          </div>
        ) : entryDetailError ? (
          <V18Alert tone="danger" title="سند خوانده نشد">{entryDetailError}</V18Alert>
        ) : entryDetail ? (
          <div>
            <div className="v19-entry-meta">
              <div>
                <small>تاریخ سند</small>
                <b>{dateLabel(entryDetail.entryDate)}</b>
              </div>
              <div>
                <small>منبع</small>
                <b>{ledgerSourceLabel(entryDetail.sourceType)}</b>
              </div>
              <div>
                <small>شعبه</small>
                <b>{entryDetail.locationName ?? "همهٔ شعبه‌ها"}</b>
              </div>
              <div>
                <small>ثبت‌کننده</small>
                <b>{entryDetail.createdByName ?? "سیستم"}</b>
              </div>
              <div>
                <small>وضعیت توازن</small>
                <b>
                  <V18Pill tone={entryLinesTotal.balanced ? "positive" : "danger"}>
                    {entryLinesTotal.balanced ? "متوازن" : "نامتوازن"}
                  </V18Pill>
                </b>
              </div>
              <div>
                <small>پوشش بهای تمام‌شدهٔ دوره</small>
                <b>
                  <V18Pill tone={costGap ? "warn" : "positive"}>
                    {costGap ? "ناقص (سود موقت)" : "کامل"}
                  </V18Pill>
                </b>
              </div>
            </div>

            <div className="v19-entry-table-wrap">
              <table className="v19-entry-lines">
                <caption className="sr-only">ردیف‌های بدهکار و بستانکار سند</caption>
                <thead>
                  <tr>
                    <th scope="col">کد حساب</th>
                    <th scope="col">نام حساب</th>
                    <th scope="col">تفصیلی</th>
                    <th scope="col" style={{ textAlign: "end" }}>بدهکار</th>
                    <th scope="col" style={{ textAlign: "end" }}>بستانکار</th>
                  </tr>
                </thead>
                <tbody>
                  {entryDetail.lines.map((line) => (
                    <tr key={line.id}>
                      <td>{toPersianDigits(line.accountCode)}</td>
                      <td>{line.accountName}</td>
                      <td>{line.financialAccount ? `${line.financialAccount.name}${line.financialAccount.bankName ? ` · ${line.financialAccount.bankName}` : ""}` : "—"}</td>
                      <td className="is-num">{line.debit ? moneyText(money, String(line.debit)) : "—"}</td>
                      <td className="is-num">{line.credit ? moneyText(money, String(line.credit)) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={3}>جمع</td>
                    <td className="is-num">{moneyText(money, entryLinesTotal.debit.toString())}</td>
                    <td className="is-num">{moneyText(money, entryLinesTotal.credit.toString())}</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {entryDetail.reversesEntryId ? (
              <p className="v18-muted" style={{ fontSize: 11, marginTop: 12 }}>
                این سند، برگشتِ سند دیگری است.
              </p>
            ) : null}
            {entryDetail.reversedAt ? (
              <p className="v18-muted" style={{ fontSize: 11, marginTop: 12 }}>
                این سند در {formatJalali(entryDetail.reversedAt, { withTime: true })} برگشت خورده است.
              </p>
            ) : null}
          </div>
        ) : null}
      </V18SlideOver>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Loading skeleton                                                    */
/* ------------------------------------------------------------------ */

function OverviewSkeleton() {
  return (
    <div className="v19-page" aria-busy="true" aria-label="در حال بارگذاری نمای حسابداری">
      <div className="v18-page-content">
        <div style={{ marginBottom: 20 }}>
          <div className="v18-skeleton" style={{ width: 140, height: 26, marginBottom: 8 }} />
          <div className="v18-skeleton" style={{ width: 280, maxWidth: "70vw", height: 12 }} />
        </div>
        <div className="v18-skeleton" style={{ width: "100%", height: 264, marginBottom: 20 }} />
        <div className="v19-triage">
          <div className="v18-skeleton" style={{ height: 150 }} />
          <div className="v18-skeleton" style={{ height: 150 }} />
        </div>
        <div className="v19-balance-grid">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((card) => (
            <div key={card} className="v18-skeleton" style={{ height: 132 }} />
          ))}
        </div>
      </div>
    </div>
  );
}
