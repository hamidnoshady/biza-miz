"use client";

/**
 * The Growth app's management dashboard (Phase 36b) — its «داشبورد».
 *
 * Every number here is read from the same tables the section screens write
 * to, and every balance is the ledger's own (the bridge card reconstructs
 * them from journal lines, exactly like the trial balance). The dashboard's
 * one job is to make the state of marketing legible at a glance and to be one
 * tap away from the screen that acts on it — hence quick actions that jump
 * between sections.
 *
 * The bridge card *shows* the four accounts the app posts to and deliberately
 * does not link into حسابداری: the Growth app owns no accounting navigation
 * (`growth-app-nav.tsx` lists only its own sections, and
 * `growth-accounting-view.tsx` is accounting's read of this same data). It is
 * here so the owner can tie the marketing numbers to the books, not so the
 * app grows a second door into the ledger.
 *
 * Three failure modes this screen is written against, all of them bugs it
 * used to have:
 *
 *  - **A failed load must not be an eternal skeleton.** The error banner lived
 *    inside the loaded branch, so a 500 or a dropped connection left the
 *    skeleton pulsing forever with nothing said and nothing to press. A failed
 *    read now renders its own message and a «تلاش دوباره».
 *  - **A refresh must say it is working, and must clear the last error.** The
 *    icon button fired a fetch with no busy state and no way to recover the
 *    banner once it had appeared.
 *  - **A number nobody can act on must not be printed as fact.** «آمادهٔ خرید
 *    مجدد» is a per-branch prediction; with no branch in context the answer is
 *    «شعبه‌ای انتخاب نشده», not a confident «۰».
 *
 * V18/V19/V20 skin: this screen owns the canonical two-row command header
 * (h1 + inline sync/window pill beside the title, actions opposite; report
 * window and money unit on row two — no eyebrow above the `<h1>`), and every
 * panel, KPI tile, pill, alert and skeleton is a shared V18 primitive inside
 * `.v18-surface-root`. The app shell (`growth-app-shell.tsx`) renders no
 * legacy header above this route, so there is exactly one `<h1>`.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { WELL_KNOWN_CODES } from "@/lib/coa-template";
import type { GrowthOverview } from "@/lib/growth-overview";
import { growthRecommendations, type RecommendationTone } from "@/lib/growth-recommendations";
import { discountBudgetUsage } from "@/lib/growth-settings";
// The campaign life-cycle vocabulary (states, their Persian labels and their
// badge tones) is `growth-shared.ts`'s, not this screen's. The private copies
// that used to live here disagreed with the campaigns list about which tone a
// running campaign wears, so one campaign changed colour between two screens.
import {
  CAMPAIGN_STATES,
  CAMPAIGN_STATE_LABELS,
  CAMPAIGN_STATE_TONES,
  type CampaignStateTone,
} from "@/lib/growth-shared";
import { api } from "@/app/dashboard/ui";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import {
  V18Alert,
  V18Button,
  V18Kpi,
  V18Panel,
  V18Pill,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { PlaybookFeaturedSection } from "../playbooks/playbook-library";
import type { GrowthSectionKey } from "./growth-routes";
import styles from "./overview-section.module.css";

const ACTIVITY_KIND_LABELS: Record<string, string> = {
  campaign: "کمپین",
  points: "وفاداری",
  gift_card: "کارت هدیه",
  commission: "پورسانت",
};

/** What each bridge account *is*, in the app's own words — a code alone means nothing to an owner. */
const BRIDGE_HINTS: Record<string, string> = {
  [WELL_KNOWN_CODES.salariesPayable]: "پورسانت تعهدشده به فروشندگان، تا زمان پرداخت حقوق",
  [WELL_KNOWN_CODES.storeCreditPayable]: "اعتباری که مشتریان از بازخرید امتیاز در اختیار دارند",
  [WELL_KNOWN_CODES.giftCardPayable]: "مانده کارت‌های هدیهٔ فروخته‌شده و خرج‌نشده",
  [WELL_KNOWN_CODES.commissionExpense]: "هزینهٔ پورسانت ثبت‌شده در دفاتر",
};

const RECOMMENDATION_TONES: Record<RecommendationTone, "danger" | "positive" | "neutral"> = {
  warning: "danger",
  opportunity: "positive",
  setup: "neutral",
};
const RECOMMENDATION_LABELS: Record<RecommendationTone, string> = {
  warning: "هشدار",
  opportunity: "فرصت",
  setup: "راه‌اندازی",
};

/** Legacy campaign badge tones mapped onto V18 pill tones (amber `active` → warn). */
const CAMPAIGN_PILL_TONES: Record<CampaignStateTone, "warn" | "positive" | "neutral" | "danger"> = {
  active: "warn",
  positive: "positive",
  neutral: "neutral",
  danger: "danger",
};

function EmptyLine({ children }: { children: React.ReactNode }) {
  return <div className={styles.empty}>{children}</div>;
}

/** A signed (negative) money figure keeps its sign at the left edge in RTL. */
function SignedFigure({ text }: { text: string }) {
  return text.includes("-") ? <bdi dir="ltr">{text}</bdi> : <>{text}</>;
}

export function OverviewSection({
  onGoToSection,
  canOpenSection,
}: {
  onGoToSection: (key: GrowthSectionKey) => void;
  /** The member's own section gate, so a suggestion never leads to a redirect. */
  canOpenSection: (key: GrowthSectionKey) => boolean;
}) {
  const money = useMoney();
  const [overview, setOverview] = useState<GrowthOverview | null>(null);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  // One in-flight read at a time: a second «بازخوانی» must cancel the first,
  // or a slow response can land after a fast one and show older numbers.
  const inFlight = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setRefreshing(true);
    const { ok, data, aborted } = await api<{ overview: GrowthOverview }>("/api/growth/overview", {
      signal: controller.signal,
    });
    // A superseded request must not touch state — neither the spinner it no
    // longer owns nor an error it was never asked about.
    if (aborted) return;
    if (ok) {
      setOverview(data.overview);
      // A successful read clears the previous failure; leaving the banner up
      // over fresh numbers is how a screen ends up contradicting itself.
      setError("");
    } else {
      setError("بارگذاری میز کار رشد ناموفق بود.");
    }
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void load();
    return () => inFlight.current?.abort();
  }, [load]);

  const windowLabel = overview
    ? `${toPersianDigits(formatJalali(overview.window.from))} تا ${toPersianDigits(formatJalali(overview.window.to))}`
    : null;

  const syncText = refreshing
    ? "در حال به‌روزرسانی…"
    : overview
      ? "نمای زندهٔ بازاریابی"
      : "در حال بارگذاری…";

  const header = (
    <header className={styles.command} data-tour-id="page.header">
      <div className={styles.commandTop}>
        <div className={styles.commandTitle}>
          <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
            رشد و بازاریابی
          </h1>
          <span className={styles.syncPill} aria-live="polite">
            <span className={styles.liveDot} aria-hidden="true" />
            {syncText}
          </span>
        </div>
        <div className={styles.commandActions}>
          <KnowledgeHelpButton className="v18-btn is-sm" showLabel />
          <V18Button icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال بازخوانی…" onClick={() => void load()}>
            بازخوانی
          </V18Button>
        </div>
      </div>
      <div className={styles.commandBottom}>
        {windowLabel ? (
          <p className={styles.windowLabel}>
            بازهٔ گزارش: <strong>{windowLabel}</strong> (۳۰ روز گذشته)
          </p>
        ) : (
          <p className={styles.windowLabel}>برنامهٔ نگه‌داشتن و رشد مشتریان: میز کار، کمپین‌ها و کارت هدیه، وفاداری و پورسانت فروشندگان.</p>
        )}
        <span className={styles.unitPill}>واحد پول: {money.unitLabel}</span>
      </div>
    </header>
  );

  if (!overview) {
    // Before the first successful read there is nothing to refresh over, so a
    // failure is the whole screen — not a banner above a skeleton that will
    // never resolve.
    if (error) {
      return (
        <div className="v18-surface-root">
          <div className="v18-page-content">
            {header}
            <V18Alert
              tone="danger"
              title="میز کار رشد بارگذاری نشد"
              action={
                <V18Button variant="soft" icon={RefreshCwIcon} busy={refreshing} busyLabel="در حال تلاش…" onClick={() => void load()}>
                  تلاش دوباره
                </V18Button>
              }
            >
              {error}
            </V18Alert>
          </div>
        </div>
      );
    }
    return (
      <div className="v18-surface-root">
        <div className="v18-page-content">
          {header}
          <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری میز کار رشد">
            <div className={styles.skeletonStack} aria-hidden="true">
              <div className={styles.skeletonKpis}>
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <V18Skeleton key={i} style={{ height: 118 }} />
                ))}
              </div>
              <V18Skeleton style={{ height: 240 }} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  const commission = overview.commission;
  const storeCredit =
    overview.bridge.find((row) => row.code === WELL_KNOWN_CODES.storeCreditPayable)?.balance ?? 0;
  const firstRun = overview.campaigns.list.length === 0 && overview.loyalty.programs === 0;
  const budget = discountBudgetUsage(overview.campaigns.discountRial, overview.campaigns.discountBudgetRial);
  // «قدم بعدی» (issue #764): plain rules over the figures above, filtered to
  // what this member may open. The first-run card already covers set-up.
  const recommendations = firstRun
    ? []
    : growthRecommendations(
        {
          hasLocation: overview.hasLocation,
          liveCampaigns: overview.campaigns.counts.live,
          scheduledCampaigns: overview.campaigns.counts.scheduled,
          loyaltyPrograms: overview.loyalty.programs,
          repurchaseDue: overview.repurchase.due,
          customersTotal: overview.loyalty.customersTotal,
          customersWithPoints: overview.loyalty.customersWithPoints,
          discountRial: overview.campaigns.discountRial,
          discountBudgetRial: overview.campaigns.discountBudgetRial,
        },
        canOpenSection,
      );

  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <div className={styles.pageStack}>
          {header}

          {/*
            A refresh that failed keeps the last good numbers on screen — they are
            still the truth as of the last read — and says so above them, with the
            retry the toolbar button already provides.
          */}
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
              {error} اعداد زیر مربوط به آخرین بازخوانی موفق است.
            </V18Alert>
          ) : null}

          {recommendations.length > 0 ? (
            <V18Panel
              titleLevel="h2"
              title="پیشنهادهای امروز"
              description="از روی همین اعداد؛ هر پیشنهاد به بخشی می‌رود که کارش را انجام می‌دهد."
            >
              <ul className={styles.rowList}>
                {recommendations.map((recommendation) => (
                  <li key={recommendation.key} className={styles.recommendationRow}>
                    <div className={styles.recommendationMain}>
                      <p className={styles.recommendationTitle}>
                        <V18Pill tone={RECOMMENDATION_TONES[recommendation.tone]}>
                          {RECOMMENDATION_LABELS[recommendation.tone]}
                        </V18Pill>
                        <span>{recommendation.title}</span>
                      </p>
                      <p className={styles.recommendationDetail}>{recommendation.detail}</p>
                    </div>
                    <V18Button icon={ArrowLeftIcon} onClick={() => onGoToSection(recommendation.section)}>
                      {recommendation.action}
                    </V18Button>
                  </li>
                ))}
              </ul>
            </V18Panel>
          ) : null}

          {firstRun ? (
            <V18Panel
              titleLevel="h2"
              title="شروع برنامهٔ رشد"
              description="سه قدم کوچک برای شروع برنامهٔ رشد و بازاریابی."
            >
              <div className={styles.quickGrid}>
                <V18Button onClick={() => onGoToSection("campaigns")}>۱. اولین کمپین تخفیف را بساز</V18Button>
                <V18Button onClick={() => onGoToSection("loyalty")}>۲. برنامهٔ وفاداری را تعریف کن</V18Button>
                {overview.commission ? (
                  <V18Button onClick={() => onGoToSection("commission")}>۳. پورسانت فروشندگان را فعال کن</V18Button>
                ) : null}
              </div>
            </V18Panel>
          ) : null}

          {/*
            Auto-fit KPI tiles: two columns on phones/tablets, three across on
            desktop widths, one column at 360px — no tile can force overflow.
          */}
          <div className={styles.kpiGrid}>
            <V18Kpi
              label="تخفیف کمپین‌ها · ۳۰ روز گذشته"
              value={money.format(overview.campaigns.discountRial)}
              hint={
                <span className={styles.kpiHint}>
                  {`${formatPersianNumber(overview.campaigns.applications)} بار اعمال روی فروش · ${formatPersianNumber(overview.campaigns.counts.live)} کمپین در حال اجرا${
                    budget
                      ? ` · ${formatPersianNumber(budget.percent)}٪ سقف ${money.format(overview.campaigns.discountBudgetRial ?? 0)}${budget.exceeded ? " (عبور از سقف)" : ""}`
                      : ""
                  }`}
                </span>
              }
            />
            <V18Kpi
              label={`بدهی کارت هدیه (${toPersianDigits(WELL_KNOWN_CODES.giftCardPayable)})`}
              value={money.format(overview.giftCards.outstandingRial)}
              hint={
                <span className={styles.kpiHint}>
                  {`${formatPersianNumber(overview.giftCards.issued30d)} کارت به ارزش ${money.format(overview.giftCards.issuedValue30d)} در ۳۰ روز گذشته صادر شد`}
                </span>
              }
            />
            <V18Kpi
              label={`اعتبار فروشگاهی مشتریان (${toPersianDigits(WELL_KNOWN_CODES.storeCreditPayable)})`}
              value={money.format(storeCredit)}
              hint={
                <span className={styles.kpiHint}>
                  {`${formatPersianNumber(overview.loyalty.customersWithPoints)} مشتری از ${formatPersianNumber(overview.loyalty.customersTotal)} امتیاز مصرف‌نشده دارد`}
                </span>
              }
            />
            {/* Compensation: present only when the server sent it (commission.view). */}
            {overview.commission ? (
              <V18Kpi
                label="پورسانت فروشندگان · ۳۰ روز گذشته"
                value={money.format(overview.commission.accrued30d)}
                hint={
                  <span className={styles.kpiHint}>
                    {`هزینه ${toPersianDigits(WELL_KNOWN_CODES.commissionExpense)}، بدهی حقوق ${toPersianDigits(WELL_KNOWN_CODES.salariesPayable)}`}
                  </span>
                }
              />
            ) : null}
            <V18Kpi
              label="امتیاز در گردش"
              value={formatPersianNumber(overview.loyalty.pointsOutstanding)}
              hint={
                <span className={styles.kpiHint}>
                  {`ارزش تخمینی بازخرید ${money.format(overview.loyalty.pointsValueEstimate)} · ${formatPersianNumber(overview.loyalty.earned30d)} کسب و ${formatPersianNumber(overview.loyalty.redeemed30d)} خرج‌شده در ۳۰ روز`}
                </span>
              }
            />
            <V18Kpi
              label="آمادهٔ خرید مجدد (این شعبه)"
              // Without a branch in context this figure was never computed; «۰» would
              // be a claim, not an answer.
              value={overview.hasLocation ? formatPersianNumber(overview.repurchase.due) : "—"}
              hint={
                <span className={styles.kpiHint}>
                  {overview.hasLocation
                    ? "مشتریانی که موعد خرید دوباره‌شان گذشته است"
                    : "شعبه‌ای در دسترس نیست؛ این پیش‌بینی برای هر شعبه جداگانه محاسبه می‌شود."}
                </span>
              }
            />
          </div>

          <PlaybookFeaturedSection app="growth" viewAllHref="/growth/templates" />

          <div className={styles.panelsGrid}>
            <V18Panel
              titleLevel="h2"
              title="برترین کمپین‌ها"
              description="بیشترین تخفیف مصرف‌شده در ۳۰ روز گذشته"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("campaigns")}>
                  همهٔ کمپین‌ها
                </V18Button>
              }
            >
              {overview.campaigns.top.length === 0 ? (
                <EmptyLine>هنوز کمپینی روی فروشی اعمال نشده است.</EmptyLine>
              ) : (
                <ul className={styles.rowList}>
                  {overview.campaigns.top.map((row) => (
                    <li key={row.promotionId} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.rowTitle}>{row.promotionName}</span>
                        <span className={styles.rowSub}>{formatPersianNumber(row.applications)} بار اعمال</span>
                      </div>
                      <span className={`${styles.rowAmount} ${styles.rowAmountWarn}`}>{money.format(row.discountRial)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </V18Panel>

            {commission ? (
              <V18Panel
                titleLevel="h2"
                title="برترین فروشندگان"
                description="پورسانت انباشته در ۳۰ روز گذشته"
                actions={
                  <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("commission")}>
                    رتبه‌بندی کامل
                  </V18Button>
                }
              >
                {commission.top.length === 0 ? (
                  <EmptyLine>هنوز پورسانتی ثبت نشده است.</EmptyLine>
                ) : (
                  <ul className={styles.rowList}>
                    {commission.top.map((row) => (
                      <li key={row.employeeId} className={styles.row}>
                        <span className={styles.rowTitle}>{row.employeeName}</span>
                        <span className={`${styles.rowAmount} ${styles.rowAmountPositive}`}>{money.format(row.amount)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </V18Panel>
            ) : null}
          </div>

          <div className={styles.panelsGrid}>
            {/*
              The campaign list was read from the API and thrown away, and the four
              state labels were declared and never rendered — so «۲ کمپین در حال
              اجرا» in the KPI hint was the only thing the dashboard ever said about
              what is actually running.
            */}
            <V18Panel
              titleLevel="h2"
              title="وضعیت کمپین‌ها"
              description="در حال اجرا، زمان‌بندی‌شده، متوقف و پایان‌یافته"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("campaigns")}>
                  مدیریت کمپین‌ها
                </V18Button>
              }
            >
              {overview.campaigns.list.length === 0 ? (
                <EmptyLine>هنوز کمپینی تعریف نشده است.</EmptyLine>
              ) : (
                <>
                  <div className={styles.pillRow}>
                    {/* The shared ordered list, not a fifth copy of the four keys. */}
                    {CAMPAIGN_STATES.map((state) => (
                      <V18Pill key={state} tone={CAMPAIGN_PILL_TONES[CAMPAIGN_STATE_TONES[state]]}>
                        {CAMPAIGN_STATE_LABELS[state]} {formatPersianNumber(overview.campaigns.counts[state])}
                      </V18Pill>
                    ))}
                  </div>
                  <ul className={styles.rowList}>
                    {overview.campaigns.list.map((row) => (
                      <li key={row.id} className={styles.row}>
                        <div className={styles.rowMain}>
                          <span className={styles.rowTitle}>{row.name}</span>
                          <span className={styles.rowSub}>
                            {row.activeFrom || row.activeTo
                              ? `${row.activeFrom ? toPersianDigits(formatJalali(row.activeFrom)) : "بدون شروع"} — ${
                                  row.activeTo ? toPersianDigits(formatJalali(row.activeTo)) : "بدون پایان"
                                }`
                              : "بدون بازهٔ زمانی"}
                          </span>
                        </div>
                        {/*
                          `row.state` is a `CampaignState`, so both lookups are
                          total — the `?? "neutral"` / `?? row.state` fallbacks that
                          used to sit here were unreachable, and the second one
                          would have printed a raw English token if it ever ran.
                        */}
                        <V18Pill tone={CAMPAIGN_PILL_TONES[CAMPAIGN_STATE_TONES[row.state]]}>
                          {CAMPAIGN_STATE_LABELS[row.state]}
                        </V18Pill>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </V18Panel>

            <V18Panel
              titleLevel="h2"
              title="آخرین رویدادهای رشد"
              description="جریان یکپارچهٔ چهار موتور: کمپین، امتیاز، کارت هدیه و پورسانت"
            >
              {overview.activity.length === 0 ? (
                <EmptyLine>هنوز رویدادی ثبت نشده است؛ اولین فروش با کمپین یا امتیاز، اینجا ظاهر می‌شود.</EmptyLine>
              ) : (
                <ul className={styles.rowList}>
                  {overview.activity.map((row, index) => (
                    <li key={`${row.at}-${index}`} className={styles.row} style={{ display: "block" }}>
                      <p className={styles.activityText}>{activityText(row, money.format)}</p>
                      <p className={styles.activityMeta}>
                        <V18Pill tone="neutral">{ACTIVITY_KIND_LABELS[row.kind] ?? "رویداد"}</V18Pill>
                        <span>{toPersianDigits(formatJalali(row.at, { withTime: true }))}</span>
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </V18Panel>
          </div>

          <div className={styles.panelsGrid}>
            {/*
              The customers the branch predicts are due back. The API already
              returned this sample and nothing rendered it, so the KPI's count had
              no screen behind it.
            */}
            <V18Panel
              titleLevel="h2"
              title="آمادهٔ خرید مجدد"
              description="پیش‌بینی بر پایهٔ فاصلهٔ خریدهای گذشتهٔ همین شعبه"
              actions={
                <V18Button variant="ghost" size="sm" icon={ArrowLeftIcon} onClick={() => onGoToSection("loyalty")}>
                  وفاداری و اعتبار
                </V18Button>
              }
            >
              {!overview.hasLocation ? (
                <EmptyLine>شعبه‌ای در دسترس نیست؛ این پیش‌بینی برای هر شعبه جداگانه محاسبه می‌شود.</EmptyLine>
              ) : overview.repurchase.sample.length === 0 ? (
                <EmptyLine>فعلاً مشتری‌ای موعد خرید دوباره‌اش نرسیده است.</EmptyLine>
              ) : (
                <ul className={styles.rowList}>
                  {overview.repurchase.sample.map((row) => (
                    <li key={`${row.customerId}-${row.productId}`} className={styles.row}>
                      <div className={styles.rowMain}>
                        <span className={styles.rowTitle}>{row.customerName}</span>
                        <span className={styles.rowSub}>
                          {row.productName} · هر {formatPersianNumber(Math.round(row.avgIntervalDays))} روز
                        </span>
                      </div>
                      <span className={styles.rowSub}>{toPersianDigits(formatJalali(row.predictedDate))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </V18Panel>

            {/*
              The bridge: the four ledger accounts this app posts to, with the
              balances reconstructed from journal lines. Read-only and unlinked on
              purpose — Growth owns no accounting navigation (see the file header).
            */}
            <V18Panel
              titleLevel="h2"
              title="مانده حساب‌های مرتبط"
              description="مانده‌ها از دفتر روزنامه بازسازی می‌شود — همان روشی که تراز آزمایشی به کار می‌برد."
            >
              {overview.bridge.length === 0 ? (
                <EmptyLine>هنوز حساب‌های مرتبط با رشد در سرفصل‌ها ساخته نشده‌اند.</EmptyLine>
              ) : (
                <ul className={styles.rowList}>
                  {overview.bridge.map((row) => (
                    <li key={row.code} className={styles.row} style={{ alignItems: "flex-start" }}>
                      <div className={styles.rowMain}>
                        <span className={styles.rowTitle}>
                          {toPersianDigits(row.code)} · {row.name}
                        </span>
                        {BRIDGE_HINTS[row.code] ? (
                          <span className={styles.rowSub}>{BRIDGE_HINTS[row.code]}</span>
                        ) : null}
                      </div>
                      {/*
                        A negative balance is a real answer (an over-redeemed
                        liability), and it must not read like a healthy one — the
                        signed figure is isolated LTR so its minus stays attached.
                      */}
                      <span className={`${styles.rowAmount} ${row.balance < 0 ? styles.rowAmountDanger : ""}`}>
                        <SignedFigure text={money.format(row.balance)} />
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </V18Panel>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One activity row, as one Persian sentence — the feed reads like a log, not a table. */
function activityText(
  row: GrowthOverview["activity"][number],
  formatMoney: (value: number) => string,
): string {
  switch (row.kind) {
    case "campaign":
      return `کمپین «${row.subject}» ${formatMoney(row.amount)} تخفیف داد.`;
    case "gift_card":
      return `کارت هدیه ${toPersianDigits(row.subject)} به ارزش ${formatMoney(row.amount)} صادر شد.`;
    case "commission":
      // A return reverses an accrual with a negative amount; «ثبت شد» over a
      // negative figure reads as a payment that was made.
      return row.amount < 0
        ? `پورسانت ${formatMoney(Math.abs(row.amount))} برای ${row.subject} برگشت خورد.`
        : `پورسانت ${formatMoney(row.amount)} برای ${row.subject} ثبت شد.`;
    case "points":
      return row.amount < 0
        ? `${row.subject} ${formatPersianNumber(Math.abs(row.amount))} امتیاز به اعتبار فروشگاهی تبدیل کرد.`
        : `${row.subject} ${formatPersianNumber(row.amount)} امتیاز گرفت.`;
    default:
      return row.subject;
  }
}
