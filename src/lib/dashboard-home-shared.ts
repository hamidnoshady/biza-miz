/**
 * The unified dashboard home's wire shape — shared by the server service, the
 * API route and the client canvas.
 *
 * This file is deliberately free of database imports: `"use client"` code may
 * import it (types and the period window), the server may import it, and the
 * client-bundle boundary test stays green.
 */

import { isoDateToJalali, jalaliToIsoDate, isValidIsoDate } from "./jalali";

export type DashboardScope = "all" | "accounting" | "crm" | "growth" | "website" | "workspace";
export type DashboardPeriod = "today" | "week" | "month";

export const DASHBOARD_SCOPES: readonly DashboardScope[] = [
  "accounting",
  "crm",
  "growth",
  "website",
  "workspace",
] as const;

/** The scopes a reader may filter the canvas by, including the roll-up. */
export const DASHBOARD_SCOPE_FILTERS: readonly DashboardScope[] = ["all", ...DASHBOARD_SCOPES] as const;

export const DASHBOARD_SCOPE_LABELS: Record<DashboardScope, string> = {
  all: "همهٔ برنامه‌ها",
  accounting: "حسابداری",
  crm: "ارتباط با مشتری",
  growth: "رشد و بازاریابی",
  website: "مدیریت وب‌سایت",
  workspace: "میز کار",
};

export const DASHBOARD_PERIOD_LABELS: Record<DashboardPeriod, string> = {
  today: "امروز",
  week: "۷ روز اخیر",
  month: "این ماه",
};

export type DashboardIcon =
  | "wallet"
  | "orders"
  | "users"
  | "bell"
  | "chart"
  | "pulse"
  | "globe"
  | "grid"
  | "check"
  | "calendar"
  | "shield";

export type DashboardMetricValue =
  | { kind: "count"; count: number }
  | { kind: "money"; rial: string }
  | { kind: "percent"; percent: number }
  | { kind: "text"; text: string };

export interface DashboardMetricDelta {
  /** `up`/`down` are data directions, not good/bad by themselves. */
  direction: "up" | "down" | "flat";
  text: string;
  tone: "positive" | "negative" | "warn" | "neutral";
}

export interface DashboardMetric {
  label: string;
  value: DashboardMetricValue;
  hint: string;
  icon: DashboardIcon;
  /**
   * The unit printed beside the figure. `"currency"` is resolved on the client
   * to the business's chosen display unit (Toman/Rial); other units are fixed
   * words such as «سفارش» or «نفر».
   */
  unit?: string;
  delta?: DashboardMetricDelta;
}

export interface DashboardAlert {
  title: string;
  caption: string;
  href: string;
  scope: DashboardScope;
  /** Internal ordering only; the canvas never prints it. */
  weight: number;
}

export interface DashboardChartPoint {
  label: string;
  value: number;
}

export interface DashboardChart {
  kind: "line" | "bars" | "empty";
  title: string;
  subtitle: string;
  points: DashboardChartPoint[];
  /** Aligned prior-period series; absent for charts that have no comparison. */
  previousPoints?: DashboardChartPoint[];
  /** How to read `value` in line charts. Bars always print a count. */
  unit: "money" | "count";
  note?: string;
  emptyText?: string;
}

export interface DashboardInsight {
  title: string;
  body: string;
}

export interface DashboardScopeData {
  scope: DashboardScope;
  available: boolean;
  /** Why a scope has nothing real to show; never a zero dressed as data. */
  reason?: "permission" | "error" | "not_connected" | "empty";
  metrics: DashboardMetric[];
  chart: DashboardChart;
  insight: DashboardInsight;
  alerts: DashboardAlert[];
  /** Count of items a person should look at, used by the roll-up KPI. */
  attention: number;
}

export interface DashboardHero {
  summary: string;
  signalTitle: string;
  signalBody: string;
  signalHref: string;
  signalScope: DashboardScope;
}

export interface DashboardAppLink {
  scope: DashboardScope;
  label: string;
  caption: string;
  href: string;
  icon: DashboardIcon;
}

export interface DashboardToday {
  /** False when this role cannot read sales or the read failed; render no numbers. */
  available: boolean;
  businessDate: string;
  salesRial: string;
  orders: number;
  previousSalesRial: string;
  previousOrders: number;
  salesDelta?: DashboardMetricDelta;
  ordersDelta?: DashboardMetricDelta;
}

export interface DashboardHomeData {
  businessName: string;
  generatedAt: string;
  period: DashboardPeriod;
  from: string;
  to: string;
  scopes: Record<DashboardScope, DashboardScopeData>;
  availableScopes: DashboardScope[];
  hero: DashboardHero;
  today: DashboardToday;
  apps: DashboardAppLink[];
}

export interface DashboardPeriodWindow {
  from: string;
  to: string;
  label: string;
  days: number;
}

/** The current Jalali month's first day, as an ISO calendar date. */
function jalaliMonthStart(isoDate: string): string {
  const jalali = isoDateToJalali(isoDate);
  if (!jalali) return isoDate;
  return jalaliToIsoDate(jalali.jy, jalali.jm, 1);
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function inclusiveDays(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const end = Date.parse(`${to}T00:00:00.000Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 1;
  return Math.round((end - start) / 86_400_000) + 1;
}

/**
 * The one period definition the dashboard uses: the branch's business date is
 * «today», and a month means the current Shamsi month (never a Gregorian one).
 */
export function dashboardPeriodWindow(
  today: string,
  period: DashboardPeriod,
): DashboardPeriodWindow {
  const safeToday = isValidIsoDate(today) ? today : new Date().toISOString().slice(0, 10);
  const from =
    period === "today"
      ? safeToday
      : period === "month"
        ? jalaliMonthStart(safeToday)
        : addDays(safeToday, -6);
  return {
    from,
    to: safeToday,
    label: DASHBOARD_PERIOD_LABELS[period],
    days: inclusiveDays(from, safeToday),
  };
}

/** Sequential ISO dates from `from` to `to`, so a chart cannot lose a zero day. */
/**
 * The window immediately before the selected one, same length and inclusive
 * endpoints. The comparison series and KPI deltas both read it, so a chart
 * cannot compare today with a different number of days than its KPI did.
 */
export function dashboardPreviousPeriodWindow(
  today: string,
  period: DashboardPeriod,
): DashboardPeriodWindow {
  const current = dashboardPeriodWindow(today, period);
  const previousTo = addDays(current.from, -1);
  const previousFrom = addDays(previousTo, -(current.days - 1));
  return {
    from: previousFrom,
    to: previousTo,
    label: "دوره قبل",
    days: current.days,
  };
}

export function dashboardDateSeries(from: string, to: string): string[] {
  const days = inclusiveDays(from, to);
  if (days <= 0 || days > 62) return [];
  return Array.from({ length: days }, (_, index) => addDays(from, index));
}

export function isDashboardScope(value: unknown): value is DashboardScope {
  return typeof value === "string" && (DASHBOARD_SCOPE_FILTERS as readonly string[]).includes(value);
}

export function isDashboardPeriod(value: unknown): value is DashboardPeriod {
  return value === "today" || value === "week" || value === "month";
}

/**
 * A scope with nothing real to claim. The UI renders this as its honest empty
 * state — never as four zero cards.
 */
export function emptyScope(
  scope: DashboardScope,
  reason: NonNullable<DashboardScopeData["reason"]>,
): DashboardScopeData {
  return {
    scope,
    available: false,
    reason,
    metrics: [],
    chart: {
      kind: "empty",
      title: "داده‌ای برای این حوزه در دسترس نیست",
      subtitle: "برای نمایش واقعی، دسترسی یا اتصال لازم است.",
      points: [],
      unit: "count",
    },
    insight: { title: "بدون دادهٔ تأییدشده", body: "هیچ عددی ساخته نمی‌شود تا زمانی که منبع مجاز پاسخ بدهد." },
    alerts: [],
    attention: 0,
  };
}
