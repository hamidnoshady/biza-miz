"use client";

import type { ReactNode } from "react";
import { RefreshCwIcon } from "lucide-react";
import { V18Alert, V18Button, V18Pill } from "@/app/dashboard/v18/v18-ui";
import {
  formatPersianNumber,
  torobAnalyticsErrorCopy,
  torobPeriodStateCopy,
  type TorobClickPeriod,
  type TorobPeriodSummary,
} from "@/lib/torob/workspace";

export function PeriodControl({
  period,
  onChange,
  busy = false,
  label = "بازهٔ گزارش کلیک‌ها",
}: {
  period: TorobClickPeriod;
  onChange: (period: TorobClickPeriod) => void;
  busy?: boolean;
  label?: string;
}) {
  return (
    <div className="v18-seg" role="group" aria-label={label} aria-busy={busy || undefined}>
      <button type="button" aria-pressed={period === 7} disabled={busy} onClick={() => onChange(7)}>
        هفت روز گذشته
      </button>
      <button type="button" aria-pressed={period === 30} disabled={busy} onClick={() => onChange(30)}>
        سی روز گذشته
      </button>
    </div>
  );
}

export function PeriodStateAlerts({
  summary,
  loading,
  denied,
  requestError,
  period,
  onRetry,
}: {
  summary: TorobPeriodSummary | null;
  loading: boolean;
  denied: boolean;
  requestError: string | null;
  period: TorobClickPeriod;
  onRetry: () => void;
}) {
  if (denied) {
    return (
      <V18Alert tone="danger" title="دسترسی مشاهدهٔ آمار کلیک‌ها ندارید">
        برای دیدن کلیک‌ها و هزینه‌های این فروشگاه به مجوز مشاهدهٔ ترب نیاز است. هیچ عددی نمایش داده نمی‌شود.
      </V18Alert>
    );
  }
  if (loading && !summary) return null;
  if (!summary) {
    return (
      <V18Alert
        tone="danger"
        title="گزارش کلیک‌ها دریافت نشد"
        action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={onRetry}>تلاش دوباره</V18Button>}
      >
        {torobAnalyticsErrorCopy(requestError)}
      </V18Alert>
    );
  }
  const stateCopy = torobPeriodStateCopy(summary);
  const coverage = `${formatPersianNumber(summary.availableDays)} روز کامل، ${formatPersianNumber(summary.staleDays)} روز ناقص، ${formatPersianNumber(summary.unknownDays)} روز نامعلوم، ${formatPersianNumber(summary.unavailableDays)} روز در دسترس نبودن و ${formatPersianNumber(summary.errorDays)} روز خطا در بازهٔ ${formatPersianNumber(period)} روزه.`;
  if (summary.state === "available") return null;
  if (summary.state === "stale") {
    return (
      <V18Alert tone="warn" title="بخشی از داده‌های قدیمی یا ناقص است">
        {coverage} روز جاری هنوز در مهلت شش‌ساعتهٔ ترب است؛ اعداد همان دادهٔ ذخیره‌شدهٔ ترب است و مبنای تصمیم تازه نیست.
        {summary.totals ? ` جمع نمایش‌داده‌شده: ${formatPersianNumber(summary.totals.clicks)} کلیک.` : ""}
      </V18Alert>
    );
  }
  if (summary.state === "partial") {
    return (
      <V18Alert tone="warn" title="پوشش این بازه کامل نیست">
        {coverage} اعداد فقط از روزهای دارای پاسخ قابل استفاده جمع شده‌اند و روزهای نامعلوم یا ناموفق صفر حساب نشده‌اند.
      </V18Alert>
    );
  }
  if (summary.state === "unknown") {
    return (
      <V18Alert tone="info" title="دادهٔ کلیک هنوز معلوم نیست">
        ترب برای این روزها هنوز نتیجه‌ای ندارد (تأخیر شش‌ساعته یا محاسبه‌نشده). این وضعیت با صفر کلیک یکی نیست.
      </V18Alert>
    );
  }
  if (summary.state === "unavailable") {
    return (
      <V18Alert
        tone="danger"
        title="گزارش کلیک‌ها در دسترس نیست"
        action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={onRetry}>تلاش دوباره</V18Button>}
      >
        {torobAnalyticsErrorCopy(summary.errorCode ?? requestError)}
      </V18Alert>
    );
  }
  if (summary.state === "error") {
    return (
      <V18Alert
        tone="danger"
        title="گزارش کلیک‌ها دریافت نشد"
        action={<V18Button size="sm" variant="soft" icon={RefreshCwIcon} onClick={onRetry}>تلاش دوباره</V18Button>}
      >
        {torobAnalyticsErrorCopy(summary.errorCode ?? requestError)} این خطا به معنی صفر بودن کلیک‌ها نیست.
      </V18Alert>
    );
  }
  return (
    <V18Pill tone={stateCopy.tone}>{stateCopy.label}</V18Pill>
  );
}

export function StateBox({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="border border-dashed border-border-strong rounded-xl p-6 text-center text-sm text-muted-foreground">
      <strong className="block text-foreground text-sm mb-1">{title}</strong>
      {children ? <p className="leading-7">{children}</p> : null}
      {action ? <div className="mt-3 flex justify-center">{action}</div> : null}
    </div>
  );
}
