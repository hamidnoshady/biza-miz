"use client";

/**
 * Shared full-bleed V20 workspace shell for the 9 special-business accounting
 * pages (`/accounting/jewelry`, `/accounting/watch`, `/accounting/automotive`,
 * `/accounting/cosmetics`, `/accounting/tailoring`, `/accounting/size-packs`,
 * `/accounting/consignment`, `/accounting/production-orders`,
 * `/accounting/client-costs`).
 *
 * Mirrors `ProductsV20Shell` / `InventoryV20Shell` anatomy: RTL sidebar (268px,
 * collapsed 72px rail, mobile off-canvas drawer) listing the real server-built
 * Accounting workspace groups, 60px topbar with breadcrumb chip, Ctrl+K search
 * trigger, notifications dropdown, theme toggle, profile/shift footer, and a
 * bottom-cleared scroll column (`144px+`) for the floating AI dock.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  CloudIcon,
  MoonIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
  SunIcon,
  WalletIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { BRAND_NAME_FA } from "@/lib/brand";
import { toPersianDigits } from "@/lib/digits";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";
import { specialV20RouteMeta } from "@/lib/special-v20-shell";
import { useMoney } from "@/components/money/money-context";
import { NavigationPendingIndicator } from "@/components/navigation/navigation-pending";
import { TourProvider } from "@/components/tours/tour-provider";
import { BRANCH_CHANGED_EVENT } from "../branch-switcher";
import { OfflineBanner } from "../offline-banner";
import { BackupHealthNotice } from "../backup-health-notice";
import { PlatformUserMenu } from "../platform-user-menu";
import { ShiftButton } from "../shift-panel";
import { V18Notifications } from "../v18/v18-notifications";
import { V18Skeleton } from "../v18/v18-skeleton";
import { navIconFor } from "../sidebar-nav-icons";
import type { ProductsShellNavEntry, ProductsShellNavGroup } from "../products/v20/products-shell";
import styles from "./special-shell.module.css";

const SIDEBAR_STATE_KEY = "biza:special-v20:sidebar";

interface ShellEntry extends ProductsShellNavEntry {
  icon: LucideIcon;
}

interface ShellGroup {
  key: string;
  label: string;
  items: ShellEntry[];
}

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function normalizePersian(value: string): string {
  return value.toLocaleLowerCase("fa").replace(/ي/g, "ی").replace(/ك/g, "ک");
}

function entryIsActive(
  entry: ProductsShellNavEntry,
  pathname: string,
  search: string,
): boolean {
  const normalized = normalizePathname(pathname);
  const [base, query = ""] = entry.href.split("?");
  if (query) {
    if (normalized !== base) return false;
    const expected = new URLSearchParams(query);
    for (const [key, value] of expected) {
      if (new URLSearchParams(search).get(key) !== value) return false;
    }
    return true;
  }
  if (base === "/accounting/directory") {
    if (normalized !== base) return false;
    const current = new URLSearchParams(search).get("view");
    return !current || current === "all";
  }
  if (base === "/accounting/products") return normalized === base;
  return normalized === base || normalized.startsWith(`${base}/`);
}

type WalletState =
  | { status: "loading" }
  | { status: "ready"; balanceRial: number }
  | { status: "unavailable" }
  | { status: "error" };

function SpecialContextCard({
  account,
  cloudSync,
}: {
  account: string;
  cloudSync: { enabled: boolean; remoteUrl: string | null } | null;
}) {
  const money = useMoney();
  const [wallet, setWallet] = useState<WalletState>({ status: "loading" });
  const walletRequest = useRef<AbortController | null>(null);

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
    void loadWallet();
    const onBranch = () => void loadWallet();
    const onFocus = () => void loadWallet();
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranch);
    window.addEventListener("focus", onFocus);
    return () => {
      walletRequest.current?.abort();
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranch);
      window.removeEventListener("focus", onFocus);
    };
  }, [account, loadWallet]);

  const walletText =
    wallet.status === "ready"
      ? `${money.formatText(String(wallet.balanceRial), { withUnit: false })} ${money.unitLabel}`
      : wallet.status === "unavailable"
        ? "بدون دسترسی"
        : wallet.status === "error"
          ? "نامشخص"
          : "در حال خواندن";
  const cloudLabel = cloudSync?.enabled ? "ابر · متصل" : "ابر · تنظیم‌نشده";

  return (
    <div className={styles.sidebarContext} role="group" aria-label="اعتبار حساب و همگام‌سازی">
      <Link
        href="/settings/billing"
        className={styles.ctxRow}
        aria-label={`اعتبار حساب: ${walletText}`}
        title={`اعتبار حساب: ${walletText}`}
      >
        <span className={styles.ctxIco}>
          <WalletIcon size={14} aria-hidden="true" />
        </span>
        <div className={`${styles.ctxCopy} ${styles.sidebarHidden}`}>
          <small>اعتبار حساب</small>
          {wallet.status === "loading" ? (
            <span role="status" aria-label="در حال بارگذاری اعتبار حساب">
              <V18Skeleton style={{ width: 84, height: 12, marginTop: 3 }} />
            </span>
          ) : (
            <strong className={styles.num}>{walletText}</strong>
          )}
        </div>
      </Link>
      <Link
        href="/settings/connections"
        className={styles.ctxRow}
        aria-label={`همگام‌سازی ابری: ${cloudLabel}`}
        title={cloudSync?.remoteUrl ?? "تنظیم همگام‌سازی ابری"}
      >
        <span className={`${styles.ctxIco} ${styles.ctxIcoNeutral}`}>
          <CloudIcon size={14} aria-hidden="true" />
        </span>
        <div className={`${styles.ctxCopy} ${styles.sidebarHidden}`}>
          <small>همگام‌سازی</small>
          <strong>{cloudLabel}</strong>
        </div>
        {cloudSync?.enabled ? <span className={styles.cloudDot} aria-hidden="true" /> : null}
      </Link>
    </div>
  );
}

export function SpecialV20Shell({
  children,
  groups,
  account,
  fullName,
  role,
  canRunShift,
  isPinRole,
  cloudSync,
  notificationBranch,
  siteInbox,
  showBackupHealth = false,
  sidebarHidden = false,
}: {
  children: ReactNode;
  groups: readonly ProductsShellNavGroup[];
  account: string;
  fullName: string;
  role: string;
  canRunShift: boolean;
  isPinRole: boolean;
  cloudSync: { enabled: boolean; remoteUrl: string | null } | null;
  notificationBranch: string | null;
  siteInbox: boolean;
  showBackupHealth?: boolean;
  sidebarHidden?: boolean;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const search = searchParams.toString() ? `?${searchParams.toString()}` : "";
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(
    () => new Set(["people", "ledger", "reports"]),
  );
  const toggleRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const stored = (() => {
      try {
        return window.localStorage.getItem(SIDEBAR_STATE_KEY);
      } catch {
        return null;
      }
    })();
    if (stored === "1") setCollapsed(true);
    else if (stored === "0") setCollapsed(false);
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 769px)");
    const sync = () => {
      setMobile(query.matches);
      if (!query.matches) setMobileOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const width = sidebarHidden ? 0 : mobile ? 0 : collapsed ? 72 : 268;
    document.documentElement.style.setProperty("--v18-sidebar-current", `${width}px`);
    return () => {
      document.documentElement.style.removeProperty("--v18-sidebar-current");
    };
  }, [collapsed, mobile, sidebarHidden]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobileOpen]);

  useEffect(() => {
    if (!mobile || !mobileOpen) return;
    const toggle = toggleRef.current;
    const frame = window.requestAnimationFrame(() => {
      document
        .querySelector<HTMLButtonElement>("#special-v20-sidebar [data-special-drawer-close]")
        ?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      toggle?.focus({ preventScroll: true });
    };
  }, [mobile, mobileOpen]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const closeMobileSidebar = useCallback(() => setMobileOpen(false), []);

  const toggleSidebar = useCallback(() => {
    if (mobile) {
      setMobileOpen((current) => !current);
      return;
    }
    setCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(SIDEBAR_STATE_KEY, next ? "1" : "0");
      } catch {
        // Blocked storage only drops preference persistence.
      }
      return next;
    });
  }, [mobile]);

  const toggleGroup = useCallback((key: string) => {
    setClosedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const allGroups = useMemo<ShellGroup[]>(
    () =>
      groups.map((group) => ({
        key: group.key,
        label: group.label,
        items: group.entries.map((entry) => ({
          ...entry,
          icon: navIconFor(entry.href, entry.iconKey),
        })),
      })),
    [groups],
  );

  const term = normalizePersian(filter.trim());
  const visibleGroups = useMemo(
    () =>
      allGroups
        .map((group) => {
          const items = term
            ? group.items.filter((item) => normalizePersian(item.label).includes(term))
            : group.items;
          return { ...group, items };
        })
        .filter((group) => group.items.length > 0),
    [allGroups, term],
  );

  const { activeGroupKey, activeEntryLabel } = useMemo(() => {
    for (const group of allGroups) {
      const match = group.items.find((item) => entryIsActive(item, pathname, search));
      if (match) return { activeGroupKey: group.key, activeEntryLabel: match.label };
    }
    return { activeGroupKey: null, activeEntryLabel: null };
  }, [allGroups, pathname, search]);

  const routeMeta = specialV20RouteMeta(pathname);
  const pageLabel = routeMeta?.label ?? activeEntryLabel ?? "حسابداری";
  const searchPlaceholder = routeMeta?.searchPlaceholder ?? "جستجو در بخش‌های حسابداری و منو...";
  const topbarLabel = `نوار بالایی صفحهٔ ${pageLabel}`;

  const dark = mounted && resolvedTheme === "dark";
  const shellClass = ["v18-root", styles.shell, collapsed && !mobile ? styles.shellCollapsed : ""]
    .filter(Boolean)
    .join(" ");
  const sidebarClass = [styles.sidebar, mobile && mobileOpen ? styles.sidebarMobileOpen : ""]
    .filter(Boolean)
    .join(" ");
  const toggleLabel = mobile
    ? mobileOpen
      ? "بستن منو"
      : "باز کردن منو"
    : collapsed
      ? "باز کردن نوار کناری"
      : "جمع کردن نوار کناری";
  const backLabel = "بازگشت به میز کار";

  return (
    <div className={shellClass}>
      {!sidebarHidden ? (
        <aside
          id="special-v20-sidebar"
          data-workspace-sidebar=""
          className={sidebarClass}
          aria-label={`منوی حسابداری ${BRAND_NAME_FA}`}
        >
          <div className={styles.sidebarTop}>
            <div className={styles.brandline}>
              <span className={styles.logo} aria-hidden="true">
                ب<span className={styles.logoDot} />
              </span>
              <div className={`${styles.brandCopy} ${styles.sidebarHidden}`}>
                <div className={styles.brandName}>{BRAND_NAME_FA}</div>
                <small className={styles.brandNote}>ماژول حسابداری</small>
              </div>
              <button
                type="button"
                className={`${styles.iconBtn} ${styles.iconBtnGhost}`}
                onClick={() => setTheme(dark ? "light" : "dark")}
                title="تغییر حالت روشن/تاریک"
                aria-label={dark ? "حالت روشن" : "حالت تاریک"}
              >
                {dark ? (
                  <SunIcon size={16} aria-hidden="true" />
                ) : (
                  <MoonIcon size={16} aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                className={`${styles.iconBtn} ${styles.iconBtnGhost} ${styles.mobileCloseBtn}`}
                data-special-drawer-close
                onClick={closeMobileSidebar}
                title="بستن منو"
                aria-label="بستن منو"
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>

            <SpecialContextCard account={account} cloudSync={cloudSync} />

            <div className={styles.sidebarFilter}>
              <SearchIcon size={13} aria-hidden="true" />
              <input
                type="text"
                id="special-v20-sidebar-filter"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="فیلتر بخش‌های منو..."
                aria-label="فیلتر منوی حسابداری"
                autoComplete="off"
              />
              {filter ? (
                <button
                  type="button"
                  className={styles.sidebarFilterClear}
                  onClick={() => setFilter("")}
                  aria-label="پاک کردن فیلتر"
                >
                  <XIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          <nav className={styles.sidebarNav} aria-label="منوی حسابداری">
            <div className={styles.navBackWrap}>
              <Link
                href="/dashboard"
                className={styles.sideBtn}
                aria-label="بازگشت به میز کار حسابداری"
                title={backLabel}
                onClick={closeMobileSidebar}
              >
                <ArrowRightIcon size={15} aria-hidden="true" />
                <span className={`${styles.navTxt} ${styles.sidebarHidden}`}>{backLabel}</span>
              </Link>
            </div>
            {visibleGroups.map((group, groupIndex) => {
              const collapsedGroup =
                !term && closedGroups.has(group.key) && activeGroupKey !== group.key;
              const bodyId = `special-v20-nav-group-${groupIndex}`;
              return (
                <div
                  key={group.key}
                  className={`${styles.navSection} ${collapsedGroup ? styles.navSectionCollapsed : ""}`}
                >
                  <button
                    type="button"
                    className={styles.navSectionHead}
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={!collapsedGroup}
                    aria-controls={bodyId}
                  >
                    <span>{group.label}</span>
                    <span className={styles.navSectionMeta}>
                      <span className={styles.navCountBadge}>{toPersianDigits(group.items.length)}</span>
                      <ChevronDownIcon className={styles.navChev} size={13} aria-hidden="true" />
                    </span>
                  </button>
                  <div className={styles.navGroupItems} id={bodyId}>
                    <div className={styles.navGroupInner}>
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active = entryIsActive(item, pathname, search);
                        return (
                          <Link
                            key={`${item.href}:${item.label}`}
                            href={item.href}
                            className={`${styles.sideBtn} ${active ? styles.sideBtnActive : ""}`}
                            aria-current={active ? "page" : undefined}
                            title={item.label}
                            onClick={closeMobileSidebar}
                          >
                            <Icon size={15} aria-hidden="true" />
                            <span className={styles.navTxt}>{item.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  </div>
                </div>
              );
            })}
          </nav>

          <div className={styles.sidebarFooter}>
            {canRunShift ? (
              <div className={styles.shiftQuickWrap}>
                <ShiftButton />
              </div>
            ) : null}
            <div className={styles.profileWrap}>
              <PlatformUserMenu
                role={role}
                fullName={fullName}
                v18
                compact={collapsed && !mobile}
                canRunShift={canRunShift}
                isPinRole={isPinRole}
              />
            </div>
          </div>
        </aside>
      ) : null}

      {!sidebarHidden && mobile && mobileOpen ? (
        <button
          type="button"
          className={styles.mobileShade}
          aria-label="بستن منو"
          tabIndex={-1}
          onClick={closeMobileSidebar}
        />
      ) : null}

      <div className={styles.appframe}>
        <header className={styles.topbar} aria-label={topbarLabel}>
          <div className={styles.topStart}>
            {!sidebarHidden ? (
              <button
                ref={toggleRef}
                type="button"
                className={styles.iconBtn}
                onClick={toggleSidebar}
                title={toggleLabel}
                aria-label={toggleLabel}
                aria-controls="special-v20-sidebar"
                aria-expanded={mobile ? mobileOpen : !collapsed}
              >
                {mobile ? (
                  mobileOpen ? (
                    <PanelRightCloseIcon size={16} aria-hidden="true" />
                  ) : (
                    <PanelRightOpenIcon size={16} aria-hidden="true" />
                  )
                ) : collapsed ? (
                  <PanelRightOpenIcon size={16} aria-hidden="true" />
                ) : (
                  <PanelRightCloseIcon size={16} aria-hidden="true" />
                )}
              </button>
            ) : null}
            <nav className={styles.breadcrumbs} aria-label="مسیر صفحه">
              <Link href="/dashboard" className={styles.crumbAncestor}>
                میز کار
              </Link>
              <span className={`${styles.sep} ${styles.crumbAncestor}`} aria-hidden="true">
                /
              </span>
              <Link href="/accounting" className={styles.crumbAncestor}>
                حسابداری
              </Link>
              <span className={`${styles.sep} ${styles.crumbAncestor}`} aria-hidden="true">
                /
              </span>
              <b aria-current="page">{pageLabel}</b>
            </nav>
          </div>
          <div className={styles.topEnd}>
            <button
              type="button"
              className={styles.headerSearch}
              onClick={() => window.dispatchEvent(new CustomEvent(V18_SEARCH_EVENT))}
              aria-label={searchPlaceholder}
              title={searchPlaceholder}
            >
              <SearchIcon size={14} aria-hidden="true" />
              <span className={styles.searchPlaceholder}>{searchPlaceholder}</span>
              <span className={styles.kbd}>Ctrl K</span>
            </button>
            <V18Notifications
              key={`${account}:${notificationBranch ?? ""}`}
              local={siteInbox}
            />
          </div>
        </header>

        <NavigationPendingIndicator />
        <OfflineBanner />

        <main className={styles.pageScroll} id="special-page-scroll">
          <div className={styles.pageContent}>
            {showBackupHealth ? <BackupHealthNotice /> : null}
            <TourProvider>{children}</TourProvider>
          </div>
        </main>
      </div>
    </div>
  );
}
