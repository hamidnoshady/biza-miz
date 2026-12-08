"use client";

/**
 * V18 dashboard.
 *
 * Every figure is a projection of `DashboardHomeData` — the same
 * `/api/dashboard/home` payload the V16 canvas renders. The period control
 * re-reads that endpoint; the chart, KPI deltas, attention queue and app tiles
 * all come from the response. There is no local KPI, no sample series and no
 * invented alert.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ActivityIcon,
  ArrowLeftIcon,
  BellIcon,
  CalendarDaysIcon,
  ChartAreaIcon,
  ChartColumnIcon,
  ChartNoAxesCombinedIcon,
  CheckCircle2Icon,
  Globe2Icon,
  LayoutGridIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UsersIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { BizamizSalesChart, formatCompactNumber } from "@/components/charts/bizamiz-chart";
import { api } from "@/app/dashboard/ui";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import {
  DASHBOARD_PERIOD_LABELS,
  type DashboardAlert,
  type DashboardChart,
  type DashboardHomeData,
  type DashboardIcon,
  type DashboardMetric,
  type DashboardMetricDelta,
  type DashboardMetricValue,
  type DashboardPeriod,
  type DashboardScope,
} from "@/lib/dashboard-home-shared";
import { AI_ASK_EVENT, DASHBOARD_FOCUS_EVENT } from "@/lib/dashboard-events";

const METRIC_ICONS: Record<DashboardIcon, LucideIcon> = {
  wallet: WalletIcon,
  orders: ReceiptTextIcon,
  users: UsersIcon,
  bell: BellIcon,
  chart: ChartNoAxesCombinedIcon,
  pulse: ActivityIcon,
  globe: Globe2Icon,
  grid: LayoutGridIcon,
  check: CheckCircle2Icon,
  calendar: CalendarDaysIcon,
  shield: ShieldCheckIcon,
};

const APP_ICONS: Record<DashboardIcon, LucideIcon> = METRIC_ICONS;

const SCOPE_ICONS: Record<DashboardScope, LucideIcon> = {
  all: LayoutGridIcon,
  accounting: WalletIcon,
  crm: UsersIcon,
  growth: ChartNoAxesCombinedIcon,
  website: Globe2Icon,
  workspace: LayoutGridIcon,
};

function metricValue(value: DashboardMetricValue, money: ReturnType<typeof useMoney>) {
  switch (value.kind) {
    case "money":
      return money.formatText(value.rial, { withUnit: false });
    case "percent":
      return `${toPersianDigits(value.percent.toFixed(1))}٪`;
    case "text":
      return value.text;
    default:
      return toPersianDigits(Math.round(value.count).toLocaleString("en-US"));
  }
}

function unitFor(metric: DashboardMetric, money: ReturnType<typeof useMoney>): string {
  if (!metric.unit) return "";
  if (metric.unit === "currency") return money.unitLabel;
  return metric.unit;
}

function toneClass(delta: DashboardMetricDelta | undefined): string {
  if (!delta) return "";
  if (delta.tone === "positive") return "is-success";
  if (delta.tone === "negative") return "is-danger";
  if (delta.tone === "warn") return "is-warn";
  return "";
}

function alertTone(alert: DashboardAlert): string {
  if (alert.weight >= 80) return "is-danger";
  if (alert.weight >= 60) return "is-warn";
  return "is-success";
}

function ask(text: string) {
  window.dispatchEvent(new CustomEvent(AI_ASK_EVENT, { detail: { text } }));
}

export function V18Dashboard({ initial }: { initial: DashboardHomeData }) {
  const money = useMoney();
  const [data, setData] = useState(initial);
  const [period, setPeriod] = useState<DashboardPeriod>(initial.period);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [chartType, setChartType] = useState<"area" | "bar">("area");
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async (nextPeriod: DashboardPeriod) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    const result = await api<{ home?: DashboardHomeData }>(`/api/dashboard/home?period=${nextPeriod}`, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (controller.signal.aborted) return;
    if (!result.ok || !result.data.home) {
      setLoading(false);
      setError("دریافت دادهٔ داشبورد ناموفق بود. دوباره تلاش کنید.");
      return;
    }
    setData(result.data.home);
    setPeriod(nextPeriod);
    setLoading(false);
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  // A branch switch (or a server refresh) sends a fresh `initial`; the client
  // period fetch must not pin the previous branch's numbers.
  useEffect(() => {
    setData(initial);
    setPeriod(initial.period);
  }, [initial]);

  const rollup = data.scopes.all;
  const chart = rollup.chart;
  const chartData = useMemo(
    () =>
      chart.points.map((point, index) => ({
        label: point.label,
        value: point.value,
        previous: chart.previousPoints?.[index]?.value,
      })),
    [chart.points, chart.previousPoints],
  );
  const chartTotal = useMemo(
    () => chartData.reduce((sum, point) => sum + point.value, 0),
    [chartData],
  );
  const previousTotal = useMemo(
    () => chartData.reduce((sum, point) => sum + (point.previous ?? 0), 0),
    [chartData],
  );
  const growth =
    previousTotal > 0 ? Math.round(((chartTotal - previousTotal) / previousTotal) * 100) : null;
  const available = rollup.available;

  if (loading) {
    return <V18DashboardSkeleton />;
  }

  if (error) {
    return (
      <div className="v18-dashboard">
        <div className="v18-page-content">
          <V18PageHeader onRefresh={() => void load(period)} />
          <div className="v18-panel">
            <div className="v18-state-box is-error" role="alert">
              <span className="v18-state-icon">
                <ShieldCheckIcon size={18} aria-hidden="true" />
              </span>
              <strong>دریافت داده داشبورد ناموفق بود</strong>
              <p>اتصال به سرویس داشبورد برقرار نشد. می‌توانید دوباره تلاش کنید.</p>
              <button type="button" className="v18-btn" onClick={() => void load(period)}>
                <RefreshCwIcon size={14} aria-hidden="true" />
                تلاش دوباره
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="v18-dashboard">
      <div className="v18-page-content">
        <V18PageHeader onRefresh={() => void load(period)} />

        <section className="v18-hero" aria-label="خلاصه روز">
          <span className="v18-crosshair tr" aria-hidden="true">
            +
          </span>
          <span className="v18-crosshair tl" aria-hidden="true">
            +
          </span>
          <span className="v18-crosshair br" aria-hidden="true">
            +
          </span>
          <span className="v18-crosshair bl" aria-hidden="true">
            +
          </span>

          <div className="v18-hero-main">
            <div className="v18-hero-kicker">
              <span className="v18-hero-badge">
                <SparklesIcon size={12} aria-hidden="true" />
                خلاصه هوشمند
              </span>
              <span>{formatJalali(data.today.businessDate, { withMonthName: true })}</span>
            </div>
            <h2>{data.hero.signalTitle}</h2>
            <p>{data.hero.summary}</p>
            <div className="v18-hero-actions">
              <button
                type="button"
                className="v18-hero-btn is-primary"
                onClick={() => ask("اولویت‌های امروز را از داده‌های همین داشبورد تحلیل کن و برنامهٔ اقدام بده.")}
              >
                <SparklesIcon size={14} aria-hidden="true" />
                اولویت‌های امروز
              </button>
              <button
                type="button"
                className="v18-hero-btn"
                onClick={() => ask("روند فروش این دوره را تحلیل کن.")}
              >
                تحلیل فروش دوره
              </button>
              <button
                type="button"
                className="v18-hero-btn"
                onClick={() => ask("وضعیت مشتریان و پیگیری‌های CRM را خلاصه کن.")}
              >
                وضعیت مشتریان
              </button>
            </div>
          </div>

          <div className="v18-hero-side">
            <div className="v18-hero-stat">
              <small>فروش امروز</small>
              <strong>
                {data.today.available
                  ? money.formatText(data.today.salesRial, { withUnit: false })
                  : "—"}{" "}
                <i>{data.today.available ? money.unitLabel : ""}</i>
              </strong>
              {data.today.salesDelta ? (
                <span className="v18-hero-delta">
                  {data.today.salesDelta.direction === "down" ? "↓" : "↑"}{" "}
                  {data.today.salesDelta.text} نسبت به دیروز
                </span>
              ) : null}
            </div>
            <div className="v18-hero-divider" />
            <div className="v18-hero-kpis">
              <div>
                <b>{data.today.available ? toPersianDigits(data.today.orders) : "—"}</b>
                <span>سفارش امروز</span>
              </div>
              <div>
                <b>{rollup.available ? toPersianDigits(rollup.attention) : "—"}</b>
                <span>کار نیازمند توجه</span>
              </div>
            </div>
            <Link href={data.hero.signalHref} className="v18-hero-link">
              مشاهدهٔ سیگنال مهم
              <ArrowLeftIcon size={14} aria-hidden="true" />
            </Link>
          </div>
        </section>

        <div className="v18-section-head">
          <div>
            <h2>نبض کسب‌وکار</h2>
            <p>شاخص‌های کلیدی در بازهٔ انتخابی</p>
          </div>
          <div className="v18-seg" role="group" aria-label="انتخاب بازهٔ زمانی">
            {(["today", "week", "month"] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={period === value}
                onClick={() => {
                  if (value !== period) void load(value);
                }}
              >
                {DASHBOARD_PERIOD_LABELS[value]}
              </button>
            ))}
          </div>
        </div>

        <div className="v18-kpis">
          {rollup.metrics.slice(0, 4).map((metric) => (
            <V18Metric key={metric.label} metric={metric} money={money} />
          ))}
        </div>

        {!available ? (
          <div className="v18-panel" style={{ marginBottom: 24 }}>
            <div className="v18-state-box">
              <span className="v18-state-icon">
                <LayoutGridIcon size={18} aria-hidden="true" />
              </span>
              <strong>داده‌ای برای نمایش نیست</strong>
              <p>
                {rollup.reason === "permission"
                  ? "برای هیچ‌یک از برنامه‌های این حساب دسترسی خواندن ندارید."
                  : "در این بازه داده‌ای از برنامه‌ها ثبت نشده است."}
              </p>
            </div>
          </div>
        ) : (
          <div className="v18-panels">
            <section className="v18-panel" aria-labelledby="v18-sales-chart">
              <div className="v18-panel-head">
                <div>
                  <h3 id="v18-sales-chart">{chart.title}</h3>
                  <p>{chart.subtitle}</p>
                </div>
                <div className="v18-seg" role="group" aria-label="نوع نمودار">
                  <button
                    type="button"
                    aria-pressed={chartType === "area"}
                    onClick={() => setChartType("area")}
                  >
                    <ChartAreaIcon size={13} aria-hidden="true" />
                    منحنی
                  </button>
                  <button
                    type="button"
                    aria-pressed={chartType === "bar"}
                    onClick={() => setChartType("bar")}
                  >
                    <ChartColumnIcon size={13} aria-hidden="true" />
                    ستونی
                  </button>
                </div>
              </div>
              <div className="v18-panel-body">
                {chart.kind === "empty" || chartData.length === 0 ? (
                  <V18ChartEmpty chart={chart} money={money} />
                ) : (
                  <>
                    <div className="v18-chart-toolbar">
                      <div className="v18-chart-kicker">
                        <small>{period === "today" ? "فروش امروز" : "مجموع فروش بازه"}</small>
                        <div className="v18-chart-total">
                          {chart.unit === "money"
                            ? money.formatText(String(Math.round(chartTotal)), { withUnit: false })
                            : toPersianDigits(chartTotal.toLocaleString("en-US"))}
                          <small>{chart.unit === "money" ? money.unitLabel : "مورد"}</small>
                        </div>
                      </div>
                      {growth !== null ? (
                        <span className={`v18-pill ${growth >= 0 ? "is-success" : "is-danger"}`}>
                          {growth >= 0 ? "↑" : "↓"} {toPersianDigits(Math.abs(growth))}٪ نسبت به دورهٔ قبل
                        </span>
                      ) : null}
                    </div>
                    <div className="v18-chart-host">
                      <BizamizSalesChart
                        data={chartData}
                        type={chartType}
                        title={chart.title}
                        subtitle={chart.note}
                        ariaLabel="نمودار روند فروش"
                        height={264}
                        formatValue={(value) => money.formatText(String(Math.round(value)))}
                        formatAxis={(value) => formatCompactNumber(money.toInput(value))}
                        axisNote={`واحد محور: ${money.unitLabel}`}
                        emptyText={chart.emptyText}
                      />
                    </div>
                    <div className="v18-chart-meta">
                      <button
                        type="button"
                        className="v18-ask-link"
                        onClick={() => ask("روند فروش این دوره را تحلیل کن و علت تغییر نسبت به دورهٔ قبل را توضیح بده.")}
                      >
                        <SparklesIcon size={14} aria-hidden="true" />
                        تحلیل روند با دستیار
                      </button>
                    </div>
                  </>
                )}
              </div>
            </section>

            <V18Attention alerts={rollup.alerts} attention={rollup.attention} />
          </div>
        )}

        <div className="v18-lower">
          <section className="v18-panel">
            <div className="v18-panel-head">
              <div>
                <h3>برنامه‌ها، بدون خروج از گفتگو</h3>
                <p>ورود به هر برنامه با ناوبری اختصاصی همان حوزه</p>
              </div>
              <span className="v18-pill">
                <LayoutGridIcon size={12} aria-hidden="true" />
                {toPersianDigits(data.apps.length)} برنامه
              </span>
            </div>
            <div className="v18-panel-body">
              <div className="v18-app-tiles">
                {data.apps.map((app) => {
                  const Icon = APP_ICONS[app.icon] ?? LayoutGridIcon;
                  return (
                    <Link key={app.scope} href={app.href} className="v18-app-tile">
                      <span className="v18-tile-icon">
                        <Icon size={16} aria-hidden="true" />
                      </span>
                      <span className="v18-tile-copy">
                        <strong>{app.label}</strong>
                        <small>{app.caption}</small>
                      </span>
                      <ArrowLeftIcon size={14} aria-hidden="true" />
                    </Link>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="v18-panel">
            <div className="v18-panel-head">
              <div>
                <h3>از پرسش تا اجرا</h3>
                <p>دستیار در تمام صفحات پوسته همراه شماست</p>
              </div>
              <span className="v18-pill is-success">
                <SparklesIcon size={12} aria-hidden="true" />
                دستیار فعال
              </span>
            </div>
            <div className="v18-panel-body">
              <div className="v18-steps">
                {[
                  ["۱", "داده", "همین صفحه"],
                  ["۲", "تحلیل", "پاسخ شفاف"],
                  ["۳", "تصمیم", "با تأیید شما"],
                  ["۴", "اقدام", "در برنامه"],
                ].map(([step, title, caption]) => (
                  <div key={step} className="v18-step">
                    <div className="v18-step-bubble">{step}</div>
                    <p>{title}</p>
                    <small>{caption}</small>
                  </div>
                ))}
              </div>
              <p className="v18-muted" style={{ fontSize: 12.5 }}>
                تمام تحلیل‌ها متناسب با شعبهٔ فعال و بازهٔ انتخابی شما ساخته می‌شوند.
              </p>
              <button
                type="button"
                className="v18-btn is-soft"
                style={{ marginTop: 16 }}
                onClick={() => ask("بر اساس داده‌های همین داشبورد یک برنامهٔ اقدام پیشنهاد بده.")}
              >
                <SparklesIcon size={15} aria-hidden="true" />
                ساخت برنامهٔ پیشنهادی
              </button>
            </div>
          </section>
        </div>

        <footer className="v18-footer">
          <span>بیزامیز V18 · سیستم طراحی فنی و مینیمال</span>
          <span>{formatJalali(data.today.businessDate, { withMonthName: true })}</span>
        </footer>
      </div>
    </div>
  );
}

function V18PageHeader({ onRefresh }: { onRefresh: () => void }) {
  return (
    <div className="v18-page-header">
      <div>
        <div className="v18-page-eyebrow">
          <span className="v18-live-dot" aria-hidden="true" />
          فضای کاری یکپارچهٔ بیزامیز
        </div>
        <h1>داشبورد هوشمند</h1>
        <p>تصویر شفاف امروز کسب‌وکار، سیگنال‌های نیازمند اقدام و مسیر بعدی.</p>
      </div>
      <div className="v18-page-actions">
        <button
          type="button"
          className="v18-btn is-primary"
          onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_FOCUS_EVENT))}
        >
          <SparklesIcon size={15} aria-hidden="true" />
          گفتگو با دستیار
        </button>
        <button type="button" className="v18-btn" onClick={onRefresh}>
          <RefreshCwIcon size={15} aria-hidden="true" />
          تازه‌سازی
        </button>
      </div>
    </div>
  );
}

function V18Metric({
  metric,
  money,
}: {
  metric: DashboardMetric;
  money: ReturnType<typeof useMoney>;
}) {
  const Icon = METRIC_ICONS[metric.icon] ?? ChartNoAxesCombinedIcon;
  const unit = unitFor(metric, money);
  return (
    <article className="v18-kpi">
      <div className="v18-kpi-top">
        <span>{metric.label}</span>
        <span className="v18-kpi-ico">
          <Icon size={15} aria-hidden="true" />
        </span>
      </div>
      <div className="v18-kpi-mid">
        <div className="v18-kpi-value">
          {metricValue(metric.value, money)}
          {unit ? <small>{unit}</small> : null}
        </div>
      </div>
      <div className="v18-kpi-bottom">
        {metric.delta ? (
          <span className={`v18-pill ${toneClass(metric.delta)}`}>
            {metric.delta.direction === "down" ? "↓" : metric.delta.direction === "up" ? "↑" : "•"}{" "}
            {metric.delta.text}
          </span>
        ) : (
          <span className="v18-pill">—</span>
        )}
        <span className="v18-kpi-sub">{metric.hint}</span>
      </div>
    </article>
  );
}

function V18Attention({ alerts, attention }: { alerts: DashboardAlert[]; attention: number }) {
  return (
    <section className="v18-panel" aria-label="نیازمند توجه">
      <div className="v18-panel-head">
        <div>
          <h3>نیازمند توجه</h3>
          <p>اولویت‌های عملیاتی متصل به هر بخش</p>
        </div>
        <span className={`v18-pill ${attention > 0 ? "is-warn" : "is-success"}`}>
          <BellIcon size={12} aria-hidden="true" />
          {toPersianDigits(attention)} مورد
        </span>
      </div>

      {alerts.length === 0 ? (
        <div className="v18-state-box">
          <span className="v18-state-icon">
            <CheckCircle2Icon size={18} aria-hidden="true" />
          </span>
          <strong>موردی نیازمند توجه نیست</strong>
          <p>تمامی پیگیری‌ها، چک‌ها و وظایف این بازه بررسی شده‌اند.</p>
        </div>
      ) : (
        alerts.map((alert) => {
          const Icon = SCOPE_ICONS[alert.scope] ?? BellIcon;
          return (
            <div key={`${alert.scope}:${alert.href}:${alert.title}`} className="v18-priority-row">
              <span className={`v18-p-icon ${alertTone(alert)}`}>
                <Icon size={16} aria-hidden="true" />
              </span>
              <div className="v18-p-info">
                <strong>{alert.title}</strong>
                <p>{alert.caption}</p>
              </div>
              <Link href={alert.href} className="v18-p-link">
                بررسی ←
              </Link>
            </div>
          );
        })
      )}

      {alerts.length > 0 ? (
        <div className="v18-panel-foot">
          <button
            type="button"
            className="v18-btn is-soft"
            style={{ width: "100%" }}
            onClick={() => ask("این صف اقدام را اولویت‌بندی کن و برای هر مورد یک اقدام مشخص پیشنهاد بده.")}
          >
            <SparklesIcon size={15} aria-hidden="true" />
            اولویت‌بندی این فهرست با دستیار
          </button>
        </div>
      ) : null}
    </section>
  );
}

function V18ChartEmpty({ chart, money }: { chart: DashboardChart; money: ReturnType<typeof useMoney> }) {
  return (
    <div className="v18-state-box">
      <span className="v18-state-icon">
        <ChartNoAxesCombinedIcon size={18} aria-hidden="true" />
      </span>
      <strong>{chart.emptyText ?? "در این بازه فروشی ثبت نشده است"}</strong>
      <p>
        {chart.subtitle || `پس از ثبت اولین فاکتور، نمودار روند فروش همین‌جا رسم می‌شود.`}
      </p>
      <Link href="/accounting/pos" className="v18-btn is-soft">
        <ReceiptTextIcon size={14} aria-hidden="true" />
        ثبت فروش جدید
      </Link>
      <span className="v18-muted" style={{ fontSize: 10.5 }}>
        واحد پول: {money.unitLabel}
      </span>
    </div>
  );
}

function V18DashboardSkeleton() {
  return (
    <div className="v18-dashboard" aria-busy="true" aria-label="در حال بارگذاری داشبورد">
      <div className="v18-page-content">
        <div className="v18-page-header">
          <div style={{ width: "100%" }}>
            <div className="v18-skeleton" style={{ width: 180, height: 14, marginBottom: 10 }} />
            <div className="v18-skeleton" style={{ width: 260, maxWidth: "75vw", height: 28 }} />
          </div>
        </div>
        <div className="v18-skeleton" style={{ width: "100%", height: 260, marginBottom: 32 }} />
        <div className="v18-kpis">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="v18-kpi">
              <div className="v18-skeleton" style={{ width: "55%" }} />
              <div className="v18-skeleton" style={{ height: 26, width: "45%" }} />
              <div className="v18-skeleton" style={{ width: "72%" }} />
            </div>
          ))}
        </div>
        <div className="v18-panel" style={{ padding: 24 }}>
          <div className="v18-skeleton" style={{ width: "28%", marginBottom: 16 }} />
          <div className="v18-skeleton" style={{ height: 220 }} />
        </div>
      </div>
    </div>
  );
}
