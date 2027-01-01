"use client";

import { RefreshCwIcon } from "lucide-react";
import { V18Alert, V18Button, V18Kpi, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { DataTable } from "@/app/dashboard/data-table";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import {
  TOROB_CLICK_TYPE_COPY,
  formatPersianNumber,
  formatRial,
  formatTehranDateTime,
  torobPeriodDayCopy,
  type TorobClickPeriod,
  type TorobPeriodSummary,
} from "@/lib/torob/workspace";
import { PeriodControl, PeriodStateAlerts } from "./torob-workspace-ui";
import styles from "./torob-workspace.module.css";

export function TorobClicksTab({
  period,
  onPeriodChange,
  summary,
  loading,
  denied,
  requestError,
  dayProgress,
  onRefresh,
  onOpenProduct,
}: {
  period: TorobClickPeriod;
  onPeriodChange: (period: TorobClickPeriod) => void;
  summary: TorobPeriodSummary | null;
  loading: boolean;
  denied: boolean;
  requestError: string | null;
  dayProgress: { done: number; total: number } | null;
  onRefresh: () => void;
  onOpenProduct: (productId: string) => void;
}) {
  const totals = denied ? null : summary?.totals ?? null;
  const waiting = loading && !summary && !denied;
  const rows = denied || !summary ? [] : summary.rows;

  return (
    <div className={styles.pageStack}>
      <div className={styles.periodRow}>
        <PeriodControl period={period} onChange={onPeriodChange} busy={loading} />
        <div className="flex items-center gap-2 flex-wrap">
          {loading && dayProgress ? (
            <span className={styles.periodNote}>
              دریافت روز {toPersianDigits(dayProgress.done)} از {toPersianDigits(dayProgress.total)}
            </span>
          ) : null}
          <V18Button
            size="sm"
            variant="ghost"
            icon={RefreshCwIcon}
            busy={loading}
            busyLabel="در حال بازخوانی…"
            onClick={onRefresh}
          >
            بازخوانی
          </V18Button>
        </div>
      </div>

      <PeriodStateAlerts
        summary={summary}
        loading={loading}
        denied={denied}
        requestError={requestError}
        period={period}
        onRetry={onRefresh}
      />

      {waiting ? (
        <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال دریافت گزارش کلیک‌ها">
          <div className={styles.skeletonKpis} aria-hidden="true">
            {[0, 1, 2, 3].map((index) => <V18Skeleton key={index} style={{ height: 118 }} />)}
          </div>
        </div>
      ) : (
        <div className={styles.kpiGrid}>
          <V18Kpi
            label="کلیک‌ها"
            value={totals ? formatPersianNumber(totals.clicks) : "—"}
            unit={totals ? "کلیک" : undefined}
            hint={
              summary && !denied
                ? `${formatJalali(summary.startDate, { withMonthName: true })} تا ${formatJalali(summary.endDate, { withMonthName: true })}`
                : "گزارش در دسترس نیست"
            }
          />
          <V18Kpi
            label="کلیک با نشست جدید"
            value={totals ? formatPersianNumber(totals.newSessions) : "—"}
            unit={totals ? "کلیک" : undefined}
            hint={totals ? "شمارش کلیک‌هایی که نشست تازه آغاز کرده‌اند" : "در نبود گزارش، عددی ساخته نمی‌شود"}
          />
          <V18Kpi
            label="هزینهٔ ثبت‌شدهٔ کلیک"
            value={totals ? formatPersianNumber(totals.clickCostRial) : "—"}
            unit={totals ? "ریال" : undefined}
            hint="جمع click_price در همان روزهای قابل استفاده؛ واحد ریال"
          />
          <V18Kpi
            label="هزینهٔ جایگاه خرید"
            value={totals ? formatPersianNumber(totals.buyboxCostRial) : "—"}
            unit={totals ? "ریال" : undefined}
            hint="جمع buybox_click_price در همان روزهای قابل استفاده؛ واحد ریال"
          />
        </div>
      )}

      {summary && !denied ? (
        <V18Panel
          title="پوشش روزانه"
          description="پاسخ هر روز جدا نگه داشته می‌شود؛ روز نامعلوم یا ناموفق صفر حساب نمی‌شود."
        >
          <DataTable
            caption="وضعیت دریافت گزارش کلیک برای هر روز بازه"
            tableClassName={styles.responsiveTable}
            dedicatedMobileView
            frame={false}
          >
            <thead>
              <tr>
                <th scope="col">روز (تهران)</th>
                <th scope="col">وضعیت</th>
                <th scope="col">کلیک</th>
                <th scope="col">نشست جدید</th>
                <th scope="col">توضیح</th>
              </tr>
            </thead>
            <tbody>
              {summary.days.map((day) => {
                const copy = torobPeriodDayCopy(day);
                const data = day.response?.data ?? null;
                const usable = data !== null && (day.state === "available" || day.state === "stale");
                return (
                  <tr key={day.date}>
                    <td data-label="روز (تهران)">{formatJalali(day.date, { withMonthName: true })}</td>
                    <td data-label="وضعیت"><V18Pill tone={copy.tone}>{copy.label}</V18Pill></td>
                    <td data-label="کلیک" className={styles.numeric}>
                      {usable ? toPersianDigits(data.pageTotals.clicks) : "—"}
                    </td>
                    <td data-label="نشست جدید" className={styles.numeric}>
                      {usable ? toPersianDigits(data.pageTotals.newSessions) : "—"}
                    </td>
                    <td data-label="توضیح">
                      {usable
                        ? day.state === "stale"
                          ? "دادهٔ ذخیره‌شدهٔ ترب در مهلت شش‌ساعته؛ ناقص است."
                          : "پاسخ موفق ترب برای همین روز."
                        : "بدون دادهٔ قابل استفاده؛ این روز در جمع نیامده است."}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        </V18Panel>
      ) : null}

      {denied ? null : waiting ? (
        <V18Skeleton style={{ height: 240 }} />
      ) : summary && totals ? (
        <V18Panel
          title="کلیک‌های ثبت‌شده"
          description="فقط ردیف‌های دریافتی از گزارش کلیک ترب؛ IP و نشانی خام محصول در API حذف شده‌اند."
        >
          {summary.truncatedDays > 0 ? (
            <V18Alert tone="warn" title="برخی روزها بیش از یک صفحه کلیک دارند">
              {toPersianDigits(summary.truncatedDays)} روز بیش از {toPersianDigits(500)} ردیف داشته و فقط صفحهٔ اول
              آن روزها در این جدول و جمع نمایش داده شده است؛ جمع کامل آن روزها بیشتر از عدد این صفحه است.
            </V18Alert>
          ) : null}
          {rows.length === 0 ? (
            <div className={styles.emptyBox}>
              <strong>در این بازه کلیکی ثبت نشده است</strong>
              پاسخ موفق ترب برای روزهای قابل استفاده صفر کلیک گزارش کرده است؛ این با نبود گزارش تفاوت دارد.
            </div>
          ) : (
            <DataTable
              caption="ردیف‌های کلیک ثبت‌شده در بازهٔ انتخاب‌شده"
              tableClassName={styles.responsiveTable}
              dedicatedMobileView
              frame={false}
            >
              <thead>
                <tr>
                  <th scope="col">محصول</th>
                  <th scope="col">زمان کلیک (تهران)</th>
                  <th scope="col">نوع</th>
                  <th scope="col">نشست</th>
                  <th scope="col">هزینهٔ کلیک</th>
                  <th scope="col">قیمت محصول هنگام کلیک</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 200).map((row, index) => (
                  <tr key={`${row.productId}-${row.clickedAt}-${index}`}>
                    <td data-label="محصول">
                      <button
                        type="button"
                        className={styles.productRowButton}
                        onClick={() => onOpenProduct(row.productId)}
                      >
                        <span className={styles.mono}>{row.productId}</span>
                      </button>
                    </td>
                    <td data-label="زمان کلیک (تهران)">{formatTehranDateTime(row.clickedAt)}</td>
                    <td data-label="نوع">{TOROB_CLICK_TYPE_COPY[row.clickType]}</td>
                    <td data-label="نشست">{row.newSession ? "نشست جدید" : "ادامهٔ نشست"}</td>
                    <td data-label="هزینهٔ کلیک" className={styles.numeric}>{formatRial(row.clickPriceRial)}</td>
                    <td data-label="قیمت محصول هنگام کلیک" className={styles.numeric}>
                      {formatRial(row.productPriceRial)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
          {rows.length > 200 ? (
            <p className={styles.cellSub}>
              {toPersianDigits(rows.length - 200)} ردیف دیگر در این بازه دریافت شده که در جدول خلاصه نشده است.
            </p>
          ) : null}
          <p className={styles.cellSub}>
            هزینه‌ها به ریال و همان‌گونه که ترب گزارش کرده نمایش داده می‌شوند؛ این صفحه هیچ مبلغی را به حساب
            متصل نمی‌کند یا تغییر نمی‌دهد.
          </p>
        </V18Panel>
      ) : !waiting && !denied ? (
        <div className={styles.emptyBox}>
          <strong>جدول کلیک‌ها در دسترس نیست</strong>
          برای این بازه گزارش قابل استفاده‌ای دریافت نشده است؛ هیچ ردیفی ساخته یا صفر نمایش داده نمی‌شود.
        </div>
      ) : null}
    </div>
  );
}
