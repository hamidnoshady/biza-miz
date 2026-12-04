"use client";

/**
 * The unified dashboard home (`/dashboard`) — the V9 canvas.
 *
 * The server renders the first payload so the page arrives with real numbers,
 * and this component owns only presentation: scope tabs, the period switch
 * (which re-reads `/api/dashboard/home`), the customization drawer and the
 * AI dock. Every card is a projection of `DashboardHomeData`; no number is
 * recomputed here.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
  ActivityIcon,
  ArrowLeftIcon,
  BellIcon,
  CalendarDaysIcon,
  ChartNoAxesCombinedIcon,
  CheckCircle2Icon,
  Globe2Icon,
  LayoutGridIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  UsersIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { PageShell, LoadingSkeleton } from "@/app/dashboard/page-chrome";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import {
  DASHBOARD_PERIOD_LABELS,
  DASHBOARD_SCOPE_LABELS,
  type DashboardChart,
  type DashboardHomeData,
  type DashboardIcon,
  type DashboardMetric,
  type DashboardMetricValue,
  type DashboardPeriod,
  type DashboardScope,
} from "@/lib/dashboard-home-shared";
import { DASHBOARD_CUSTOMIZE_EVENT } from "@/lib/dashboard-events";
import { DashboardAiDock } from "./dashboard-ai-dock";
import styles from "./dashboard-home.module.css";

const ICONS: Record<DashboardIcon, typeof WalletIcon> = {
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

const SECTION_LABELS: Record<string, string> = {
  chart: "نمودار و تحلیل",
  priorities: "موارد نیازمند اقدام",
  apps: "دسترسی به برنامه‌ها",
  steps: "چرخهٔ داده تا اقدام",
};

const HIDDEN_SECTIONS_KEY = "biza:dashboard:v9:hidden-sections";

function MetricValue({ value }: { value: DashboardMetricValue }) {
  const money = useMoney();
  switch (value.kind) {
    case "money":
      return <>{money.formatText(value.rial)}</>;
    case "percent":
      return <>{toPersianDigits(value.percent.toFixed(1))}٪</>;
    case "text":
      return <>{value.text}</>;
    default:
      return <>{toPersianDigits(Math.round(value.count).toLocaleString("en-US"))}</>;
  }
}

function metricQuestion(metric: DashboardMetric): string {
  return `«${metric.label}» را با داده‌های همین داشبورد توضیح بده و یک اقدام پیشنهادی بنویس.`;
}

function ChartView({ chart, onAsk }: { chart: DashboardChart; onAsk: (text: string) => void }) {
  const money = useMoney();
  const max = chart.points.reduce((value, point) => Math.max(value, point.value), 0);

  if (chart.kind === "empty" || chart.points.length === 0 || max <= 0) {
    return (
      <div className={styles.emptyChart}>
        <SparklesIcon size={24} aria-hidden="true" />
        <strong>{chart.kind === "empty" ? chart.title : "هنوز داده‌ای برای این نمودار نیست"}</strong>
        <span>{chart.emptyText ?? chart.subtitle}</span>
      </div>
    );
  }

  if (chart.kind === "bars") {
    const barMax = chart.points.reduce((value, point) => Math.max(value, point.value), 0) || 1;
    return (
      <>
        <div className={styles.bars} role="list" aria-label={chart.title}>
          {chart.points.map((point) => (
            <div className={styles.barRow} role="listitem" key={`${point.label}-${point.value}`}>
              <span>{point.label}</span>
              <span className={styles.barTrack}>
                <i
                  className={styles.barFill}
                  style={{ width: `${Math.max(2, (point.value / barMax) * 100)}%` }}
                />
              </span>
              <strong className={styles.barValue}>{toPersianDigits(point.value.toLocaleString("en-US"))}</strong>
            </div>
          ))}
        </div>
        {chart.note ? (
          <div className={styles.chartNote}>
            <SparklesIcon size={14} aria-hidden="true" />
            <span>{chart.note}</span>
            <button type="button" className={styles.askLink} onClick={() => onAsk(`این نمودار «${chart.title}» را تحلیل کن.`)}>
              تحلیل <ArrowLeftIcon size={12} />
            </button>
          </div>
        ) : null}
      </>
    );
  }

  const width = 520;
  const height = 167;
  const left = 20;
  const right = 500;
  const top = 24;
  const bottom = 145;
  const span = Math.max(1, chart.points.length - 1);
  const points = chart.points.map((point, index) => {
    const x = chart.points.length === 1 ? (left + right) / 2 : left + (index / span) * (right - left);
    const ratio = max > 0 ? point.value / max : 0;
    const y = bottom - ratio * (bottom - top);
    return { ...point, x, y };
  });
  const polyline = points.map((point) => `${point.x},${point.y}`).join(" ");
  const area = `M${points[0]!.x} ${bottom + 17} L${points.map((point) => `${point.x} ${point.y}`).join(" L")} L${points[points.length - 1]!.x} ${bottom + 17} Z`;
  const last = points[points.length - 1];

  return (
    <>
      <div className={styles.chartLegend}>نمودار واقعی · دادهٔ همین دوره</div>
      <svg
        className={styles.chartSvg}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={chart.title}
      >
        <defs>
          <linearGradient id="dashboard-chart-fill" x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="#53ad83" stopOpacity=".25" />
            <stop offset="1" stopColor="#53ad83" stopOpacity=".005" />
          </linearGradient>
        </defs>
        <path d="M10 40H510 M10 80H510 M10 120H510 M10 160H510" fill="none" stroke="var(--line)" strokeDasharray="4 6" />
        <path d={area} fill="url(#dashboard-chart-fill)" />
        <polyline className={styles.chartLine} points={polyline} fill="none" strokeWidth="3.3" strokeLinecap="round" strokeLinejoin="round" />
        {points.map((point, index) => (
          <circle
            className={styles.chartDot}
            key={`${point.label}-${index}`}
            cx={point.x}
            cy={point.y}
            r={index === points.length - 1 ? 5 : 3}
            stroke="var(--paper)"
            strokeWidth="2"
          >
            <title>{`${point.label}: ${chart.unit === "money" ? money.formatText(String(Math.round(point.value))) : toPersianDigits(point.value.toLocaleString("en-US"))}`}</title>
          </circle>
        ))}
      </svg>
      <div className={styles.chartFooter}>
        <span>{points[0]?.label}</span>
        <span>{last ? money.formatText(String(Math.round(max))) : ""}</span>
        <span>{last?.label}</span>
      </div>
      {chart.note ? (
        <div className={styles.chartNote}>
          <SparklesIcon size={14} aria-hidden="true" />
          <span>{chart.note}</span>
          <button type="button" className={styles.askLink} onClick={() => onAsk("روند نمودار داشبورد را برای من تحلیل کن.")}>
            تحلیل <ArrowLeftIcon size={12} />
          </button>
        </div>
      ) : null}
    </>
  );
}

export function DashboardHome({ initial }: { initial: DashboardHomeData }) {
  const [data, setData] = useState(initial);
  const [period, setPeriod] = useState<DashboardPeriod>(initial.period);
  const [scope, setScope] = useState<DashboardScope>("all");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [hiddenSections, setHiddenSections] = useState<string[]>([]);
  const [askRequest, setAskRequest] = useState<{ id: number; text: string } | null>(null);
  const askSeq = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(HIDDEN_SECTIONS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as unknown;
        if (Array.isArray(parsed)) setHiddenSections(parsed.filter((item): item is string => typeof item === "string"));
      }
    } catch {
      // Display preference only; a refused storage read changes nothing.
    }
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCustomizeOpen(false);
    };
    const onCustomize = () => setCustomizeOpen(true);
    document.addEventListener("keydown", onKey);
    window.addEventListener(DASHBOARD_CUSTOMIZE_EVENT, onCustomize);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener(DASHBOARD_CUSTOMIZE_EVENT, onCustomize);
    };
  }, []);

  useEffect(() => {
    if (!data.availableScopes.includes(scope)) setScope("all");
  }, [data.availableScopes, scope]);

  const refresh = useCallback(
    async (nextPeriod: DashboardPeriod) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`/api/dashboard/home?period=${nextPeriod}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as {
          home?: DashboardHomeData;
          message?: string;
        };
        if (!response.ok || !payload.home) {
          throw new Error(payload.message ?? "dashboard_home_failed");
        }
        setData(payload.home);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "dashboard_home_failed");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  function changePeriod(nextPeriod: DashboardPeriod) {
    setPeriod(nextPeriod);
    void refresh(nextPeriod);
  }

  function toggleSection(section: string, visible: boolean) {
    setHiddenSections((current) => {
      const next = visible ? current.filter((item) => item !== section) : [...current, section];
      try {
        window.localStorage.setItem(HIDDEN_SECTIONS_KEY, JSON.stringify(next));
      } catch {
        // Optional preference.
      }
      return next;
    });
  }

  function ask(text: string) {
    askSeq.current += 1;
    setAskRequest({ id: askSeq.current, text });
  }

  const active = data.scopes[scope] ?? data.scopes.all;
  const periodApplies = scope === "all" || scope === "accounting";
  const periodLabel = DASHBOARD_PERIOD_LABELS[period];
  const sectionNote =
    scope === "all"
      ? "فروش و نمودار در بازهٔ انتخابی؛ شمارنده‌های مشتری و کار، وضعیت همین لحظه‌اند."
      : scope === "accounting"
        ? "همهٔ اعداد این حوزه در بازهٔ انتخابی خوانده می‌شوند."
        : "این حوزه تصویر لحظه‌ای است؛ بازهٔ گزارش فقط روی فروش و نمودار حسابداری اثر دارد.";
  const scopeOptions = useMemo(() => {
    const available = data.availableScopes.filter((item) => item !== "all");
    return ["all" as DashboardScope, ...available];
  }, [data.availableScopes]);
  const hidden = (key: string) => hiddenSections.includes(key);
  const updatedAt = useMemo(() => {
    const date = new Date(data.generatedAt);
    return Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" });
  }, [data.generatedAt]);
  const businessDate = formatJalali(data.to, { withMonthName: true });

  return (
    <PageShell className="h-full">
      <div className={styles.home}>
        <div className={styles.canvas}>
        <header className={styles.pageHeading}>
          <div>
            <div className={styles.eyebrow}>
              <span className={styles.dot} /> فضای کاری با دستیار در متن داشبورد
            </div>
            <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
              یک نگاه به کسب‌وکار، یک گفتگو برای تصمیم‌گیری
            </h1>
            <p>داده‌ها و دستیار کنار یکدیگر نیستند؛ بخشی از یک تجربهٔ کاری‌اند.</p>
          </div>
          <div className={styles.pageActions}>
            <span className={styles.updated}>
              {businessDate} · {updatedAt ? `آخرین به‌روزرسانی ${updatedAt}` : "به‌روزرسانی تازه"}
            </span>
            <button
              type="button"
              className={styles.button}
              onClick={() => void refresh(period)}
              disabled={loading}
              aria-label="تازه‌سازی داشبورد"
            >
              <RefreshCwIcon size={14} /> تازه‌سازی
            </button>
            <button type="button" className={styles.button} onClick={() => setCustomizeOpen(true)}>
              <SlidersHorizontalIcon size={14} /> تنظیم داشبورد
            </button>
          </div>
        </header>

        {error ? (
          <div className={styles.errorBox} role="alert">
            <span>خواندن داده‌های تازه ممکن نشد؛ اعداد قبلی نمایش داده می‌شوند.</span>
            <button type="button" className={styles.button} onClick={() => void refresh(period)}>
              تلاش دوباره
            </button>
          </div>
        ) : null}
        {loading ? (
          <LoadingSkeleton rows={1} compact className="mt-2" label="در حال به‌روزرسانی داشبورد" />
        ) : null}

        <section className={styles.hero} aria-label="خلاصهٔ هوشمند">
          <div className={styles.heroContent}>
            <div>
              <div className={styles.heroKicker}>
                <span className={styles.heroStar}>
                  <SparklesIcon size={15} />
                </span>
                خلاصهٔ هوشمند روز · {data.businessName}
              </div>
              <h2>
                امروز فقط اعداد مهم نیستند؛ <em>اقدام بعدی</em> مهم‌تر است.
              </h2>
              <p>{data.hero.summary}</p>
              <div className={styles.heroActions}>
                <button type="button" onClick={() => ask("امروز روی چه موضوعی اولویت بگذارم؟")}>
                  ✧ اولویت‌های امروز
                </button>
                <button type="button" onClick={() => ask("فروش و هزینه‌های این دوره را تحلیل کن")}>
                  ✧ تحلیل مالی
                </button>
                <button type="button" onClick={() => ask("وضعیت مشتریان را بررسی کن")}>
                  ✧ وضعیت مشتریان
                </button>
              </div>
            </div>
            <div className={styles.briefSide}>
              <div className={styles.briefCap}>✦ سیگنال مهم امروز</div>
              <h3>{data.hero.signalTitle}</h3>
              <p>{data.hero.signalBody}</p>
              <Link className={styles.briefLink} href={data.hero.signalHref}>
                مشاهدهٔ مسیر <ArrowLeftIcon size={12} />
              </Link>
            </div>
          </div>
        </section>

        <div className={styles.sectionHead}>
          <div>
            <h2>
              <ActivityIcon size={16} style={{ color: "var(--green)" }} /> نبض کسب‌وکار{" "}
              <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                {loading ? "در حال به‌روزرسانی" : periodApplies ? periodLabel : "تصویر لحظه‌ای"}
              </span>
            </h2>
            <p>{DASHBOARD_SCOPE_LABELS[scope]} · دادهٔ واقعی برنامه‌ها</p>
            <p className={styles.sectionNote}>{sectionNote}</p>
          </div>
          <div className={styles.sectionActions}>
            <label>
              <span className={styles.visuallyHidden}>بازهٔ گزارش</span>
              <select
                className={styles.periodSelect}
                value={period}
                onChange={(event) => changePeriod(event.target.value as DashboardPeriod)}
                disabled={!periodApplies}
                title={periodApplies ? "بازهٔ گزارش" : "این حوزه تصویر لحظه‌ای است"}
                aria-label="بازهٔ گزارش"
              >
                <option value="today">{DASHBOARD_PERIOD_LABELS.today}</option>
                <option value="week">{DASHBOARD_PERIOD_LABELS.week}</option>
                <option value="month">{DASHBOARD_PERIOD_LABELS.month}</option>
              </select>
            </label>
          </div>
        </div>

        <div className={styles.scopeTabs} role="tablist" aria-label="حوزهٔ داده">
          {scopeOptions.map((item) => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={scope === item}
              className={`${styles.tabButton} ${scope === item ? styles.tabButtonActive : ""}`}
              onClick={() => setScope(item)}
            >
              {DASHBOARD_SCOPE_LABELS[item]}
            </button>
          ))}
        </div>

        {active.available ? (
          <>
            <div className={styles.metricGrid}>
              {active.metrics.map((metric, index) => {
                const Icon = ICONS[metric.icon] ?? SparklesIcon;
                const stripes = ["#86bfa2", "#e2c38c", "#9fbaa7", "#e7b09a"];
                return (
                  <article
                    className={styles.metric}
                    key={metric.label}
                    style={{ "--stripe": stripes[index % stripes.length] } as CSSProperties}
                  >
                    <div className={styles.metricTop}>
                      <span>{metric.label}</span>
                      <span className={styles.metricIcon}>
                        <Icon size={16} aria-hidden="true" />
                      </span>
                    </div>
                    <div className={styles.metricNumber}>
                      <MetricValue value={metric.value} />
                    </div>
                    <div className={styles.metricFoot}>
                      <span>{metric.hint}</span>
                      <button type="button" className={styles.askLink} onClick={() => ask(metricQuestion(metric))}>
                        <SparklesIcon size={12} /> بپرس
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            <div className={styles.insight}>
              <div className={styles.insightSymbol}>
                <SparklesIcon size={17} />
              </div>
              <div className={styles.insightText}>
                <strong>{active.insight.title}</strong>
                <p>{active.insight.body}</p>
              </div>
              <button type="button" onClick={() => ask("برای سیگنال امروز برنامه اقدام بنویس")}>
                برنامهٔ اقدام <ArrowLeftIcon size={13} />
              </button>
            </div>

            {!hidden("chart") || !hidden("priorities") ? (
              <div className={styles.panels}>
                {!hidden("chart") ? (
                  <section className={styles.panel} aria-label="نمودار دوره">
                    <div className={styles.panelHead}>
                      <div>
                        <h3>{active.chart.title}</h3>
                        <p>{active.chart.subtitle}</p>
                      </div>
                      <button
                        type="button"
                        className={`${styles.button} ${styles.buttonSoft}`}
                        onClick={() => ask(`این نمودار «${active.chart.title}» را تحلیل کن.`)}
                      >
                        <SparklesIcon size={13} /> تحلیل
                      </button>
                    </div>
                    <div className={styles.panelBody}>
                      <ChartView chart={active.chart} onAsk={ask} />
                    </div>
                  </section>
                ) : null}

                {!hidden("priorities") ? (
                  <section className={styles.panel} aria-label="اولویت‌های قابل اقدام">
                    <div className={styles.panelHead}>
                      <div>
                        <h3>اولویت‌های قابل اقدام</h3>
                        <p>هر مورد به صفحهٔ اصلی داده وصل است</p>
                      </div>
                      <span className={`${styles.badge} ${styles.badgeCream}`}>
                        {active.alerts.length ? `${toPersianDigits(active.alerts.length)} سیگنال` : "بدون سیگنال"}
                      </span>
                    </div>
                    <div className={styles.priorityList}>
                      {active.alerts.length === 0 ? (
                        <p className={styles.emptyList}>مورد فوری‌ای در این حوزه ثبت نشده است.</p>
                      ) : (
                        active.alerts.map((alert, index) => (
                          <div className={styles.priority} key={`${alert.title}-${index}`}>
                            <div className={styles.priorityNumber}>{toPersianDigits(index + 1)}</div>
                            <div className={styles.priorityBody}>
                              <strong>{alert.title}</strong>
                              <p>{alert.caption}</p>
                            </div>
                            <Link className={styles.priorityButton} href={alert.href}>
                              بررسی <ArrowLeftIcon size={12} />
                            </Link>
                          </div>
                        ))
                      )}
                    </div>
                    <div className={styles.priorityFooter}>
                      <span>از داده‌های تأییدشدهٔ همین داشبورد</span>
                      <button
                        type="button"
                        className={`${styles.button} ${styles.buttonSoft}`}
                        onClick={() => ask("کارهای مهم را بر اساس تأثیر مرتب کن")}
                      >
                        ✧ اولویت‌بندی
                      </button>
                    </div>
                  </section>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          <div className={styles.insight} style={{ marginTop: 14 }}>
            <div className={styles.insightSymbol}>
              <ShieldCheckIcon size={17} />
            </div>
            <div className={styles.insightText}>
              <strong>دادهٔ تأییدشده‌ای برای این حوزه در دسترس نیست</strong>
              <p>
                {active.reason === "permission"
                  ? "دسترسی این نقش به این برنامه فعال نیست؛ از مدیر کسب‌وکار بخواهید مجوز مناسب را بدهد."
                  : active.reason === "not_connected"
                    ? "برای نمایش داده، ابتدا اتصال این برنامه را از صفحهٔ خودش کامل کنید."
                    : active.reason === "empty"
                      ? "هنوز داده‌ای از برنامه‌های این کسب‌وکار خوانده نشده است؛ پس از ثبت اولین فروش یا مشتری، همین صفحه پر می‌شود."
                      : "خواندن منبع این حوزه ممکن نشد؛ هیچ عدد جایگزینی ساخته نمی‌شود."}
              </p>
            </div>
          </div>
        )}

        {!hidden("apps") || !hidden("steps") ? (
          <div className={styles.lowerGrid}>
            {!hidden("apps") ? (
              <section className={styles.panel} aria-label="برنامه‌ها">
                <div className={styles.panelHead}>
                  <div>
                    <h3>برنامه‌ها، بدون خروج از گفتگو</h3>
                    <p>آگاهی از وضعیت و حرکت مستقیم به صفحهٔ مرتبط</p>
                  </div>
                  <span className={`${styles.badge} ${styles.badgeNeutral}`}>
                    {toPersianDigits(data.apps.length)} حوزه
                  </span>
                </div>
                <div className={styles.panelBody}>
                  <div className={styles.appsGrid}>
                    {data.apps.map((app) => {
                      const Icon = ICONS[app.icon] ?? LayoutGridIcon;
                      return (
                        <Link className={styles.appCard} href={app.href} key={app.scope}>
                          <span className={styles.appIcon}>
                            <Icon size={16} aria-hidden="true" />
                          </span>
                          <span className={styles.appText}>
                            <strong>{app.label}</strong>
                            <p>{app.caption}</p>
                          </span>
                          <span className={styles.appArrow}>
                            <ArrowLeftIcon size={15} />
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              </section>
            ) : null}

            {!hidden("steps") ? (
              <section className={styles.panel} aria-label="از پرسش تا اجرا">
                <div className={styles.panelHead}>
                  <div>
                    <h3>از پرسش تا اجرا</h3>
                    <p>دستیار در مسیر کار می‌ماند، نه در یک پنجرهٔ جدا</p>
                  </div>
                  <SparklesIcon size={15} style={{ color: "var(--green)" }} />
                </div>
                <div className={styles.panelBody}>
                  <div className={styles.steps}>
                    {[
                      ["۱", "داده", "در همین صفحه", true],
                      ["۲", "توضیح", "پاسخ در جریان", false],
                      ["۳", "تصمیم", "با تأیید شما", false],
                      ["۴", "اقدام", "در برنامهٔ اصلی", false],
                    ].map(([number, name, sub, highlight]) => (
                      <div className={`${styles.step} ${highlight ? styles.stepHighlight : ""}`} key={String(name)}>
                        <span className={styles.stepCircle}>{number}</span>
                        <span className={styles.stepName}>{name}</span>
                        <span className={styles.stepSub}>{sub}</span>
                      </div>
                    ))}
                  </div>
                  <p className={styles.tinyNote}>
                    با انتخاب «بپرس» در هر کارت، توضیح در جریان همین داشبورد ظاهر می‌شود و زمینهٔ سؤال همراه آن باقی می‌ماند.
                  </p>
                  <button
                    type="button"
                    className={`${styles.button} ${styles.buttonSoft}`}
                    style={{ marginTop: 13 }}
                    onClick={() => ask("یک برنامه کوتاه برای بهتر شدن عملکرد کسب و کار پیشنهاد بده")}
                  >
                    <SparklesIcon size={13} /> یک برنامه پیشنهادی بساز
                  </button>
                </div>
              </section>
            ) : null}
          </div>
        ) : null}

        <div className={styles.footerNote}>
          <span>داده‌ها از APIهای مجاز هر برنامه خوانده می‌شوند؛ پس از هر تصمیم، تغییری بدون تأیید ثبت نمی‌شود.</span>
          <span>آخرین قرائت: {businessDate}</span>
        </div>
      </div>

      <DashboardAiDock scope={scope} askRequest={askRequest} />

      {customizeOpen ? (
        <>
          <div className={styles.overlay} onClick={() => setCustomizeOpen(false)} aria-hidden="true" />
          <aside className={styles.drawer} role="dialog" aria-modal="true" aria-labelledby="dashboard-customize-title">
            <div className={styles.drawerHeader}>
              <div>
                <h2 id="dashboard-customize-title">شخصی‌سازی داشبورد</h2>
                <p>بخش‌های همین صفحه را برای کاری که انجام می‌دهید تنظیم کنید.</p>
              </div>
              <button type="button" className={styles.iconButton} onClick={() => setCustomizeOpen(false)} aria-label="بستن">
                <XIcon size={16} />
              </button>
            </div>
            <div className={styles.drawerBody}>
              <div className={styles.helpText}>
                این تنظیم فقط نمای داشبورد را تغییر می‌دهد و در همین مرورگر نگه داشته می‌شود؛ داده‌ای حذف یا ثبت نمی‌شود.
              </div>
              <label className={styles.fieldLabel} htmlFor="dashboard-scope-select">
                حوزهٔ اولیه
              </label>
              <select
                id="dashboard-scope-select"
                className={styles.fieldSelect}
                value={scope}
                onChange={(event) => setScope(event.target.value as DashboardScope)}
              >
                {scopeOptions.map((item) => (
                  <option value={item} key={item}>
                    {DASHBOARD_SCOPE_LABELS[item]}
                  </option>
                ))}
              </select>
              <h3 style={{ margin: "18px 0 11px", fontSize: 12 }}>بخش‌های صفحه</h3>
              {Object.entries(SECTION_LABELS).map(([key, label]) => (
                <label className={styles.checkRow} key={key}>
                  <div>
                    <strong>{label}</strong>
                    <p>نمایش در یک صفحه در کنار دستیار</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={!hidden(key)}
                    onChange={(event) => toggleSection(key, event.target.checked)}
                  />
                </label>
              ))}
            </div>
            <div className={styles.drawerFooter}>
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  setHiddenSections([]);
                  try {
                    window.localStorage.removeItem(HIDDEN_SECTIONS_KEY);
                  } catch {
                    // Optional preference.
                  }
                }}
              >
                بازنشانی
              </button>
              <button type="button" className={`${styles.button} ${styles.buttonFilled}`} onClick={() => setCustomizeOpen(false)}>
                اعمال تغییرات
              </button>
            </div>
          </aside>
        </>
      ) : null}
      </div>
    </PageShell>
  );
}
