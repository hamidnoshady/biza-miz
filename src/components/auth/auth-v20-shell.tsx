"use client";

/**
 * The approved V20 full-bleed auth shell: auth column on the right (RTL), the
 * dark brand panel on the left, and the 60px V20 topbar/footer around them.
 *
 * Shared by `/login`, `/signup` and `/onboarding` so those screens are one
 * composition rather than three near-copies. Styling lives in the page-scoped
 * CSS module (auth-v20.module.css), which scopes the V20 tokens to `.root`
 * and flips them under the app's `.dark` class.
 */
import type { ReactNode } from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import {
  ArrowLeftRightIcon,
  LayoutTemplateIcon,
  MoonIcon,
  PackageIcon,
  SparklesIcon,
  SunIcon,
  TrendingUpIcon,
  UsersIcon,
} from "lucide-react";
import { brandName } from "@/lib/brand";
import styles from "./auth-v20.module.css";

type ShellTab = "login" | "signup" | null;

const MODULES: Array<{ title: string; note: string; icon: typeof SparklesIcon }> = [
  { title: "دستیار هوشمند", note: "گزارش فوری و اجرای کارهای روزمره", icon: SparklesIcon },
  { title: "حسابداری و انبار", note: "اسناد، موجودی لحظه‌ای و بهای تمام‌شده", icon: PackageIcon },
  { title: "ارتباط با مشتری (CRM)", note: "پروندهٔ مشتری، پیگیری و وفاداری", icon: UsersIcon },
  { title: "رشد و بازاریابی", note: "کمپین، کد تخفیف و تحلیل بازگشت سرمایه", icon: TrendingUpIcon },
  { title: "وب‌سایت بومی (CMS)", note: "فروشگاه و صفحات اختصاصی بدون وابستگی", icon: LayoutTemplateIcon },
  { title: "وردپرس و ووکامرس", note: "همگام‌سازی دوطرفهٔ سفارش و موجودی", icon: ArrowLeftRightIcon },
];

export function AuthV20Shell({
  active = null,
  children,
  footer,
  loginHref = "/login",
  signupHref = "/signup",
}: {
  /** Which switcher tab is selected; `null` hides the switcher (onboarding). */
  active?: ShellTab;
  children: ReactNode;
  /** The footer line under the form; omitted renders the spacing-only foot. */
  footer?: ReactNode;
  loginHref?: string;
  signupHref?: string;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const name = brandName("fa");

  return (
    <div className={styles.root}>
      <header className={styles.topbar}>
        <Link className={styles.brandline} href="/" aria-label={name}>
          <span className={styles.logo} aria-hidden="true">
            ب<span className={styles.logoDot} />
          </span>
          <span className={styles.brandCopy}>
            <strong className={styles.brandName}>{name}</strong>
            <small className={styles.brandNote}>فضای کار یکپارچهٔ کسب‌وکار</small>
          </span>
        </Link>

        <div className={styles.topEnd}>
          <span className={styles.syncPill}>
            <i className={styles.liveDot} aria-hidden="true" />
            <span>ابر {name} · متصل</span>
          </span>
          <button
            className={styles.iconBtn}
            type="button"
            aria-label="تغییر تم روشن و تیره"
            title="تغییر تم"
            onClick={() => setTheme(isDark ? "light" : "dark")}
          >
            {isDark ? (
              <SunIcon width={16} height={16} aria-hidden="true" />
            ) : (
              <MoonIcon width={16} height={16} aria-hidden="true" />
            )}
          </button>
          <Link className={`${styles.btn} ${styles.btnSm}`} href="/">
            بازگشت به سایت
          </Link>
        </div>
      </header>

      <main className={styles.stage}>
        <div className={styles.authGrid}>
          <section className={styles.panel} aria-label="ورود و ساخت حساب کاربری">
            <div className={styles.panelTop}>
              {active ? (
                <div className={`${styles.chipGroup} ${styles.chipGroupFull}`} role="tablist" aria-label="انتخاب ورود یا ساخت حساب">
                  <Link
                    className={`${styles.chipTab} ${active === "login" ? styles.chipTabActive : ""}`}
                    href={loginHref}
                    role="tab"
                    aria-selected={active === "login"}
                    aria-current={active === "login" ? "page" : undefined}
                  >
                    ورود به حساب
                  </Link>
                  <Link
                    className={`${styles.chipTab} ${active === "signup" ? styles.chipTabActive : ""}`}
                    href={signupHref}
                    role="tab"
                    aria-selected={active === "signup"}
                    aria-current={active === "signup" ? "page" : undefined}
                  >
                    ساخت حساب
                  </Link>
                </div>
              ) : (
                <span className={styles.panelTopSpacer} aria-hidden="true" />
              )}
            </div>

            <div className={styles.panelBody}>{children}</div>

            <div className={styles.panelFoot}>
              {footer ?? <span className={styles.panelFootEmpty} aria-hidden="true" />}
            </div>
          </section>

          <aside className={styles.heroPanel} aria-label="معرفی پلتفرم بیزامیز">
            <span className={`${styles.crosshair} ${styles.crosshairTr}`} aria-hidden="true">+</span>
            <span className={`${styles.crosshair} ${styles.crosshairTl}`} aria-hidden="true">+</span>
            <span className={`${styles.crosshair} ${styles.crosshairBr}`} aria-hidden="true">+</span>
            <span className={`${styles.crosshair} ${styles.crosshairBl}`} aria-hidden="true">+</span>

            <div className={styles.heroTop}>
              <div className={styles.heroBadges}>
                <span className={styles.heroBadge}>پلتفرم یکپارچهٔ V20</span>
                <span className={`${styles.heroBadge} ${styles.heroBadgeNeutral}`}>
                  وب · دسکتاپ · موبایل
                </span>
              </div>
              <h2 className={styles.heroTitle}>یک ورود، همهٔ بخش‌های کسب‌وکار شما در یکجا</h2>
              <p className={styles.heroLede}>
                از ثبت سفارش و انبارداری دقیق تا گزارش‌های حسابداری، ارتباط با مشتری، وب‌سایت بومی و
                دستیار هوشمند — همه روی یک هستهٔ هماهنگ و سریع.
              </p>
            </div>

            <div className={styles.moduleGrid}>
              {MODULES.map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.title} className={styles.modCard}>
                    <span className={styles.modIco} aria-hidden="true">
                      <Icon size={15} />
                    </span>
                    <div className={styles.modCopy}>
                      <strong>{item.title}</strong>
                      <small>{item.note}</small>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className={styles.heroList}>
              <div className={styles.heroListItem}>
                <span>وضعیت سرویس ابری</span>
                <b>
                  <i className={styles.heroListDot} aria-hidden="true" /> عملیاتی ·{" "}
                  <span className={styles.bdi}>۹۹٫۹٪</span>
                </b>
              </div>
              <div className={styles.heroListItem}>
                <span>روش‌های احراز هویت</span>
                <b>کد پیامکی، کلید عبور و پین پرسنل</b>
              </div>
              <div className={styles.heroListItem}>
                <span>تفکیک داده‌های کسب‌وکار</span>
                <b>ایزوله با تاریخ شمسی و واحد تومان</b>
              </div>
            </div>
          </aside>
        </div>
      </main>

      <footer className={styles.pageFoot}>
        <span>© ۱۴۰۵ {name} — پلتفرم یکپارچهٔ مدیریت کسب‌وکار</span>
        <nav className={styles.footLinks} aria-label="لینک‌های کمکی">
          <a href="#privacy">حریم خصوصی</a>
          <a href="#terms">شرایط استفاده</a>
          <Link href="/support">پشتیبانی</Link>
        </nav>
      </footer>
    </div>
  );
}

/** V20 skeleton block — the auth column's loading shape. */
export function AuthV20Skeleton() {
  return (
    <div className={styles.formStack} role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگذاری">
      <div className={styles.authHead} aria-hidden="true">
        <span className={styles.skeleton} style={{ height: 12, width: 130 }} />
        <span className={styles.skeleton} style={{ height: 28, width: "72%" }} />
        <span className={styles.skeleton} style={{ height: 14, width: "90%" }} />
      </div>
      <span className={styles.skeleton} style={{ height: 36, width: "100%" }} aria-hidden="true" />
      <span className={styles.skeleton} style={{ height: 38, width: "100%" }} aria-hidden="true" />
      <span className={styles.skeleton} style={{ height: 38, width: "100%" }} aria-hidden="true" />
      <span className={styles.skeleton} style={{ height: 38, width: "100%" }} aria-hidden="true" />
    </div>
  );
}

/** Alert primitives used by every V20 auth form. */
export function AuthV20Alert({
  tone,
  children,
}: {
  tone: "danger" | "success" | "warn";
  children: ReactNode;
}) {
  return (
    <div
      className={`${styles.alertBox} ${
        tone === "danger" ? styles.alertDanger : tone === "success" ? styles.alertSuccess : styles.alertWarn
      }`}
      role={tone === "danger" ? "alert" : "status"}
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {tone === "danger" ? (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8v4M12 16h.01" />
          </>
        ) : tone === "success" ? (
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="m9 12 2 2 4-4" />
          </>
        ) : (
          <>
            <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            <path d="M12 9v4M12 17h.01" />
          </>
        )}
      </svg>
      <span>{children}</span>
    </div>
  );
}
