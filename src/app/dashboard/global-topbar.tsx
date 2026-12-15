"use client";

/**
 * The V16 global top bar — one header for every authenticated route.
 *
 * It is deliberately the only header: route context, the sidebar toggle, the
 * AI search entry, notifications and the account menu live here. The brand,
 * theme, branch and wallet belong to the rail, so the header stays a quiet
 * route bar. Pages provide content, never their own header.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import {
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
} from "lucide-react";
import { NotificationBell } from "@/components/notifications/notification-bell";
import {
  DASHBOARD_FOCUS_EVENT,
  SIDEBAR_STATE_EVENT,
  SIDEBAR_TOGGLE_EVENT,
} from "@/lib/dashboard-events";
import { PlatformUserMenu } from "./platform-user-menu";
import { BranchSwitcher } from "./branch-switcher";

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
  siteBusiness,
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
  /**
   * #1573 — a desktop site (Hybrid / Full Offline) shows its business and its
   * pinned branch in the persistent header, beside the route context. The
   * compact branch control reuses the switcher's own three modes, so a
   * one-branch install stays uncluttered.
   */
  siteBusiness?: { name: string; account: string } | null;
}) {
  const pathname = usePathname();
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
      className="flex h-14 min-h-14 shrink-0 items-center justify-between gap-2 border-b border-border/80 bg-card px-3 md:h-16 md:min-h-16 md:gap-3 md:px-6"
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
          aria-haspopup={mobile ? "dialog" : undefined}
          data-sidebar-trigger
        >
          {sidebarExpanded ? (
            <PanelRightCloseIcon className="size-4" aria-hidden="true" />
          ) : (
            <PanelRightOpenIcon className="size-4" aria-hidden="true" />
          )}
        </button>

        <div className="min-w-0 truncate text-[10.5px] text-muted-foreground">
          {/* On phones the rail's own name is enough; the “میز کار /” prefix
              only steals the few characters the current page has. */}
          <span className="hidden sm:inline">میز کار</span>
          {crumbs.map((crumb, index) => (
            <span key={crumb}>
              <span className={`${index === 0 ? "hidden sm:inline" : "inline"} px-1.5 text-muted-foreground/50 md:px-2`}>/</span>
              <strong className="font-extrabold text-foreground">{crumb}</strong>
            </span>
          ))}
        </div>
      </div>

      <div className="flex min-w-0 shrink-0 items-center gap-1.5 md:gap-2">
        {siteBusiness ? (
          <div
            className="hidden min-w-0 items-center gap-2 md:flex"
            role="group"
            aria-label="کسب‌وکار و شعبهٔ فعال"
          >
            <span
              className="hidden max-w-36 truncate text-xs font-semibold text-foreground lg:inline"
              title={siteBusiness.name}
            >
              {siteBusiness.name}
            </span>
            <BranchSwitcher compact quietLoading account={siteBusiness.account} />
          </div>
        ) : null}
        {aiEnabled ? (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_FOCUS_EVENT))}
            className="inline-flex size-9 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-muted/30 text-muted-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:w-[190px] md:justify-start md:px-3 lg:h-9 lg:w-[min(310px,27vw)]"
            aria-label="جست‌وجو یا پرسش از دستیار"
            title="جست‌وجو یا پرسش از دستیار"
          >
            <SearchIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="hidden min-w-0 flex-1 truncate text-[10px] md:inline">
              جست‌وجو یا از دستیار بپرسید
            </span>
            <kbd className="hidden shrink-0 rounded border border-border px-1.5 py-0.5 font-sans text-[9px] lg:inline">
              Ctrl K
            </kbd>
          </button>
        ) : null}

        <NotificationBell identity={`${account}:${notificationBranch ?? ""}`} local={siteInbox} />

        <PlatformUserMenu role={role} fullName={fullName} compact v10 canRunShift={canRunShift} isPinRole={isPinRole} />
      </div>
    </header>
  );
}
