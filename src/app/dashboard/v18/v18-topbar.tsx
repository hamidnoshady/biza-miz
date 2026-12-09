"use client";

/**
 * V18 top bar: one route header for the V18 shell.
 *
 * It carries the drawer/collapse control, the breadcrumb, the search entry
 * (Ctrl/Cmd+K opens the real command palette) and the real notification inbox.
 * Identity, branch and credit belong to the rail, as in the reference.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { PanelRightCloseIcon, PanelRightOpenIcon, SearchIcon } from "lucide-react";
import {
  SIDEBAR_STATE_EVENT,
  SIDEBAR_TOGGLE_EVENT,
} from "@/lib/dashboard-events";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";
import { V18Notifications } from "./v18-notifications";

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

export function V18Topbar({
  navItems,
  account,
  notificationBranch,
  siteInbox,
}: {
  navItems: readonly { label: string; href: string }[];
  account: string;
  notificationBranch?: string | null;
  siteInbox: boolean;
}) {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(true);
  const [mobile, setMobile] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(max-width: 767px)").matches) {
      setMobile(true);
      setExpanded(false);
    }
  }, []);

  useEffect(() => {
    const onState = (event: Event) => {
      const detail = (event as CustomEvent<{ expanded?: boolean; mobile?: boolean }>).detail;
      if (typeof detail?.expanded === "boolean") setExpanded(detail.expanded);
      if (typeof detail?.mobile === "boolean") setMobile(detail.mobile);
    };
    window.addEventListener(SIDEBAR_STATE_EVENT, onState);
    return () => window.removeEventListener(SIDEBAR_STATE_EVENT, onState);
  }, []);

  const toggle = useCallback(() => {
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
    ? expanded
      ? "بستن منوی اصلی"
      : "باز کردن منوی اصلی"
    : expanded
      ? "جمع کردن نوار کناری"
      : "باز کردن نوار کناری";

  return (
    <header className="v18-topbar" aria-label="نوار بالایی">
      <div className="v18-top-start">
        <button
          type="button"
          className="v18-icon-btn"
          onClick={toggle}
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-controls="v18-sidebar"
          aria-expanded={expanded}
        >
          {expanded ? (
            <PanelRightCloseIcon size={16} aria-hidden="true" />
          ) : (
            <PanelRightOpenIcon size={16} aria-hidden="true" />
          )}
        </button>
        <nav className="v18-breadcrumbs" aria-label="مسیر صفحه">
          <span>میز کار</span>
          {crumbs.map((crumb) => (
            <span key={crumb} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="v18-sep" aria-hidden="true">
                /
              </span>
              <b>{crumb}</b>
            </span>
          ))}
        </nav>
      </div>

      <div className="v18-top-end">
        <button
          type="button"
          className="v18-header-search"
          onClick={() => window.dispatchEvent(new CustomEvent(V18_SEARCH_EVENT))}
          aria-label="جستجوی سریع"
          title="جستجو در صفحه‌ها، مشتریان و میز کار"
        >
          <SearchIcon size={15} aria-hidden="true" />
          <span className="v18-search-placeholder">جستجو در بیزامیز...</span>
          <kbd className="v18-kbd">Ctrl K</kbd>
        </button>
        <V18Notifications
          key={`${account}:${notificationBranch ?? ""}`}
          local={siteInbox}
        />
      </div>
    </header>
  );
}
