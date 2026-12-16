import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { industryProfile, labelFor } from "@/lib/industry-profile";
import { getSetting, SETTING_KEYS } from "@/lib/settings";
import { MoneyProvider } from "@/components/money/money-context";
import { brandName } from "@/lib/brand";
import { StepNav } from "./step-nav";
import { SetupIndustryProvider } from "./industry-context";
import { SetupThemeToggle } from "./setup-theme-toggle";
import { isSetupComplete } from "@/lib/setup-state";
import { Building2Icon, ShieldCheckIcon } from "lucide-react";
import styles from "./setup-v20.module.css";

export default async function SetupLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  if (!access?.permissions.has("settings.manage")) redirect("/dashboard");
  // The platform settings area's canonical address. `/dashboard/settings`
  // still 308s here, but a redirect the app issues itself should land on the
  // real URL rather than spend a hop.
  if (await isSetupComplete(session.businessId)) redirect("/settings");
  const industry =
    (await getBusinessIndustry(session.businessId)) ?? "food_service";
  const prefs = await getSetting<{ currencyDisplay?: "toman" | "rial" }>(
    session.businessId,
    SETTING_KEYS.businessPrefs,
  );
  const currencyDisplay = prefs?.currencyDisplay === "rial" ? "rial" : "toman";
  const profile = industryProfile(industry);
  const name = brandName("fa");

  return (
    <SetupIndustryProvider industry={industry}>
      <MoneyProvider unit={currencyDisplay}>
        <div className={styles.root}>
          <header className={styles.topbar}>
            <Link className={styles.brandline} href="/" aria-label={name}>
              <span className={styles.logo} aria-hidden="true">
                ب<span className={styles.logoDot} />
              </span>
              <span>
                <strong className={styles.brandName}>{name}</strong>
                <small className={styles.brandNote}>فضای کار یکپارچهٔ کسب‌وکار</small>
              </span>
            </Link>

            <div className={styles.topEnd}>
              <span className={styles.pill}>راه‌اندازی فضای کار</span>
              <span className={`${styles.pill} ${styles.pillSuccess}`}>
                <ShieldCheckIcon size={13} aria-hidden="true" />
                راه‌اندازی امن
              </span>
              <SetupThemeToggle />
              <Link className={styles.btn} href="/dashboard">
                بازگشت به میز کار
              </Link>
            </div>
          </header>

          <main className={styles.main}>
            <section className={styles.mobileSteps} aria-label="مراحل راه‌اندازی">
              <StepNav compact />
            </section>
            <div className={styles.grid}>
              <aside className={styles.aside}>
                <div className={styles.asideCard}>
                  <div className={styles.asideHead}>
                    <div className={styles.asideIcon}>
                      <Building2Icon size={18} aria-hidden="true" />
                    </div>
                    <p className={styles.asideEyebrow}>نوع کسب‌وکار</p>
                    <p className={styles.asideTitle}>{profile.brandTitle}</p>
                    <p className={styles.asideDesc}>
                      گام‌به‌گام تا آماده‌شدن برای ثبت{" "}
                      {labelFor(industry, "saleDocument")}
                    </p>
                  </div>
                  <div className={styles.asideBody}>
                    <StepNav />
                  </div>
                </div>
              </aside>
              <div className={styles.content}>{children}</div>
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
      </MoneyProvider>
    </SetupIndustryProvider>
  );
}
