"use client";

import {
  ArrowLeftIcon,
  CoinsIcon,
  MousePointerClickIcon,
  PackageIcon,
  RefreshCwIcon,
  StarIcon,
  UserPlusIcon,
  WalletIcon,
} from "lucide-react";
import { V18Alert, V18Button, V18Kpi, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import type { ShopPublication } from "@/lib/torob/publication";
import {
  TOROB_CLICK_DELAY_HOURS,
  formatPersianNumber,
  formatTehranDateTime,
  torobPeriodDayCopy,
  type TorobClickPeriod,
  type TorobPeriodSummary,
} from "@/lib/torob/workspace";
import { TOROB_SHOP_STATUS_COPY } from "@/lib/torob/observed-state";
import { StatusResponse, TorobStatusPanel } from "./torob-status-panels";
import { PeriodControl, PeriodStateAlerts } from "./torob-workspace-ui";
import styles from "./torob-workspace.module.css";

export function TorobOverviewTab({
  shop,
  counts,
  products,
  status,
  statusError,
  busy,
  onRefreshStatus,
  onRepair,
  onTogglePage,
  period,
  onPeriodChange,
  periodSummary,
  periodLoading,
  periodDenied,
  periodRequestError,
  onRefreshPeriod,
  onOpenProduct,
  onOpenClicks,
}: {
  shop: ShopPublication["shop"];
  counts: ShopPublication["counts"];
  products: ShopPublication["products"];
  status: StatusResponse | null;
  statusError: string;
  busy: boolean;
  onRefreshStatus: () => void;
  onRepair?: () => void;
  onTogglePage?: (pageUnique: string, active: boolean) => void;
  period: TorobClickPeriod;
  onPeriodChange: (period: TorobClickPeriod) => void;
  periodSummary: TorobPeriodSummary | null;
  periodLoading: boolean;
  periodDenied: boolean;
  periodRequestError: string | null;
  onRefreshPeriod: () => void;
  onOpenProduct: (productId: string) => void;
  onOpenClicks: () => void;
}) {
  const observation = status?.observation ?? null;
  const totals = periodDenied ? null : periodSummary?.totals ?? null;
  const maxClicks = Math.max(1, ...(periodSummary?.days ?? []).map((day) => day.response?.data?.pageTotals.clicks ?? 0));
  const productNames = new Map(products.map((product) => [product.id, product.name]));
  const waitingForClicks = periodLoading && !periodSummary && !periodDenied;
  const clicksUnavailable = periodDenied || (!periodLoading && periodSummary !== null && totals === null);

  return (
    <div className={styles.pageStack}>
      <div className={styles.periodRow}>
        <PeriodControl period={period} onChange={onPeriodChange} busy={periodLoading} />
        <div className="flex items-center gap-2 flex-wrap">
          <span className={styles.periodNote}>
            گزارش کلیک ترب با تأخیر {toPersianDigits(TOROB_CLICK_DELAY_HOURS)} ساعته و به وقت تهران است.
          </span>
          <V18Button
            size="sm"
            variant="ghost"
            icon={RefreshCwIcon}
            busy={periodLoading}
            busyLabel="در حال بازخوانی…"
            onClick={onRefreshPeriod}
          >
            بازخوانی کلیک‌ها
          </V18Button>
        </div>
      </div>

      {!periodDenied && (
        <PeriodStateAlerts
          summary={periodSummary}
          loading={periodLoading}
          denied={periodDenied}
          requestError={periodRequestError}
          period={period}
          onRetry={onRefreshPeriod}
        />
      )}
      {periodDenied ? (
        <V18Alert tone="danger" title="دسترسی مشاهدهٔ آمار کلیک‌ها ندارید">
          برای دیدن کلیک‌ها و هزینه‌های این فروشگاه به مجوز مشاهدهٔ ترب نیاز است. هیچ عددی نمایش داده نمی‌شود.
        </V18Alert>
      ) : null}

      {waitingForClicks ? (
        <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال دریافت گزارش کلیک‌ها">
          <div className={styles.skeletonKpis} aria-hidden="true">
            {[0, 1, 2, 3].map((index) => <V18Skeleton key={index} style={{ height: 118 }} />)}
          </div>
        </div>
      ) : (
        <div className={styles.kpiGrid}>
          <V18Kpi
            label="کلیک‌ها"
            icon={MousePointerClickIcon}
            value={totals ? formatPersianNumber(totals.clicks) : "—"}
            unit={totals ? "کلیک" : undefined}
            hint={
              totals
                ? `${formatJalali(periodSummary!.startDate, { withMonthName: true })} تا ${formatJalali(periodSummary!.endDate, { withMonthName: true })}`
                : clicksUnavailable
                  ? "گزارش این بازه در دسترس نیست؛ صفر نمایش داده نمی‌شود"
                  : "در انتظار پاسخ ترب"
            }
          />
          <V18Kpi
            label="کلیک با نشست جدید"
            icon={UserPlusIcon}
            value={totals ? formatPersianNumber(totals.newSessions) : "—"}
            unit={totals ? "کلیک" : undefined}
            hint={totals ? `از ${formatPersianNumber(totals.clicks)} کلیک همین بازه` : "در صورت نبود گزارش، عددی ساخته نمی‌شود"}
          />
          <V18Kpi
            label="هزینهٔ ثبت‌شدهٔ کلیک"
            icon={CoinsIcon}
            value={totals ? formatPersianNumber(totals.clickCostRial) : "—"}
            unit={totals ? "ریال" : undefined}
            hint={totals ? `جمع قیمت ثبت‌شدهٔ کلیک‌های ${toPersianDigits(period)} روز گزارش‌شده` : "واحد و بازه در صورت وجود داده اعلام می‌شود"}
          />
          <V18Kpi
            label="محصول در فید ترب"
            icon={PackageIcon}
            value={toPersianDigits(counts.published)}
            unit="محصول"
            hint="آماده‌سازی بیزامیز؛ پذیرش و نمایش را فقط ترب تأیید می‌کند"
          />
          <V18Kpi
            label="محصول در گزارش ترب"
            icon={PackageIcon}
            value={observation ? toPersianDigits(observation.summary.total) : "نامشخص"}
            unit={observation ? "محصول" : undefined}
            hint={
              observation
                ? `آخرین خواندن ترب: ${formatTehranDateTime(observation.observedAt)}`
                : "هنوز از ترب خوانده نشده است؛ این نامشخص با صفر یکی نیست"
            }
            tone={observation ? "neutral" : "warn"}
          />
          <V18Kpi
            label="امتیاز فروشگاه"
            icon={StarIcon}
            value="نامشخص"
            hint="منبع تأییدشده‌ای برای امتیاز فروشگاه در دسترس نیست"
          />
          <V18Kpi
            label="موجودی حساب"
            icon={WalletIcon}
            value="نامشخص"
            hint="واحد و تعریف تأییدشده‌ای برای موجودی حساب در دسترس نیست"
          />
        </div>
      )}

      <div className={styles.twoCol}>
        <V18Panel
          title="روند کلیک‌ها"
          description="روزهای بازه به وقت تهران؛ اعداد دقیق زیر هر روز نوشته شده و نمودار فقط همان‌ها را نشان می‌دهد."
          actions={
            <div className="flex items-center gap-2 flex-wrap">
              <V18Pill tone="neutral">
                <span aria-hidden="true" className={styles.legendDot} />
                کلیک
              </V18Pill>
              <V18Pill tone="neutral">
                <span aria-hidden="true" className={styles.legendDotMuted} />
                نشست جدید
              </V18Pill>
            </div>
          }
        >
          {periodDenied ? (
            <p className={styles.periodNote}>بدون دسترسی، هیچ روندی نمایش داده نمی‌شود.</p>
          ) : waitingForClicks ? (
            <V18Skeleton style={{ height: 220 }} />
          ) : periodSummary ? (
            <div className={styles.trendList}>
              {periodSummary.days.map((day) => {
                const dayCopy = torobPeriodDayCopy(day);
                const data = day.response?.data ?? null;
                const usable = data !== null && (day.state === "available" || day.state === "stale");
                const dayClicks = usable ? data.pageTotals.clicks : null;
                const daySessions = usable ? data.pageTotals.newSessions : null;
                return (
                  <div key={day.date} className={styles.trendRow}>
                    <span className={styles.trendDate}>{formatJalali(day.date, { withMonthName: true })}</span>
                    {usable && dayClicks !== null && daySessions !== null ? (
                      <span className={styles.trendTrack} aria-hidden="true">
                        <span
                          className={styles.trendBarClicks}
                          style={{ width: `${Math.round((dayClicks / maxClicks) * 100)}%` }}
                        />
                        <span
                          className={styles.trendBarSessions}
                          style={{ width: `${Math.round((daySessions / maxClicks) * 100)}%` }}
                        />
                      </span>
                    ) : (
                      <span className={styles.periodNote}>{dayCopy.label}</span>
                    )}
                    <span className={styles.trendValue}>
                      {usable && dayClicks !== null && daySessions !== null
                        ? `${toPersianDigits(dayClicks)} کلیک · ${toPersianDigits(daySessions)} نشست جدید${day.state === "stale" ? " · ناقص" : ""}`
                        : "بدون عدد"}
                    </span>
                  </div>
                );
              })}
              <p className={styles.cellSub}>
                جمع بازه:{" "}
                {periodSummary.totals
                  ? `${formatPersianNumber(periodSummary.totals.clicks)} کلیک و ${formatPersianNumber(periodSummary.totals.newSessions)} کلیک با نشست جدید.`
                  : "در دسترس نیست."}
              </p>
            </div>
          ) : (
            <p className={styles.periodNote}>گزارش کلیک برای این بازه در دسترس نیست.</p>
          )}
        </V18Panel>

        <V18Panel
          title="محصولات پرکلیک"
          description="مرتب‌شده بر پایهٔ کلیک همین بازه؛ این رتبه‌بندی جست‌وجوی ترب یا جایگاه پیشنهاد نیست."
          actions={
            <V18Button size="sm" icon={ArrowLeftIcon} onClick={onOpenClicks}>
              دیدن همهٔ گزارش کلیک‌ها
            </V18Button>
          }
        >
          {periodDenied ? (
            <p className={styles.periodNote}>بدون دسترسی، فهرستی نمایش داده نمی‌شود.</p>
          ) : waitingForClicks ? (
            <V18Skeleton style={{ height: 180 }} />
          ) : periodSummary && periodSummary.totals ? (
            periodSummary.topProducts.length === 0 ? (
              <div className={styles.emptyBox}>
                <strong>در این بازه کلیکی ثبت نشده است</strong>
                پاسخ موفق ترب برای روزهای قابل استفاده، صفر کلیک گزارش کرده است؛ این با نبود گزارش تفاوت دارد.
              </div>
            ) : (
              <ul className={styles.drawerList}>
                {periodSummary.topProducts.map((entry) => (
                  <li key={entry.productId} className="flex items-center justify-between gap-3 py-2 border-b border-border last:border-0">
                    <div className="min-w-0">
                      <button
                        type="button"
                        className={styles.productRowButton}
                        onClick={() => onOpenProduct(entry.productId)}
                      >
                        {productNames.get(entry.productId) ?? "محصول بدون نام در این صفحه"}
                      </button>
                      <span className={styles.cellSub}>
                        شناسه: <span className={styles.mono}>{entry.productId}</span>
                      </span>
                    </div>
                    <span className={styles.numeric}>{formatPersianNumber(entry.clicks)} کلیک</span>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <p className={styles.periodNote}>
              فهرست محصولات پرکلیک فقط وقتی نمایش داده می‌شود که گزارش کلیک این بازه در دسترس باشد.
            </p>
          )}
        </V18Panel>
      </div>

      {statusError ? (
        <V18Alert tone="danger" title="وضعیت این فروشگاه در ترب خوانده نشد">
          {statusError}
        </V18Alert>
      ) : null}
      {status ? (
        <TorobStatusPanel
          view={status}
          busy={busy}
          onRefresh={onRefreshStatus}
          onRepair={onRepair}
          onTogglePage={onTogglePage}
        />
      ) : !statusError ? (
        <V18Skeleton style={{ height: 180 }} />
      ) : null}

      <V18Panel
        title="دربارهٔ این فروشگاه"
        description="اتصال و تنظیمات فروشگاه در صفحهٔ وب‌سایت‌های ترب مدیریت می‌شود؛ اینجا فقط دادهٔ تأییدشده نمایش داده می‌شود."
      >
        <dl className={styles.kv}>
          <dt>دامنه</dt>
          <dd><span className={styles.domain}>{shop.domain}</span></dd>
          <dt>وضعیت اتصال</dt>
          <dd>
            {shop.authorizationState === "authorized"
              ? shop.enabled
                ? "مجاز و انتشار روشن"
                : "مجاز، اما انتشار خاموش"
              : shop.authorizationState === "pending_approval"
                ? "در انتظار تأیید ترب"
                : shop.authorizationState === "revoked"
                  ? "لغوشده"
                  : "هنوز مجاز نشده"}
          </dd>
          <dt>وضعیت گزارش‌شدهٔ ترب</dt>
          <dd>
            {observation
              ? `${TOROB_SHOP_STATUS_COPY[observation.shopStatus].label} — ${TOROB_SHOP_STATUS_COPY[observation.shopStatus].summary}`
              : "هنوز خوانده نشده است"}
          </dd>
          <dt>محصولات منتشرنشده در فید</dt>
          <dd>{toPersianDigits(counts.blocked)} محصول</dd>
        </dl>
      </V18Panel>
    </div>
  );
}
