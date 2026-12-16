"use client";

/**
 * Shared presentation layer for the unified Accounting catalogue — one header
 * and action group, one dark KPI strip, one panel/toolbar/table language and
 * one left-edge drawer, used by `/accounting/menu` and `/accounting/products`
 * across every supported trade.
 *
 * The domain screens keep their own APIs, permissions and mutations; this
 * module owns only the shared chrome and states so the catalogue cannot drift
 * between a café menu, a retail variant board, a watch model list, a jewelry
 * weight list and a vehicle board.
 */

import {
  useId,
  useRef,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  CheckIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { Th } from "@/app/dashboard/data-table";
import { V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { cn } from "@/lib/utils";
import styles from "./catalogue.module.css";

/* ------------------------------------------------------------------ */
/* Header                                                              */
/* ------------------------------------------------------------------ */

export type CatalogueSyncState = {
  tone: "ready" | "loading" | "error";
  label: string;
};

export interface CatalogueTab<T extends string = string> {
  key: T;
  label: string;
  count?: number;
}

export function CatalogueTabs<T extends string>({
  label,
  tabs,
  active,
  onChange,
  idPrefix,
  panelId,
  variant = "default",
  className,
}: {
  label: string;
  tabs: readonly CatalogueTab<T>[];
  active: T;
  onChange: (key: T) => void;
  idPrefix: string;
  panelId?: string;
  variant?: "default" | "drawer";
  className?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const list = listRef.current;
    if (!list) return;
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowLeft" ? 1 : -1) + buttons.length) % buttons.length;
    const nextTab = tabs[next];
    if (!nextTab) return;
    onChange(nextTab.key);
    buttons[next]?.focus();
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={label}
      className={cn(
        styles.tabs,
        variant === "drawer" && styles.drawerTabs,
        className,
      )}
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = tab.key === active;
        const tabId = `${idPrefix}-tab-${tab.key}`;
        const countId = tab.count != null ? `${tabId}-count` : undefined;
        return (
          <button
            key={tab.key}
            id={tabId}
            type="button"
            role="tab"
            // The visible count is part of the button text; keep the
            // accessible name the plain label so screen readers and the
            // E2E suites address the tab by its name, with the count as
            // its description.
            aria-label={tab.label}
            aria-describedby={countId}
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.key)}
            className={cn(
              variant === "drawer" ? styles.drawerTab : styles.tab,
              selected && (variant === "drawer" ? styles.drawerTabActive : styles.tabActive),
            )}
          >
            {tab.label}
            {tab.count != null ? (
              <span id={countId} className={styles.tabCount}>
                {tab.count.toLocaleString("fa-IR")}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function CatalogueHeader({
  title,
  description,
  sync,
  actions,
  tabs,
  scope,
}: {
  title: string;
  description: ReactNode;
  sync?: CatalogueSyncState;
  actions?: ReactNode;
  /** Row 2 controls: the café's route tabs or another screen's context. */
  tabs?: ReactNode;
  /** The active scope pill (branch, storefront, money unit). */
  scope?: ReactNode;
}) {
  return (
    <header className={styles.command} data-tour-id="page.header">
      <div className={styles.headRow}>
        <div className={styles.headCopy}>
          <div className={styles.titleLine}>
            <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
              {title}
            </h1>
            {sync ? (
              <span
                className={cn(
                  styles.syncPill,
                  sync.tone === "ready" && styles.syncOk,
                  sync.tone === "error" && styles.syncError,
                )}
                aria-live="polite"
              >
                <span className={styles.liveDot} aria-hidden="true" />
                {sync.label}
              </span>
            ) : null}
          </div>
          <p className={styles.lead}>{description}</p>
        </div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {tabs || scope ? (
        <div className={styles.context}>
          <div className={styles.contextStart}>{tabs}</div>
          {scope ? <span className={styles.scopePill}>{scope}</span> : null}
        </div>
      ) : null}
    </header>
  );
}

/* ------------------------------------------------------------------ */
/* KPI strip                                                           */
/* ------------------------------------------------------------------ */

export interface CatalogueMetricTile {
  key: string;
  label: string;
  value: string;
  hint: string;
  icon?: LucideIcon | ComponentType<{ size?: number; "aria-hidden"?: "true" | boolean }>;
  tone?: "ok" | "warn" | "neutral";
  active?: boolean;
  onClick?: () => void;
}

export function CatalogueKpiStripSkeleton({ label = "در حال خواندن شاخص‌ها" }: { label?: string }) {
  return (
    <section className={styles.kpis} role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className={styles.metric} aria-hidden="true">
          <span className={styles.metricSkeleton} />
          <span className={cn(styles.metricSkeleton, styles.metricSkeletonWide)} />
          <span className={styles.metricSkeleton} />
        </div>
      ))}
    </section>
  );
}

export function CatalogueKpiStrip({
  ariaLabel,
  tiles,
  loading = false,
  loadingLabel,
  tourId,
}: {
  ariaLabel: string;
  tiles: readonly CatalogueMetricTile[];
  loading?: boolean;
  loadingLabel?: string;
  tourId?: string;
}) {
  if (loading) return <CatalogueKpiStripSkeleton label={loadingLabel ?? ariaLabel} />;
  return (
    <section className={styles.kpis} role="group" aria-label={ariaLabel} data-tour-id={tourId}>
      <span className={cn(styles.crosshair, styles.crosshairTl)} aria-hidden="true">
        +
      </span>
      <span className={cn(styles.crosshair, styles.crosshairTr)} aria-hidden="true">
        +
      </span>
      <span className={cn(styles.crosshair, styles.crosshairBl)} aria-hidden="true">
        +
      </span>
      <span className={cn(styles.crosshair, styles.crosshairBr)} aria-hidden="true">
        +
      </span>
      {tiles.map((tile) => {
        const Icon = tile.icon;
        const body = (
          <>
            <span className={styles.metricHead}>
              <span>{tile.label}</span>
              {Icon ? <Icon size={14} aria-hidden="true" /> : null}
            </span>
            <strong>{tile.value}</strong>
            <small>{tile.hint}</small>
          </>
        );
        const className = cn(
          styles.metric,
          tile.tone === "ok" && styles.metricOk,
          tile.tone === "warn" && styles.metricWarn,
          tile.active && styles.metricActive,
        );
        return tile.onClick ? (
          <button
            key={tile.key}
            type="button"
            className={className}
            aria-pressed={tile.active}
            onClick={tile.onClick}
          >
            {body}
          </button>
        ) : (
          <div key={tile.key} className={className}>
            {body}
          </div>
        );
      })}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Panel, toolbar and search                                           */
/* ------------------------------------------------------------------ */

export function CataloguePanel({
  title,
  titleId,
  description,
  count,
  toolbar,
  toolbarTourId,
  footerNote,
  footerCount,
  children,
  panelTourId,
  tableTourId,
}: {
  title: string;
  titleId?: string;
  description?: ReactNode;
  count?: ReactNode;
  toolbar?: ReactNode;
  toolbarTourId?: string;
  footerNote?: ReactNode;
  footerCount?: ReactNode;
  children: ReactNode;
  panelTourId?: string;
  tableTourId?: string;
}) {
  return (
    <section
      className={styles.panel}
      aria-labelledby={titleId}
      data-tour-id={panelTourId}
    >
      <div className={styles.panelHead}>
        <div>
          <h2 id={titleId}>{title}</h2>
          {description ? <p>{description}</p> : null}
        </div>
        {count != null ? (
          <span className={styles.countPill} aria-live="polite">
            {count}
          </span>
        ) : null}
      </div>
      {toolbar ? (
        <div className={styles.toolbar} data-tour-id={toolbarTourId}>
          {toolbar}
        </div>
      ) : null}
      <div data-tour-id={tableTourId}>{children}</div>
      {footerNote || footerCount ? (
        <footer className={styles.panelFoot}>
          <span>{footerNote}</span>
          <span>{footerCount}</span>
        </footer>
      ) : null}
    </section>
  );
}

export function CatalogueToolbar({ start, end }: { start?: ReactNode; end?: ReactNode }) {
  return (
    <>
      {start ? <div className={styles.toolbarStart}>{start}</div> : null}
      {end ? <div className={styles.toolbarEnd}>{end}</div> : null}
    </>
  );
}

export function CatalogueSearch({
  value,
  onChange,
  label,
  placeholder,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
  placeholder?: string;
  className?: string;
}) {
  return (
    <label className={cn(styles.search, className)}>
      <SearchIcon size={14} aria-hidden="true" />
      <input
        type="search"
        value={value}
        aria-label={label}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        maxLength={200}
      />
      {value ? (
        <button
          type="button"
          className={styles.searchClear}
          aria-label="پاک‌کردن جستجو"
          onClick={() => onChange("")}
        >
          <XIcon size={12} aria-hidden="true" />
        </button>
      ) : null}
    </label>
  );
}

export function CatalogueChipGroup({
  label,
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(styles.chipGroup, className)}
      data-tour-id="page.filters"
    >
      {children}
    </div>
  );
}

export function CatalogueChip({
  selected,
  onClick,
  children,
  count,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(styles.chip, selected && styles.chipActive)}
      onClick={onClick}
    >
      {children}
      {count != null ? (
        <span className={styles.chipCount}>{count.toLocaleString("fa-IR")}</span>
      ) : null}
    </button>
  );
}

export function CatalogueSortHeader({
  label,
  active,
  direction,
  onSort,
  numeric,
}: {
  label: string;
  active: boolean;
  direction: "asc" | "desc";
  onSort: () => void;
  numeric?: boolean;
}) {
  const ariaSort = active ? (direction === "asc" ? "ascending" : "descending") : "none";
  return (
    <Th numeric={numeric} aria-sort={ariaSort}>
      <button
        type="button"
        className={styles.sortButton}
        aria-label={`مرتب‌سازی بر اساس ${label}`}
        aria-pressed={active}
        onClick={onSort}
      >
        {label}
        <span className={styles.sortArrow} aria-hidden="true">
          {active ? (direction === "asc" ? "↑" : "↓") : "↕"}
        </span>
      </button>
    </Th>
  );
}

/* ------------------------------------------------------------------ */
/* Pills, states and drawer                                            */
/* ------------------------------------------------------------------ */

export type CataloguePillTone = "ok" | "warn" | "bad" | "active" | "neutral";

export function CataloguePill({
  tone = "neutral",
  icon,
  children,
  title,
}: {
  tone?: CataloguePillTone;
  icon?: "check" | "warn";
  children: ReactNode;
  title?: string;
}) {
  const Icon = icon === "check" ? CheckIcon : icon === "warn" ? TriangleAlertIcon : null;
  return (
    <span
      className={cn(
        styles.pill,
        tone === "ok" && styles.pillOk,
        tone === "warn" && styles.pillWarn,
        tone === "bad" && styles.pillBad,
        tone === "active" && styles.pillActive,
        tone === "neutral" && styles.pillNeutral,
      )}
      title={title}
    >
      {Icon ? <Icon size={12} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function CatalogueState({
  icon: Icon,
  title,
  children,
  action,
  tone = "neutral",
  role,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  tone?: "neutral" | "error";
  role?: "alert" | "status";
}) {
  return (
    <div
      className={cn(styles.state, tone === "error" && styles.stateError)}
      role={role}
    >
      {Icon ? (
        <span className={styles.stateIcon} aria-hidden="true">
          <Icon size={20} />
        </span>
      ) : null}
      <h3>{title}</h3>
      {children ? <p>{children}</p> : null}
      {action ? <div className={styles.stateActions}>{action}</div> : null}
    </div>
  );
}

export function CatalogueSkeletonList({
  rows = 5,
  label = "در حال خواندن فهرست",
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <div className={styles.skeletonList} aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <span key={index} className={styles.skeletonRow} />
        ))}
      </div>
    </div>
  );
}

export function CatalogueDrawer<T extends string>({
  open,
  onClose,
  title,
  subtitle,
  tabs,
  activeTab,
  onTabChange,
  idPrefix,
  children,
  footer,
  width = "sm",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  tabs?: readonly CatalogueTab<T>[];
  activeTab?: T;
  onTabChange?: (key: T) => void;
  idPrefix?: string;
  children: ReactNode;
  footer?: ReactNode;
  width?: "sm" | "md" | "lg";
}) {
  const generated = useId();
  if (!open) return null;
  const prefix = idPrefix ?? generated;
  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title={title}
      description={subtitle}
      width={width}
      tabs={
        tabs && activeTab && onTabChange ? (
          <CatalogueTabs
            label="بخش‌های جزئیات"
            tabs={tabs}
            active={activeTab}
            onChange={onTabChange}
            idPrefix={`${prefix}-drawer`}
            variant="drawer"
          />
        ) : undefined
      }
      footer={footer}
    >
      {children}
    </V18SlideOver>
  );
}
