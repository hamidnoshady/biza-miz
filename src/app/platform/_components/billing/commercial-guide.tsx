"use client";

/**
 * #1379 — shared Persian explanation and cross-links for the three commercial
 * tabs. One canonical copy keeps packaging/limits, consumption and
 * setup/enabled-time from drifting apart and points operators to the sibling
 * tab that owns each part, the read-only simulator, and the dedicated #1382
 * coupon manager.
 */
import Link from "next/link";
import { InfoBox } from "../../ui";

export type CommercialGuideTab = "plans" | "usage" | "services";

const GUIDE_COPY: Record<CommercialGuideTab, { title: string; summary: string }> = {
  plans: {
    title: "بسته‌بندی و سقف‌ها (پلن‌ها و بسته‌ها)",
    summary:
      "قیمت پایهٔ پلن، سقف شعبه/عضو/سفارش، اعتبار هوش مصنوعی، مزایای پلن و قیمت قابلیت‌ها اینجا تعیین می‌شود. مصرف واقعی در تب «تعرفه مصرف و اعتبار» و هزینهٔ راه‌اندازی و زمان فعال در تب «سرویس‌ها و نرخ ساعتی» قیمت‌گذاری می‌شود.",
  },
  usage: {
    title: "مصرف واقعی (تعرفه مصرف و اعتبار)",
    summary:
      "نرخ هر قطعهٔ پیامک/ایمیل، تعرفهٔ رسانه و هوش مصنوعی و بسته‌های اعتبار اینجا تعیین می‌شود. بسته‌بندی و سقف پلن‌ها در تب «پلن‌ها و بسته‌ها» و هزینهٔ راه‌اندازی و زمان فعال در تب «سرویس‌ها و نرخ ساعتی» است.",
  },
  services: {
    title: "راه‌اندازی و زمان فعال (سرویس‌ها و نرخ ساعتی)",
    summary:
      "هزینهٔ یک‌بار راه‌اندازی، نرخ هر ساعت فعال‌بودن و بسته‌های پیش‌پرداخت ۱/۳/۱۲ ماهه اینجا تعیین می‌شود. بسته‌بندی و سقف پلن‌ها در تب «پلن‌ها و بسته‌ها» و مصرف متری در تب «تعرفه مصرف و اعتبار» است.",
  },
};

export const COMMERCIAL_GUIDE_LINKS: { key: CommercialGuideTab | "simulator" | "coupons"; href: string; label: string }[] = [
  { key: "plans", href: "/platform/billing?tab=plans", label: "پلن‌ها و بسته‌ها" },
  { key: "usage", href: "/platform/billing?tab=usage", label: "تعرفه مصرف و اعتبار" },
  { key: "services", href: "/platform/billing?tab=services", label: "سرویس‌ها و نرخ ساعتی" },
  { key: "simulator", href: "/platform/billing?tab=simulator", label: "شبیه‌ساز تجاری (خواندنی)" },
  { key: "coupons", href: "/platform/billing/coupons", label: "مدیریت کوپن‌ها و کمپین‌ها (#1382)" },
];

export function BillingCommercialGuide({ active }: { active: CommercialGuideTab }) {
  const copy = GUIDE_COPY[active];
  const links = COMMERCIAL_GUIDE_LINKS.filter((item) => item.key !== active);

  return (
    <div aria-label={`راهنمای ${copy.title}`}>
      <InfoBox>
        <p className="font-semibold text-foreground">{copy.title}</p>
        <p className="mt-1 leading-6">{copy.summary}</p>
        <p className="mt-1 text-xs leading-6">
          عدد ۰ فقط وقتی از سوی سرور مجاز باشد معنای صریح خودش را دارد و با «تعیین‌نشده یا منتشرنشده» (نامشخص/غیرقابل فروش یا قفل) یکی نیست:
          قیمت یا سهمیهٔ صفر یعنی رایگان/بدون سهمیه، تخفیف، مالیات یا حاشیهٔ سود صفر یعنی غیرفعال/بدون افزوده، و آستانه یا سقف صفر یعنی بدون حداقل.
          نرخ تبدیل دلار باید بزرگ‌تر از صفر باشد؛ صفر یا خالی در آن یعنی تعیین‌نشده، نه رایگان. معنای دقیق هر فیلد از راهنمای همان فیلد می‌آید.
        </p>
        <nav aria-label="پیوندهای مرتبط بخش تجاری" className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {links.map((item) => (
            <Link key={item.key} href={item.href} className="underline">
              {item.label}
            </Link>
          ))}
        </nav>
      </InfoBox>
    </div>
  );
}
