/**
 * The unified dashboard home — one read-only roll-up across the four business
 * apps plus My Workspace.
 *
 * Every number is borrowed from the service that owns the fact (the ledger,
 * CRM's overview, Growth's overview, Workspace's dashboard, the CMS overview).
 * Nothing here writes, and nothing invents a figure: a scope whose source
 * cannot be read is returned as unavailable, not as four zero cards.
 *
 * Permission rules are evaluated here as well as in the API route. The page
 * itself is gated by `ai.use`, so the dashboard must not reveal a ledger or a
 * customer base to a member whose role cannot open that app.
 */

import { query, withTenant } from "./db";
import type { SessionPayload } from "./auth";
import { PERMISSIONS, type Permission } from "./permissions";
import { businessToday } from "./business-day-service";
import { getLedgerOverview } from "./ledger-reports-service";
import { crmOverview, type CrmOverview } from "./crm-overview";
import { growthOverviewForSession, type GrowthOverview } from "./growth-overview";
import { redactGrowthOverview } from "./growth-access";
import { getWorkspaceDashboard, type WorkspaceOwner } from "./workspace";
import { workspaceAccessFlags } from "./workspace-shared";
import { workspaceAccessFor } from "./workspace-access";
import { cmsWebsiteOverview } from "./cms/website-service";
import { getStockLevels } from "./inventory-service";
import { isLowStock } from "./inventory";
import { resolveActiveLocation } from "./setup-state";
import { toPersianDigits } from "./digits";
import { isoDateToJalali } from "./jalali";
import { LIFECYCLE_STAGES } from "./crm-scoring";
import { CAMPAIGN_STATE_LABELS } from "./growth-shared";
import {
  dashboardDateSeries,
  dashboardPeriodWindow,
  dashboardPreviousPeriodWindow,
  emptyScope,
  type DashboardAlert,
  type DashboardAppLink,
  type DashboardChart,
  type DashboardChartPoint,
  type DashboardHomeData,
  type DashboardMetric,
  type DashboardPeriod,
  type DashboardScope,
  type DashboardScopeData,
  type DashboardToday,
} from "./dashboard-home-shared";

const PERMISSION_SCOPE: Partial<Record<DashboardScope, Permission>> = {
  accounting: PERMISSIONS.ledgerView,
  crm: PERMISSIONS.crmView,
  growth: PERMISSIONS.growthView,
  website: PERMISSIONS.websiteView,
  workspace: PERMISSIONS.workspaceView,
};

const APP_LINKS: Record<Exclude<DashboardScope, "all">, Omit<DashboardAppLink, "scope">> = {
  accounting: {
    label: "حسابداری",
    caption: "فروش، هزینه، موجودی و اسناد",
    href: "/accounting/overview",
    icon: "wallet",
  },
  crm: {
    label: "ارتباط با مشتری",
    caption: "مشتری، سرنخ، پیگیری و تیکت",
    href: "/crm/overview",
    icon: "users",
  },
  growth: {
    label: "رشد و بازاریابی",
    caption: "کمپین، باشگاه مشتریان و کمیسیون",
    href: "/growth/overview",
    icon: "chart",
  },
  website: {
    label: "مدیریت وب‌سایت",
    caption: "صفحه‌ها، نوشته‌ها و سفارش‌های سایت",
    href: "/websites/overview",
    icon: "globe",
  },
  workspace: {
    label: "میز کار",
    caption: "پروژه‌ها، وظایف و تأییدها",
    href: "/workspace",
    icon: "grid",
  },
};

function money(rial: string): DashboardMetric["value"] {
  return { kind: "money", rial };
}

function count(value: number): DashboardMetric["value"] {
  return { kind: "count", count: Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0 };
}

/** KPI deltas are computed once here, from the same two windows as the chart. */
function deltaFrom(current: number, previous: number, style: "percent" | "count" = "percent") {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return undefined;
  const change = current - previous;
  const direction = change > 0 ? "up" as const : change < 0 ? "down" as const : "flat" as const;
  const tone = change > 0 ? "positive" as const : change < 0 ? "negative" as const : "neutral" as const;
  if (style === "count") {
    return {
      direction,
      tone,
      text: `${direction === "up" ? "+" : direction === "down" ? "−" : ""}${toPersianDigits(Math.abs(Math.round(change)))}`,
    };
  }
  const pct = Math.round((Math.abs(change) / Math.abs(previous)) * 100);
  return {
    direction,
    tone,
    text: `${direction === "up" ? "↑" : direction === "down" ? "↓" : ""} ${toPersianDigits(pct)}٪`,
  };
}

function numberFrom(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function shiftIsoDate(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function moneyFrom(value: unknown): string {
  if (typeof value === "string" && /^-?\d+$/.test(value)) return value;
  const parsed = numberFrom(value);
  return String(Math.round(parsed));
}

/** Never let a remote CMS hold the whole dashboard hostage. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dashboard_source_timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function lineChart(
  title: string,
  subtitle: string,
  points: DashboardChartPoint[],
  note?: string,
): DashboardChart {
  return { kind: "line", title, subtitle, points, unit: "money", note };
}

function barChart(
  title: string,
  subtitle: string,
  points: DashboardChartPoint[],
  note?: string,
): DashboardChart {
  return { kind: "bars", title, subtitle, points, unit: "count", note };
}

async function salesSeries(
  businessId: string,
  from: string,
  to: string,
  locationId: string | null = null,
): Promise<{
  points: DashboardChartPoint[];
  salesRial: number;
  orders: number;
  days: { date: string; salesRial: number; orders: number }[];
}> {
  const { rows } = await query<{ sale_date: string; total: string; order_count: string }>(
    `SELECT sale_date::text AS sale_date,
            COALESCE(SUM(total), 0)::text AS total,
            COALESCE(SUM(order_count), 0)::text AS order_count
       FROM v_sales_by_day
      WHERE business_id = $1 AND sale_date BETWEEN $2::date AND $3::date
        AND ($4::uuid IS NULL OR location_id = $4)
      GROUP BY sale_date
      ORDER BY sale_date`,
    [businessId, from, to, locationId],
  );
  const byDay = new Map(rows.map((row) => [row.sale_date.slice(0, 10), row]));
  const points = dashboardDateSeries(from, to).map((day) => {
    const row = byDay.get(day);
    const jalali = isoDateToJalali(day);
    return {
      label: jalali ? toPersianDigits(jalali.jd) : day,
      value: numberFrom(row?.total),
    };
  });
  const days = rows.map((row) => ({
    date: row.sale_date.slice(0, 10),
    salesRial: numberFrom(row.total),
    orders: numberFrom(row.order_count),
  }));
  const salesRial = rows.reduce((sum, row) => sum + numberFrom(row.total), 0);
  const orders = rows.reduce((sum, row) => sum + numberFrom(row.order_count), 0);
  return { points, salesRial, orders, days };
}

async function lowStockCount(session: SessionPayload): Promise<number> {
  const location = await resolveActiveLocation(session);
  if (!location) return 0;
  const [{ rows }, levels] = await Promise.all([
    query<{ id: string; reorder_level: string | null }>(
      `SELECT id, reorder_level FROM inventory_items
        WHERE location_id = $1 AND is_active`,
      [location.id],
    ),
    getStockLevels(location.id),
  ]);
  return rows.filter((item) =>
    isLowStock(levels.get(item.id) ?? 0, item.reorder_level === null ? null : Number(item.reorder_level)),
  ).length;
}

async function accountingScope(
  session: SessionPayload,
  permissions: ReadonlySet<Permission>,
  _from: string,
  _to: string,
  periodLabel: string,
  locationId: string | null,
  sales: Awaited<ReturnType<typeof salesSeries>>,
  previousSales: Awaited<ReturnType<typeof salesSeries>> | null,
): Promise<DashboardScopeData> {
  const canInventory = permissions.has(PERMISSIONS.inventoryView);
  const [overview, lowStock] = await Promise.all([
    getLedgerOverview(session.businessId),
    canInventory ? lowStockCount(session).catch(() => 0) : Promise.resolve(null),
  ]);
  const receivables = numberFrom(overview.receivables);
  const cash = numberFrom(overview.cashAndBank);
  const openCheques = overview.openReceivableCheques + overview.openPayableCheques;
  const alerts: DashboardAlert[] = [];
  if (overview.unbalancedEntryCount > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.unbalancedEntryCount)} سند نامتوازن`,
      caption: "حسابداری · دفتر روزنامه",
      href: "/accounting/ledger",
      scope: "accounting",
      weight: 95,
    });
  }
  if (receivables > 0) {
    alerts.push({
      title: "مطالبات باز نیازمند پیگیری",
      caption: "حسابداری · مانده حساب‌های دریافتنی",
      href: "/accounting/reports",
      scope: "accounting",
      weight: 80,
    });
  }
  if (lowStock !== null && lowStock > 0) {
    alerts.push({
      title: `${toPersianDigits(lowStock)} قلم با موجودی کم`,
      caption: "حسابداری · انبار",
      href: "/accounting/inventory",
      scope: "accounting",
      weight: 70,
    });
  }
  if (openCheques > 0) {
    alerts.push({
      title: `${toPersianDigits(openCheques)} چک باز`,
      caption: "حسابداری · چک‌ها",
      href: "/accounting/reports",
      scope: "accounting",
      weight: 60,
    });
  }

  const insight: DashboardScopeData["insight"] =
    receivables > 0
      ? {
          title: "مطالبات باز را پیش از افزایش فروش تعیین تکلیف کنید",
          body: "هر رقم از دفتر کل خوانده شده است؛ برای دیدن جزئیات به گزارش‌های حسابداری بروید.",
        }
      : sales.orders > 0
        ? {
            title: `${toPersianDigits(sales.orders)} سفارش در ${periodLabel} ثبت شده است`,
            body: "روند روزانه از سفارش‌های تکمیل‌شده ساخته شده و با گزارش فروش یک منبع دارد.",
          }
        : {
            title: "هنوز فروش تکمیل‌شده‌ای در این دوره ثبت نشده است",
            body: "پس از ثبت اولین سفارش، روند و شاخص‌ها از همان داده ساخته می‌شوند.",
          };

  return {
    scope: "accounting",
    available: true,
    metrics: [
      {
        label: `فروش ${periodLabel}`,
        value: money(sales.salesRial.toString()),
        hint: locationId ? "شعبهٔ فعال · سفارش‌های تکمیل‌شده" : "همهٔ شعبه‌ها · سفارش‌های تکمیل‌شده",
        icon: "wallet",
        unit: "currency",
        delta: previousSales ? deltaFrom(sales.salesRial, previousSales.salesRial) : undefined,
      },
      {
        label: "سفارش‌های ثبت‌شده",
        value: count(sales.orders),
        hint: locationId ? "شعبهٔ فعال" : periodLabel,
        icon: "orders",
        unit: "سفارش",
        delta: previousSales ? deltaFrom(sales.orders, previousSales.orders, "count") : undefined,
      },
      { label: "مطالبات باز", value: money(overview.receivables), hint: "دفتر کل · کل کسب‌وکار", icon: "chart", unit: "currency" },
      {
        label: "موجودی کم",
        value: canInventory ? count(lowStock ?? 0) : { kind: "text", text: "بدون دسترسی" },
        hint: "شعبهٔ فعال · در آستانهٔ سفارش",
        icon: "bell",
      },
    ],
    chart: {
      ...lineChart(
        "روند فروش دوره",
        "سفارش‌های تکمیل‌شده · روز کاری شعبه",
        sales.points,
        "هر نقطه از نمای فروش روزانه خوانده می‌شود، نه از یک محاسبهٔ موازی.",
      ),
      previousPoints: previousSales?.points,
    },
    insight,
    alerts,
    attention:
      overview.unbalancedEntryCount +
      openCheques +
      (receivables > 0 ? 1 : 0) +
      (lowStock ?? 0),
  };
}

function crmScope(overview: CrmOverview): DashboardScopeData {
  const lifecyclePoints = overview.lifecycle.map((row) => ({
    label: LIFECYCLE_STAGES[row.stage]?.label ?? row.stage,
    value: row.count,
  }));
  const alerts: DashboardAlert[] = [];
  if (overview.tasks.overdue > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.tasks.overdue)} پیگیری سررسیدشده`,
      caption: "ارتباط با مشتری · فعالیت‌های مشتری",
      href: "/crm/activities",
      scope: "crm",
      weight: 90,
    });
  }
  if (overview.cases.urgent > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.cases.urgent)} تیکت فوری`,
      caption: "ارتباط با مشتری · میز خدمت",
      href: "/crm/cases",
      scope: "crm",
      weight: 88,
    });
  }
  if (overview.customers.neverPurchased > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.customers.neverPurchased)} مشتری بدون خرید`,
      caption: "ارتباط با مشتری · فرصت خرید اول",
      href: "/crm/segments",
      scope: "crm",
      weight: 55,
    });
  }
  if (overview.duplicates > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.duplicates)} پروندهٔ تکراری`,
      caption: "ارتباط با مشتری · کیفیت داده",
      href: "/crm/duplicates",
      scope: "crm",
      weight: 50,
    });
  }

  return {
    scope: "crm",
    available: true,
    metrics: [
      { label: "مشتریان ثبت‌شده", value: count(overview.customers.total), hint: `کل کسب‌وکار · ${toPersianDigits(overview.customers.active)} فعال`, icon: "users" },
      { label: "سرنخ‌های باز", value: count(overview.pipeline.openCount), hint: "کل کسب‌وکار · در قیف فروش", icon: "pulse" },
      { label: "تیکت‌های باز", value: count(overview.cases.open), hint: `کل کسب‌وکار · ${toPersianDigits(overview.cases.urgent)} فوری`, icon: "bell" },
      { label: "پیگیری سررسیدشده", value: count(overview.tasks.overdue), hint: `${toPersianDigits(overview.tasks.dueToday)} موعد امروز`, icon: "calendar" },
    ],
    chart: barChart(
      "ترکیب چرخهٔ عمر مشتری",
      "بر اساس آخرین محاسبهٔ RFM",
      lifecyclePoints,
      overview.lastScoredAt ? "مرحله‌ها از دادهٔ واقعی مشتریان ساخته شده‌اند." : "تا اولین محاسبهٔ RFM، این نمودار خالی می‌ماند.",
    ),
    insight:
      overview.tasks.overdue > 0
        ? {
            title: "پیگیری‌های سررسیدشده، مهم‌ترین کار امروز مشتریان است",
            body: "این تعداد از فعالیت‌های باز ارتباط با مشتری خوانده شده و به همان میز کار وصل است.",
          }
        : {
            title: `${toPersianDigits(overview.customers.total)} مشتری در پرونده دارید`,
            body: "دادهٔ هر کارت از نمای ارتباط با مشتری آمده است؛ عددی جداگانه بازسازی نشده.",
          },
    alerts,
    attention:
      overview.tasks.overdue +
      overview.cases.urgent +
      overview.customers.neverPurchased +
      overview.duplicates,
  };
}

function growthScope(overview: GrowthOverview): DashboardScopeData {
  const activeCampaigns = overview.campaigns.counts.live ?? 0;
  const campaignPoints = (Object.keys(CAMPAIGN_STATE_LABELS) as (keyof typeof CAMPAIGN_STATE_LABELS)[]).map((state) => ({
    label: CAMPAIGN_STATE_LABELS[state],
    value: overview.campaigns.counts[state] ?? 0,
  }));
  const alerts: DashboardAlert[] = [];
  if (overview.repurchase.due > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.repurchase.due)} مشتری وقت خرید دوباره`,
      caption: "رشد · پیش‌بینی خرید مجدد",
      href: "/growth/loyalty",
      scope: "growth",
      weight: 75,
    });
  }
  if (overview.commission && overview.commission.accrued30d > 0) {
    alerts.push({
      title: "کمیسیون تعلق‌گرفته در انتظار تسویه",
      caption: "رشد · پورسانت",
      href: "/growth/commission",
      scope: "growth",
      weight: 65,
    });
  }
  if (overview.campaigns.counts.paused > 0) {
    alerts.push({
      title: `${toPersianDigits(overview.campaigns.counts.paused)} کمپین متوقف`,
      caption: "رشد · کمپین‌ها",
      href: "/growth/campaigns",
      scope: "growth",
      weight: 40,
    });
  }

  return {
    scope: "growth",
    available: true,
    metrics: [
      { label: "کمپین‌های فعال", value: count(activeCampaigns), hint: "در حال اجرا", icon: "chart" },
      { label: "امتیازهای باشگاه", value: count(overview.loyalty.pointsOutstanding), hint: `${toPersianDigits(overview.loyalty.customersWithPoints)} مشتری`, icon: "pulse" },
      { label: "کمیسیون ۳۰ روز", value: overview.commission ? money(moneyFrom(overview.commission.accrued30d)) : { kind: "text", text: "بدون دسترسی" }, hint: "تعلق‌گرفته", icon: "wallet" },
      { label: "خرید دوبارهٔ سررسید", value: count(overview.repurchase.due), hint: "آمادهٔ پیگیری", icon: "users" },
    ],
    chart: barChart("وضعیت کمپین‌ها", "کمپین‌های این کسب‌وکار", campaignPoints),
    insight:
      overview.repurchase.due > 0
        ? {
            title: "مشتریان سررسید خرید دوباره را به یک کمپین وصل کنید",
            body: "شمارش از پیش‌بینی خرید مجدد Growth آمده و به همان بخش وفاداری وصل است.",
          }
        : {
            title: "کمپین فعال، بدون هزینهٔ پنهان",
            body: "همهٔ اعداد از نمای Growth خوانده شده‌اند؛ برای تغییر، وارد همان برنامه شوید.",
          },
    alerts,
    attention:
      overview.repurchase.due +
      overview.campaigns.counts.paused +
      (overview.commission && overview.commission.accrued30d > 0 ? 1 : 0),
  };
}

interface CmsDashboardFacts {
  pages: number;
  posts: number;
  products: number;
  pendingOrders: number;
  drafts: number;
}

function websiteScope(cms: CmsDashboardFacts | null, wpStores: number, cmsReadFailed = false): DashboardScopeData {
  if (cmsReadFailed && !cms && wpStores === 0) {
    return {
      ...emptyScope("website", "error"),
      insight: {
        title: "خواندن سایت ممکن نشد",
        body: "اتصال CMS پاسخ نداد؛ هیچ عددی جایگزین نمی‌شود. از مدیریت وب‌سایت دوباره بررسی کنید.",
      },
      alerts: [
        {
          title: "بررسی اتصال CMS",
          caption: "مدیریت وب‌سایت · سلامت اتصال",
          href: "/websites/overview",
          scope: "website",
          weight: 60,
        },
      ],
      attention: 1,
    };
  }

  if (!cms && wpStores > 0) {
    return {
      scope: "website",
      available: true,
      metrics: [
        { label: "فروشگاه ووکامرس", value: count(wpStores), hint: "متصل به بیزامیز", icon: "globe" },
        { label: "اتصال CMS", value: { kind: "text", text: "وصل نشده" }, hint: "مدیریت وب‌سایت", icon: "grid" },
        { label: "صفحه‌های CMS", value: { kind: "text", text: "—" }, hint: "پس از اتصال", icon: "orders" },
        { label: "سفارش در انتظار", value: { kind: "text", text: "—" }, hint: "پس از اتصال", icon: "bell" },
      ],
      chart: {
        kind: "empty",
        title: "اتصال CMS برقرار نیست",
        subtitle: "فروشگاه ووکامرس متصل است، اما صفحه‌ها و سفارش‌های CMS خوانده نمی‌شوند.",
        points: [],
        unit: "count",
      },
      insight: {
        title: cmsReadFailed ? "CMS در دسترس نیست" : "فروشگاه ووکامرس متصل است",
        body: cmsReadFailed
          ? "فروشگاه ووکامرس متصل است، اما اتصال CMS پاسخ نداد. برای دیدن صفحه‌ها و سفارش‌های سایت، اتصال را بررسی کنید."
          : "برای دیدن صفحه‌ها، نوشته‌ها و سفارش‌های سایت، اتصال CMS را از مدیریت وب‌سایت کامل کنید.",
      },
      alerts: [
        {
          title: cmsReadFailed ? "بررسی اتصال CMS" : "اتصال CMS",
          caption: "مدیریت وب‌سایت · اتصال دوم",
          href: "/websites/overview",
          scope: "website",
          weight: 45,
        },
      ],
      attention: 1,
    };
  }

  if (!cms && wpStores === 0) {
    return {
      ...emptyScope("website", "not_connected"),
      metrics: [
        { label: "سایت متصل", value: count(0), hint: "CMS یا ووکامرس", icon: "globe" },
        { label: "صفحه‌های منتشرشده", value: count(0), hint: "پس از اتصال", icon: "grid" },
        { label: "سفارش‌های در انتظار", value: count(0), hint: "پس از اتصال", icon: "orders" },
        { label: "پیش‌نویس‌ها", value: count(0), hint: "پس از اتصال", icon: "bell" },
      ],
      insight: {
        title: "هنوز سایتی به بیزامیز وصل نشده است",
        body: "از مدیریت وب‌سایت، CMS یا فروشگاه ووکامرس را وصل کنید تا همین کارت‌ها با دادهٔ واقعی پر شوند.",
      },
      alerts: [
        {
          title: "راه‌اندازی وب‌سایت",
          caption: "مدیریت وب‌سایت · اتصال اول",
          href: "/websites/overview",
          scope: "website",
          weight: 45,
        },
      ],
      attention: 1,
    };
  }
  const alerts: DashboardAlert[] = [];
  if (cms && cms.pendingOrders > 0) {
    alerts.push({
      title: `${toPersianDigits(cms.pendingOrders)} سفارش سایت در انتظار`,
      caption: "وب‌سایت · ورود سفارش",
      href: "/websites/cms",
      scope: "website",
      weight: 85,
    });
  }
  if (cms && cms.drafts > 0) {
    alerts.push({
      title: `${toPersianDigits(cms.drafts)} پیش‌نویس منتشرنشده`,
      caption: "وب‌سایت · محتوا",
      href: "/websites/cms",
      scope: "website",
      weight: 35,
    });
  }
  return {
    scope: "website",
    available: true,
    metrics: [
      { label: "صفحه‌های سایت", value: count(cms?.pages ?? 0), hint: "آخرین ۲۰ صفحه", icon: "globe" },
      { label: "نوشته‌های سایت", value: count(cms?.posts ?? 0), hint: "آخرین ۲۰ نوشته", icon: "grid" },
      { label: "محصولات سایت", value: count(cms?.products ?? 0), hint: "آخرین ۵۰ محصول", icon: "orders" },
      { label: "سفارش در انتظار", value: count(cms?.pendingOrders ?? 0), hint: wpStores > 0 ? `${toPersianDigits(wpStores)} فروشگاه ووکامرس` : "ورود سفارش", icon: "bell" },
    ],
    chart: barChart(
      "محتوای سایت",
      "صفحه، نوشته و محصول · آخرین موارد خوانده‌شده",
      [
        { label: "صفحه", value: cms?.pages ?? 0 },
        { label: "نوشته", value: cms?.posts ?? 0 },
        { label: "محصول", value: cms?.products ?? 0 },
      ],
      "این اعداد از نمای CMS خوانده می‌شوند؛ بازدید سایت در این اتصال گزارش نمی‌شود.",
    ),
    insight:
      cms && cms.pendingOrders > 0
        ? {
            title: "سفارش‌های سایت را به ورود حسابداری برسانید",
            body: "تعداد از صندوق ورودی سفارش‌های CMS آمده است، نه از یک شمارش جداگانه.",
          }
        : {
            title: "محتوای سایت با دادهٔ واقعی نمایش داده می‌شود",
            body: "صفحه‌ها، نوشته‌ها و محصولات از همان اتصال CMS خوانده شده‌اند.",
          },
    alerts,
    attention: (cms?.pendingOrders ?? 0) + (cms?.drafts ?? 0),
  };
}

function workspaceScope(dashboard: Awaited<ReturnType<typeof getWorkspaceDashboard>>): DashboardScopeData {
  const alerts: DashboardAlert[] = [];
  if (dashboard.overdueTasks > 0) {
    alerts.push({
      title: `${toPersianDigits(dashboard.overdueTasks)} وظیفهٔ عقب‌افتاده`,
      caption: "میز کار · وظایف",
      href: "/workspace",
      scope: "workspace",
      weight: 72,
    });
  }
  if (dashboard.pendingApprovals > 0) {
    alerts.push({
      title: `${toPersianDigits(dashboard.pendingApprovals)} تأیید در انتظار`,
      caption: "میز کار · درخواست‌ها",
      href: "/workspace",
      scope: "workspace",
      weight: 68,
    });
  }
  if (dashboard.expiringContracts > 0) {
    alerts.push({
      title: `${toPersianDigits(dashboard.expiringContracts)} قرارداد نزدیک پایان`,
      caption: "میز کار · قراردادها",
      href: "/workspace/contracts",
      scope: "workspace",
      weight: 58,
    });
  }
  return {
    scope: "workspace",
    available: true,
    metrics: [
      { label: "پروژه‌های جاری", value: count(dashboard.activeProjects), hint: "فعال", icon: "grid" },
      { label: "کارهای باز من", value: count(dashboard.myOpenTasks), hint: `${toPersianDigits(dashboard.tasksToday)} موعد امروز`, icon: "check" },
      { label: "در انتظار تأیید", value: count(dashboard.pendingApprovals), hint: "نیازمند تصمیم", icon: "bell" },
      { label: "موعدهای پیش‌رو", value: count(dashboard.upcomingDeadlines), hint: "در افق کاری", icon: "calendar" },
    ],
    chart: barChart(
      "پیشرفت کارها",
      "وضعیت همین لحظهٔ میز کار",
      [
        { label: "باز", value: dashboard.myOpenTasks },
        { label: "امروز", value: dashboard.tasksToday },
        { label: "تأیید", value: dashboard.pendingApprovals },
        { label: "عقب‌افتاده", value: dashboard.overdueTasks },
      ],
      "هر عدد از نمای میز کار خوانده شده و به همان صفحه وصل است.",
    ),
    insight:
      dashboard.overdueTasks > 0
        ? {
            title: "وظیفه‌های عقب‌افتاده را امروز تعیین تکلیف کنید",
            body: "شمارش از موعدهای واقعی میز کار آمده است.",
          }
        : {
            title: `${toPersianDigits(dashboard.activeProjects)} پروژهٔ جاری دارید`,
            body: "پروژه‌ها، وظایف و تأییدها از یک نمای واحد خوانده می‌شوند.",
          },
    alerts,
    attention:
      dashboard.overdueTasks + dashboard.pendingApprovals + dashboard.expiringContracts,
  };
}

function buildRollup(
  scopes: Record<DashboardScope, DashboardScopeData>,
  sales: { salesRial: number; orders: number; points: DashboardChartPoint[] } | null,
  previousSales: { salesRial: number; orders: number; points: DashboardChartPoint[] } | null,
  periodLabel: string,
): DashboardScopeData {
  const available = (["accounting", "crm", "growth", "website", "workspace"] as const)
    .map((scope) => scopes[scope])
    .filter((scope) => scope.available);
  const alerts = available
    .flatMap((scope) => scope.alerts)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);
  const attention = available.reduce((sum, scope) => sum + scope.attention, 0);
  const crm = scopes.crm.available ? scopes.crm.metrics[0]?.value : null;
  const accountingAvailable = scopes.accounting.available;
  const topAlert = alerts[0];

  return {
    scope: "all",
    available: available.length > 0,
    reason: available.length > 0 ? undefined : "empty",
    metrics: [
      {
        label: `فروش ${periodLabel}`,
        value: accountingAvailable ? money(String(sales?.salesRial ?? 0)) : { kind: "text", text: "—" },
        hint: accountingAvailable ? "سفارش‌های تکمیل‌شده" : "بدون دسترسی به حسابداری",
        icon: "wallet",
        unit: accountingAvailable ? "currency" : undefined,
        delta: sales && previousSales ? deltaFrom(sales.salesRial, previousSales.salesRial) : undefined,
      },
      {
        label: "سفارش‌های ثبت‌شده",
        value: accountingAvailable ? count(sales?.orders ?? 0) : { kind: "text", text: "—" },
        hint: accountingAvailable ? periodLabel : "بدون دسترسی به حسابداری",
        icon: "orders",
        unit: accountingAvailable ? "سفارش" : undefined,
        delta: sales && previousSales ? deltaFrom(sales.orders, previousSales.orders, "count") : undefined,
      },
      {
        label: "مشتریان ثبت‌شده",
        value: crm ?? { kind: "text", text: "—" },
        hint: crm ? "در ارتباط با مشتری" : "بدون دسترسی به ارتباط با مشتری",
        icon: "users",
        unit: crm ? "نفر" : undefined,
      },
      {
        label: "کارهای نیازمند توجه",
        value: available.length > 0 ? count(attention) : { kind: "text", text: "—" },
        hint: "از همهٔ برنامه‌ها",
        icon: "bell",
        unit: available.length > 0 ? "کار" : undefined,
        delta: available.length > 0 && attention > 0
          ? { direction: "flat", tone: "warn", text: `${toPersianDigits(attention)} مورد` }
          : undefined,
      },
    ],
    chart: sales
      ? {
          ...lineChart(
            "روند فروش و فعالیت",
            "سفارش‌های تکمیل‌شده · روز کاری شعبه",
            sales.points,
            "یک منبع برای نمودار و کارت فروش؛ اختلاف عددی ممکن نیست.",
          ),
          previousPoints: previousSales?.points,
        }
      : (available[0]?.chart ?? {
          kind: "empty",
          title: "داده‌ای برای نمایش نیست",
          subtitle: "دسترسی یا اتصال لازم است.",
          points: [],
          unit: "count",
        }),
    insight: topAlert
      ? { title: topAlert.title, body: `مهم‌ترین سیگنال این دوره: ${topAlert.caption}.` }
      : {
          title: "همهٔ برنامه‌ها آرام‌اند",
          body: "هیچ موردی در صف اقدام نیست؛ می‌توانید یک گزارش یا گفتگو را شروع کنید.",
        },
    alerts,
    attention,
  };
}

function buildHero(
  rollup: DashboardScopeData,
  sales: { salesRial: number; orders: number } | null,
  periodLabel: string,
  topAlert: DashboardAlert | undefined,
): DashboardHomeData["hero"] {
  const summary =
    sales && sales.orders > 0
      ? `${toPersianDigits(sales.orders)} سفارش در ${periodLabel} ثبت شده است و ${toPersianDigits(rollup.attention)} کار نیازمند تصمیم است.`
      : rollup.attention > 0
        ? `${toPersianDigits(rollup.attention)} کار نیازمند تصمیم است؛ داشبورد همان‌ها را در صف اقدام آورده است.`
        : "برای شروع، یک فروش ثبت کنید، یک مشتری اضافه کنید یا سایتی بسازید.";
  return {
    summary,
    signalTitle: topAlert?.title ?? "سیگنال مهم امروز",
    signalBody:
      topAlert?.caption ??
      "با انتخاب هر برنامه، همان سیگنال‌های واقعی در کارت‌ها و صف اقدام نمایش داده می‌شوند.",
    signalHref: topAlert?.href ?? "/accounting/overview",
    signalScope: topAlert?.scope ?? "accounting",
  };
}

export interface BuildDashboardHomeInput {
  session: SessionPayload;
  permissions: ReadonlySet<Permission>;
  period: DashboardPeriod;
}

export async function buildDashboardHome(input: BuildDashboardHomeInput): Promise<DashboardHomeData> {
  // The dashboard is also rendered by a Server Component, where no HTTP
  // `withTenantScope` wrapper exists. Every read below touches RLS-protected
  // tables, so the service owns the explicit scope instead of trusting its
  // caller to remember it. Nesting inside the API route's scope is harmless.
  return withTenant(
    input.session.businessId,
    () => buildDashboardHomeInScope(input),
    { locationId: input.session.locationId, userId: input.session.sub },
  );
}

async function buildDashboardHomeInScope({
  session,
  permissions,
  period,
}: BuildDashboardHomeInput): Promise<DashboardHomeData> {
  const today = await businessToday(session.businessId);
  const window = dashboardPeriodWindow(today, period);
  const previousWindow = dashboardPreviousPeriodWindow(today, period);
  const can = (scope: DashboardScope) => {
    const permission = PERMISSION_SCOPE[scope];
    return !permission || permissions.has(permission);
  };

  const activeLocation = await resolveActiveLocation(session).catch(() => null);
  const activeLocationId = activeLocation?.id ?? null;

  const salesPromise = can("accounting")
    ? salesSeries(session.businessId, window.from, window.to, activeLocationId).catch(() => null)
    : Promise.resolve(null);
  const previousSalesPromise = can("accounting")
    ? salesSeries(session.businessId, previousWindow.from, previousWindow.to, activeLocationId).catch(() => null)
    : Promise.resolve(null);
  const recentSalesPromise = can("accounting")
    ? salesSeries(session.businessId, shiftIsoDate(today, -1), today, activeLocationId).catch(() => null)
    : Promise.resolve(null);

  const [businessRows, sales, previousSales, recentSales, accounting, crm, growth, website, workspace] = await Promise.all([
    query<{ name: string }>("SELECT name FROM businesses WHERE id = $1", [session.businessId]),
    salesPromise,
    previousSalesPromise,
    recentSalesPromise,
    can("accounting")
      ? Promise.all([salesPromise, previousSalesPromise])
          .then(([salesResult, previousResult]) => salesResult
            ? accountingScope(
              session,
              permissions,
              window.from,
              window.to,
              window.label,
              activeLocationId,
              salesResult,
              previousResult,
            )
            : emptyScope("accounting", "error"))
          .catch(() => emptyScope("accounting", "error"))
      : Promise.resolve(emptyScope("accounting", "permission")),
    can("crm")
      ? crmOverview(session.businessId)
          .then((overview) => crmScope(overview))
          .catch(() => emptyScope("crm", "error"))
      : Promise.resolve(emptyScope("crm", "permission")),
    can("growth")
      ? growthOverviewForSession(session)
          .then((overview) => growthScope(redactGrowthOverview(overview, permissions)))
          .catch(() => emptyScope("growth", "error"))
      : Promise.resolve(emptyScope("growth", "permission")),
    can("website")
      ? Promise.all([
          permissions.has(PERMISSIONS.cmsView)
            ? withTimeout(cmsWebsiteOverview(session.businessId), 4500).catch(() => null)
            : Promise.resolve(null),
          query<{ count: string }>(
            `SELECT count(*)::text AS count FROM integration_connections
              WHERE business_id = $1 AND provider = 'woocommerce' AND deleted_at IS NULL`,
            [session.businessId],
          )
            .then(({ rows }) => numberFrom(rows[0]?.count))
            .catch(() => 0),
        ])
          .then(([cmsResult, wpStores]) => {
            const facts =
              cmsResult && cmsResult.ok
                ? {
                    pages: cmsResult.data.pages.filter((page) => page._status === "published" || page.publishedAt).length,
                    posts: cmsResult.data.posts.filter((post) => post._status === "published" || post.publishedAt).length,
                    products: cmsResult.data.products.length,
                    pendingOrders: cmsResult.data.orders.filter(
                      (order) => cmsResult.data.orderInbox[order.id]?.status === "pending",
                    ).length,
                    drafts:
                      cmsResult.data.pages.filter((page) => page._status === "draft").length +
                      cmsResult.data.posts.filter((post) => post._status === "draft").length,
                  }
                : null;
            const cmsReadFailed =
              permissions.has(PERMISSIONS.cmsView) &&
              (!cmsResult || (!cmsResult.ok && cmsResult.error !== "not_connected"));
            return websiteScope(facts, wpStores, cmsReadFailed);
          })
          .catch(() => emptyScope("website", "error"))
      : Promise.resolve(emptyScope("website", "permission")),
    can("workspace")
      ? workspaceAccessFor(session.businessId, permissions)
          .then(async (access) => {
            if (!access.available) return emptyScope("workspace", "permission");
            const owner: WorkspaceOwner = {
              businessId: session.businessId,
              actorUserId: session.sub,
              access: workspaceAccessFlags(permissions),
            };
            return workspaceScope(await getWorkspaceDashboard(owner));
          })
          .catch(() => emptyScope("workspace", "error"))
      : Promise.resolve(emptyScope("workspace", "permission")),
  ]);

  const scopes: Record<DashboardScope, DashboardScopeData> = {
    all: emptyScope("all", "empty"),
    accounting,
    crm,
    growth,
    website,
    workspace,
  };
  const rollup = buildRollup(scopes, sales, previousSales, window.label);
  scopes.all = rollup;

  const availableScopes: DashboardScope[] = [
    ...(rollup.available ? (["all"] as const) : []),
    ...(["accounting", "crm", "growth", "website", "workspace"] as const).filter(
      (scope) => scopes[scope].available,
    ),
  ];
  const apps = (["accounting", "crm", "growth", "website", "workspace"] as const)
    .filter((scope) => can(scope))
    .map((scope) => ({ scope, ...APP_LINKS[scope] }));
  const topAlert = rollup.alerts[0];
  const todayRow = recentSales?.days.find((day) => day.date === today);
  const yesterdayRow = recentSales?.days.find((day) => day.date === shiftIsoDate(today, -1));
  const todaySalesRial = todayRow?.salesRial ?? 0;
  const yesterdaySalesRial = yesterdayRow?.salesRial ?? 0;
  const todayOrders = todayRow?.orders ?? 0;
  const yesterdayOrders = yesterdayRow?.orders ?? 0;
  const todayData: DashboardToday = {
    available: can("accounting") && recentSales !== null,
    businessDate: today,
    salesRial: String(todaySalesRial),
    orders: todayOrders,
    previousSalesRial: String(yesterdaySalesRial),
    previousOrders: yesterdayOrders,
    salesDelta: deltaFrom(todaySalesRial, yesterdaySalesRial),
    ordersDelta: deltaFrom(todayOrders, yesterdayOrders, "count"),
  };

  return {
    businessName: businessRows.rows[0]?.name?.trim() || "کسب‌وکار",
    generatedAt: new Date().toISOString(),
    period,
    from: window.from,
    to: window.to,
    scopes,
    availableScopes,
    hero: buildHero(rollup, sales, window.label, topAlert),
    today: todayData,
    apps,
  };
}
