"use client";

/**
 * Issue #812 §3 — the AI console's section navigation.
 *
 * One file so the sub-pages cannot drift into six different tab bars, and so
 * the console's shape is readable in one place: connection/fleet, runtime
 * modes, prompt layers, system agents and assistant widgets. The retired
 * deep-research tab is deliberately absent; its old URL redirects.
 *
 * V18/V19/V20: this is row 2 of the canonical two-row command header and it
 * exists only as `.platform-subnav` (tokens.css) — a hairline segmented
 * strip whose selected item pairs `--v18-primary` with `--v18-on-primary`
 * (dark mode: #3ea654 on #0a0a0a) and whose items are 44px touch targets.
 * The strip scrolls inside its own box, so it can never push the page wider
 * than a 360px viewport.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";

export const AI_CONSOLE_SECTIONS = [
  { label: "اتصال و کلیدها", href: "/platform/ai", exact: true },
  { label: "حالت‌های اجرا", href: "/platform/ai/modes" },
  { label: "آزمایش دستیار", href: "/platform/ai/playground" },
  { label: "لایه‌های پرامپت", href: "/platform/ai/prompts" },
  { label: "ایجنت‌های سیستمی", href: "/platform/ai/agents" },
  // The separate deep-research tab is retired. The old URL
  // `/platform/ai/research` redirects to «حالت‌های اجرا»; it is deliberately
  // not listed here, so there is no active navigation entry for it.
  { label: "ویجت‌ها", href: "/platform/ai/widgets" },
];

export function AiConsoleNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="بخش‌های کنسول هوش مصنوعی" className="platform-subnav">
      {AI_CONSOLE_SECTIONS.map((item) => {
        // A prefix match has to stop at a path boundary so one section can
        // never light up alongside a sibling that shares its prefix.
        const active = "exact" in item && item.exact
          ? pathname === item.href
          : pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined}>
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
