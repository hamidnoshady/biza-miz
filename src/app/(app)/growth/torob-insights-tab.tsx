"use client";

import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { toPersianDigits } from "@/lib/digits";
import { formatTehranDateTime, type TorobInsightReport } from "@/lib/torob/workspace";
import styles from "./torob-workspace.module.css";

export function TorobInsightsTab({
  report,
  loading,
  denied,
  onOpenFact,
  onRefresh,
}: {
  report: TorobInsightReport | null;
  loading: boolean;
  denied: boolean;
  onOpenFact: (href: string) => void;
  onRefresh: () => void;
}) {
  if (denied) {
    return (
      <V18Alert tone="danger" title="دسترسی مشاهدهٔ بینش‌ها ندارید">
        برای دیدن داده‌های این فروشگاه به مجوز مشاهدهٔ ترب نیاز است. هیچ یافته‌ای نمایش داده نمی‌شود.
      </V18Alert>
    );
  }

  if (loading || !report) {
    return (
      <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال آماده‌سازی بینش‌ها">
        <div className={styles.skeletonStack} aria-hidden="true">
          <V18Skeleton style={{ height: 150 }} />
          <V18Skeleton style={{ height: 150 }} />
          <V18Skeleton style={{ height: 180 }} />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.pageStack}>
      <V18Alert tone="info" title="خواندنی و محدود به همین فروشگاه">
        {report.note}
      </V18Alert>

      <V18Panel
        title="یافته‌های تأییدشده"
        description="هر یافته از گزارش‌های تأییدشدهٔ همین فروشگاه آمده و منبع، زمان بررسی و لینک شاهد را همراه دارد."
        actions={
          <V18Button size="sm" variant="ghost" icon={RefreshCwIcon} onClick={onRefresh}>
            بازخوانی منابع
          </V18Button>
        }
      >
        {report.facts.length === 0 ? (
          <div className={styles.emptyBox}>
            <strong>{report.state === "empty" ? "هنوز یافتهٔ تأییدشده‌ای نیست" : "یافته‌ای برای نمایش نیست"}</strong>
            {report.state === "empty"
              ? "تا دریافت پاسخ موفق از گزارش‌های ترب، هیچ نتیجه‌ای ساخته نمی‌شود؛ نبود داده با صفر یکی نیست."
              : "منابع فعلی یافته‌ای برنگرداندند."}
          </div>
        ) : (
          <div className={styles.capabilityGrid}>
            {report.facts.map((fact) => (
              <article key={fact.key} className={styles.insightFact}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h4>{fact.title}</h4>
                  {fact.stale ? <V18Pill tone="warn">نیازمند توجه: دادهٔ ناقص یا قدیمی</V18Pill> : null}
                </div>
                <p>{fact.detail}</p>
                <div className={styles.insightMeta}>
                  منبع: {fact.source}
                  {fact.checkedAt ? ` · بررسی: ${formatTehranDateTime(fact.checkedAt)}` : " · زمان بررسی ثبت نشده"}
                  {fact.productId ? (
                    <>
                      <br />
                      شناسهٔ محصول: <span className={styles.mono}>{fact.productId}</span>
                    </>
                  ) : null}
                </div>
                <div className={styles.cardFoot}>
                  <V18Button size="sm" variant="soft" icon={ArrowLeftIcon} onClick={() => onOpenFact(fact.href)}>
                    {fact.actionLabel}
                  </V18Button>
                </div>
              </article>
            ))}
          </div>
        )}
        <p className={styles.cellSub}>
          این خلاصه پاسخ آماده بر پایهٔ داده‌های مجاز است؛ گفت‌وگو با مدل بیرونی، امتیازدهی خودکار یا تغییر
          خودکار در این صفحه وجود ندارد.
        </p>
      </V18Panel>

      <div className={styles.twoCol}>
        <V18Panel
          title="فرضیه‌ها"
          description="چیزهایی که می‌توانند توضیح باشند، اما دادهٔ کافی برای تأییدشان در این صفحه نیست."
        >
          <ul className={styles.unsupportedList}>
            {report.hypotheses.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </V18Panel>
        <V18Panel
          title="دادهٔ ناکافی یا پشتیبانی‌نشده"
          description="این موارد به‌عنوان واقعیت، صفر یا رتبه نمایش داده نمی‌شوند."
        >
          <ul className={styles.unsupportedList}>
            {report.unavailable.map((item) => <li key={item}>{item}</li>)}
          </ul>
          <p className={styles.cellSub}>
            {toPersianDigits(report.facts.length)} یافته از منابع تأییدشده و {toPersianDigits(report.unavailable.length)} مورد
            بدون منبع قابل استفاده.
          </p>
        </V18Panel>
      </div>
    </div>
  );
}
