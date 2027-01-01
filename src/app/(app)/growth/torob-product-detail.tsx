"use client";

import type { RefObject } from "react";
import { V18Alert, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { toPersianDigits } from "@/lib/digits";
import {
  PRODUCT_STATE_COPY,
  type ShopProductRow,
} from "@/lib/torob/publication";
import {
  TOROB_PRICE_REPORT_STATUS_COPY,
  formatPersianNumber,
  formatRial,
  formatTehranDateTime,
  torobAnalyticsErrorCopy,
  type TorobPeriodSummary,
  type TorobPriceReportResponse,
  type TorobProductEvidence,
} from "@/lib/torob/workspace";
import {
  TOROB_PRODUCT_STATUS_COPY,
  torobStatusTone,
} from "@/lib/torob/observed-state";
import type { PublicationResponse } from "./torob-workspace-shared";
import { formatToman } from "./torob-workspace-shared";
import styles from "./torob-workspace.module.css";

const STATE_TONE = {
  published: "positive",
  excluded: "neutral",
  unselected: "neutral",
  blocked: "danger",
} as const;

export function TorobProductDetail({
  open,
  onClose,
  productId,
  product,
  publication,
  evidence,
  periodSummary,
  periodDenied,
  periodLoading,
  priceReports,
  priceReportsDenied,
  priceReportsLoading,
  priceReportsError,
  returnFocusRef,
}: {
  open: boolean;
  onClose: () => void;
  productId: string | null;
  product: ShopProductRow | null;
  publication: PublicationResponse | null;
  evidence: TorobProductEvidence | null;
  periodSummary: TorobPeriodSummary | null;
  periodDenied: boolean;
  periodLoading: boolean;
  priceReports: TorobPriceReportResponse | null;
  priceReportsDenied: boolean;
  priceReportsLoading: boolean;
  priceReportsError: string | null;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const id = productId ?? product?.id ?? "";
  const rule = publication?.shop.publicationRule === "selected" ? "فقط محصولات انتخابی" : "همهٔ محصولات";
  const reportState = priceReports?.state;
  const reportsUnavailable = priceReportsDenied || priceReportsError !== null ||
    (reportState !== undefined && reportState !== "available" && reportState !== "stale") ||
    (!priceReportsLoading && !priceReports);
  const clickUnavailable = periodDenied || periodSummary === null ||
    (periodSummary.state !== "available" && periodSummary.state !== "stale" && periodSummary.state !== "partial");
  const productReports = evidence?.priceReports ?? [];
  const staleReports = reportState === "stale";

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      width="md"
      eyebrow="شواهد محصول"
      title={product?.name ?? `محصول ${id}`}
      description="هرچه از APIهای تأییدشده دربارهٔ این محصول می‌دانیم؛ جایگاه مشاهده‌شده و پیشنهادهای رقیب در دسترس نیست."
      returnFocusRef={returnFocusRef}
      initialFocus="body"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            شناسهٔ محصول: <span className={styles.mono}>{id}</span>
          </span>
          <span>قاعدهٔ انتشار: {rule}</span>
        </div>
      }
    >
      <div className={styles.drawerStack}>
        {!product ? (
          <V18Alert tone="info" title="این محصول در صفحهٔ فعلی فهرست انتشار نیست">
            شواهد زیر فقط از گزارش‌های کلیک، گزارش قیمت و وضعیت ترب برای همین شناسه آمده است. برای دیدن قیمت و
            وضعیت انتشار، شناسه را در جست‌وجوی محصولات جست‌وجو کنید.
          </V18Alert>
        ) : null}

        <section className={styles.drawerSection} aria-label="مشخصات انتشار">
          <h4>مشخصات انتشار در بیزامیز</h4>
          {product ? (
            <dl className={styles.kv}>
              <dt>نام محصول</dt>
              <dd>{product.name}</dd>
              <dt>شناسهٔ محصول</dt>
              <dd><span className={styles.mono}>{product.id}</span></dd>
              <dt>قیمت فروشگاه</dt>
              <dd>{formatToman(product.priceToman)}</dd>
              <dt>دسته‌بندی</dt>
              <dd>{product.categoryName ?? "ثبت نشده"}</dd>
              <dt>وضعیت انتشار</dt>
              <dd>
                <V18Pill tone={STATE_TONE[product.state]}>{PRODUCT_STATE_COPY[product.state]}</V18Pill>
              </dd>
              <dt>وضعیت گزارش‌شدهٔ ترب</dt>
              <dd>
                {product.torobStatus ? (
                  <>
                    <V18Pill tone={torobStatusTone(product.torobStatus)}>
                      {TOROB_PRODUCT_STATUS_COPY[product.torobStatus]}
                    </V18Pill>
                    <span className={styles.cellSub}>
                      {toPersianDigits(product.torobPages)} صفحه در ترب
                    </span>
                  </>
                ) : (
                  "ترب وضعیتی برای این محصول گزارش نکرده است"
                )}
              </dd>
              {product.reasonCopy ? (
                <>
                  <dt>دلیل منتشر نشدن</dt>
                  <dd>{product.reasonCopy}</dd>
                </>
              ) : null}
            </dl>
          ) : (
            <dl className={styles.kv}>
              <dt>شناسهٔ محصول</dt>
              <dd><span className={styles.mono}>{id}</span></dd>
              <dt>وضعیت انتشار</dt>
              <dd>در فهرست انتشار این صفحه دیده نشد؛ نبودن در این صفحه به معنای حذف از کاتالوگ نیست.</dd>
            </dl>
          )}
        </section>

        <section className={styles.drawerSection} aria-label="شواهد کلیک">
          <h4>شواهد کلیک در بازهٔ گزارش</h4>
          {periodDenied ? (
            <V18Alert tone="danger" title="دسترسی کلیک‌ها را ندارید">
              هیچ عددی برای این بخش نمایش داده نمی‌شود.
            </V18Alert>
          ) : periodLoading && !periodSummary ? (
            <p>گزارش کلیک‌ها هنوز دریافت نشده است.</p>
          ) : clickUnavailable ? (
            <p>
              گزارش کلیک این بازه در دسترس نیست؛ شمار کلیک صفر نمایش داده نمی‌شود.
              {periodSummary?.errorCode ? ` ${torobAnalyticsErrorCopy(periodSummary.errorCode)}` : ""}
            </p>
          ) : evidence ? (
            <dl className={styles.kv}>
              <dt>کلیک ثبت‌شده</dt>
              <dd>{formatPersianNumber(evidence.clickCount)} کلیک</dd>
              <dt>کلیک آغازگر نشست</dt>
              <dd>{formatPersianNumber(evidence.newSessionClicks)} کلیک</dd>
              <dt>بازه</dt>
              <dd>
                {toPersianDigits(periodSummary?.period ?? 7)} روز گذشته
                {periodSummary?.state === "stale" || periodSummary?.state === "partial"
                  ? " (پوشش ناقص یا شامل دادهٔ ناقص؛ اعداد فقط از روزهای قابل استفاده‌اند)"
                  : ""}
              </dd>
            </dl>
          ) : null}
          <p className={styles.cellSub}>
            گزارش کلیک دلیل ترتیب نمایش در ترب نیست و فقط کلیک‌های ثبت‌شده را نشان می‌دهد.
          </p>
        </section>

        <section className={styles.drawerSection} aria-label="گزارش‌های قیمت">
          <h4>گزارش‌های قیمت باز</h4>
          {priceReportsDenied ? (
            <V18Alert tone="danger" title="دسترسی گزارش قیمت را ندارید">
              هیچ گزارشی نمایش داده نمی‌شود.
            </V18Alert>
          ) : reportsUnavailable ? (
            <p>
              گزارش قیمت در دسترس نیست؛ نبود گزارش با صفر گزارش یکی نیست.
              {priceReportsError ? ` ${torobAnalyticsErrorCopy(priceReportsError)}` : ""}
            </p>
          ) : priceReportsLoading && !priceReports ? (
            <p>گزارش قیمت هنوز دریافت نشده است.</p>
          ) : staleReports ? (
            <V18Alert tone="warn" title="آخرین گزارش قیمت قدیمی است">
              اعداد زیر از آخرین نسخهٔ ذخیره‌شده است و ممکن است تازه نباشد.
            </V18Alert>
          ) : null}
          {!reportsUnavailable && !priceReportsLoading && productReports.length === 0 ? (
            <p>گزارش قیمت بازی برای این محصول در پاسخ موفق فعلی وجود ندارد.</p>
          ) : null}
          {productReports.length > 0 ? (
            <ul className={styles.drawerList}>
              {productReports.map((report) => (
                <li key={report.reportId} className={styles.drawerSection}>
                  <p className="font-medium text-foreground">
                    {report.reportType} — <V18Pill tone={report.isOpen ? "warn" : "neutral"}>
                      {TOROB_PRICE_REPORT_STATUS_COPY[report.status]}
                    </V18Pill>
                  </p>
                  <dl className={styles.kv}>
                    <dt>تعداد گزارش</dt>
                    <dd>{toPersianDigits(report.reportCount)}</dd>
                    <dt>اولین گزارش</dt>
                    <dd>{formatTehranDateTime(report.firstReportedAt)}</dd>
                    <dt>آخرین گزارش</dt>
                    <dd>{formatTehranDateTime(report.reportedAt)}</dd>
                    <dt>قیمت هنگام گزارش</dt>
                    <dd>{formatRial(report.priceAtReportTimeRial)}</dd>
                    <dt>قیمت فعلی</dt>
                    <dd>{formatRial(report.currentPriceRial)}</dd>
                  </dl>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={styles.cellSub}>
            متن آزاد گزارش‌های کاربران و فیلدهای مستندنشده از API عبور نمی‌کنند و اینجا نمایش داده نمی‌شوند.
          </p>
        </section>

        <section className={styles.drawerSection} aria-label="جایگاه مشاهده‌شده و پیشنهادهای رقیب">
          <h4>جایگاه مشاهده‌شده و پیشنهادهای قابل مقایسه</h4>
          <V18Alert tone="info" title="جایگاه مشاهده‌شده: نامشخص">
            {evidence?.offerPositionReason ??
              "منبع تأییدشده‌ای برای مشاهدهٔ جایگاه پیشنهاد یا پیشنهادهای رقیب در دسترس نیست؛ جایگاه نمایش داده نمی‌شود و حدس زده نمی‌شود."}
          </V18Alert>
          <p className={styles.cellSub}>
            ترتیب پیشنهادها در صفحهٔ محصول با رتبهٔ جست‌وجو، جایگاه آگهی یا ترتیب قیمت یکی نیست. بدون منبع
            تأییدشده و شرایط مقایسه (گونه، بسته، موجودی و واحد) هیچ عدد ترتیبی ساخته نمی‌شود.
          </p>
          <h4>چه چیزی را می‌دانیم؟</h4>
          <ul className={styles.drawerList}>
            {product ? (
              <li>
                وضعیت انتشار در بیزامیز: {PRODUCT_STATE_COPY[product.state]}
                {product.torobStatus ? ` · گزارش ترب: ${TOROB_PRODUCT_STATUS_COPY[product.torobStatus]}` : ""}
              </li>
            ) : null}
            {evidence && !clickUnavailable ? (
              <li>{formatPersianNumber(evidence.clickCount)} کلیک در بازهٔ انتخاب‌شده ثبت شده است.</li>
            ) : null}
            {productReports.length > 0
              ? <li>{toPersianDigits(productReports.length)} گزارش قیمت باز برای این محصول ثبت شده است.</li>
              : null}
            {product && !product.torobStatus && productReports.length === 0 && (!evidence || evidence.clickCount === 0) ? (
              <li>هیچ شاهد قابل مقایسه‌ای از APIهای تأییدشده برای این محصول وجود ندارد؛ این وضعیت با «بی‌ایراد بودن» یکی نیست.</li>
            ) : null}
          </ul>
        </section>
      </div>
    </V18SlideOver>
  );
}
