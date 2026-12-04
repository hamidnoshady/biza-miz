"use client";

/**
 * The V10 global top bar — one header for every authenticated route.
 *
 * It is deliberately the only header: route context, the sidebar toggle, the
 * AI search entry, the wallet balance, notifications, theme, and the account
 * menu all live here. Pages provide content, never their own header.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import {
  HistoryIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
} from "lucide-react";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { ThemeToggle } from "@/components/theme-toggle";
import { CreditBadge } from "./credit-badge";
import { formatJalali } from "@/lib/jalali";
import {
  DASHBOARD_FOCUS_EVENT,
  DASHBOARD_HISTORY_EVENT,
  SIDEBAR_STATE_EVENT,
  SIDEBAR_TOGGLE_EVENT,
} from "@/lib/dashboard-events";
import { PlatformUserMenu } from "./platform-user-menu";

const APP_LABELS: { prefix: string; label: string }[] = [
  { prefix: "/accounting", label: "حسابداری" },
  { prefix: "/crm", label: "ارتباط با مشتری" },
  { prefix: "/growth", label: "رشد و بازاریابی" },
  { prefix: "/websites", label: "مدیریت وب‌سایت" },
  { prefix: "/workspace", label: "میز کار" },
  { prefix: "/settings", label: "تنظیمات" },
  { prefix: "/dashboard", label: "داشبورد هوشمند" },
];

function appLabelFor(pathname: string): string {
  let match: { prefix: string; label: string } | null = null;
  for (const app of APP_LABELS) {
    if (pathname === app.prefix || pathname.startsWith(`${app.prefix}/`)) {
      if (!match || app.prefix.length > match.prefix.length) match = app;
    }
  }
  return match?.label ?? "داشبورد هوشمند";
}

export interface GlobalTopBarNavItem {
  label: string;
  href: string;
}

export function GlobalTopBar({
  role,
  fullName,
  account,
  notificationBranch,
  siteInbox,
  aiEnabled,
  navItems,
  canRunShift,
  isPinRole,
}: {
  role: string;
  fullName: string;
  account: string;
  notificationBranch: string | null;
  siteInbox: boolean;
  aiEnabled: boolean;
  navItems: readonly GlobalTopBarNavItem[];
  canRunShift: boolean;
  isPinRole: boolean;
}) {
  const pathname = usePathname();
  const today = useMemo(() => formatJalali(new Date(), { withMonthName: true }), []);
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [mobile, setMobile] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(max-width: 767px)").matches) {
      setMobile(true);
      setSidebarExpanded(false);
    }
  }, []);

  useEffect(() => {
    const onState = (event: Event) => {
      const detail = (event as CustomEvent<{ expanded?: boolean; mobile?: boolean }>).detail;
      if (typeof detail?.expanded === "boolean") setSidebarExpanded(detail.expanded);
      if (typeof detail?.mobile === "boolean") setMobile(detail.mobile);
    };
    window.addEventListener(SIDEBAR_STATE_EVENT, onState);
    return () => window.removeEventListener(SIDEBAR_STATE_EVENT, onState);
  }, []);

  const toggleSidebar = useCallback(() => {
    window.dispatchEvent(new CustomEvent(SIDEBAR_TOGGLE_EVENT));
  }, []);

  const appLabel = appLabelFor(pathname);
  const pageMatch = useMemo(() => {
    const matches = navItems.filter(
      (item) => pathname === item.href || pathname.startsWith(`${item.href}/`),
    );
    return matches.sort((a, b) => b.href.length - a.href.length)[0] ?? null;
  }, [navItems, pathname]);
  const crumbs = pageMatch && pageMatch.label !== appLabel ? [appLabel, pageMatch.label] : [appLabel];

  const toggleLabel = mobile
    ? sidebarExpanded
      ? "بستن منوی اصلی"
      : "باز کردن منوی اصلی"
    : sidebarExpanded
      ? "جمع کردن نوار کناری"
      : "باز کردن نوار کناری";

  return (
    <header
      dir="rtl"
      className="flex h-[58px] min-h-[58px] shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card px-3 md:h-[66px] md:min-h-[66px] md:gap-3 md:px-6"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 md:gap-3">
        <button
          type="button"
          onClick={toggleSidebar}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/30 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-controls="dashboard-sidebar"
          aria-expanded={sidebarExpanded}
        >
          {sidebarExpanded ? (
            <PanelRightCloseIcon className="size-4" aria-hidden="true" />
          ) : (
            <PanelRightOpenIcon className="size-4" aria-hidden="true" />
          )}
        </button>

        <div className="min-w-0 truncate text-[10.5px] text-muted-foreground">
          <span>میز کار</span>
          {crumbs.map((crumb) => (
            <span key={crumb}>
              <span className="px-1.5 text-muted-foreground/50 md:px-2">/</span>
              <strong className="font-extrabold text-foreground">{crumb}</strong>
            </span>
          ))}
        </div>
        <span className="hidden shrink-0 items-center rounded-full border border-border bg-muted/40 px-2.5 py-1 text-[9.5px] font-semibold text-muted-foreground sm:inline-flex">
          نسخهٔ یکپارچه
        </span>
      </div>

      <div className="flex min-w-0 shrink-0 items-center gap-1.5 md:gap-2">
        {aiEnabled ? (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_FOCUS_EVENT))}
            className="inline-flex size-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-muted/30 text-muted-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 lg:h-9 lg:w-[min(310px,27vw)] lg:justify-start lg:px-3"
            aria-label="جست‌وجو یا پرسش از دستیار"
            title="جست‌وجو یا پرسش از دستیار"
          >
            <SearchIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden min-w-0 flex-1 truncate text-[10px] lg:inline">
              جست‌وجو یا از دستیار بپرسید
            </span>
            <kbd className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-sans text-[9px] lg:inline">
              Ctrl K
            </kbd>
          </button>
        ) : null}

        <span suppressHydrationWarning className="hidden whitespace-nowrap text-[10.3px] text-muted-foreground xl:inline">
          {today}
        </span>

        <CreditBadge caption />

        <ThemeToggle />

        <NotificationBell identity={`${account}:${notificationBranch ?? ""}`} local={siteInbox} />

        {aiEnabled ? (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_HISTORY_EVENT))}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            title="گفتگوهای من"
            aria-label="گفتگوهای من"
          >
            <HistoryIcon className="size-4" aria-hidden="true" />
          </button>
        ) : null}

        <PlatformUserMenu role={role} fullName={fullName} compact v10 canRunShift={canRunShift} isPinRole={isPinRole} />
      </div>
    </header>
  );
}
