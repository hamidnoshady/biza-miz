import Link from "next/link";

/**
 * #1379 navigation target for the dedicated #1382 coupon/promotions manager.
 *
 * Coupon CRUD and campaign/redemption management belong to #1382; this route is
 * intentionally a small Persian signpost so the shared billing-tab navigation
 * is never a dead link. It reads no data and writes nothing.
 */
export default function PlatformBillingCouponsPage() {
  return (
    <div dir="rtl" className="mx-auto w-full max-w-4xl space-y-4">
      <header className="space-y-1">
        <h1 className="text-lg font-bold text-foreground">مدیریت کوپن‌ها و کمپین‌ها (#1382)</h1>
        <p className="text-sm leading-6 text-muted-foreground">
          ایجاد، ویرایش، توقف و بازنشستگی کدهای کوپن، قواعد کمپین و مدیریت رزرو/مصرف در بخش اختصاصی #1382 انجام می‌شود.
          این مسیر فعلاً فقط پیوند ناوبری از تب‌های مرکز صورت‌حساب است و هیچ عملیات کوپنی انجام نمی‌دهد.
        </p>
      </header>
      <nav aria-label="پیوندهای مرتبط با کوپن" className="flex flex-wrap gap-3 text-sm">
        <Link href="/platform/billing?tab=simulator" className="underline">
          اعتبارسنجی خواندنی کوپن در شبیه‌ساز تجاری
        </Link>
        <Link href="/platform/billing?tab=rules" className="underline">
          تخفیف‌های مدت و سیاست جمع تخفیف کوپن
        </Link>
        <Link href="/platform/billing" className="underline">
          بازگشت به مرکز صورت‌حساب
        </Link>
      </nav>
    </div>
  );
}
