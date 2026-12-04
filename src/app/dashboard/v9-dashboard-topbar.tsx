"use client";

/**
 * The dashboard's V9 desktop top bar.
 *
 * It deliberately reuses the product's existing controls instead of drawing a
 * second set: the theme switch is `ThemeToggle`, the identity menu is
 * `PlatformUserMenu`, and the branch/date context comes from the same session
 * the shell already resolved. The two actions that belong to the dashboard
 * itself — the search hint and the conversation history — are DOM events the
 * AI dock listens for, so the top bar and the dock stay one feature rather
 * than two chat entry points.
 */

import { useMemo } from "react";
import { HistoryIcon, SearchIcon } from "lucide-react";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatJalali } from "@/lib/jalali";
import {
  DASHBOARD_FOCUS_EVENT,
  DASHBOARD_HISTORY_EVENT,
} from "@/lib/dashboard-events";
import { PlatformUserMenu } from "./platform-user-menu";

function dispatch(name: string) {
  window.dispatchEvent(new CustomEvent(name));
}

export function V9DashboardTopBar({
  role,
  fullName,
  account,
  notificationBranch,
  siteInbox,
}: {
  role: string;
  fullName: string;
  account: string;
  notificationBranch: string | null;
  siteInbox: boolean;
}) {
  const today = useMemo(() => formatJalali(new Date(), { withMonthName: true }), []);

  return (
    <header
      dir="rtl"
      className="hidden h-[62px] min-h-[62px] shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-card px-6 md:flex"
    >
      <div className="flex min-w-0 items-center gap-3">
        <div className="truncate text-[10.6px] text-muted-foreground">
          میز کار
          <span className="px-2 text-muted-foreground/50">/</span>
          <strong className="font-extrabold text-foreground">داشبورد هوشمند</strong>
        </div>
        <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[9.5px] font-semibold text-muted-foreground">
          نسخهٔ یکپارچه
        </span>
      </div>

      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={() => dispatch(DASHBOARD_FOCUS_EVENT)}
          className="hidden min-h-9 min-w-[193px] items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 text-[10px] text-muted-foreground transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 lg:flex"
          aria-label="جست‌وجو یا پرسش از دستیار"
        >
          <SearchIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">جست‌وجو یا از دستیار بپرسید</span>
          <kbd className="ms-auto shrink-0 rounded border border-border px-1.5 py-0.5 font-sans text-[9px]">
            Ctrl K
          </kbd>
        </button>

        <span suppressHydrationWarning className="hidden whitespace-nowrap text-[10.3px] text-muted-foreground lg:inline">
          {today}
        </span>

        <ThemeToggle />

        <NotificationBell
          identity={`${account}:${notificationBranch ?? ""}`}
          local={siteInbox}
        />

        <button
          type="button"
          onClick={() => dispatch(DASHBOARD_HISTORY_EVENT)}
          className="inline-flex size-9 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          title="گفتگوهای من"
          aria-label="گفتگوهای من"
        >
          <HistoryIcon className="size-4" aria-hidden="true" />
        </button>

        <PlatformUserMenu role={role} fullName={fullName} compact v9 />
      </div>
    </header>
  );
}
