"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangleIcon,
  CalendarIcon,
  ChevronDownIcon,
  InboxIcon,
  SearchIcon,
  ShieldAlertIcon,
  XIcon,
} from "lucide-react";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { cn } from "@/lib/utils";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { BRANCH_CHANGED_EVENT, branchSwitchErrorMessage } from "@/app/dashboard/branch-switcher";
import { invalidateResourceIdentity } from "@/app/dashboard/resource-identity";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import styles from "./special-v20.module.css";

export { styles as specialStyles };

interface BranchItem {
  id: string;
  name: string;
}

interface ActiveBranchPayload {
  active: BranchItem | null;
  locations: BranchItem[];
  canSwitch: boolean;
}

export type PillTone = "neutral" | "success" | "warn" | "danger";

export function SpecialStatusPill({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: PillTone;
  className?: string;
}) {
  const toneClass =
    tone === "success"
      ? styles.pillSuccess
      : tone === "warn"
        ? styles.pillWarn
        : tone === "danger"
          ? styles.pillDanger
          : "";
  return <span className={cn(styles.pill, toneClass, className)}>{children}</span>;
}

export function SpecialCommandHeader({
  title,
  subtitle,
  syncPill,
  actions,
  badges,
  onBranchChange,
}: {
  title: string;
  subtitle?: string;
  syncPill?: ReactNode;
  actions?: ReactNode;
  badges?: ReactNode;
  onBranchChange?: () => void;
}) {
  const router = useRouter();
  const branchSelectId = useId();
  const [branchState, setBranchState] = useState<ActiveBranchPayload | null>(null);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const [branchError, setBranchError] = useState("");
  const branchRequest = useRef(0);

  const loadBranch = useCallback(async () => {
    const request = ++branchRequest.current;
    try {
      const res = await fetch("/api/locations/active", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as ActiveBranchPayload;
      if (request === branchRequest.current) setBranchState(data);
    } catch {
      // Non-fatal: command header still renders business date and title.
    }
  }, []);

  useEffect(() => {
    void loadBranch();
    const onChanged = () => void loadBranch();
    window.addEventListener(BRANCH_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(BRANCH_CHANGED_EVENT, onChanged);
  }, [loadBranch]);

  async function handleBranchSelect(locationId: string) {
    if (switchingBranch || !branchState?.canSwitch || locationId === branchState.active?.id) return;
    const nextBranch = branchState.locations.find((location) => location.id === locationId);
    if (!nextBranch) return;
    setBranchError("");
    setSwitchingBranch(true);
    let res: Response;
    try {
      res = await fetch("/api/auth/switch-location", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationId }),
      });
    } catch {
      setBranchError("ارتباط با سرور برقرار نشد. اتصال را بررسی کنید و دوباره تلاش کنید.");
      return;
    } finally {
      setSwitchingBranch(false);
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setBranchError(branchSwitchErrorMessage(data?.error));
      return;
    }

    // The server confirmed the switch. Revalidate via the shared event, but
    // keep the confirmed branch visible even if the follow-up read fails.
    setBranchState({ ...branchState, active: nextBranch });
    window.dispatchEvent(new Event(BRANCH_CHANGED_EVENT));
    invalidateResourceIdentity();
    router.refresh();
    onBranchChange?.();
  }

  const todayFormatted = formatJalali(new Date(), { withMonthName: true });

  const branchOptions = branchState?.locations?.length
    ? branchState.locations
    : branchState?.active
      ? [branchState.active]
      : [];

  return (
    <header className={styles.commandHeader}>
      <div className={styles.commandRow1}>
        <div className={styles.commandTitleGroup}>
          <h1>{title}</h1>
          {syncPill ? (
            <span className={styles.syncPill}>
              <span className={styles.liveDot} aria-hidden="true" />
              {syncPill}
            </span>
          ) : null}
        </div>
        {actions ? <div className={styles.commandActions}>{actions}</div> : null}
      </div>

      <div className={styles.commandRow2}>
        <div className={styles.inlineFilters}>
          <div className={styles.filterChip} aria-label={`تاریخ مبنا: ${todayFormatted}`}>
            <CalendarIcon size={14} className={styles.muted} aria-hidden="true" />
            <span className={styles.chipLabel}>تاریخ مبنا:</span>
            <strong className={styles.num}>{todayFormatted}</strong>
          </div>

          {branchOptions.length > 0 ? (
            <div className={styles.filterSelectWrap}>
              <label htmlFor={branchSelectId}>شعبه:</label>
              <select
                id={branchSelectId}
                aria-label="انتخاب شعبهٔ جاری"
                value={branchState?.active?.id ?? branchOptions[0]?.id ?? ""}
                disabled={!branchState?.canSwitch || branchOptions.length <= 1 || switchingBranch}
                onChange={(e) => void handleBranchSelect(e.target.value)}
              >
                {branchOptions.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
              <ChevronDownIcon size={13} className={styles.selectChevron} aria-hidden="true" />
            </div>
          ) : null}
        </div>
        {badges ? <div className={styles.badgesRow}>{badges}</div> : null}
      </div>

      {branchError ? <p role="alert" className={styles.branchError}>{branchError}</p> : null}
      {subtitle ? <p className={styles.commandSubtitle}>{subtitle}</p> : null}
    </header>
  );
}

export interface HeroBadgeItem {
  text: string;
  tone?: "primary" | "neutral" | "warn";
}

export interface HeroStatItem {
  label: string;
  value: ReactNode;
  sub?: string;
  onClick?: () => void;
}

export interface HeroMeterSegment {
  label: string;
  pct: number;
  tone: "ok" | "warn" | "bad" | "neutral";
  color: string;
}

export interface HeroMeter {
  label: string;
  value: ReactNode;
  segments: readonly HeroMeterSegment[];
}

export interface HeroLedgerItem {
  label: string;
  value: ReactNode;
}

export function SpecialHero({
  badges,
  title,
  amount,
  unit,
  meta,
  stats,
  ledgerTitle,
  meters,
  ledgerList,
}: {
  badges?: readonly HeroBadgeItem[];
  title: string;
  amount: ReactNode;
  unit?: string;
  meta?: ReactNode;
  stats: readonly HeroStatItem[];
  ledgerTitle?: string;
  meters?: readonly HeroMeter[];
  ledgerList?: readonly HeroLedgerItem[];
}) {
  const hasLedger = Boolean(ledgerTitle || (meters && meters.length > 0) || (ledgerList && ledgerList.length > 0));
  return (
    <section className={styles.hero} aria-label={title}>
      <span className={cn(styles.crosshair, styles.crosshairTr)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.crosshairTl)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.crosshairBr)} aria-hidden="true">+</span>
      <span className={cn(styles.crosshair, styles.crosshairBl)} aria-hidden="true">+</span>
      <div className={cn(styles.heroGrid, !hasLedger && styles.heroGridSingle)}>
        <div className={styles.heroPrimary}>
          <div>
            {badges && badges.length > 0 ? (
              <div className={styles.heroKicker}>
                {badges.map((b, idx) => (
                  <span
                    key={`${b.text}-${idx}`}
                    className={cn(
                      styles.heroBadge,
                      b.tone === "neutral" && styles.heroBadgeNeutral,
                      b.tone === "warn" && styles.heroBadgeWarn,
                    )}
                  >
                    {b.text}
                  </span>
                ))}
              </div>
            ) : null}
            <span className={styles.heroTitle}>{title}</span>
            <div className={styles.heroAmount}>
              {amount}
              {unit ? <small>{unit}</small> : null}
            </div>
            {meta ? <div className={styles.heroMeta}>{meta}</div> : null}
          </div>
          <div className={styles.heroStats}>
            {stats.map((stat) =>
              stat.onClick ? (
                <button
                  key={stat.label}
                  type="button"
                  className={cn(styles.heroStat, styles.heroStatInteractive)}
                  onClick={stat.onClick}
                >
                  <small>{stat.label}</small>
                  <strong>{stat.value}</strong>
                  {stat.sub ? <em>{stat.sub}</em> : null}
                </button>
              ) : (
                <div key={stat.label} className={styles.heroStat}>
                  <small>{stat.label}</small>
                  <strong>{stat.value}</strong>
                  {stat.sub ? <em>{stat.sub}</em> : null}
                </div>
              ),
            )}
          </div>
        </div>
        {hasLedger ? (
          <div className={styles.heroLedger}>
            <h3>{ledgerTitle ?? "خلاصهٔ عملیاتی"}</h3>
            {(meters ?? []).map((m) => (
              <div key={m.label} className={styles.meter}>
                <div className={styles.meterHead}>
                  <span>{m.label}</span>
                  <b className={styles.num}>{m.value}</b>
                </div>
                <div className={styles.meterTrack}>
                  {m.segments.map((sg) => (
                    <span
                      key={sg.label}
                      className={cn(
                        styles.meterFill,
                        sg.tone === "ok" && styles.meterFillOk,
                        sg.tone === "warn" && styles.meterFillWarn,
                        sg.tone === "bad" && styles.meterFillBad,
                        sg.tone === "neutral" && styles.meterFillNeutral,
                      )}
                      style={{ width: `${Math.max(0, Math.min(100, sg.pct))}%` }}
                    />
                  ))}
                </div>
                <div className={styles.legend}>
                  {m.segments.map((sg) => (
                    <span key={sg.label}>
                      <i className={styles.legendDot} style={{ background: sg.color }} aria-hidden="true" />
                      {sg.label}
                    </span>
                  ))}
                </div>
              </div>
            ))}
            {ledgerList && ledgerList.length > 0 ? (
              <div className={styles.heroList}>
                {ledgerList.map((it) => (
                  <div key={it.label} className={styles.heroListItem}>
                    <span>{it.label}</span>
                    <b className={styles.num}>{it.value}</b>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

export interface WorkspaceTabDef<K extends string = string> {
  key: K;
  label: string;
  count?: number;
  icon?: ReactNode;
}

export function SpecialWorkspaceTabs<K extends string>({
  tabs,
  activeKey,
  onChange,
  ariaLabel,
  idPrefix,
}: {
  tabs: readonly WorkspaceTabDef<K>[];
  activeKey: K;
  onChange: (key: K) => void;
  ariaLabel: string;
  idPrefix?: string;
}) {
  return (
    <div className={styles.workspaceTabs} role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab) => {
        const active = tab.key === activeKey;
        return (
          <button
            key={tab.key}
            id={idPrefix ? `${idPrefix}-tab-${tab.key}` : undefined}
            type="button"
            role="tab"
            aria-selected={active}
            className={cn(styles.wsTab, active && styles.wsTabActive)}
            onClick={() => onChange(tab.key)}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.count !== undefined ? (
              <span className={styles.wsTabCount}>({toPersianDigits(tab.count)})</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function SpecialChipGroup<K extends string>({
  chips,
  activeKey,
  onChange,
  ariaLabel,
}: {
  chips: readonly { key: K; label: string; count?: number }[];
  activeKey: K;
  onChange: (key: K) => void;
  ariaLabel: string;
}) {
  return (
    <div className={styles.chipGroup} role="group" aria-label={ariaLabel}>
      {chips.map((chip) => {
        const active = chip.key === activeKey;
        return (
          <button
            key={chip.key}
            type="button"
            aria-pressed={active}
            className={cn(styles.chipTab, active && styles.chipTabActive)}
            onClick={() => onChange(chip.key)}
          >
            <span>{chip.label}</span>
            {chip.count !== undefined ? (
              <span className={styles.chipCount}>({toPersianDigits(chip.count)})</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function SpecialSearchInput({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  ariaLabel: string;
}) {
  return (
    <div className={styles.searchField}>
      <SearchIcon size={14} aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        autoComplete="off"
      />
      {value ? (
        <button
          type="button"
          className={styles.searchClearBtn}
          onClick={() => onChange("")}
          aria-label="پاک کردن جستجو"
        >
          <XIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function SpecialSummaryStrip({
  items,
  ariaLabel = "شاخص‌های کلیدی",
}: {
  items: readonly {
    label: string;
    value: ReactNode;
    sub?: string;
    tone?: "primary" | "warn" | "danger";
  }[];
  ariaLabel?: string;
}) {
  return (
    <div className={styles.summaryStrip} role="region" aria-label={ariaLabel}>
      {items.map((item) => (
        <div
          key={item.label}
          className={cn(
            styles.summaryTile,
            item.tone === "primary" && styles.summaryTilePrimary,
            item.tone === "warn" && styles.summaryTileWarn,
            item.tone === "danger" && styles.summaryTileDanger,
          )}
        >
          <small>{item.label}</small>
          <strong>{item.value}</strong>
          {item.sub ? <span className={styles.summaryTileSub}>{item.sub}</span> : null}
        </div>
      ))}
    </div>
  );
}

export interface SpecialColumn<Row> {
  key: string;
  label: string;
  numeric?: boolean;
  hideOnMobileCard?: boolean;
  render: (row: Row) => ReactNode;
}

export function SpecialDataTable<Row>({
  caption,
  columns,
  rows,
  rowKey,
  onRowClick,
  selectedKey,
  emptyTitle = "موردی یافت نشد",
  emptyDescription = "فیلترها را تغییر دهید یا مورد جدیدی ثبت کنید.",
  emptyAction,
}: {
  caption: string;
  columns: readonly SpecialColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row, idx: number) => string;
  onRowClick?: (row: Row) => void;
  selectedKey?: string | null;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
}) {
  if (rows.length === 0) {
    return (
      <SpecialEmptyState
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  }

  const cardFields = columns.filter((col) => !col.hideOnMobileCard);
  const primaryCol = cardFields[0] ?? columns[0];
  const secondaryCols = cardFields.slice(1, 5);

  return (
    <>
      <div className={styles.dataTableWrap}>
        <DataTable caption={caption} frame={false} tableClassName={styles.dataTable}>
          <DataTableHead>
            {columns.map((col) => (
              <Th key={col.key} numeric={col.numeric}>
                {col.label}
              </Th>
            ))}
          </DataTableHead>
          <DataTableBody>
            {rows.map((row, idx) => {
              const key = rowKey(row, idx);
              return (
                <DataTableRow
                  key={key}
                  selected={selectedKey != null && selectedKey === key}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                >
                  {columns.map((col) => (
                    <Td key={col.key} numeric={col.numeric}>
                      {col.render(row)}
                    </Td>
                  ))}
                </DataTableRow>
              );
            })}
          </DataTableBody>
        </DataTable>
      </div>

      <div className={styles.mobileCards}>
        {rows.map((row, idx) => {
          const key = rowKey(row, idx);
          return (
            <div
              key={key}
              className={cn(styles.mobileCard, onRowClick && styles.mobileCardInteractive)}
              role={onRowClick ? "button" : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onClick={
                onRowClick
                  ? (e) => {
                      const control = (e.target as Element).closest?.(
                        "a, button, input, select, textarea, label",
                      );
                      if (control && control !== e.currentTarget && e.currentTarget.contains(control)) {
                        return;
                      }
                      onRowClick(row);
                    }
                  : undefined
              }
              onKeyDown={
                onRowClick
                  ? (e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onRowClick(row);
                      }
                    }
                  : undefined
              }
            >
              <div className={styles.mobileCardTop}>
                <div>{primaryCol.render(row)}</div>
              </div>
              {secondaryCols.length > 0 ? (
                <div className={styles.mobileCardGrid}>
                  {secondaryCols.map((col) => (
                    <div key={col.key} className={styles.mobileKv}>
                      <small>{col.label}</small>
                      <strong>{col.render(row)}</strong>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

export function SpecialTableSkeleton({
  rows = 5,
  label = "در حال بارگذاری داده‌ها",
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div className={styles.panel} role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={styles.skelRow}>
          <V18Skeleton style={{ width: "28%", height: 13 }} />
          <V18Skeleton style={{ width: "16%", height: 13 }} />
          <V18Skeleton style={{ width: "20%", height: 13 }} />
          <V18Skeleton style={{ width: "14%", height: 13 }} />
        </div>
      ))}
    </div>
  );
}

export function SpecialEmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className={styles.emptyState}>
      <div className={styles.emptyIco} aria-hidden="true">
        <InboxIcon size={20} />
      </div>
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}

export function SpecialErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss?: () => void;
}) {
  if (!message) return null;
  return (
    <div className={styles.errorBox} role="alert">
      <span className="flex items-center gap-2">
        <AlertTriangleIcon size={15} aria-hidden="true" />
        <span>{message}</span>
      </span>
      {onDismiss ? (
        <button
          type="button"
          className={cn(styles.btn, styles.btnGhost, styles.btnSm)}
          onClick={onDismiss}
          aria-label="بستن پیام خطا"
        >
          <XIcon size={14} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

export function SpecialInfoBanner({
  children,
  tone = "neutral",
  action,
}: {
  children: ReactNode;
  tone?: "neutral" | "primary" | "warn" | "danger";
  action?: ReactNode;
}) {
  const toneClass =
    tone === "primary"
      ? styles.infoBoxPrimary
      : tone === "warn"
        ? styles.infoBoxWarn
        : tone === "danger"
          ? styles.infoBoxDanger
          : "";
  return (
    <div className={cn(styles.infoBox, toneClass)}>
      <div className="min-w-0 flex-1">{children}</div>
      {action ? <div className={styles.actionRow}>{action}</div> : null}
    </div>
  );
}

export function SpecialPermNote({ children }: { children: ReactNode }) {
  return (
    <div className={styles.permNote}>
      <ShieldAlertIcon size={15} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export interface DrawerTabDef<K extends string = string> {
  key: K;
  label: string;
}

/**
 * Left-edge RTL offcanvas drawer matching the approved V20 preview anatomy:
 * `.drawerHead`, then `.drawerTabs` (`data-detail-tab`) as a direct sibling
 * between `.drawerHead` and `.drawerBody`, then `.drawerBody` and `.drawerFoot`.
 * Closed drawers carry `aria-hidden="true"` and `inert`.
 */
export function SpecialDrawer<K extends string = string>({
  open,
  onClose,
  title,
  subtitle,
  tabs,
  activeTab,
  onTabChange,
  idPrefix,
  error,
  onDismissError,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  tabs?: readonly DrawerTabDef<K>[];
  activeTab?: K;
  onTabChange?: (key: K) => void;
  idPrefix?: string;
  error?: string;
  onDismissError?: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const asideRef = useRef<HTMLElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    if (open) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    const frame = window.requestAnimationFrame(() => {
      closeBtnRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
      <div
        className={cn(styles.drawerBackdrop, open && styles.drawerBackdropOpen)}
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        ref={asideRef}
        className={cn(styles.offcanvasDrawer, open && styles.offcanvasDrawerOpen)}
        role="dialog"
        aria-modal={open ? "true" : undefined}
        aria-hidden={!open}
        aria-label={title}
      >
        <div className={styles.drawerHead}>
          <div className="min-w-0">
            <h3>{title}</h3>
            {subtitle ? <p>{subtitle}</p> : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={styles.drawerCloseBtn}
            onClick={onClose}
            aria-label="بستن"
          >
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>

        {tabs && tabs.length > 0 ? (
          <div className={styles.drawerTabs} role="tablist" aria-label="تب‌های جزئیات">
            {tabs.map((tab) => {
              const isActive = tab.key === activeTab;
              return (
                <button
                  key={tab.key}
                  id={idPrefix ? `${idPrefix}-tab-${tab.key}` : undefined}
                  type="button"
                  role="tab"
                  data-detail-tab={tab.key}
                  aria-selected={isActive}
                  className={cn(styles.drawerTab, isActive && styles.drawerTabActive)}
                  onClick={() => onTabChange?.(tab.key)}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className={styles.drawerBody}>
          {open && error ? <SpecialErrorBanner message={error} onDismiss={onDismissError} /> : null}
          {children}
        </div>

        {footer ? <div className={styles.drawerFoot}>{footer}</div> : null}
      </aside>
    </>
  );
}

export function SpecialMetaGrid({
  items,
}: {
  items: readonly { label: string; value: ReactNode }[];
}) {
  return (
    <div className={styles.metaGrid}>
      {items.map((item) => (
        <div key={item.label} className={styles.metaItem}>
          <small>{item.label}</small>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

export function SpecialTimeline({
  items,
  emptyLabel = "تاریخچه‌ای ثبت نشده است.",
}: {
  items: readonly { id?: string; title: string; date?: string; meta?: string }[];
  emptyLabel?: string;
}) {
  if (items.length === 0) {
    return <SpecialInfoBanner>{emptyLabel}</SpecialInfoBanner>;
  }
  return (
    <div className={styles.timeline}>
      {items.map((item, idx) => (
        <div key={item.id ?? `${item.title}-${idx}`} className={styles.tlItem}>
          <div className={styles.tlHead}>
            <span>{item.title}</span>
            {item.date ? <span className={cn(styles.subtle, styles.num)}>{item.date}</span> : null}
          </div>
          {item.meta ? <div className={styles.tlMeta}>{item.meta}</div> : null}
        </div>
      ))}
    </div>
  );
}

export function SpecialSteps({
  steps,
  currentIndex,
}: {
  steps: readonly string[];
  currentIndex: number;
}) {
  return (
    <ol className={styles.steps}>
      {steps.map((step, idx) => (
        <li key={step} className={idx <= currentIndex ? styles.stepDone : undefined}>
          <b>{toPersianDigits(idx + 1)}</b>
          <span>{step}</span>
        </li>
      ))}
    </ol>
  );
}

export function SpecialField({
  label,
  hint,
  spanFull = false,
  children,
}: {
  label: string;
  hint?: string;
  spanFull?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn(styles.field, spanFull && styles.formSpan2)}>
      <label>{label}</label>
      {children}
      {hint ? <span className={styles.fieldHint}>{hint}</span> : null}
    </div>
  );
}
