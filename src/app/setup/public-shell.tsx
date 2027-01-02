"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { brandName } from "@/lib/brand";
import { SetupThemeToggle } from "./setup-theme-toggle";
import styles from "./setup-v20.module.css";

/**
 * The V20 setup/public frame for the narrow staff-facing pages that sit outside
 * the wizard itself (`/setup-pending`, `/staff-invite/[token]`). It reuses the
 * approved setup-v20 tokens, brand mark and light/dark toggle so those routes
 * share the wizard's visual language instead of a bare legacy card.
 */
export function SetupPublicShell({
  children,
  badge = "دعوت به همکاری",
}: {
  children: ReactNode;
  badge?: string;
}) {
  const name = brandName("fa");
  return (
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
          {badge ? <span className={styles.pill}>{badge}</span> : null}
          <SetupThemeToggle />
          <Link className={styles.btn} href="/">
            بازگشت به سایت
          </Link>
        </div>
      </header>

      <main className={styles.publicMain}>
        <div className={styles.publicCard}>{children}</div>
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
