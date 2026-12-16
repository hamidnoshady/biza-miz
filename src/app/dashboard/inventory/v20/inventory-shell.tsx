"use client";

/**
 * The full-bleed V20 inventory workspace shell
 * (`docs/design/bizamiz-inventory-v20.html`).
 *
 * `/accounting/inventory` renders inside this shell instead of the global
 * V18/V19 dashboard chrome: its own RTL sidebar (264px, collapsed 72px rail,
 * mobile off-canvas drawer), its own topbar and page scroll column. The
 * sidebar is the only section switcher on every viewport — the in-content
 * section rail was removed on review round 2.
 *
 * Authentic platform data only: the wallet balance comes from
 * `/api/billing/wallet`, cloud sync from the server-sync config the workspace
 * shell already resolved, the theme from next-themes, the member and shift
 * controls from the existing profile menu and shift panel, and notifications
 * from the shared inbox. A value with no source shows a loading or
 * unavailable state — never a fixture number.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import {
  ArrowDownCircleIcon,
  ArrowLeftRightIcon,
  BarcodeIcon,
  BookOpenIcon,
  BoxesIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClipboardCheckIcon,
  ClockIcon,
  CloudIcon,
  FactoryIcon,
  FilePlus2Icon,
  FileTextIcon,
  MoonIcon,
  PackageIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SearchIcon,
  ShoppingCartIcon,
  SunIcon,
  Trash2Icon,
  TruckIcon,
  WalletIcon,
  WarehouseIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { BRAND_NAME_FA } from "@/lib/brand";
import { toPersianDigits } from "@/lib/digits";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";
import { useMoney } from "@/components/money/money-context";
import { NavigationPendingIndicator } from "@/components/navigation/navigation-pending";
import { TourProvider } from "@/components/tours/tour-provider";
import { BRANCH_CHANGED_EVENT } from "../../branch-switcher";
import { OfflineBanner } from "../../offline-banner";
import { BackupHealthNotice } from "../../backup-health-notice";
import { PlatformUserMenu } from "../../platform-user-menu";
import { ShiftButton } from "../../shift-panel";
import { V18Notifications } from "../../v18/v18-notifications";
import { V18Skeleton } from "../../v18/v18-skeleton";
import { INVENTORY_TAB_GROUPS, visibleInventoryTabs } from "../inventory-nav";
import { RETAIL_INVENTORY_TABS } from "../retail-nav";
import { InventoryShellContext, type InventoryShellContextValue } from "./inventory-shell-context";
import styles from "./inventory-shell.module.css";

const SIDEBAR_STATE_KEY = "biza:inventory-v20:sidebar";

const HOSP_ICONS: Record<string, LucideIcon> = {
  warehouses: WarehouseIcon,
  stock: BoxesIcon,
  counts: ClipboardCheckIcon,
  "periodic-closings": ClockIcon,
  "documents-new": FilePlus2Icon,
  documents: FileTextIcon,
  ledger: BookOpenIcon,
  items: PackageIcon,
  production: FactoryIcon,
  recipes: BookOpenIcon,
  suppliers: TruckIcon,
  purchases: ShoppingCartIcon,
  waste: Trash2Icon,
  transfers: ArrowLeftRightIcon,
  barcodes: BarcodeIcon,
};

const RETAIL_ICONS: Record<string, LucideIcon> = {
  "stock-levels": BoxesIcon,
  warehouses: WarehouseIcon,
  "document-new": FilePlus2Icon,
  documents: FileTextIcon,
  items: PackageIcon,
  counts: ClipboardCheckIcon,
  "opening-stock": BoxesIcon,
  purchases: ShoppingCartIcon,
  returns: ArrowDownCircleIcon,
  reports: BookOpenIcon,
};

interface ShellTab {
  key: string;
  label: string;
  icon: LucideIcon;
  group: string;
}

function shellTabs(
  model: "food-service" | "retail",
  system: "perpetual" | "periodic" | null,
): ShellTab[] {
  if (model === "retail") {
    return RETAIL_INVENTORY_TABS.map((tab) => ({
      key: tab.key,
      label: tab.label,
      group: tab.group,
      icon: RETAIL_ICONS[tab.key] ?? PackageIcon,
    }));
  }
  const groupByKey = new Map<string, string>(
    INVENTORY_TAB_GROUPS.flatMap((group) =>
      group.keys.map((key) => [key as string, group.label] as [string, string]),
    ),
  );
  const visible = visibleInventoryTabs(system === "periodic" ? "periodic" : "perpetual");
  return visible.map((tab) => ({
    key: tab.key,
    label: tab.label,
    group: groupByKey.get(tab.key) ?? "",
    icon: HOSP_ICONS[tab.key] ?? PackageIcon,
  }));
}

function groupTabs(tabs: readonly ShellTab[]): { label: string; items: ShellTab[] }[] {
  const groups: { label: string; items: ShellTab[] }[] = [];
  for (const tab of tabs) {
    const existing = groups.find((group) => group.label === tab.group);
    if (existing) existing.items.push(tab);
    else groups.push({ label: tab.group, items: [tab] });
  }
  return groups;
}

function normalizePersian(value: string): string {
  return value.toLocaleLowerCase("fa").replace(/ي/g, "ی").replace(/ك/g, "ک");
}

type WalletState =
  | { status: "loading" }
  | { status: "ready"; balanceRial: number }
  | { status: "unavailable" }
  | { status: "error" };

/** The approved account-credit + cloud-sync card, backed by real endpoints. */
function InventoryContextCard({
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

export function InventoryV20Shell({
  children,
  model,
  system,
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
  model: "food-service" | "retail";
  system: "perpetual" | "periodic" | null;
  account: string;
  fullName: string;
  role: string;
  canRunShift: boolean;
  isPinRole: boolean;
  cloudSync: { enabled: boolean; remoteUrl: string | null } | null;
  notificationBranch: string | null;
  siteInbox: boolean;
  showBackupHealth?: boolean;
  /** Cloud pane inside the desktop till: the desktop draws the menu. */
  sidebarHidden?: boolean;
}) {
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [closedGroups, setClosedGroups] = useState<ReadonlySet<string>>(new Set());
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const scrollRef = useRef<HTMLElement | null>(null);

  const tabs = useMemo(() => shellTabs(model, system), [model, system]);
  const [tab, setTabState] = useState<string>(() => {
    return tabs.some((item) => item.key === tabParam) ? (tabParam ?? tabs[0]?.key ?? "") : (tabs[0]?.key ?? "");
  });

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
    const query = window.matchMedia("(max-width: 900px)");
    const sync = () => {
      setMobile(query.matches);
      if (!query.matches) setMobileOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (tabParam && tabs.some((item) => item.key === tabParam)) {
      setTabState(tabParam);
    }
  }, [tabParam, tabs]);

  useEffect(() => {
    if (!tabs.some((item) => item.key === tab)) {
      setTabState(tabs[0]?.key ?? "");
    }
  }, [tabs, tab]);

  useEffect(() => {
    const width = sidebarHidden ? 0 : mobile ? 0 : collapsed ? 72 : 264;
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
        .querySelector<HTMLButtonElement>("#inventory-v20-sidebar [data-inventory-drawer-close]")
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
        // A blocked storage area only loses the preference.
      }
      return next;
    });
  }, [mobile]);

  const selectTab = useCallback(
    (key: string) => {
      if (!tabs.some((item) => item.key === key)) return;
      setTabState(key);
      setMobileOpen(false);
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [tabs],
  );

  const shellContext = useMemo<InventoryShellContextValue>(
    () => ({ tab, setTab: selectTab }),
    [tab, selectTab],
  );

  const toggleGroup = useCallback((label: string) => {
    setClosedGroups((current) => {
      const next = new Set(current);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  }, []);

  const allGroups = useMemo(() => groupTabs(tabs), [tabs]);
  const visibleGroups = useMemo(() => {
    const term = normalizePersian(filter.trim());
    return allGroups
      .map((group) => ({
        label: group.label,
        count: group.items.length,
        items: term
          ? group.items.filter((item) => normalizePersian(item.label).includes(term))
          : group.items,
      }))
      .filter((group) => group.items.length > 0);
  }, [allGroups, filter]);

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

  return (
    <div className={shellClass}>
      {!sidebarHidden ? (
        <aside
          id="inventory-v20-sidebar"
          data-workspace-sidebar=""
          className={sidebarClass}
          aria-label={`منوی انبار ${BRAND_NAME_FA}`}
        >
          <div className={styles.sidebarTop}>
            <div className={styles.brandline}>
              <span className={styles.logo} aria-hidden="true">
                ب<span className={styles.logoDot} />
              </span>
              <div className={`${styles.brandCopy} ${styles.sidebarHidden}`}>
                <div className={styles.brandName}>{BRAND_NAME_FA}</div>
                <small className={styles.brandNote}>انبار · واحد عملیات</small>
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
                data-inventory-drawer-close
                onClick={closeMobileSidebar}
                title="بستن منو"
                aria-label="بستن منو"
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>

            <InventoryContextCard account={account} cloudSync={cloudSync} />

            <div className={styles.sidebarFilter}>
              <SearchIcon size={13} aria-hidden="true" />
              <input
                type="text"
                id="inventory-v20-sidebar-filter"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="فیلتر بخش‌های انبار…"
                aria-label="فیلتر منوی انبار"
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

          <nav className={styles.sidebarNav} aria-label="منوی انبار">
            <div className={styles.navBackWrap}>
              <Link
                href="/accounting"
                className={styles.sideBtn}
                aria-label="بازگشت به میز کار حسابداری"
                title="بازگشت به میز کار"
              >
                <ChevronRightIcon size={15} aria-hidden="true" />
                <span className={`${styles.navTxt} ${styles.sidebarHidden}`}>بازگشت به میز کار</span>
              </Link>
            </div>
            {visibleGroups.map((group, groupIndex) => {
              const collapsedGroup = closedGroups.has(group.label);
              const bodyId = `inventory-v20-nav-group-${groupIndex}`;
              return (
                <div
                  key={group.label}
                  className={`${styles.navSection} ${collapsedGroup ? styles.navSectionCollapsed : ""}`}
                >
                  <button
                    type="button"
                    className={styles.navSectionHead}
                    onClick={() => toggleGroup(group.label)}
                    aria-expanded={!collapsedGroup}
                    aria-controls={bodyId}
                  >
                    <span>{group.label}</span>
                    <span className={styles.navSectionMeta}>
                      <span className={styles.navCountBadge}>{toPersianDigits(group.count)}</span>
                      <ChevronDownIcon className={styles.navChev} size={13} aria-hidden="true" />
                    </span>
                  </button>
                  <div className={styles.navGroupItems} id={bodyId}>
                    <div className={styles.navGroupInner}>
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const active = item.key === tab;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            className={`${styles.sideBtn} ${active ? styles.sideBtnActive : ""}`}
                            aria-current={active ? "page" : undefined}
                            title={item.label}
                            onClick={() => selectTab(item.key)}
                          >
                            <Icon size={15} aria-hidden="true" />
                            <span className={styles.navTxt}>{item.label}</span>
                          </button>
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
        <header className={styles.topbar} aria-label="نوار بالایی انبار">
          <div className={styles.topStart}>
            {!sidebarHidden ? (
              <button
                ref={toggleRef}
                type="button"
                className={styles.iconBtn}
                onClick={toggleSidebar}
                title={toggleLabel}
                aria-label={toggleLabel}
                aria-controls="inventory-v20-sidebar"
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
              <span className={styles.crumbAncestor}>میز کار</span>
              <span className={`${styles.sep} ${styles.crumbAncestor}`} aria-hidden="true">
                /
              </span>
              <span className={styles.crumbAncestor}>حسابداری</span>
              <span className={`${styles.sep} ${styles.crumbAncestor}`} aria-hidden="true">
                /
              </span>
              <b>انبار</b>
            </nav>
          </div>
          <div className={styles.topEnd}>
            <button
              type="button"
              className={styles.headerSearch}
              onClick={() => window.dispatchEvent(new CustomEvent(V18_SEARCH_EVENT))}
              aria-label="جستجو در انبار"
              title="جستجو در اقلام، اسناد و انبارها…"
            >
              <SearchIcon size={14} aria-hidden="true" />
              <span className={styles.searchPlaceholder}>جستجو در اقلام، اسناد و انبارها…</span>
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

        <main ref={scrollRef} className={styles.pageScroll} id="inventory-page-scroll">
          <div className={styles.pageContent}>
            {showBackupHealth ? <BackupHealthNotice /> : null}
            <TourProvider>
              <InventoryShellContext.Provider value={shellContext}>
                {children}
              </InventoryShellContext.Provider>
            </TourProvider>
          </div>
        </main>
      </div>
    </div>
  );
}
