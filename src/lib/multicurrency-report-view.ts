/**
 * Multicurrency reports — one pure view/format description shared by the
 * «ارز و تسعیر» screen and the platform report export route.
 *
 * Keeping the shape, headings, filters, units and cell formatting here is what
 * makes the exported file and the on-screen table the same report: the screen
 * renders these sections and the export route serialises these sections.
 *
 * Units:
 *  - `base` / `signedBase` cells are integer Rial strings (the business's base
 *    currency) and are displayed in the business's chosen unit (Toman/Rial).
 *  - `foreign` cells are integer minor units of the row's own `currencyCode`
 *    and are converted using that currency's precision — never through the
 *    base-currency money formatter.
 *  - `rate` cells are decimal rate text (Rial per foreign unit), not money.
 */
import { formatPersianNumericText, toPersianDigits } from "./digits";
import { formatJalali } from "./jalali";
import { journalMemoForDisplay } from "./journal-memo";
import { formatMoneyText, moneyToExportText, moneyUnitLabel, type MoneyUnit } from "./money";
import { isValidCurrencyPrecision, minorToMajorText } from "./multicurrency";
import { partyDirectoryHref } from "./party-directory";
import type { ReportTable } from "./report-export";

export const MULTICURRENCY_REPORT_KINDS = [
  "trial_balance",
  "statement",
  "party_balances",
  "gain_loss",
  "exposure",
  "foreign_banks",
] as const;

export type MulticurrencyReportKind = (typeof MULTICURRENCY_REPORT_KINDS)[number];

export type MulticurrencyReportDirection = "both" | "receivable" | "payable";

export interface MulticurrencyReportFilterSupport {
  dateRange: boolean;
  currency: boolean;
  direction: boolean;
  account: boolean;
}

export interface MulticurrencyReportMeta {
  key: MulticurrencyReportKind;
  title: string;
  definition: string;
  footnote: string;
  filters: MulticurrencyReportFilterSupport;
}

const NO_FILTERS: MulticurrencyReportFilterSupport = {
  dateRange: false,
  currency: false,
  direction: false,
  account: false,
};

export const MULTICURRENCY_REPORTS: readonly MulticurrencyReportMeta[] = [
  {
    key: "trial_balance",
    title: "تراز آزمایشی ارزی",
    definition: "گردش و ماندهٔ ارزی و معادل پایهٔ هر حساب، به تفکیک ارز.",
    footnote: "ارقام پایه بر پایهٔ نرخ ثبت‌شدهٔ همان سند است؛ نرخ روز در این گزارش اعمال نمی‌شود.",
    filters: { ...NO_FILTERS, dateRange: true },
  },
  {
    key: "statement",
    title: "صورت‌حساب حساب",
    definition: "گردش یک حساب به تفکیک ارز با نرخ ثبت‌شده و ماندهٔ تجمعی.",
    footnote: "ماندهٔ پایه از ابتدای بازه محاسبه می‌شود؛ نرخ روز در این گزارش اعمال نمی‌شود.",
    filters: { ...NO_FILTERS, dateRange: true, currency: true, account: true },
  },
  {
    key: "party_balances",
    title: "مانده اشخاص ارزی",
    definition: "ماندهٔ باز دریافتنی‌ها و پرداختنی‌های ارزی هر شخص، به تفکیک ارز.",
    footnote: "مانده به نرخ روز فقط برای نمایش است؛ ثبت نمی‌شود.",
    filters: { ...NO_FILTERS, currency: true, direction: true },
  },
  {
    key: "gain_loss",
    title: "سود و زیان تسعیر",
    definition: "سود و زیان تحقق‌یافتهٔ تسویه‌ها و تحقق‌نیافتهٔ تجدید ارزیابی‌ها.",
    footnote: "تحقق‌یافته از اسناد تسویه و تحقق‌نیافته از تجدید ارزیابی‌های پایان دوره می‌آید؛ ارقام پایه به ارز پایهٔ کسب‌وکار است.",
    filters: { ...NO_FILTERS, dateRange: true },
  },
  {
    key: "exposure",
    title: "مواجهه ارزی",
    definition: "موضع خالص ارزی هر ارز و ارزش آن به نرخ روز.",
    footnote: "ارزش به نرخ روز فقط برای نمایش است؛ ثبت نمی‌شود.",
    filters: { ...NO_FILTERS },
  },
  {
    key: "foreign_banks",
    title: "بانک‌های ارزی",
    definition: "ماندهٔ دفتری حساب‌های ارزی در برابر ارزش روز آن‌ها.",
    footnote: "ارزش روز فقط برای نمایش است؛ ثبت نمی‌شود.",
    filters: { ...NO_FILTERS },
  },
];

export function isMulticurrencyReportKind(value: unknown): value is MulticurrencyReportKind {
  return typeof value === "string" && (MULTICURRENCY_REPORT_KINDS as readonly string[]).includes(value);
}

export function multicurrencyReportMeta(kind: MulticurrencyReportKind): MulticurrencyReportMeta {
  const meta = MULTICURRENCY_REPORTS.find((candidate) => candidate.key === kind);
  if (!meta) throw new Error(`Unknown multicurrency report kind: ${kind}`);
  return meta;
}

export interface MulticurrencyReportFilters {
  dateFrom: string;
  dateTo: string;
  currency: string;
  direction: MulticurrencyReportDirection;
  accountId: string;
}

export const EMPTY_MULTICURRENCY_REPORT_FILTERS: MulticurrencyReportFilters = {
  dateFrom: "",
  dateTo: "",
  currency: "",
  direction: "both",
  accountId: "",
};

/** Keep only the filters the selected report actually accepts on the API. */
export function applyMulticurrencyFilterSupport(
  kind: MulticurrencyReportKind,
  filters: MulticurrencyReportFilters,
): MulticurrencyReportFilters {
  const support = multicurrencyReportMeta(kind).filters;
  return {
    dateFrom: support.dateRange ? filters.dateFrom : "",
    dateTo: support.dateRange ? filters.dateTo : "",
    currency: support.currency ? filters.currency : "",
    direction: support.direction ? filters.direction : "both",
    accountId: support.account ? filters.accountId : "",
  };
}

/** The API query string for one report kind — only API-backed parameters are sent. */
export function buildMulticurrencyReportParams(
  kind: MulticurrencyReportKind,
  filters: MulticurrencyReportFilters,
): URLSearchParams {
  const params = new URLSearchParams({ kind });
  const supported = applyMulticurrencyFilterSupport(kind, filters);
  if (supported.dateFrom) params.set("dateFrom", supported.dateFrom);
  if (supported.dateTo) params.set("dateTo", supported.dateTo);
  if (supported.currency) params.set("currency", supported.currency.toUpperCase());
  if (supported.direction !== "both") params.set("direction", supported.direction);
  if (supported.accountId) params.set("accountId", supported.accountId);
  return params;
}

export function directionLabel(direction: string): string {
  if (direction === "receivable") return "دریافتنی";
  if (direction === "payable") return "پرداختنی";
  if (direction === "both") return "دریافتنی و پرداختنی";
  return direction;
}

/** The active-filter summary shown above a report and in the PDF header. */
export function describeMulticurrencyReportFilters(
  kind: MulticurrencyReportKind,
  filters: MulticurrencyReportFilters,
  context: { accountLabel?: string | null } = {},
): string {
  const support = multicurrencyReportMeta(kind).filters;
  const parts: string[] = [];
  if (support.dateRange) {
    const from = filters.dateFrom ? formatJalali(filters.dateFrom) : "";
    const to = filters.dateTo ? formatJalali(filters.dateTo) : "";
    if (from && to) parts.push(`بازه: از ${from} تا ${to}`);
    else if (from) parts.push(`بازه: از ${from}`);
    else if (to) parts.push(`بازه: تا ${to}`);
    else parts.push("بازه: همهٔ دوره‌ها");
  }
  if (support.currency) {
    parts.push(`ارز: ${filters.currency ? filters.currency.toUpperCase() : "همه"}`);
  }
  if (support.direction) {
    parts.push(`جهت: ${directionLabel(filters.direction)}`);
  }
  if (support.account) {
    const label = context.accountLabel?.trim();
    parts.push(`حساب: ${label || (filters.accountId ? "انتخاب‌شده" : "انتخاب نشده")}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "بدون فیلتر";
}

// ---------------------------------------------------------------------------
// Drill-down links
// ---------------------------------------------------------------------------

export function multicurrencyEntryHref(entryId: string): string {
  return `/accounting/entries?entryId=${encodeURIComponent(entryId)}`;
}

export function multicurrencyAccountLedgerHref(accountId: string): string {
  return `/accounting/entries?account=${encodeURIComponent(accountId)}`;
}

export function multicurrencyPartyHref(direction: string, partyId: string): string {
  return partyDirectoryHref(direction === "payable" ? "suppliers" : "customers", { party: partyId });
}

// ---------------------------------------------------------------------------
// View model
// ---------------------------------------------------------------------------

export type MulticurrencyColumnKind =
  | "text"
  | "date"
  | "foreign"
  | "base"
  | "signedBase"
  | "rate"
  | "direction";

export interface MulticurrencyReportColumn {
  key: string;
  label: string;
  kind: MulticurrencyColumnKind;
}

export interface MulticurrencyReportSection {
  key: string;
  title: string | null;
  columns: MulticurrencyReportColumn[];
  rows: Record<string, unknown>[];
  totalsColumns: MulticurrencyReportColumn[];
  totals: Record<string, unknown>[];
  emptyText: string;
}

export interface MulticurrencyReportView {
  kind: MulticurrencyReportKind;
  meta: MulticurrencyReportMeta;
  sections: MulticurrencyReportSection[];
}

function column(key: string, label: string, kind: MulticurrencyColumnKind = "text"): MulticurrencyReportColumn {
  return { key, label, kind };
}

function stringsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null) : [];
}

function integerText(value: unknown): string | null {
  return typeof value === "string" && /^-?\d+$/.test(value) ? value : null;
}

/** Sum base-currency integer texts; null when no row carried a value. */
function sumBase(rows: Record<string, unknown>[], keys: string[]): Record<string, string | null> {
  const sums = new Map<string, string | null>();
  for (const key of keys) {
    let total: bigint | null = null;
    for (const row of rows) {
      const value = integerText(row[key]);
      if (value === null) continue;
      total = (total ?? 0n) + BigInt(value);
    }
    sums.set(key, total === null ? null : total.toString());
  }
  return Object.fromEntries(sums);
}

function shapeTrialBalance(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const rows = stringsOf(payload.rows).map((row) => ({
    ...row,
    __accountHref: typeof row.accountId === "string" && row.accountId
      ? multicurrencyAccountLedgerHref(row.accountId)
      : undefined,
  }));
  const apiTotals = stringsOf(payload.totals);
  const baseTotals = (typeof payload.baseTotals === "object" && payload.baseTotals !== null
    ? payload.baseTotals
    : null) as { baseDebit?: unknown; baseCredit?: unknown } | null;
  const columns = [
    column("code", "کد"),
    column("name", "حساب"),
    column("currencyCode", "ارز"),
    column("foreignDebit", "بدهکار ارزی", "foreign"),
    column("foreignCredit", "بستانکار ارزی", "foreign"),
    column("foreignBalance", "مانده ارزی", "foreign"),
    column("baseDebit", "بدهکار پایه", "base"),
    column("baseCredit", "بستانکار پایه", "base"),
    column("baseBalance", "مانده پایه", "signedBase"),
  ];
  const totals: Record<string, unknown>[] = rows.length === 0 ? [] : [
    ...apiTotals.map((total) => ({
      code: "",
      name: "جمع",
      currencyCode: total.currencyCode,
      foreignDebit: total.foreignDebit,
      foreignCredit: total.foreignCredit,
      baseDebit: total.baseDebit,
      baseCredit: total.baseCredit,
    })),
    ...(baseTotals && (baseTotals.baseDebit !== undefined || baseTotals.baseCredit !== undefined)
      ? [{
          code: "",
          name: "جمع پایه (همهٔ ارزها)",
          currencyCode: "",
          baseDebit: baseTotals.baseDebit ?? "",
          baseCredit: baseTotals.baseCredit ?? "",
        }]
      : []),
  ];
  return [{
    key: "trial_balance",
    title: null,
    columns,
    rows,
    totalsColumns: columns,
    totals,
    emptyText: "در این بازه سند ارزی ثبت نشده است.",
  }];
}

function shapeStatement(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const rows = stringsOf(payload.lines).map((line) => ({
    ...line,
    memo: journalMemoForDisplay(
      typeof line.memo === "string" ? line.memo : null,
      typeof line.sourceType === "string" ? line.sourceType : null,
    ) ?? "",
    __entryHref: typeof line.entryId === "string" && line.entryId ? multicurrencyEntryHref(line.entryId) : undefined,
  }));
  const totals = (typeof payload.totals === "object" && payload.totals !== null
    ? payload.totals
    : {}) as { baseDebit?: unknown; baseCredit?: unknown; baseClosing?: unknown };
  const columns = [
    column("entryDate", "تاریخ", "date"),
    column("memo", "شرح"),
    column("currencyCode", "ارز"),
    column("foreignAmount", "گردش ارزی", "foreign"),
    column("exchangeRate", "نرخ (ریال)", "rate"),
    column("baseAmount", "گردش پایه", "signedBase"),
    column("foreignRunning", "مانده ارزی", "foreign"),
    column("baseRunning", "مانده پایه", "signedBase"),
  ];
  const totalsRows: Record<string, unknown>[] = rows.length === 0 ? [] : [
    { entryDate: "", memo: "جمع بدهکار دوره", currencyCode: "", baseAmount: totals.baseDebit },
    { entryDate: "", memo: "جمع بستانکار دوره", currencyCode: "", baseAmount: totals.baseCredit },
    { entryDate: "", memo: "مانده پایانی", currencyCode: "", baseRunning: totals.baseClosing },
  ];
  return [{
    key: "statement",
    title: null,
    columns,
    rows,
    totalsColumns: columns,
    totals: totalsRows,
    emptyText: "برای این حساب در این بازه گردشی ثبت نشده است.",
  }];
}

function shapePartyBalances(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const rows = stringsOf(payload.balances).map((balance) => ({
    ...balance,
    __partyHref: typeof balance.partyId === "string" && balance.partyId
      ? multicurrencyPartyHref(typeof balance.direction === "string" ? balance.direction : "", balance.partyId)
      : undefined,
  }));
  const columns = [
    column("partyName", "طرف حساب"),
    column("direction", "نوع", "direction"),
    column("currencyCode", "ارز"),
    column("foreignOpen", "مانده ارزی", "foreign"),
    column("baseBooked", "مانده دفتری", "base"),
    column("currentRate", "نرخ روز (ریال)", "rate"),
    column("baseRestated", "مانده به نرخ روز", "base"),
    column("unrealizedDifference", "سود/زیان تحقق‌نیافته", "signedBase"),
  ];
  const totals: Record<string, unknown>[] = rows.length === 0
    ? []
    : stringsOf(payload.totals).map((total) => ({
        partyName: "جمع",
        currencyCode: total.currencyCode,
        foreignOpen: total.foreignOpen,
        baseBooked: total.baseBooked,
      }));
  return [{
    key: "party_balances",
    title: null,
    columns,
    rows,
    totalsColumns: columns,
    totals,
    emptyText: "ماندهٔ باز ارزی برای اشخاص وجود ندارد.",
  }];
}

function shapeGainLoss(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const realizedRows = stringsOf(payload.realized).map((row) => ({
    ...row,
    __entryHref: typeof row.settlementEntryId === "string" && row.settlementEntryId
      ? multicurrencyEntryHref(row.settlementEntryId)
      : undefined,
    __partyHref: typeof row.partyId === "string" && row.partyId
      ? multicurrencyPartyHref(typeof row.direction === "string" ? row.direction : "", row.partyId)
      : undefined,
  }));
  const realizedColumns = [
    column("entryDate", "تاریخ", "date"),
    column("direction", "نوع", "direction"),
    column("currencyCode", "ارز"),
    column("partyName", "طرف حساب"),
    column("foreignApplied", "ارز تسویه‌شده", "foreign"),
    column("baseAtBooking", "به نرخ ثبت", "base"),
    column("settlementRate", "نرخ تسویه (ریال)", "rate"),
    column("baseAtSettlement", "به نرخ تسویه", "base"),
    column("difference", "سود / (زیان)", "signedBase"),
  ];
  const realizedTotalsColumns = [
    column("currencyCode", "ارز"),
    column("realizedGain", "جمع سود", "base"),
    column("realizedLoss", "جمع زیان", "base"),
    column("realizedNet", "خالص", "signedBase"),
  ];
  const realizedTotals: Record<string, unknown>[] = realizedRows.length === 0
    ? []
    : stringsOf(payload.realizedTotals).map((total) => ({
        currencyCode: total.currencyCode,
        realizedGain: total.gain,
        realizedLoss: total.loss,
        realizedNet: total.net,
      }));

  const revaluationRows = stringsOf(payload.revaluations).map((row) => ({
    ...row,
    __entryHref: typeof row.entryId === "string" && row.entryId
      ? multicurrencyEntryHref(row.entryId)
      : undefined,
  }));
  const revaluationColumns = [
    column("entryDate", "تاریخ", "date"),
    column("currencyCode", "ارز"),
    column("rate", "نرخ (ریال)", "rate"),
    column("totalGain", "سود تحقق‌نیافته", "base"),
    column("totalLoss", "زیان تحقق‌نیافته", "base"),
  ];
  const revaluationTotalsColumns = [
    column("currencyCode", "ارز"),
    column("unrealizedGain", "جمع سود تحقق‌نیافته", "base"),
    column("unrealizedLoss", "جمع زیان تحقق‌نیافته", "base"),
  ];
  const revaluationTotals: Record<string, unknown>[] = revaluationRows.length === 0
    ? []
    : stringsOf(payload.revaluationTotals).map((total) => ({
        currencyCode: total.currencyCode,
        unrealizedGain: total.gain,
        unrealizedLoss: total.loss,
      }));

  return [
    {
      key: "realized",
      title: "سود و زیان تحقق‌یافته (تسویه‌ها)",
      columns: realizedColumns,
      rows: realizedRows,
      totalsColumns: realizedTotalsColumns,
      totals: realizedTotals,
      emptyText: "در این بازه تسویهٔ ارزی ثبت نشده است.",
    },
    {
      key: "revaluations",
      title: "سود و زیان تحقق‌نیافته (تجدید ارزیابی‌ها)",
      columns: revaluationColumns,
      rows: revaluationRows,
      totalsColumns: revaluationTotalsColumns,
      totals: revaluationTotals,
      emptyText: "در این بازه تجدید ارزیابی ثبت نشده است.",
    },
  ];
}

function shapeExposure(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const rows = stringsOf(payload.currencies);
  const columns = [
    column("currencyCode", "ارز"),
    column("currentRate", "نرخ روز (ریال)", "rate"),
    column("netForeign", "موضع خالص ارزی", "foreign"),
    column("baseRestated", "ارزش به نرخ روز", "base"),
    column("unrealizedDifference", "سود/زیان تحقق‌نیافته", "signedBase"),
  ];
  const sums = sumBase(rows, ["baseRestated", "unrealizedDifference"]);
  const totals: Record<string, unknown>[] = rows.length === 0
    ? []
    : [{
        currencyCode: "جمع ارقام پایه",
        baseRestated: sums.baseRestated ?? "",
        unrealizedDifference: sums.unrealizedDifference ?? "",
      }];
  return [{
    key: "exposure",
    title: null,
    columns,
    rows,
    totalsColumns: columns,
    totals,
    emptyText: "موضع ارزی بازی وجود ندارد.",
  }];
}

function shapeForeignBanks(payload: Record<string, unknown>): MulticurrencyReportSection[] {
  const rows = stringsOf(payload.accounts).map((account) => ({
    ...account,
    __accountHref: typeof account.accountId === "string" && account.accountId
      ? multicurrencyAccountLedgerHref(account.accountId)
      : undefined,
  }));
  const columns = [
    column("code", "کد"),
    column("name", "حساب"),
    column("currencyCode", "ارز"),
    column("foreignBalance", "مانده ارزی", "foreign"),
    column("bookBase", "ارزش دفتری", "base"),
    column("restatedBase", "ارزش به نرخ روز", "base"),
    column("unrealizedDifference", "سود/زیان تحقق‌نیافته", "signedBase"),
  ];
  const sums = sumBase(rows, ["bookBase", "restatedBase", "unrealizedDifference"]);
  const totals: Record<string, unknown>[] = rows.length === 0
    ? []
    : [{
        code: "",
        name: "جمع ارقام پایه",
        bookBase: sums.bookBase ?? "",
        restatedBase: sums.restatedBase ?? "",
        unrealizedDifference: sums.unrealizedDifference ?? "",
      }];
  return [{
    key: "foreign_banks",
    title: null,
    columns,
    rows,
    totalsColumns: columns,
    totals,
    emptyText: "حساب ارزی تعریف نشده است.",
  }];
}

/** Turn one report API payload into the sections the screen and export both read. */
export function shapeMulticurrencyReport(
  kind: MulticurrencyReportKind,
  payload: Record<string, unknown>,
): MulticurrencyReportView {
  const meta = multicurrencyReportMeta(kind);
  let sections: MulticurrencyReportSection[];
  switch (kind) {
    case "trial_balance":
      sections = shapeTrialBalance(payload);
      break;
    case "statement":
      sections = shapeStatement(payload);
      break;
    case "party_balances":
      sections = shapePartyBalances(payload);
      break;
    case "gain_loss":
      sections = shapeGainLoss(payload);
      break;
    case "exposure":
      sections = shapeExposure(payload);
      break;
    case "foreign_banks":
      sections = shapeForeignBanks(payload);
      break;
  }
  return { kind, meta, sections };
}

// ---------------------------------------------------------------------------
// Screen formatting
// ---------------------------------------------------------------------------

export { moneyUnitLabel };

export function reportColumnLabel(
  column: MulticurrencyReportColumn,
  unitLabel: string,
  mode: "screen" | "export" = "screen",
): string {
  if (column.kind === "base" || column.kind === "signedBase") return `${column.label} (${unitLabel})`;
  if (mode === "export" && column.kind === "foreign") return `${column.label} (واحد ارز هر ردیف)`;
  return column.label;
}

function safePrecision(precisionFor: (currencyCode: string) => number, currencyCode: string): number {
  const precision = precisionFor(currencyCode);
  return isValidCurrencyPrecision(precision) ? precision : 2;
}

/** How many rows/totals a view will show — used to disable an empty export. */
export function multicurrencyReportRowCount(view: MulticurrencyReportView | null): number {
  if (!view) return 0;
  return view.sections.reduce((count, section) => count + section.rows.length + section.totals.length, 0);
}

export interface ScreenMoneyFormatter {
  formatText: (rialText: string, options?: { withUnit?: boolean }) => string;
}

/** One cell on the screen, in the business's display unit with Persian digits. */
export function formatMulticurrencyCellForScreen(
  column: MulticurrencyReportColumn,
  row: Record<string, unknown>,
  money: ScreenMoneyFormatter,
  precisionFor: (currencyCode: string) => number,
): string {
  const raw = row[column.key];
  if (raw === null || raw === undefined || raw === "") return "—";
  switch (column.kind) {
    case "date": {
      const text = String(raw);
      return /^\d{4}-\d{2}-\d{2}/.test(text) ? formatJalali(text.slice(0, 10)) : text;
    }
    case "foreign": {
      const text = String(raw);
      const currency = typeof row.currencyCode === "string" ? row.currencyCode : "";
      const suffix = currency ? ` ${currency}` : "";
      if (/^-?\d+$/.test(text)) {
        const precision = safePrecision(precisionFor, currency);
        return `${formatPersianNumericText(minorToMajorText(BigInt(text), precision))}${suffix}`;
      }
      return `${text}${suffix}`;
    }
    case "base": {
      const text = String(raw);
      return /^-?\d+$/.test(text) ? money.formatText(text, { withUnit: false }) : text;
    }
    case "signedBase": {
      const text = String(raw);
      if (!/^-?\d+$/.test(text)) return text;
      return text.startsWith("-")
        ? `(${money.formatText(text.slice(1), { withUnit: false })})`
        : money.formatText(text, { withUnit: false });
    }
    case "rate": {
      const text = String(raw);
      return typeof raw === "number" ? toPersianDigits(text) : formatPersianNumericText(text);
    }
    case "direction":
      return directionLabel(String(raw));
    case "text":
    default:
      return typeof raw === "number" ? toPersianDigits(String(raw)) : String(raw);
  }
}

// ---------------------------------------------------------------------------
// Export table
// ---------------------------------------------------------------------------

export interface MulticurrencyExportOptions {
  unit: MoneyUnit;
  format: "csv" | "excel" | "pdf";
  precisionFor: (currencyCode: string) => number;
}

function formatExportCell(
  column: MulticurrencyReportColumn,
  row: Record<string, unknown>,
  options: MulticurrencyExportOptions,
): string {
  const raw = row[column.key];
  if (raw === null || raw === undefined || raw === "") return "";
  switch (column.kind) {
    case "date": {
      const text = String(raw);
      return /^\d{4}-\d{2}-\d{2}/.test(text)
        ? toPersianDigits(formatJalali(text.slice(0, 10)))
        : text;
    }
    case "foreign": {
      const text = String(raw);
      const currency = typeof row.currencyCode === "string" ? row.currencyCode : "";
      const suffix = currency ? ` ${currency}` : "";
      if (/^-?\d+$/.test(text)) {
        const precision = safePrecision(options.precisionFor, currency);
        return `${minorToMajorText(BigInt(text), precision)}${suffix}`;
      }
      return `${text}${suffix}`;
    }
    case "base": {
      const text = String(raw);
      if (!/^-?\d+$/.test(text)) return text;
      return options.format === "pdf"
        ? formatMoneyText(text, options.unit)
        : moneyToExportText(text, options.unit);
    }
    case "signedBase": {
      const text = String(raw);
      if (!/^-?\d+$/.test(text)) return text;
      if (options.format === "pdf") {
        return text.startsWith("-")
          ? `(${formatMoneyText(text.slice(1), options.unit)})`
          : formatMoneyText(text, options.unit);
      }
      return moneyToExportText(text, options.unit);
    }
    case "rate": {
      const text = String(raw);
      return options.format === "pdf" ? formatPersianNumericText(text) : text;
    }
    case "direction":
      return directionLabel(String(raw));
    case "text":
    default:
      return String(raw);
  }
}

function sameColumns(a: MulticurrencyReportColumn[], b: MulticurrencyReportColumn[]): boolean {
  return a.length === b.length && a.every((columnDescriptor, index) => columnDescriptor.key === b[index].key);
}

/** Whether a section's totals rows carry the same columns as its data rows. */
export function sectionTotalsMatchColumns(section: MulticurrencyReportSection): boolean {
  return sameColumns(section.columns, section.totalsColumns);
}

/**
 * One flat `ReportTable` for `/api/reports/export`.
 *
 * Single-section reports export the same columns as the screen table (with the
 * base unit appended to money headers) and include the totals rows at the end.
 * `gain_loss` has two sections plus separate per-currency totals columns; the
 * export carries a «بخش» column so no realized or unrealized row/total is lost.
 */
export function multicurrencyExportTable(
  view: MulticurrencyReportView,
  options: MulticurrencyExportOptions,
): ReportTable {
  const unitLabel = moneyUnitLabel(options.unit);
  const needsSectionColumn =
    view.sections.length > 1 ||
    view.sections.some((section) => section.totals.length > 0 && !sameColumns(section.columns, section.totalsColumns));

  const orderedColumns: MulticurrencyReportColumn[] = [];
  const seen = new Set<string>();
  for (const section of view.sections) {
    for (const columnDescriptor of [...section.columns, ...section.totalsColumns]) {
      if (seen.has(columnDescriptor.key)) continue;
      seen.add(columnDescriptor.key);
      orderedColumns.push(columnDescriptor);
    }
  }

  const columns = [
    ...(needsSectionColumn ? [{ key: "__section", label: "بخش" }] : []),
    ...orderedColumns.map((columnDescriptor) => ({
      key: columnDescriptor.key,
      label: reportColumnLabel(columnDescriptor, unitLabel, "export"),
    })),
  ];

  const rows: Record<string, unknown>[] = [];
  const append = (section: MulticurrencyReportSection, source: Record<string, unknown>[], isTotals: boolean) => {
    for (const row of source) {
      const out: Record<string, unknown> = {};
      if (needsSectionColumn) {
        out.__section = [section.title ?? view.meta.title, isTotals ? "جمع" : ""].filter(Boolean).join(" — ");
      }
      for (const columnDescriptor of orderedColumns) {
        out[columnDescriptor.key] = formatExportCell(columnDescriptor, row, options);
      }
      rows.push(out);
    }
  };
  for (const section of view.sections) {
    append(section, section.rows, false);
    append(section, section.totals, true);
  }

  return { columns, rows };
}
