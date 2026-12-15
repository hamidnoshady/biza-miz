"use client";

/**
 * V18/V19 sidebar — the one navigation rail for the authenticated shell.
 *
 * The entries are the server-built `navItems` (already filtered for trade,
 * role, feature and permission), plus the app doors and shared tools the
 * reference lays out. Inside an app the server also hands over that app's own
 * section menu (`appNav`), so the rail keeps the app's navigation instead of
 * flattening it into the global launcher: collapsible groups, a Persian
 * inline filter, per-group item counts and the «بازگشت به میز کار» row.
 *
 * The branch/credit card and the identity menu are real:
 * `/api/locations/active`, `/api/auth/switch-location`, `/api/billing/wallet`
 * and `/api/shifts/*`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import {
  ArrowRightIcon,
  BookOpenIcon,
  ChartNoAxesCombinedIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  CreditCardIcon,
  Globe2Icon,
  HistoryIcon,
  ImageIcon,
  LayoutGridIcon,
  LifeBuoyIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  UsersIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { useTheme } from "next-themes";
import { flattenNav } from "@/lib/nav-tree";
import { BRAND_NAME_FA } from "@/lib/brand";
import { toPersianDigits } from "@/lib/digits";
import { BRANCH_CHANGED_EVENT } from "../branch-switcher";
import { invalidateResourceIdentity } from "../resource-identity";
import { rememberBranch } from "@/lib/branch-preference";
import { navIconFor } from "../sidebar-nav-icons";
import { SIDEBAR_STATE_EVENT, SIDEBAR_TOGGLE_EVENT, DASHBOARD_HISTORY_EVENT } from "@/lib/dashboard-events";
import type { NavItem } from "../dashboard-sidebar";
import { PlatformUserMenu } from "../platform-user-menu";
import { V18Skeleton } from "./v18-skeleton";

const COLLAPSE_KEY = "biza:v18:sidebar";
const GROUPS_KEY = "biza:v18:nav-groups";

/** Serializable in-app menu handed over by the server shell. */
export interface V18AppNavEntry {
  label: string;
  href: string;
  iconKey?: string;
  section?: string;
}
export interface V18AppNavGroup {
  key: string;
  label?: string;
  entries: readonly V18AppNavEntry[];
}
export interface V18AppNav {
  app: string;
  label: string;
  groups: readonly V18AppNavGroup[];
}

interface Branch {
  id: string;
  name: string;
  color?: string | null;
}

interface ActiveResponse {
  active: Branch | null;
  locations: Branch[];
  canSwitch: boolean;
  businessLocationCount?: number;
  sitePinned?: boolean;
  siteBranchError?: "branch_unresolved" | "branch_not_local" | "branch_not_accessible" | null;
}

type WalletState =
  | { status: "loading" }
  | { status: "ready"; balanceRial: number }
  | { status: "unavailable" }
  | { status: "error" };

const APP_ICONS: Record<string, LucideIcon> = {
  accounting: WalletIcon,
  crm: UsersIcon,
  growth: ChartNoAxesCombinedIcon,
  website: Globe2Icon,
  workspace: LayoutGridIcon,
};

export function V18Sidebar({
  navItems,
  fullName,
  role,
  account,
  canRunShift,
  isPinRole,
  workspaceAvailable,
  workspaceSections,
  aiEnabled,
  appNav = null,
  cloudSync = null,
}: {
  navItems: NavItem[];
  fullName: string;
  role: string;
  account: string;
  canRunShift: boolean;
  isPinRole: boolean;
  workspaceAvailable: boolean;
  workspaceSections: readonly { key: string; label: string }[];
  aiEnabled: boolean;
  appNav?: V18AppNav | null;
  cloudSync?: { enabled: boolean; remoteUrl: string | null } | null;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(new Set());
  const drawerTrigger = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const stored = window.localStorage.getItem(COLLAPSE_KEY);
    if (stored === "1") setCollapsed(true);
    else if (stored === "0") setCollapsed(false);
    else if (window.innerWidth > 767 && window.innerWidth <= 960) setCollapsed(true);
    try {
      const groups = JSON.parse(window.localStorage.getItem(GROUPS_KEY) ?? "[]");
      if (Array.isArray(groups)) setClosedGroups(new Set(groups.filter((key) => typeof key === "string")));
    } catch {
      setClosedGroups(new Set());
    }
  }, []);

  const toggleGroup = useCallback((key: string) => {
    setClosedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        window.localStorage.setItem(GROUPS_KEY, JSON.stringify([...next]));
      } catch {
        // A blocked storage area only loses the preference.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => {
      setMobile(query.matches);
      if (!query.matches) setMobileOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setMobileOpen(false);
    setFilter("");
  }, [pathname]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobileOpen]);

  useEffect(() => {
    const expanded = mobile ? mobileOpen : !collapsed;
    window.dispatchEvent(new CustomEvent(SIDEBAR_STATE_EVENT, { detail: { expanded, mobile } }));
    const width = mobile ? 0 : collapsed ? 72 : 264;
    document.documentElement.style.setProperty("--v18-sidebar-current", `${width}px`);
    document.documentElement.dataset.v18Sidebar = collapsed ? "collapsed" : "expanded";
  }, [collapsed, mobile, mobileOpen]);

  useEffect(() => {
    const onToggle = () => {
      if (document.activeElement instanceof HTMLElement) drawerTrigger.current = document.activeElement;
      if (window.matchMedia("(max-width: 767px)").matches) {
        setMobileOpen((current) => !current);
        return;
      }
      setCollapsed((current) => {
        const next = !current;
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
        return next;
      });
    };
    window.addEventListener(SIDEBAR_TOGGLE_EVENT, onToggle);
    return () => window.removeEventListener(SIDEBAR_TOGGLE_EVENT, onToggle);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    window.requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>("#v18-sidebar [data-v18-drawer-close]")?.focus({ preventScroll: true });
    });
    return () => {
      drawerTrigger.current?.focus({ preventScroll: true });
    };
  }, [mobileOpen]);

  const nav = useMemo(() => flattenNav(navItems), [navItems]);
  const find = useCallback(
    (href: string) => nav.find((item) => item.href === href),
    [nav],
  );
  const hasPrefix = useCallback(
    (prefix: string) => nav.some((item) => item.href === prefix || item.href.startsWith(`${prefix}/`)),
    [nav],
  );

  const home = { label: "داشبورد هوشمند", href: "/dashboard", icon: SparklesIcon };
  const appLinks = [
    hasPrefix("/accounting")
      ? {
          key: "accounting",
          label: find("/accounting/overview")?.label ?? "حسابداری",
          href: "/accounting/overview",
          icon: APP_ICONS.accounting,
        }
      : null,
    hasPrefix("/crm")
      ? {
          key: "crm",
          label: find("/crm/overview")?.label ?? "ارتباط با مشتری",
          href: "/crm/overview",
          icon: APP_ICONS.crm,
        }
      : null,
    hasPrefix("/growth")
      ? {
          key: "growth",
          label: find("/growth/overview")?.label ?? "رشد و بازاریابی",
          href: "/growth/overview",
          icon: APP_ICONS.growth,
        }
      : null,
    hasPrefix("/websites")
      ? {
          key: "website",
          label: find("/websites/overview")?.label ?? "مدیریت وب‌سایت",
          href: "/websites/overview",
          icon: APP_ICONS.website,
        }
      : null,
    workspaceAvailable
      ? {
          key: "workspace",
          label: "میز کار",
          href: "/workspace",
          icon: APP_ICONS.workspace,
        }
      : null,
  ].filter(Boolean) as { key: string; label: string; href: string; icon: LucideIcon }[];

  const toolLinks = [
    { label: "کتابخانهٔ رسانه", href: "/media", icon: ImageIcon },
    { label: "پایگاه دانش", href: "/knowledge", icon: BookOpenIcon },
    { label: "پشتیبانی", href: "/support", icon: LifeBuoyIcon },
  ];
  const manageLinks = [
    { label: "تنظیمات", href: "/settings", icon: SettingsIcon },
    { label: "اشتراک و اعتبار", href: "/settings/billing", icon: CreditCardIcon },
  ];

  function isActive(href: string): boolean {
    const [target, query] = href.split("?");
    if (target === "/dashboard") return pathname === "/dashboard";
    if (target === "/workspace") {
      if (pathname !== "/workspace" && !pathname.startsWith("/workspace/")) return false;
    } else if (target === "/settings") {
      // «تنظیمات» owns the settings home, not the billing sub-page beside it.
      if (pathname !== "/settings" && (!pathname.startsWith("/settings/") || pathname === "/settings/billing")) {
        return false;
      }
    } else if (pathname !== target && !pathname.startsWith(`${target}/`)) {
      return false;
    }
    // A menu entry that names a view (`?view=suppliers`) is active only on
    // that view. The bare section entry owns the default list only, so the
    // parent and a filtered sibling are never lit together.
    if (!query) {
      if (target === "/accounting/directory") {
        const current = searchParams.get("view");
        return !current || current === "all";
      }
      return true;
    }
    const expected = new URLSearchParams(query);
    for (const [key, value] of expected) {
      if (searchParams.get(key) !== value) return false;
    }
    return true;
  }

  const normalizedFilter = filter.trim().toLocaleLowerCase("fa").replace(/ي/g, "ی").replace(/ك/g, "ک");
  const matchesFilter = (label: string, href: string) =>
    !normalizedFilter ||
    label.toLocaleLowerCase("fa").replace(/ي/g, "ی").replace(/ك/g, "ک").includes(normalizedFilter) ||
    href.toLocaleLowerCase("fa").includes(normalizedFilter);

  const appEntryTotal = appNav
    ? appNav.groups.reduce((sum, group) => sum + group.entries.length, 0)
    : 0;

  const appGroups: { key: string; label?: string; entries: { label: string; href: string; icon: LucideIcon }[] }[] =
    appNav
      ? appNav.groups
          .map((group) => ({
            key: group.key,
            label: group.label,
            entries: group.entries
              .filter((entry) => matchesFilter(entry.label, entry.href))
              .map((entry) => ({
                label: entry.label,
                href: entry.href,
                icon: navIconFor(entry.href, entry.iconKey),
              })),
          }))
          .filter((group) => group.entries.length > 0)
      : [];

  const globalGroups: { key: string; label: string; entries: { label: string; href: string; icon: LucideIcon }[] }[] = [
    {
      key: "apps",
      label: "برنامه‌های کسب‌وکار",
      entries: appLinks.map((item) => ({ label: item.label, href: item.href, icon: item.icon })),
    },
    {
      key: "tools",
      label: "ابزارها",
      entries: toolLinks.map((item) => ({ label: item.label, href: item.href, icon: item.icon })),
    },
    {
      key: "manage",
      label: "مدیریت",
      entries: manageLinks.map((item) => ({ label: item.label, href: item.href, icon: item.icon })),
    },
  ];

  const sidebarClass = [
    "v18-sidebar",
    collapsed && !mobile ? "is-collapsed" : "",
    mobile && mobileOpen ? "is-mobile-open" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      {mobile ? (
        <button
          type="button"
          aria-label="بستن منو"
          className={`v18-mobile-shade ${mobileOpen ? "is-open" : ""}`}
          onClick={() => setMobileOpen(false)}
          tabIndex={-1}
        />
      ) : null}
      <aside id="v18-sidebar" data-workspace-sidebar="" className={sidebarClass} aria-label="ناوبری بیزامیز">
        <div className="v18-sidebar-top">
          <div className="v18-brandline">
            <span className="v18-logo" aria-hidden="true">
              ب<span className="v18-logo-dot" />
            </span>
            <div className="v18-brand-copy v18-sidebar-hidden">
              <div className="v18-brand-name">{BRAND_NAME_FA}</div>
              <small className="v18-brand-note">فضای یکپارچه کسب‌وکار</small>
            </div>
            <V18ThemeButton />
            {mobile ? (
              <button
                type="button"
                className="v18-icon-btn is-ghost"
                data-v18-drawer-close
                aria-label="بستن منو"
                onClick={() => setMobileOpen(false)}
              >
                <span aria-hidden="true" style={{ fontSize: 18, lineHeight: 1 }}>
                  ×
                </span>
              </button>
            ) : null}
          </div>

          <V18ContextCard account={account} cloudSync={cloudSync} />
        </div>

        <nav className="v18-sidebar-nav" aria-label="منوی اصلی">
          <div className="v18-nav-section">
            <V18NavButton item={home} active={isActive(home.href)} />
          </div>

          {appNav ? (
            <>
              <div className="v18-nav-section">
                <Link href="/dashboard" className="v18-back-link">
                  <ArrowRightIcon size={15} aria-hidden="true" />
                  بازگشت به میز کار
                </Link>
                <label className="v18-nav-filter">
                  <SearchIcon size={14} aria-hidden="true" />
                  <input
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder={appEntryTotal > 0 ? `فیلتر ${toPersianDigits(appEntryTotal)} بخش منو...` : "فیلتر منو..."}
                    aria-label={`فیلتر منوی ${appNav.label}`}
                  />
                </label>
              </div>

              {appGroups.length === 0 ? (
                <p className="v18-nav-empty">بخشی با این نام پیدا نشد.</p>
              ) : (
                appGroups.map((group) => (
                  <V18NavGroup
                    key={group.key}
                    group={group}
                    closed={closedGroups.has(group.key)}
                    onToggle={() => toggleGroup(group.key)}
                    isActive={isActive}
                    showHeading={Boolean(group.label)}
                  />
                ))
              )}

              <div className="v18-nav-section">
                <div className="v18-nav-title">ابزارها</div>
                {aiEnabled ? (
                  <button
                    type="button"
                    className="v18-side-btn"
                    onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_HISTORY_EVENT))}
                  >
                    <HistoryIcon size={17} aria-hidden="true" />
                    <span className="v18-navtxt">گفتگوهای من</span>
                  </button>
                ) : null}
                <V18NavButton
                  item={{ label: "کتابخانهٔ رسانه", href: "/media", icon: ImageIcon }}
                  active={isActive("/media")}
                />
                <V18NavButton
                  item={{ label: "پایگاه دانش", href: "/knowledge", icon: BookOpenIcon }}
                  active={isActive("/knowledge")}
                />
                <V18NavButton
                  item={{ label: "پشتیبانی", href: "/support", icon: LifeBuoyIcon }}
                  active={isActive("/support")}
                />
                <V18NavButton
                  item={{ label: "تنظیمات", href: "/settings", icon: SettingsIcon }}
                  active={isActive("/settings")}
                />
                <V18NavButton
                  item={{ label: "اشتراک و اعتبار", href: "/settings/billing", icon: CreditCardIcon }}
                  active={isActive("/settings/billing")}
                />
              </div>
            </>
          ) : (
            <>
              {globalGroups.map((group) => (
                <V18NavGroup
                  key={group.key}
                  group={group}
                  closed={closedGroups.has(group.key)}
                  onToggle={() => toggleGroup(group.key)}
                  isActive={isActive}
                  showHeading
                >
                  {group.key === "tools" && aiEnabled ? (
                    <button
                      type="button"
                      className="v18-side-btn"
                      onClick={() => window.dispatchEvent(new CustomEvent(DASHBOARD_HISTORY_EVENT))}
                    >
                      <HistoryIcon size={17} aria-hidden="true" />
                      <span className="v18-navtxt">گفتگوهای من</span>
                    </button>
                  ) : null}
                </V18NavGroup>
              ))}

              {workspaceAvailable && workspaceSections.length > 0 && isActive("/workspace") ? (
                <V18NavGroup
                  key="workspace"
                  group={{
                    key: "workspace",
                    label: "میز کار",
                    entries: workspaceSections.map((section) => ({
                      label: section.label,
                      href: `/workspace/${section.key}`,
                      icon: LayoutGridIcon,
                    })),
                  }}
                  closed={closedGroups.has("workspace")}
                  onToggle={() => toggleGroup("workspace")}
                  isActive={isActive}
                  showHeading
                />
              ) : null}
            </>
          )}
        </nav>

        <div className="v18-sidebar-footer">
          <PlatformUserMenu
            role={role}
            fullName={fullName}
            v18
            compact={collapsed && !mobile}
            canRunShift={canRunShift}
            isPinRole={isPinRole}
          />
        </div>
      </aside>
    </>
  );
}

function V18NavGroup({
  group,
  closed,
  onToggle,
  isActive,
  showHeading,
  children,
}: {
  group: { key: string; label?: string; entries: { label: string; href: string; icon: LucideIcon }[] };
  closed: boolean;
  onToggle: () => void;
  isActive: (href: string) => boolean;
  showHeading: boolean;
  children?: ReactNode;
}) {
  // Persian group headings are labels, not DOM ids. Keep the id valid and let
  // `aria-controls` point at the same element the toggle opens.
  const bodyId = `v18-group-${group.key.replace(/[^\p{L}\p{N}_-]+/gu, "-")}`;
  return (
    <div className={`v18-nav-group ${closed ? "is-closed" : ""}`} data-v18-group={group.key}>
      {showHeading && group.label ? (
        <button
          type="button"
          className="v18-nav-group-toggle"
          onClick={onToggle}
          aria-expanded={!closed}
          aria-controls={bodyId}
        >
          <span>{group.label}</span>
          <span className="v18-nav-count">{toPersianDigits(group.entries.length)}</span>
          <ChevronDownIcon size={14} className="v18-nav-chevron" aria-hidden="true" />
        </button>
      ) : null}
      <div id={bodyId} className="v18-nav-group-body">
        {group.entries.map((item) => (
          <V18NavButton key={`${group.key}:${item.href}:${item.label}`} item={item} active={isActive(item.href)} />
        ))}
        {children}
      </div>
    </div>
  );
}

function V18NavButton({
  item,
  active,
}: {
  item: { label: string; href: string; icon: LucideIcon };
  active: boolean;
}) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      className={`v18-side-btn ${active ? "is-active" : ""}`}
      aria-current={active ? "page" : undefined}
      title={item.label}
    >
      <Icon size={17} aria-hidden="true" />
      <span className="v18-navtxt">{item.label}</span>
    </Link>
  );
}

function V18ThemeButton() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const dark = mounted && resolvedTheme === "dark";
  return (
    <button
      type="button"
      className="v18-icon-btn is-ghost v18-sidebar-hidden"
      title="تغییر حالت روشن و تاریک"
      aria-label="تغییر حالت روشن و تاریک"
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      {dark ? (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11z" />
        </svg>
      )}
    </button>
  );
}

function V18ContextCard({
  account,
  cloudSync,
}: {
  account: string;
  cloudSync: { enabled: boolean; remoteUrl: string | null } | null;
}) {
  const router = useRouter();
  const money = useMoney();
  const [branch, setBranch] = useState<ActiveResponse | null>(null);
  const [branchError, setBranchError] = useState("");
  const [switching, setSwitching] = useState(false);
  const [wallet, setWallet] = useState<WalletState>({ status: "loading" });
  const walletRequest = useRef<AbortController | null>(null);

  const loadBranch = useCallback(async () => {
    try {
      const response = await fetch("/api/locations/active", { cache: "no-store" });
      if (!response.ok) {
        setBranch({ active: null, locations: [], canSwitch: false });
        return;
      }
      setBranch((await response.json()) as ActiveResponse);
    } catch {
      setBranch({ active: null, locations: [], canSwitch: false });
    }
  }, []);

  const loadWallet = useCallback(async () => {
    walletRequest.current?.abort();
    const controller = new AbortController();
    walletRequest.current = controller;
    setWallet({ status: "loading" });
    try {
      const response = await fetch("/api/billing/wallet?ledger=0", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        setWallet({ status: "unavailable" });
        return;
      }
      const payload = (await response.json().catch(() => ({}))) as {
        wallet?: { balanceRial?: unknown };
      };
      const balance = payload.wallet?.balanceRial;
      if (!response.ok || typeof balance !== "number" || !Number.isFinite(balance)) {
        setWallet({ status: "unavailable" });
        return;
      }
      setWallet({ status: "ready", balanceRial: Math.trunc(balance) });
    } catch {
      if (!controller.signal.aborted) setWallet({ status: "error" });
    }
  }, []);

  useEffect(() => {
    void loadBranch();
    void loadWallet();
    const onBranch = () => {
      void loadBranch();
      void loadWallet();
    };
    const onFocus = () => void loadWallet();
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranch);
    window.addEventListener("focus", onFocus);
    return () => {
      walletRequest.current?.abort();
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranch);
      window.removeEventListener("focus", onFocus);
    };
  }, [account, loadBranch, loadWallet]);

  async function switchTo(locationId: string) {
    if (switching) return;
    setSwitching(true);
    setBranchError("");
    try {
      const response = await fetch("/api/auth/switch-location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setBranchError(
          data.error === "shift_open_at_branch"
            ? "شیفت شما در شعبهٔ فعلی باز است. برای تغییر شعبه، ابتدا شیفت را ببندید یا از مدیر بخواهید آن را ببندد."
            : data.error === "site_branch_mismatch"
              ? "این دستگاه به یک شعبهٔ مشخص متصل است و عملیات محلی فقط در همان شعبه انجام می‌شود."
              : data.error === "site_branch_unresolved"
                ? "شعبهٔ اتصال این دستگاه مشخص نیست. دستگاه را دوباره متصل کنید."
                : data.error === "forbidden"
                  ? "دسترسی به این شعبه برای شما مجاز نیست."
                  : "تغییر شعبه انجام نشد؛ دوباره تلاش کنید.",
        );
        return;
      }
      rememberBranch(window.localStorage, account, locationId);
      window.dispatchEvent(new CustomEvent(BRANCH_CHANGED_EVENT));
      // Same identity-change signal the shared BranchSwitcher fires: without
      // it, `useResourceState`-backed sections keep the previous branch's data.
      invalidateResourceIdentity();
      router.refresh();
    } catch {
      setBranchError("تغییر شعبه انجام نشد؛ اتصال را بررسی کنید.");
    } finally {
      setSwitching(false);
    }
  }

  const walletAmount =
    wallet.status === "ready"
      ? `${money.formatText(String(wallet.balanceRial), { withUnit: false })} ${money.unitLabel}`
      : wallet.status === "loading"
        ? "در حال خواندن"
        : wallet.status === "unavailable"
          ? "بدون دسترسی"
          : "نامشخص";

  const branchLabel = branch?.active?.name ?? (branch ? "بدون شعبه" : "در حال خواندن");

  return (
    <>
    <div className="v18-sidebar-context" role="group" aria-label="شعبه و اعتبار حساب">
      <DropdownMenu.Root dir="rtl" onOpenChange={(open) => { if (open) setBranchError(""); }}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="v18-context-row"
            aria-label={`شعبه فعال: ${branchLabel}`}
            title={branchLabel}
          >
            <span className="v18-ctx-ico">
              <LayoutGridIcon size={15} aria-hidden="true" />
            </span>
            <div className="v18-ctx-copy">
              <small>شعبه فعال</small>
              <strong>{branchLabel}</strong>
            </div>
            <ChevronDownIcon className="v18-ctx-chevron" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="v18-popover v18-menu" side="bottom" align="start" sideOffset={6}>
            <div className="v18-menu-head">
              <span>انتخاب شعبه فعال</span>
              <span className="v18-tnum" style={{ fontSize: 10.5, color: "var(--v18-muted)" }}>
                {toPersianDigits(branch?.businessLocationCount ?? branch?.locations.length ?? 0)} شعبه
              </span>
            </div>
            {(branch?.locations ?? []).map((location) => {
              const selected = branch?.active?.id === location.id;
              return (
                <DropdownMenu.Item
                  key={location.id}
                  className={`v18-menu-item ${selected ? "is-selected" : ""}`}
                  onSelect={() => {
                    if (!selected) void switchTo(location.id);
                  }}
                  disabled={!branch?.canSwitch || switching}
                >
                  {selected ? <CheckIcon size={15} aria-hidden="true" /> : <LayoutGridIcon size={15} aria-hidden="true" />}
                  <span>
                    <strong>{location.name}</strong>
                    <small>{selected ? "شعبهٔ فعال" : "تغییر به این شعبه"}</small>
                  </span>
                </DropdownMenu.Item>
              );
            })}
            {branchError ? (
              <p style={{ padding: "8px 12px", fontSize: 11, color: "var(--v18-danger)" }} role="alert">
                {branchError}
              </p>
            ) : null}
            {branch && branch.locations.length === 0 ? (
              <p style={{ padding: "8px 12px", fontSize: 11, color: "var(--v18-muted)" }}>
                شعبه‌ای برای این حساب ثبت نشده است.
              </p>
            ) : null}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      <Link
        href="/settings/connections"
        className="v18-context-row"
        aria-label={`همگام‌سازی ابری: ${cloudSync?.enabled ? "متصل" : "تنظیم‌نشده"}`}
        title={cloudSync?.remoteUrl ?? "تنظیم همگام‌سازی ابری"}
      >
        <span className="v18-ctx-ico">
          <CloudIcon size={15} aria-hidden="true" />
        </span>
        <div className="v18-ctx-copy">
          <small>همگام‌سازی ابری</small>
          <strong>{cloudSync?.enabled ? "متصل" : "تنظیم‌نشده"}</strong>
        </div>
        <span className={`v18-cloud-dot ${cloudSync?.enabled ? "is-on" : ""}`} aria-hidden="true" />
      </Link>

      <Link
        href="/settings/billing"
        className="v18-context-row"
        aria-label={`اعتبار حساب: ${walletAmount}`}
        title={`اعتبار حساب: ${walletAmount}`}
      >
        <span className="v18-ctx-ico">
          <WalletIcon size={15} aria-hidden="true" />
        </span>
        <div className="v18-ctx-copy">
          <small>اعتبار حساب</small>
          {wallet.status === "loading" ? (
            <V18Skeleton style={{ width: 84, height: 13, marginTop: 4 }} />
          ) : (
            <strong className="v18-tnum">{walletAmount}</strong>
          )}
        </div>
        <ChevronDownIcon
          className="v18-ctx-chevron"
          aria-hidden="true"
          style={{ transform: "rotate(90deg)" }}
        />
      </Link>
    </div>
    {branchError ? (
      <p className="v18-ctx-error" role="alert">
        {branchError}
      </p>
    ) : null}
    </>
  );
}
