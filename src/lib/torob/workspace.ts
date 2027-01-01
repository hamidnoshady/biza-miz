/**
 * Issue #1755 — pure, client-safe shaping for the Torob merchant workspace.
 *
 * The workspace reads only the verified #1754/#1756 APIs: click analytics,
 * price reports, the shop's publication list and Torob's own observation. Those
 * endpoints answer in page-shaped provider records with explicit delays and
 * unknowns. This file turns them into the states the screen is allowed to show
 * without ever turning an unavailable source into a zero.
 *
 * No database, no fetch, no React: every branch here is unit-tested, and the
 * screenshot/browser checks exercise the same sentences the user sees.
 */

import { formatJalali, isoDateInTimeZone } from "../jalali";
import { toPersianDigits } from "../digits";
import type { ShopProductRow } from "./publication";
import type { TorobObservationError } from "./observed-state";

export type TorobClickPeriod = 7 | 30;
export type TorobAnalyticsState = "available" | "stale" | "unknown" | "unavailable";

export type TorobClickType = "normal" | "adv_click_bid" | "torobpay";
export type TorobPriceReportStatus =
  | "received"
  | "claimed_to_be_corrected"
  | "claimed_to_be_invalid"
  | "invalidated_by_torob";

export interface TorobClickRow {
  productId: string;
  clickedAt: string;
  newSession: boolean;
  clickType: TorobClickType;
  clickPriceRial: number;
  productPriceRial: number;
  buyboxClickPriceRial: number;
}

export interface TorobClickPageData {
  kind: "clicks";
  page: number;
  pageSize: number;
  count: number;
  hasNext: boolean;
  results: TorobClickRow[];
  pageTotals: {
    clicks: number;
    newSessions: number;
    clickCostRial: number;
    buyboxCostRial: number;
    topProducts: { productId: string; clicks: number }[];
  };
}

export interface TorobPriceReportRow {
  reportId: number;
  productId: string;
  productName: string;
  reportType: string;
  status: TorobPriceReportStatus;
  isOpen: boolean;
  reportCount: number;
  firstReportedAt: string;
  reportedAt: string;
  priceAtReportTimeRial: number;
  currentPriceRial: number;
}

export interface TorobPriceReportPageData {
  kind: "price-reports";
  page: number;
  pageSize: number;
  count: number;
  hasNext: boolean;
  unansweredCount: number;
  results: TorobPriceReportRow[];
}

export interface TorobAnalyticsResponse<T> {
  state: TorobAnalyticsState;
  checkedAt: string;
  date?: string;
  delayHours?: number;
  excludedSince?: string;
  error?: string;
  data: T | null;
}

export type TorobClickResponse = TorobAnalyticsResponse<TorobClickPageData>;
export type TorobPriceReportResponse = TorobAnalyticsResponse<TorobPriceReportPageData>;

/** Provider/auth reasons an analytics call can report, in the merchant's words. */
export const TOROB_ANALYTICS_ERROR_COPY: Readonly<Record<string, string>> = {
  not_authorized: "این فروشگاه در ترب تأیید نشده است؛ ابتدا اتصال آن را کامل کنید.",
  channel_disabled: "کانال ترب این فروشگاه خاموش است؛ برای خواندن آمار آن را روشن کنید.",
  not_configured: "برای خواندن آمار از ترب، دسترسی این نصب یا توکن فروشگاه لازم است.",
  unauthorized: "ترب درخواست را نپذیرفت؛ توکن یا نشانی این سرور در ترب ثبت نشده است.",
  forbidden: "ترب اجازهٔ خواندن این گزارش را نداد.",
  not_found: "این فروشگاه در ترب پیدا نشد.",
  rate_limited: "ترب شمار درخواست‌ها را محدود کرد؛ کمی بعد دوباره تلاش کنید.",
  invalid_request: "درخواست ما برای ترب معتبر نبود؛ این اشکال از سمت بیزامیز است.",
  invalid_response: "پاسخ ترب با مستندات آن خوانده نشد.",
  timeout: "پاسخ ترب در زمان مجاز نرسید.",
  provider_error: "پاسخ ترب خوانده نشد؛ کمی بعد دوباره تلاش کنید.",
  unavailable: "این گزارش از ترب در دسترس نیست.",
  shop_not_found: "این فروشگاه برای این کسب‌وکار پیدا نشد.",
};

export function torobAnalyticsErrorCopy(code: string | undefined | null): string {
  if (!code) return "این گزارش از ترب در دسترس نیست.";
  return TOROB_ANALYTICS_ERROR_COPY[code] ?? "این گزارش از ترب در دسترس نیست.";
}

export const TOROB_CLICK_TYPE_COPY: Readonly<Record<TorobClickType, string>> = {
  normal: "کلیک عادی",
  adv_click_bid: "کلیک آگهی (پیشنهاد قیمت)",
  torobpay: "کلیک ترب‌پی",
};

export const TOROB_PRICE_REPORT_STATUS_COPY: Readonly<Record<TorobPriceReportStatus, string>> = {
  received: "دریافت‌شده",
  claimed_to_be_corrected: "اعلام اصلاح توسط فروشگاه",
  claimed_to_be_invalid: "اعلام نامعتبر توسط فروشگاه",
  invalidated_by_torob: "باطل‌شده توسط ترب",
};

export const TOROB_CLICK_DELAY_HOURS = 6;

/** The last Tehran calendar day the click endpoint may answer for (stale/available). */
export function latestTorobClickDate(now = new Date()): string {
  const cutoff = new Date(now.getTime() - TOROB_CLICK_DELAY_HOURS * 3_600_000);
  return isoDateInTimeZone(cutoff) ?? now.toISOString().slice(0, 10);
}

export function addIsoDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Newest first, matching the table's reading order; the period ends at `endDate`. */
export function torobPeriodDates(period: TorobClickPeriod, endDate: string): string[] {
  return Array.from({ length: period }, (_, index) => addIsoDays(endDate, -index));
}

export function isTorobClickPeriod(value: unknown): value is TorobClickPeriod {
  return value === 7 || value === 30;
}

/** Tehran wall-clock display of a raw ISO timestamp, always in Persian digits. */
export function formatTehranDateTime(iso: string): string {
  return formatJalali(iso, { withTime: true, timeZone: "Asia/Tehran" });
}

export function formatPersianNumber(value: number): string {
  return toPersianDigits(value.toLocaleString("en-US"));
}

export function formatRial(rial: number): string {
  return `${formatPersianNumber(rial)} ریال`;
}

export type TorobPeriodDayState = TorobAnalyticsState | "error";

export interface TorobPeriodDay {
  date: string;
  state: TorobPeriodDayState;
  response: TorobClickResponse | null;
  /** Only set when the request itself failed before a provider response arrived. */
  errorCode?: string;
}

export type TorobPeriodState =
  | "loading"
  | "available"
  | "stale"
  | "partial"
  | "unknown"
  | "unavailable"
  | "error"
  | "denied";

export interface TorobPeriodSummary {
  period: TorobClickPeriod;
  endDate: string;
  startDate: string;
  state: TorobPeriodState;
  days: TorobPeriodDay[];
  availableDays: number;
  staleDays: number;
  unknownDays: number;
  unavailableDays: number;
  errorDays: number;
  /** True only when every requested day answered with usable data. */
  complete: boolean;
  truncatedDays: number;
  totals: {
    clicks: number;
    newSessions: number;
    clickCostRial: number;
    buyboxCostRial: number;
  } | null;
  topProducts: { productId: string; clicks: number }[];
  rows: TorobClickRow[];
  checkedAt: string | null;
  errorCode?: string;
}

function usable(day: TorobPeriodDay): day is TorobPeriodDay & { response: TorobClickResponse & { data: TorobClickPageData } } {
  return day.response !== null && day.response.data !== null &&
    (day.state === "available" || day.state === "stale");
}

/**
 * Fold per-day click pages into one period.
 *
 * The API answers one Tehran date at a time. A period is therefore a sequence
 * of explicit single-day reads, and every day keeps its own state: a zero on a
 * successful day is a loaded zero, while a failed or delayed day never
 * contributes one. Partial coverage is said out loud instead of rounded away.
 */
export function summarizeTorobPeriod(input: {
  period: TorobClickPeriod;
  endDate: string;
  days: TorobPeriodDay[];
}): TorobPeriodSummary {
  const { period, endDate, days } = input;
  const startDate = addIsoDays(endDate, -(period - 1));
  let availableDays = 0;
  let staleDays = 0;
  let unknownDays = 0;
  let unavailableDays = 0;
  let errorDays = 0;
  let truncatedDays = 0;
  let clicks = 0;
  let newSessions = 0;
  let clickCostRial = 0;
  let buyboxCostRial = 0;
  let anyUsable = false;
  let checkedAt: string | null = null;
  let errorCode: string | undefined;
  const productCounts = new Map<string, number>();
  const rows: TorobClickRow[] = [];

  for (const day of days) {
    if (day.state === "available") availableDays += 1;
    else if (day.state === "stale") staleDays += 1;
    else if (day.state === "unknown") unknownDays += 1;
    else if (day.state === "unavailable") unavailableDays += 1;
    else if (day.state === "error") errorDays += 1;

    if (!usable(day)) {
      if (day.errorCode && !errorCode) errorCode = day.errorCode;
      continue;
    }
    anyUsable = true;
    const data = day.response.data;
    if (data.hasNext) truncatedDays += 1;
    clicks += data.pageTotals.clicks;
    newSessions += data.pageTotals.newSessions;
    clickCostRial += data.pageTotals.clickCostRial;
    buyboxCostRial += data.pageTotals.buyboxCostRial;
    if (!checkedAt) checkedAt = day.response.checkedAt;
    for (const row of data.results) {
      rows.push(row);
      productCounts.set(row.productId, (productCounts.get(row.productId) ?? 0) + 1);
    }
  }

  rows.sort((a, b) => (a.clickedAt < b.clickedAt ? 1 : a.clickedAt > b.clickedAt ? -1 : 0));
  const topProducts = Array.from(productCounts, ([productId, count]) => ({ productId, clicks: count }))
    .sort((a, b) => b.clicks - a.clicks || a.productId.localeCompare(b.productId))
    .slice(0, 10);

  const complete = days.length === period && days.every((day) => day.state === "available");
  let state: TorobPeriodState;
  if (!anyUsable) {
    if (errorDays > 0 && availableDays + staleDays + unknownDays + unavailableDays === 0) state = "error";
    else if (unknownDays === days.length && days.length > 0) state = "unknown";
    else if (unavailableDays > 0) state = "unavailable";
    else if (unknownDays > 0) state = "unknown";
    else state = "error";
  } else if (complete) {
    state = "available";
  } else if (staleDays > 0 && staleDays + availableDays === days.length) {
    state = "stale";
  } else {
    state = "partial";
  }

  return {
    period,
    endDate,
    startDate,
    state,
    days,
    availableDays,
    staleDays,
    unknownDays,
    unavailableDays,
    errorDays,
    complete,
    truncatedDays,
    totals: anyUsable ? { clicks, newSessions, clickCostRial, buyboxCostRial } : null,
    topProducts,
    rows,
    checkedAt,
    ...(errorCode ? { errorCode } : {}),
  };
}

/** A single day's state in the period table. */
export function torobPeriodDayCopy(day: TorobPeriodDay): { label: string; tone: "positive" | "warn" | "neutral" | "danger" } {
  if (day.state === "available") return { label: "دریافت شد", tone: "positive" };
  if (day.state === "stale") return { label: "ناقص / قدیمی", tone: "warn" };
  if (day.state === "unknown") return { label: "هنوز معلوم نیست", tone: "neutral" };
  if (day.state === "unavailable") return { label: "در دسترس نیست", tone: "danger" };
  return { label: "خطای دریافت", tone: "danger" };
}

export function torobPeriodStateCopy(summary: TorobPeriodSummary): { label: string; tone: "positive" | "warn" | "neutral" | "danger" } {
  switch (summary.state) {
    case "available":
      return { label: "پوشش کامل بازه", tone: "positive" };
    case "stale":
      return { label: "شامل دادهٔ ناقص امروز", tone: "warn" };
    case "partial":
      return { label: "پوشش ناقص بازه", tone: "warn" };
    case "unknown":
      return { label: "هنوز معلوم نیست", tone: "neutral" };
    case "unavailable":
      return { label: "در دسترس نیست", tone: "danger" };
    case "denied":
      return { label: "بدون دسترسی", tone: "danger" };
    case "error":
      return { label: "خطای دریافت", tone: "danger" };
    default:
      return { label: "در حال دریافت", tone: "neutral" };
  }
}

export type TorobProductEvidenceKey = "all" | "reported" | "price_report" | "no_evidence";

export const TOROB_PRODUCT_EVIDENCE_FILTERS: readonly { key: TorobProductEvidenceKey; label: string }[] = [
  { key: "all", label: "همهٔ محصولات" },
  { key: "reported", label: "دارای گزارش ترب" },
  { key: "price_report", label: "دارای گزارش قیمت" },
  { key: "no_evidence", label: "بدون شاهد قابل مقایسه" },
];

export interface TorobProductEvidence {
  productId: string;
  clickCount: number;
  newSessionClicks: number;
  priceReports: TorobPriceReportRow[];
  torobStatusLabel: string | null;
  state: "torob_status" | "price_report" | "click_only" | "none";
  label: string;
  tone: "positive" | "warn" | "neutral";
  /** Offer position and competing offers have no verified capture source. */
  offerPosition: "unavailable";
  offerPositionReason: string;
}

export function productEvidenceFor(
  product: Pick<ShopProductRow, "id" | "torobStatus">,
  input: {
    clicksByProduct: ReadonlyMap<string, { clicks: number; newSessionClicks: number }>;
    reportsByProduct: ReadonlyMap<string, TorobPriceReportRow[]>;
    torobStatusLabel?: (status: NonNullable<ShopProductRow["torobStatus"]>) => string;
  },
): TorobProductEvidence {
  const clicks = input.clicksByProduct.get(product.id);
  const reports = input.reportsByProduct.get(product.id) ?? [];
  const clickCount = clicks?.clicks ?? 0;
  const newSessionClicks = clicks?.newSessionClicks ?? 0;
  const torobStatusLabel = product.torobStatus
    ? (input.torobStatusLabel?.(product.torobStatus) ?? null)
    : null;
  let state: TorobProductEvidence["state"] = "none";
  if (product.torobStatus) state = "torob_status";
  else if (reports.length > 0) state = "price_report";
  else if (clickCount > 0) state = "click_only";
  const copy =
    state === "torob_status"
      ? { label: "گزارش وضعیت ترب", tone: "positive" as const }
      : state === "price_report"
        ? { label: "گزارش قیمت", tone: "warn" as const }
        : state === "click_only"
          ? { label: "فقط کلیک ثبت‌شده", tone: "neutral" as const }
          : { label: "شواهد کافی نیست", tone: "neutral" as const };
  return {
    productId: product.id,
    clickCount,
    newSessionClicks,
    priceReports: reports,
    torobStatusLabel,
    state,
    label: copy.label,
    tone: copy.tone,
    offerPosition: "unavailable",
    offerPositionReason:
      "منبع تأییدشده‌ای برای مشاهدهٔ جایگاه پیشنهاد یا پیشنهادهای رقیب در دسترس نیست؛ جایگاه نمایش داده نمی‌شود و حدس زده نمی‌شود.",
  };
}

export function matchesProductEvidence(
  evidence: TorobProductEvidence,
  filter: TorobProductEvidenceKey,
): boolean {
  if (filter === "all") return true;
  if (filter === "reported") return evidence.state === "torob_status" || evidence.state === "click_only";
  if (filter === "price_report") return evidence.priceReports.length > 0;
  return evidence.state === "none";
}

export function filterProductEvidence<T extends { product: Pick<ShopProductRow, "id"> }>(
  rows: readonly T[],
  filter: TorobProductEvidenceKey,
  evidenceById: (productId: string) => TorobProductEvidence,
): T[] {
  if (filter === "all") return [...rows];
  return rows.filter((row) => matchesProductEvidence(evidenceById(row.product.id), filter));
}

export interface TorobCapabilityCard {
  key: string;
  title: string;
  summary: string;
  support: "supported" | "partial" | "unsupported";
  supportLabel: string;
  source: string | null;
  actionFilter?: TorobProductEvidenceKey;
}

export interface TorobCapabilityPhase {
  key: "catalog" | "matching" | "commerce";
  stage: string;
  title: string;
  description: string;
  cards: TorobCapabilityCard[];
}

/**
 * The phased capability map. Only the three stages the approved screen map
 * names; anything without a verified API is visibly marked unsupported instead
 * of being rendered as zero or an inert switch.
 */
export const TOROB_CAPABILITY_PHASES: readonly TorobCapabilityPhase[] = [
  {
    key: "catalog",
    stage: "مرحلهٔ ۱",
    title: "سلامت کاتالوگ",
    description: "آنچه از گزارش‌های تأییدشدهٔ ترب دربارهٔ وضعیت محصولات می‌دانیم.",
    cards: [
      {
        key: "authenticity",
        title: "تعهد اصالت محصولات",
        summary: "هیچ منبع تأییدشده‌ای برای ثبت یا خواندن تعهد اصالت در دسترس نیست؛ وضعیت آن صفر یا ثبت‌نشده نمایش داده نمی‌شود.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "needs-review",
        title: "محصولات نیازمند بررسی",
        summary: "صفحه‌هایی که ترب برای آن‌ها وضعیت یا گزارش قیمت فرستاده است. صف بررسی فقط از همین داده‌ها ساخته می‌شود.",
        support: "partial",
        supportLabel: "بر پایهٔ گزارش ترب",
        source: "وضعیت ترب و گزارش قیمت",
        actionFilter: "reported",
      },
      {
        key: "removed",
        title: "محصولات حذف‌شده",
        summary: "شمارش حذف‌شده‌ها فقط از خلاصهٔ ترب خوانده می‌شود؛ تاریخچه یا بازگردانی حذف در این نسخه در دسترس نیست.",
        support: "partial",
        supportLabel: "فقط شمارش گزارش ترب",
        source: "خلاصهٔ وضعیت ترب",
      },
    ],
  },
  {
    key: "matching",
    stage: "مرحلهٔ ۲",
    title: "تطبیق و ادغام",
    description: "هیچ‌یک از مسیرهای ادغام در APIهای تأییدشده وجود ندارد؛ کارت‌ها فقط برای شفاف‌سازی دامنه آمده‌اند.",
    cards: [
      {
        key: "matching-queue",
        title: "صف ادغام محصولات",
        summary: "صف پیشنهادهای هم‌کالایی و شواهد آن از ترب دریافت نمی‌شود و ادغام خودکار انجام نمی‌شود.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "matching-history",
        title: "تاریخچهٔ ادغام",
        summary: "رخداد، زمان و نتیجهٔ ادغام در دسترس نیست؛ نبود تاریخچه با خالی بودن آن یکی نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "matching-reports",
        title: "گزارش‌های ادغام",
        summary: "بازه، پوشش داده و تعداد بررسی‌ها هنوز از منبع تأییدشده‌ای خوانده نمی‌شود.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "matching-rules",
        title: "قوانین ادغام",
        summary: "قواعد ادغام ترب حدس زده نمی‌شود و ویرایش آن نیز در این دامنه نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "torob-filters",
        title: "فیلترهای ترب",
        summary: "تعریف یا وضعیت فیلترهای ترب از APIهای تأییدشده خوانده نمی‌شود؛ امکان ویرایش وجود ندارد.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "matching-guide",
        title: "راهنمای ادغام",
        summary: "راهنمای محلی: مدل، گونه، بسته و واحد را پیش از مقایسه بررسی کنید. مشخصات گونه و بسته‌بندی به‌تنهایی هم‌کالایی را تأیید نمی‌کند.",
        support: "supported",
        supportLabel: "راهنمای محلی",
        source: "راهنمای ثابت محصول",
      },
    ],
  },
  {
    key: "commerce",
    stage: "مرحلهٔ ۳",
    title: "سفارش و تبلیغات",
    description: "این مسیرها فقط کارت مرحله‌ای‌اند؛ هیچ اقدام، بودجه یا پرداختی در این صفحه وجود ندارد.",
    cards: [
      {
        key: "orders",
        title: "سفارش‌ها",
        summary: "سفارش‌های ترب از APIهای تأییدشده خوانده نمی‌شود و داده‌ای نمایش داده نمی‌شود.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "special-clicks",
        title: "کلیک ویژه",
        summary: "خلاصهٔ کارزار و هزینه فقط در صورت وجود گزارش تأییدشده ممکن است؛ چنین گزارشی در دسترس نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "search-ads",
        title: "آگهی نتایج",
        summary: "تفکیک نمایش آگهی از ترتیب عادی پیشنهادها از دادهٔ تأییدشده قابل تشخیص نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "banner",
        title: "بنر صفحهٔ پیشنهاد ویژه",
        summary: "جایگاه و وضعیت بنر از منبع تأییدشده‌ای دریافت نمی‌شود.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "special-rows",
        title: "ردیف‌های صفحهٔ پیشنهاد ویژه",
        summary: "وضعیت، زمان و محدودهٔ نمایش این ردیف‌ها در دسترس نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
      {
        key: "special-offers",
        title: "پیشنهادات ویژه",
        summary: "شرایط و اعتبار زمانی پیشنهادها خوانده نمی‌شود و تغییر پیشنهاد یا پرداخت در این صفحه ممکن نیست.",
        support: "unsupported",
        supportLabel: "پشتیبانی داده تأیید نشده",
        source: null,
      },
    ],
  },
];

export interface TorobInsightFact {
  key: string;
  title: string;
  detail: string;
  source: string;
  checkedAt: string | null;
  stale: boolean;
  href: string;
  actionLabel: string;
  productId?: string;
}

export interface TorobInsightReport {
  state: "available" | "empty" | "unavailable";
  facts: TorobInsightFact[];
  hypotheses: string[];
  unavailable: string[];
  note: string;
}

/**
 * Read-only insights derived only from the verified API data already on the
 * page. No model, no external call, no ranking explanation: facts carry their
 * source and check time, and things nobody can prove stay in «unavailable».
 */
export function buildTorobInsights(input: {
  shopId: string;
  period: TorobPeriodSummary;
  priceReports: TorobPriceReportResponse | null;
  observation: {
    observedAt: string | null;
    shopStatusLabel: string | null;
    total: number;
    withProblem: number;
  } | null;
  priceReportError?: boolean;
  denied?: boolean;
}): TorobInsightReport {
  const unavailable = [
    "جایگاه مشاهده‌شده و پیشنهادهای رقیب: منبع تأییدشده‌ای برای مشاهدهٔ صفحهٔ محصول در دسترس نیست.",
    "امتیاز فروشگاه و موجودی حساب: تعریف و واحد تأییدشده‌ای از APIهای موجود دریافت نمی‌شود.",
    "علت تغییر کلیک‌ها: دادهٔ علت‌سنجی یا آزمایش کنترل‌شده در دسترس نیست.",
    "پاسخ گفت‌وگویی با مدل بیرونی: در این نسخه هیچ مدل یا سرویس بیرونی متصل نیست و هیچ داده‌ای ارسال نمی‌شود.",
  ];
  const hypotheses = [
    "فرضیه: تغییر قیمت یا موجودی می‌تواند بر کلیک اثر بگذارد؛ برای آزمون این فرضیه دادهٔ کافی در این صفحه نیست.",
  ];
  if (input.denied) {
    return {
      state: "unavailable",
      facts: [],
      hypotheses: [],
      unavailable,
      note: "برای دسترسی به بینش‌های این فروشگاه به مجوز مشاهدهٔ ترب نیاز است.",
    };
  }
  const facts: TorobInsightFact[] = [];
  const period = input.period;
  const periodHref = `/growth/torob/${encodeURIComponent(input.shopId)}?tab=clicks&period=${period.period}`;
  if (period.totals && period.days.length > 0) {
    const stale = period.staleDays > 0 || period.state === "stale" || period.state === "partial";
    const coverage =
      period.state === "available"
        ? "پوشش کامل روزهای بازه"
        : `${toPersianDigits(period.availableDays + period.staleDays + period.unknownDays + period.unavailableDays + period.errorDays)} روز بررسی شد و ${toPersianDigits(period.availableDays + period.staleDays)} روز دادهٔ قابل استفاده داشت.`;
    facts.push({
      key: "clicks-period",
      title: `${toPersianDigits(period.totals.clicks)} کلیک در ${toPersianDigits(period.period)} روز`,
      detail: `${toPersianDigits(period.totals.newSessions)} کلیک آغازگر نشست بود؛ بازهٔ ${formatJalali(period.startDate, { withMonthName: true })} تا ${formatJalali(period.endDate, { withMonthName: true })} (${coverage})`,
      source: "گزارش کلیک‌های ترب",
      checkedAt: period.checkedAt,
      stale,
      href: periodHref,
      actionLabel: "مشاهدهٔ گزارش کلیک‌ها",
    });
    const top = period.topProducts[0];
    if (top) {
      facts.push({
        key: "top-product",
        title: `پرتکلیک‌ترین محصول در این بازه: ${toPersianDigits(top.clicks)} کلیک`,
        detail: `شناسهٔ محصول: ${top.productId}. این شمارش فقط از کلیک‌های ثبت‌شده در همین بازه است و رتبهٔ جست‌وجوی ترب نیست.`,
        source: "گزارش کلیک‌های ترب",
        checkedAt: period.checkedAt,
        stale,
        href: `/growth/torob/${encodeURIComponent(input.shopId)}?tab=products&product=${encodeURIComponent(top.productId)}`,
        actionLabel: "مشاهدهٔ شواهد محصول",
        productId: top.productId,
      });
    }
  }
  if (input.priceReports?.data) {
    const data = input.priceReports.data;
    const stale = input.priceReports.state === "stale";
    facts.push({
      key: "price-reports",
      title: `${toPersianDigits(data.count)} گزارش قیمت باز`,
      detail: data.count === 0
        ? "گزارش قیمت بازی در این پاسخ گزارش نشده است؛ این صفر از پاسخ موفق همین درخواست است."
        : `${toPersianDigits(data.unansweredCount)} مورد هنوز بی‌پاسخ است؛ فهرست کامل در صفحهٔ محصولات دیده می‌شود.`,
      source: "گزارش قیمت‌های ترب",
      checkedAt: input.priceReports.checkedAt,
      stale,
      href: `/growth/torob/${encodeURIComponent(input.shopId)}?tab=products&evidence=price_report`,
      actionLabel: "دیدن محصولات دارای گزارش قیمت",
    });
  }
  if (input.observation?.observedAt) {
    facts.push({
      key: "observation",
      title: `${toPersianDigits(input.observation.total)} محصول در گزارش ترب`,
      detail: `${toPersianDigits(input.observation.withProblem)} صفحه دارای وضعیت گزارش‌شده است${input.observation.shopStatusLabel ? `؛ وضعیت فروشگاه: ${input.observation.shopStatusLabel}` : ""}. گزارش ترب دست‌کم هر دو روز بازمحاسبه می‌شود.`,
      source: "وضعیت فروشگاه در ترب",
      checkedAt: input.observation.observedAt,
      stale: false,
      href: `/growth/torob/${encodeURIComponent(input.shopId)}?tab=overview`,
      actionLabel: "مشاهدهٔ وضعیت ترب",
    });
  } else if (!input.priceReportError) {
    facts.push({
      key: "observation-missing",
      title: "گزارش وضعیت ترب هنوز خوانده نشده است",
      detail: "در صفحهٔ نمای کلی «خواندن از ترب» را بزنید تا وضعیت فروشگاه و محصولات از خود ترب خوانده شود.",
      source: "وضعیت فروشگاه در ترب",
      checkedAt: null,
      stale: false,
      href: `/growth/torob/${encodeURIComponent(input.shopId)}?tab=overview`,
      actionLabel: "رفتن به نمای کلی",
    });
  }
  if (facts.length === 0 || (period.totals === null && !input.priceReports?.data && !input.observation?.observedAt)) {
    return {
      state: "empty",
      facts: [],
      hypotheses,
      unavailable,
      note: "هنوز دادهٔ تأییدشده‌ای برای ساخت بینش این فروشگاه خوانده نشده است.",
    };
  }
  return {
    state: "available",
    facts,
    hypotheses,
    unavailable,
    note: "این خلاصه فقط‌خواندنی است، هیچ مدل بیرونی یا اقدام خودکاری در کار نیست و هر یافته منبع و زمان بررسی دارد.",
  };
}

export function torobObservationErrorCopy(code: TorobObservationError | string | null | undefined): string | null {
  if (!code) return null;
  return TOROB_ANALYTICS_ERROR_COPY[code] ?? "خواندن از ترب ناموفق بود.";
}

/** Error copy for the websites screen's connection search / states. */
export function normalizeDomainQuery(value: string): string {
  return value.trim().toLowerCase();
}
