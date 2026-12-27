"use client";

/**
 * The CRM app's management dashboard (Phase 36) — its «میز کار».
 *
 * Every number here comes from `/api/crm/overview`, which reads the same tables
 * the section screens write to and borrows the store-credit figure from the
 * ledger's own 2410 balance rather than recomputing it. The dashboard's job is
 * to make the state of the customer base legible at a glance and to be one tap
 * from the screen that acts on it.
 *
 * Two things it deliberately shows that a CRM usually hides:
 *
 * - **consent coverage**, next to the customer count. A base of 900 with 120
 *   reachable by SMS is the single most important fact about what marketing can
 *   actually do, and it is invisible until someone puts the two numbers side by
 *   side.
 * - **the accounting bridge**, naming account 2410 and the ledger's balance for
 *   it. The Growth app set that precedent: an app that touches money says which
 *   account it lands in, so the owner can check it against the books instead of
 *   trusting a marketing screen's arithmetic.
 *
 * V18/V19/V20 skin: this screen owns the canonical two-row command header
 * (h1 + inline sync pill beside the title, actions opposite; unit/scope on
 * row two — no eyebrow floating above the `<h1>`), KPI tiles, panels, alerts
 * and skeletons are the shared V18 primitives, and the whole screen sits in
 * `.v18-surface-root` so it carries the tokens inside or outside the V18
 * workspace shell. The app shell (`crm-app-shell.tsx`) renders no legacy
 * header above this route, so there is exactly one `<h1>`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { LIFECYCLE_STAGES, type LifecycleStage } from "@/lib/crm-scoring";
import { DEAL_STAGE_META } from "@/lib/crm-shared";
import type { CrmOverview } from "@/lib/crm-overview";
import { api } from "@/app/dashboard/ui";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import {
  V18Alert,
  V18Button,
  V18IconButton,
  V18Kpi,
  V18Panel,
  V18Pill,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { crmCustomerHref, type CrmSectionKey } from "./crm-routes";
import { CrmLifecycleRow } from "./crm-lifecycle-row";
import { PlaybookFeaturedSection } from "../playbooks/playbook-library";
import { CrmTodayQueues } from "./today-queues";
import styles from "./overview-section.module.css";

/**
 * Lifecycle-stage bar tones, as token mixes rather than a second palette:
 * positive stages are primary shades, attention stages warn shades, risk
 * stages danger shades, dormant stages the border hairline. The bar is
 * decorative — the list under it carries the same counts as text.
 */
const STAGE_BAR_STYLE: Record<string, string> = {
  champion: "var(--v18-primary)",
  loyal: "color-mix(in srgb, var(--v18-primary) 72%, transparent)",
  potential_loyalist: "color-mix(in srgb, var(--v18-primary) 45%, transparent)",
  new: "color-mix(in srgb, var(--v18-primary) 30%, transparent)",
  promising: "color-mix(in srgb, var(--v18-primary) 20%, transparent)",
  needs_attention: "var(--v18-warn)",
  about_to_sleep: "color-mix(in srgb, var(--v18-warn) 55%, transparent)",
  at_risk: "color-mix(in srgb, var(--v18-danger) 70%, transparent)",
  cant_lose: "var(--v18-danger)",
  hibernating: "var(--v18-border-strong)",
  lost: "color-mix(in srgb, var(--v18-border-strong) 65%, transparent)",
  never_purchased: "var(--v18-border)",
};

/** A labelled proportion bar — lifecycle mix reads better as a shape. */
function ShareBar({ parts }: { parts: { key: string; label: string; count: number; tone: string }[] }) {
  const total = parts.reduce((sum, part) => sum + part.count, 0);
  if (total === 0) return null;
  return (
    <div className={styles.shareBar} role="img" aria-label={parts.map((p) => `${p.label}: ${formatPersianNumber(p.count)}`).join("، ")}>
      {parts.map((part) => (
        <span
          key={part.key}
          style={{ width: `${(part.count / total) * 100}%`, background: part.tone }}
          title={`${part.label}: ${formatPersianNumber(part.count)}`}
        />
      ))}
    </div>
  );
}

function EmptyLine({ children }: { children: React.ReactNode }) {
  return <div className={styles.empty}>{children}</div>;
}

export function CrmOverviewSection({
  onGoToSection,
  canRecompute = false,
}: {
  onGoToSection: (key: CrmSectionKey) => void;
  /**
   * Whether this member may run the RFM job (`overview.write` in the section
   * table, `crm.manage` on the route). The button used to be drawn for everyone
   * who could open the page, so a member holding `crm.export` but not
   * `crm.manage` saw a control whose request answered 403 — see
   * `crm-permissions.ts`.
   */
  canRecompute?: boolean;
}) {
  const money = useMoney();
  const [overview, setOverview] = useState<CrmOverview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [scoring, setScoring] = useState(false);
  const requestRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setRefreshing(true);
    setError("");
    const result = await api<{ overview?: CrmOverview }>("/api/crm/overview", {
      signal: controller.signal,
    });
    if (result.aborted) return;
    if (result.ok && result.data.overview) {
      setOverview(result.data.overview);
    } else {
      setError("بارگذاری میز کار ارتباط با مشتری ناموفق بود.");
    }
    setLoading(false);
    setRefreshing(false);
  }, []);
  useEffect(() => {
    void load();
    return () => requestRef.current?.abort();
  }, [load]);

  /** Recomputing RFM is a whole-population job, so it is a button, not a page load. */
  const recompute = async () => {
    if (scoring) return;
    setScoring(true);
    setError("");
    const { ok } = await api("/api/crm/rfm", { method: "POST" });
    setScoring(false);
    if (ok) void load();
    else setError("محاسبهٔ امتیاز مشتریان ناموفق بود.");
  };

  const syncText =
    loading && !overview
      ? "در حال بارگذاری…"
      : refreshing
        ? "در حال به‌روزرسانی…"
        : overview?.lastScoredAt
          ? `آخرین محاسبهٔ امتیاز: ${toPersianDigits(formatJalali(overview.lastScoredAt))}`
          : "نمای زندهٔ مشتریان";

  const header = (
    <header className={styles.command} data-tour-id="page.header">
      <div className={styles.commandTop}>
        <div className={styles.commandTitle}>
          <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
            ارتباط با مشتری
          </h1>
          <span className={styles.syncPill} aria-live="polite">
            <span className={styles.liveDot} aria-hidden="true" />
            {syncText}
          </span>
        </div>
        <div className={styles.commandActions}>
          <KnowledgeHelpButton className="v18-btn is-sm" showLabel />
          <V18Button icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال به‌روزرسانی…" onClick={() => void load()}>
            بازخوانی
          </V18Button>
        </div>
      </div>
      <div className={styles.commandBottom}>
        <p className={styles.commandDesc}>
          امروز چه کسی به توجه نیاز دارد، با این مشتری چه گذشته، قدم بعدی چیست، و کدام
          فرصت‌ها حرکت می‌کنند یا متوقف مانده‌اند.
        </p>
        <span className={styles.unitPill}>واحد پول: {money.unitLabel}</span>
      </div>
    </header>
  );

  if (loading && !overview) {
    return (
      <div className="v18-surface-root">
        <div className="v18-page-content">
          {header}
          <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری اطلاعات">
            <div className={styles.skeletonStack} aria-hidden="true">
              <div className={styles.skeletonKpis}>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <V18Skeleton key={i} style={{ height: 118 }} />
                ))}
              </div>
              <V18Skeleton style={{ height: 260 }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="v18-surface-root">
        <div className="v18-page-content">
          {header}
          <V18Panel titleLevel="h2" title="بارگذاری میز کار" description="اطلاعات میز کار دریافت نشد. اتصال را بررسی کنید و دوباره تلاش کنید.">
            <V18Alert
              tone="danger"
              title="بارگذاری میز کار انجام نشد"
              action={
                <V18Button variant="soft" icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال تلاش…" onClick={() => void load()}>
                  تلاش دوباره
                </V18Button>
              }
            >
              {error || "بارگذاری میز کار ارتباط با مشتری ناموفق بود."}
            </V18Alert>
          </V18Panel>
        </div>
      </div>
    );
  }

  const { customers, consent, value, pipeline, cases, tasks, retention, segments } = overview;
  const firstRun = customers.total === 0;
  const newTrend = customers.new30d - customers.newPrevious30d;

  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <div className={styles.pageStack}>
          {header}

          {error ? (
            <V18Alert
              tone="danger"
              title="به‌روزرسانی میز کار کامل نشد"
              action={
                <V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={() => void load()}>
                  تلاش دوباره
                </V18Button>
              }
            >
              {error} اعداد زیر مربوط به آخرین خواندن موفق است.
            </V18Alert>
          ) : null}

          {firstRun ? (
            <V18Panel
              titleLevel="h2"
              title="شروع کار با پروندهٔ مشتریان"
              description="هنوز مشتری‌ای ثبت نشده است. سه قدم اول برنامهٔ ارتباط با مشتری:"
            >
              <div className={styles.quickGrid}>
                <V18Button onClick={() => onGoToSection("directory")}>۱. اولین مشتری را ثبت کن</V18Button>
                <V18Button onClick={() => onGoToSection("segments")}>۲. یک بخش‌بندی بساز</V18Button>
                <V18Button onClick={() => onGoToSection("activities")}>۳. اولین پیگیری را یادداشت کن</V18Button>
              </div>
            </V18Panel>
          ) : null}

          {/* The attention feed leads the page — see today-queues.tsx. Totals sit
              below it, because «چه کسی به توجه نیاز دارد» is the question somebody
              opens the CRM with. */}
          <CrmTodayQueues />

          <div className={styles.kpiGrid}>
            <V18Kpi
              label="مشتریان فعال"
              value={formatPersianNumber(customers.total)}
              hint={<span className={styles.kpiHint}>{`${formatPersianNumber(customers.neverPurchased)} هنوز خرید نکرده‌اند`}</span>}
            />
            <V18Kpi
              label="مشتری تازه · ۳۰ روز گذشته"
              value={formatPersianNumber(customers.new30d)}
              hint={
                <span className={styles.kpiHint}>
                  {newTrend === 0
                    ? "بدون تغییر نسبت به دورهٔ قبل"
                    : newTrend > 0
                      ? `${formatPersianNumber(newTrend)} بیشتر از دورهٔ قبل`
                      : `${formatPersianNumber(Math.abs(newTrend))} کمتر از دورهٔ قبل`}
                </span>
              }
            />
            <V18Kpi
              label="قابل ارسال پیامک"
              value={formatPersianNumber(consent.smsReachable)}
              hint={<span className={styles.kpiHint}>{`${toPersianDigits(String(consent.smsCoveragePercent))}٪ از مشتریان · ${formatPersianNumber(consent.smsGranted)} رضایت داده‌اند`}</span>}
            />
            <V18Kpi
              label="ارزش تحقق‌یافتهٔ مشتریان"
              value={money.formatText(value.totalHistoricRial)}
              hint={<span className={styles.kpiHint}>{`میانگین هر مشتری ${money.formatText(value.averageCustomerRial)}`}</span>}
            />
            <V18Kpi
              label="نگه‌داشت مشتری · دوره به دوره"
              value={retention.priorCount === 0 ? "—" : `${toPersianDigits(String(retention.retentionRate))}٪`}
              hint={
                <span className={styles.kpiHint}>
                  {retention.priorCount === 0
                    ? "برای مقایسه هنوز مشتری‌ای در دورهٔ قبل ثبت نشده است"
                    : `${formatPersianNumber(retention.retainedCount)} از ${formatPersianNumber(retention.priorCount)} مشتری دورهٔ قبل برگشتند`}
                </span>
              }
            />
            <V18Kpi
              label="کارهای عقب‌افتاده"
              value={formatPersianNumber(tasks.overdue)}
              hint={<span className={styles.kpiHint}>{`${formatPersianNumber(tasks.dueToday)} کار امروز · ${formatPersianNumber(tasks.open)} کار باز`}</span>}
            />
            <V18Kpi
              label="بخش‌بندی‌های فعال"
              value={formatPersianNumber(segments.total)}
              hint={<span className={styles.kpiHint}>{segments.total > 0 ? segments.names.slice(0, 2).join(" · ") : "برای هدف‌گیری مشتریان یک بخش بسازید"}</span>}
            />
          </div>

          <PlaybookFeaturedSection app="crm" viewAllHref="/crm/templates" />

          <div className={styles.panelsGrid}>
            <V18Panel
              titleLevel="h2"
              title="چرخهٔ عمر مشتریان"
              description="بر پایهٔ تازگی، تکرار و مبلغ خرید"
              actions={
                canRecompute ? (
                  <V18Button variant="ghost" size="sm" icon={RefreshCwIcon} busy={scoring} busyLabel="در حال محاسبه…" onClick={() => void recompute()}>
                    محاسبهٔ دوباره
                  </V18Button>
                ) : null
              }
            >
              {overview.lifecycle.length === 0 ? (
                <EmptyLine>
                  {canRecompute
                    ? "هنوز امتیازی محاسبه نشده است. «محاسبهٔ دوباره» را بزنید تا مشتریان بر اساس رفتار خریدشان دسته‌بندی شوند."
                    : "هنوز امتیاز چرخهٔ عمر محاسبه نشده است. از مالک یا مدیر بخواهید آن را محاسبه کند."}
                </EmptyLine>
              ) : (
                <div className={styles.pageStack} style={{ gap: 12 }}>
                  <ShareBar
                    parts={overview.lifecycle.map((row) => ({
                      key: row.stage,
                      label: LIFECYCLE_STAGES[row.stage as LifecycleStage]?.label ?? "مرحلهٔ مشتری",
                      count: row.count,
                      tone: STAGE_BAR_STYLE[row.stage] ?? "var(--v18-border-strong)",
                    }))}
                  />
                  <ul className={styles.rowList}>
                    {overview.lifecycle.map((row) => (
                      <CrmLifecycleRow
                        key={row.stage}
                        stage={row.stage}
                        count={row.count}
                        amountLabel={money.format(row.valueRial)}
                      />
                    ))}
                  </ul>
                  {overview.lastScoredAt ? (
                    <p className={styles.note} style={{ marginTop: 0 }}>
                      آخرین محاسبه: {toPersianDigits(formatJalali(overview.lastScoredAt))}
                    </p>
                  ) : null}
                </div>
              )}
            </V18Panel>

            <V18Panel
              titleLevel="h2"
              title="قیف فروش"
              description="معامله‌های باز و ارزش وزنی آن‌ها"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("deals")}>
                  قیف کامل
                </V18Button>
              }
            >
              {pipeline.openCount === 0 ? (
                <EmptyLine>معاملهٔ بازی ثبت نشده است.</EmptyLine>
              ) : (
                <div className={styles.pageStack} style={{ gap: 12 }}>
                  <div className={styles.statGrid}>
                    <div>
                      <p className={styles.statLabel}>ارزش خام</p>
                      <p className={styles.statValue}>{money.formatText(pipeline.openValueRial)}</p>
                    </div>
                    <div>
                      <p className={styles.statLabel}>ارزش وزنی (بر پایهٔ احتمال)</p>
                      <p className={`${styles.statValue} ${styles.statValuePositive}`}>{money.formatText(pipeline.weightedValueRial)}</p>
                    </div>
                  </div>
                  <ul className={styles.rowList}>
                    {pipeline.byStage.map((row) => (
                      <li key={row.stage} className={styles.row}>
                        <span className={styles.rowTitle}>
                          {DEAL_STAGE_META[row.stage]?.label ?? "مرحلهٔ فروش"}
                        </span>
                        <span className={styles.rowAmount}>
                          {formatPersianNumber(row.count)} معامله · {money.formatText(row.valueRial)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <p className={styles.note}>
                نرخ موفقیت {toPersianDigits(String(pipeline.winRatePercent))}٪ از معامله‌های تعیین‌تکلیف‌شده.
                درآمد از مسیر فاکتور ثبت می‌شود، نه از قیف فروش.
              </p>
            </V18Panel>
          </div>

          <div className={styles.panelsGrid}>
            <V18Panel
              titleLevel="h2"
              title="بهترین مشتریان"
              description="بیشترین خرید تحقق‌یافته"
              actions={
                <V18IconButton className={styles.phoneTarget} label="بازخوانی" icon={RefreshCwIcon} onClick={() => void load()} disabled={refreshing} aria-busy={refreshing} />
              }
            >
              {overview.topCustomers.length === 0 ? (
                <EmptyLine>هنوز خریدی به مشتری خاصی نسبت داده نشده است.</EmptyLine>
              ) : (
                <ul className={styles.rowList}>
                  {overview.topCustomers.map((row) => (
                    <li key={row.id} className={styles.row}>
                      <div className={styles.rowMain}>
                        <Link href={crmCustomerHref(row.id)} className={styles.rowLink}>
                          {row.name}
                        </Link>
                        <span className={styles.rowSub}>
                          {formatPersianNumber(row.orderCount)} خرید
                        </span>
                      </div>
                      <span className={`${styles.rowAmount} ${styles.rowAmountPositive}`}>{money.formatText(row.totalSpentRial)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </V18Panel>

            <V18Panel
              titleLevel="h2"
              title="خدمات و رسیدگی"
              description="تیکت‌های باز و زمان رسیدگی"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("cases")}>
                  همهٔ تیکت‌ها
                </V18Button>
              }
            >
              <div className={`${styles.statGrid} ${styles.statGridThree}`}>
                <div>
                  <p className={styles.statLabel}>تیکت باز</p>
                  <p className={styles.statValue}>{formatPersianNumber(cases.open)}</p>
                </div>
                <div>
                  <p className={styles.statLabel}>فوری</p>
                  <p className={`${styles.statValue} ${styles.statValueDanger}`}>{formatPersianNumber(cases.urgent)}</p>
                </div>
                <div>
                  <p className={styles.statLabel}>حل‌شده · ۳۰ روز</p>
                  <p className={`${styles.statValue} ${styles.statValuePositive}`}>{formatPersianNumber(cases.resolved30d)}</p>
                </div>
              </div>
              <p className={styles.note}>
                {cases.medianResolutionHours === null
                  ? "در این دوره تیکتی حل نشده است."
                  : `میانهٔ زمان رسیدگی: ${toPersianDigits(String(cases.medianResolutionHours))} ساعت.`}
              </p>
            </V18Panel>
          </div>

          <div className={styles.panelsGrid}>
            <V18Panel
              titleLevel="h2"
              title="رضایت ارتباط"
              description="چه سهمی از مشتریان واقعاً قابل پیام دادن‌اند"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("consent")}>
                  سابقهٔ رضایت
                </V18Button>
              }
            >
              <ul className={styles.rowList}>
                <li className={styles.row}>
                  <span className={styles.rowTitle}>پیامک</span>
                  <span className={styles.rowAmount}>
                    {formatPersianNumber(consent.smsReachable)} قابل ارسال از {formatPersianNumber(consent.smsGranted)} رضایت
                  </span>
                </li>
                <li className={styles.row}>
                  <span className={styles.rowTitle}>ایمیل</span>
                  <span className={styles.rowAmount}>
                    {formatPersianNumber(consent.emailReachable)} قابل ارسال از {formatPersianNumber(consent.emailGranted)} رضایت
                  </span>
                </li>
              </ul>
              <p className={styles.note}>
                «رضایت» یعنی اجازه داده‌اند؛ «قابل ارسال» یعنی اجازه داده‌اند و شماره یا ایمیلشان هم ثبت است.
                بخش‌بندی همیشه عدد دوم را ملاک ارسال می‌گیرد.
              </p>
            </V18Panel>

            <V18Panel
              titleLevel="h2"
              title="پل حسابداری"
              description="اعدادی که این برنامه با دفتر حساب‌ها مشترک دارد"
              actions={
                <Link className={`v18-btn is-sm is-ghost ${styles.phoneTarget}`} href="/accounting/overview">
                  مشاهدهٔ دفتر
                  <ArrowLeftIcon size={13} aria-hidden="true" />
                </Link>
              }
            >
              <ul className={styles.rowList}>
                <li className={styles.row}>
                  <div className={styles.rowMain}>
                    <span className={styles.rowTitle}>اعتبار فروشگاهی مشتریان</span>
                    <span className={styles.rowSub}>حساب ۲۴۱۰</span>
                  </div>
                  <span className={styles.rowAmount}>{money.formatText(value.storeCreditRial)}</span>
                </li>
              </ul>
              <p className={styles.note}>
                این عدد از دفتر روزنامه خوانده می‌شود، نه از این برنامه. مدیریت ارتباط با مشتری هیچ سند
                حسابداری ثبت نمی‌کند: ادغام دو مشتری، برنده‌شدن یک معامله و بستن یک تیکت هیچ‌کدام روی
                تراز آزمایشی اثر ندارند.
              </p>
            </V18Panel>
          </div>

          {overview.duplicates > 0 ? (
            <V18Panel
              titleLevel="h2"
              title="مشتریان تکراری"
              description="پرونده‌هایی که احتمالاً یک نفرند"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("quality")}>
                  بررسی و ادغام
                </V18Button>
              }
            >
              <p className={styles.note} style={{ marginTop: 0, fontSize: 13, color: "var(--v18-text)" }}>
                <V18Pill tone="warn">{formatPersianNumber(overview.duplicates)} مورد</V18Pill>{" "}
                جفت پروندهٔ احتمالاً تکراری پیدا شد. ادغام برگشت‌ناپذیر است و فقط با تأیید شما انجام می‌شود.
              </p>
            </V18Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}
