import Link from "next/link";
import { CouponManagerCard } from "../../_components/billing/coupon-manager-card";
import { UnsavedChangesProvider } from "../../_components/billing/unsaved-changes-provider";

/**
 * #1382 — dedicated Superadmin coupon catalogue route.
 *
 * The shared billing-tab navigation (`#1379`) links here. The card talks only
 * to the guarded `/api/platform/billing/coupons` route; quote/reservation/
 * redemption semantics remain in the canonical quote modules.
 */
export default function PlatformBillingCouponsPage() {
  return (
    <div dir="rtl" className="mx-auto w-full max-w-6xl space-y-4">
      <header className="space-y-1">
        <h1 className="text-lg font-bold text-foreground">مدیریت کوپن‌ها و کمپین‌ها</h1>
        <p className="text-sm leading-6 text-muted-foreground">
          ایجاد، ویرایش، توقف و بازنشستگی کدهای کوپن پلتفرم به‌همراه کنترل سقف مصرف، بازهٔ
          اعتبار و آمار رزرو/مصرف در یک کاتالوگ واحد.
        </p>
      </header>

      <UnsavedChangesProvider>
        <CouponManagerCard />
      </UnsavedChangesProvider>

      <nav aria-label="پیوندهای مرتبط با کوپن" className="flex flex-wrap gap-3 text-sm">
        <Link href="/platform/billing?tab=simulator" className="underline">
          اعتبارسنجی خواندنی کوپن در شبیه‌ساز تجاری
        </Link>
        <Link href="/platform/billing?tab=rules" className="underline">
          تخفیف‌های مدت و سیاست جمع تخفیف کوپن
        </Link>
        <Link href="/platform/billing?tab=audit" className="underline">
          تاریخچهٔ تغییرات تجاری
        </Link>
        <Link href="/platform/billing" className="underline">
          بازگشت به مرکز صورت‌حساب
        </Link>
      </nav>
    </div>
  );
}
