"use client";

/**
 * The inventory V20 shell pieces — command header, dark KPI strip, panel and
 * section rail — from the approved `docs/design/bizamiz-inventory-v20.html`.
 *
 * They are inventory-local rather than additions to `page-chrome` because the
 * V20 design is the Accounting app's V19 dialect (docs/design-system.md §The
 * V19 accounting dialect): a two-row command header, the dark 40px-grid KPI
 * strip and the green primary. The shared page chrome and `DataTable` still
 * draw the lists inside these frames.
 */
import { useId, useState, type ComponentType, type ReactNode } from "react";
import { ChevronRightIcon, SearchIcon, XIcon, type LucideIcon } from "lucide-react";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { SearchableSelect } from "@/components/ui/searchable-select";
import styles from "./inventory-v20.module.css";

export interface InventorySectionDef<K extends string> {
  key: K;
  label: string;
  icon?: LucideIcon;
  /** A real count shown beside the label; never a decorative number. */
  badge?: number | null;
}

export interface InventorySectionGroup<K extends string> {
  label: string;
  keys: readonly K[];
}

export function InventoryPanel({
  eyebrow,
  title,
  description,
  actions,
  footer,
  flush = false,
  children,
}: {
  eyebrow?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  /** Edge-to-edge body — a table that owns its own row hairline. */
  flush?: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      className={styles.panel}
      aria-label={typeof title === "string" ? title : undefined}
    >
      {title || actions ? (
        <div className={styles.panelHead}>
          <div className="min-w-0">
            {eyebrow ? <p className={styles.eyebrow}>{eyebrow}</p> : null}
            {title ? (
              typeof title === "string" ? (
                <h2 className={styles.panelTitle}>{title}</h2>
              ) : (
                <div className={styles.panelTitle}>{title}</div>
              )
            ) : null}
            {description ? <div className={styles.panelDesc}>{description}</div> : null}
          </div>
          {actions ? <div className={styles.panelActions}>{actions}</div> : null}
        </div>
      ) : null}
      {children ? (
        <div className={flush ? styles.panelBodyFlush : styles.panelBody}>{children}</div>
      ) : null}
      {footer ? <div className={styles.panelFoot}>{footer}</div> : null}
    </section>
  );
}

export function InventoryEmpty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.empty}>
      <strong>{title}</strong>
      {children ? <p>{children}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export function InventoryToolbar({
  start,
  end,
}: {
  start: ReactNode;
  end?: ReactNode;
}) {
  return (
    <div className={styles.toolbar}>
      <div className={styles.toolbarStart}>{start}</div>
      {end ? <div className={styles.toolbarEnd}>{end}</div> : null}
    </div>
  );
}

export function InventorySearch({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <div className={styles.searchField}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        type="search"
      />
    </div>
  );
}

export function InventoryChip({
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
      className={`${styles.chip} ${selected ? styles.chipActive : ""}`}
      aria-pressed={selected}
      onClick={onClick}
    >
      {children}
      {typeof count === "number" ? (
        <span className={styles.chipCount}>{toFa(count)}</span>
      ) : null}
    </button>
  );
}

export function InventoryStat({
  label,
  value,
  hint,
  selected = false,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** The amber "this is the current scope" wash, for a pickable stat card. */
  selected?: boolean;
  /** Makes the card a button (the retail warehouse scope strip). */
  onClick?: () => void;
}) {
  const body = (
    <>
      <small>{label}</small>
      <strong>{value}</strong>
      {hint ? <span>{hint}</span> : null}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={`${styles.statCard} text-start outline-none focus-visible:ring-2 focus-visible:ring-amber-400/40`}
        aria-pressed={selected}
        onClick={onClick}
      >
        {body}
      </button>
    );
  }
  return <div className={styles.statCard}>{body}</div>;
}

export function InventoryMetaGrid({
  items,
}: {
  items: ReadonlyArray<{ label: string; value: ReactNode }>;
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

export function InventorySectionTitle({
  icon: Icon,
  children,
}: {
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <div className={styles.sectionTitle}>
      {Icon ? <Icon size={13} aria-hidden="true" /> : null}
      <span>{children}</span>
    </div>
  );
}

/* ------------------------------------------------------------- command header */

export function InventoryCommandHeader({
  title,
  syncLabel,
  actions,
  businessDate,
  warehouses,
  warehouseId,
  onWarehouseChange,
  systemLabel,
  unitLabel,
  industryLabel,
}: {
  title: string;
  syncLabel: string | null;
  actions: ReactNode;
  businessDate: string | null;
  warehouses: ReadonlyArray<{ id: string; name: string; is_active: boolean }>;
  warehouseId: string;
  onWarehouseChange: (id: string) => void;
  systemLabel: string;
  unitLabel: string;
  industryLabel: string;
}) {
  return (
    <header className={styles.commandHeader} data-tour-id="page.header">
      <div className={styles.commandRow}>
        <div className={styles.titleGroup}>
          <h1 id={PAGE_HEADING_ID} tabIndex={-1} className={styles.title}>
            {title}
          </h1>
          {syncLabel ? (
            <span className={styles.syncPill}>
              <span className={styles.liveDot} aria-hidden="true" />
              {syncLabel}
            </span>
          ) : null}
        </div>
        <div className={styles.actions}>{actions}</div>
      </div>

      <div className={styles.filterRow}>
        <div className={styles.inlineFilters}>
          {businessDate ? (
            <span className={styles.baseDate}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
                <rect x="3" y="5" width="18" height="16" rx="2" />
                <path d="M16 3v4M8 3v4M3 10h18" />
              </svg>
              <span>تاریخ مبنا:</span>
              <strong>{businessDate}</strong>
            </span>
          ) : null}
          <label className={styles.scopeWrap}>
            <span>انبار:</span>
            <SearchableSelect
              className={styles.scopeSelect}
              value={warehouseId}
              onChange={onWarehouseChange}
              options={[
                { value: "", label: "همهٔ انبارها" },
                ...warehouses.map((warehouse) => ({
                  value: warehouse.id,
                  label: warehouse.is_active ? warehouse.name : `${warehouse.name} (غیرفعال)`,
                })),
              ]}
              ariaLabel="انتخاب انبار جاری"
            />
          </label>
        </div>
        <div className={styles.badges}>
          <span className={styles.badge}>{systemLabel}</span>
          <span className={`${styles.badge} ${styles.badgeSuccess}`}>{unitLabel}</span>
          <span className={styles.badge}>{industryLabel}</span>
        </div>
      </div>
    </header>
  );
}

/* --------------------------------------------------------------------- hero */

export interface InventoryHeroFigure {
  /** Rial text — formatted by the caller in the business's display unit. */
  valueText: string | null;
  itemCount: number | null;
  warehouseCount: number | null;
  lowCount: number | null;
  outCount: number | null;
  wasteText: string | null;
  okPct: number | null;
  lowPct: number | null;
  outPct: number | null;
  asOf: string | null;
  systemLabel: string;
  lastDocument: string | null;
  lastCount: string | null;
  openPurchases: number | null;
}

export function InventoryHero({
  figure,
  unitLabel,
  onLow,
  onOut,
}: {
  figure: InventoryHeroFigure;
  unitLabel: string;
  onLow?: () => void;
  onOut?: () => void;
}) {
  const { valueText, itemCount, warehouseCount, lowCount, outCount, wasteText } = figure;
  const hasCount = itemCount !== null && itemCount > 0;
  const okPct = hasCount ? figure.okPct : null;
  return (
    <section className={styles.hero} aria-label="خلاصهٔ موجودی و ارزش انبار">
      <span className={`${styles.crosshair} ${styles.crosshairTr}`} aria-hidden="true">+</span>
      <span className={`${styles.crosshair} ${styles.crosshairTl}`} aria-hidden="true">+</span>
      <span className={`${styles.crosshair} ${styles.crosshairBr}`} aria-hidden="true">+</span>
      <span className={`${styles.crosshair} ${styles.crosshairBl}`} aria-hidden="true">+</span>

      <div className={styles.heroGrid}>
        <div className={styles.heroPrimary}>
          <div>
            <div className={styles.heroKicker}>
              <span className={styles.heroBadge}>مرور موجودی</span>
              <span className={`${styles.heroBadge} ${styles.heroBadgeNeutral}`}>{figure.systemLabel}</span>
              {lowCount !== null && lowCount > 0 ? (
                <span className={`${styles.heroBadge} ${styles.heroBadgeWarn}`}>
                  {toFa(lowCount)} قلم کم‌موجودی
                </span>
              ) : null}
            </div>
            <div className={styles.heroTitleRow}>
              <span className={styles.heroTitle}>ارزش موجودی انبار (بهای تمام‌شده)</span>
              {figure.asOf ? <span className={styles.heroMeta}>تا پایان {figure.asOf}</span> : null}
            </div>
            <div className={styles.heroAmountWrap}>
              {valueText !== null ? (
                <span className={styles.heroAmount}>
                  {valueText}
                  <small>{unitLabel}</small>
                </span>
              ) : (
                <span className={styles.heroAmount}>—</span>
              )}
              <span className={styles.heroMeta}>
                {itemCount !== null
                  ? `${toFa(itemCount)} قلم فعال${warehouseCount !== null ? ` در ${toFa(warehouseCount)} انبار` : ""}`
                  : "در حال خواندن موجودی"}
              </span>
            </div>
          </div>

          <div className={styles.heroStats}>
            <button
              type="button"
              className={styles.heroStat}
              onClick={onOut}
              disabled={!onOut}
            >
              <small>اقلام ناموجود</small>
              <strong>{outCount === null ? "—" : toFa(outCount)}</strong>
              <em>نیازمند سفارش فوری</em>
            </button>
            <button
              type="button"
              className={styles.heroStat}
              onClick={onLow}
              disabled={!onLow}
            >
              <small>کم‌موجودی</small>
              <strong>{lowCount === null ? "—" : toFa(lowCount)}</strong>
              <em>رسیده به آستانهٔ سفارش</em>
            </button>
            <div className={`${styles.heroStat} ${styles.heroStatStatic}`}>
              <small>ضایعات این ماه</small>
              <strong>{wasteText ?? "—"}</strong>
              <em>جمع ثبت‌شدهٔ این ماه</em>
            </div>
          </div>
        </div>

        <div className={styles.heroLedger}>
          <h3>ترکیب وضعیت موجودی</h3>
          <Meter label="کافی" pct={okPct} tone={styles.meterOk} />
          <Meter label="کم‌موجودی" pct={figure.lowPct} tone={styles.meterWarn} />
          <Meter label="ناموجود" pct={figure.outPct} tone={styles.meterBad} />
          <div className={styles.legend}>
            <span><i style={{ background: "#3ea654" }} />کافی</span>
            <span><i style={{ background: "#f0b429" }} />کم‌موجودی</span>
            <span><i style={{ background: "#f97066" }} />ناموجود</span>
          </div>
          <div className={styles.heroList}>
            <div className={styles.heroListItem}>
              <span>آخرین سند انبار</span>
              <b>{figure.lastDocument ?? "—"}</b>
            </div>
            <div className={styles.heroListItem}>
              <span>آخرین انبارگردانی</span>
              <b>{figure.lastCount ?? "—"}</b>
            </div>
            <div className={styles.heroListItem}>
              <span>سفارش خرید باز</span>
              <b>{figure.openPurchases === null ? "—" : `${toFa(figure.openPurchases)} سفارش`}</b>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Meter({ label, pct, tone }: { label: string; pct: number | null; tone: string }) {
  return (
    <div className={styles.meter}>
      <div className={styles.meterHead}>
        <span>{label}</span>
        <span>{pct === null ? "—" : `${toFa(pct)}٪`}</span>
      </div>
      <div className={styles.meterTrack}>
        <span
          className={`${styles.meterFill} ${tone}`}
          style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }}
        />
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- section rail */

export function InventorySectionRail<K extends string>({
  idPrefix,
  title,
  description,
  sections,
  groups,
  active,
  onChange,
  open: openProp,
  onOpenChange,
  children,
}: {
  idPrefix: string;
  title: string;
  description: string;
  sections: ReadonlyArray<InventorySectionDef<K>>;
  groups: ReadonlyArray<InventorySectionGroup<K>>;
  active: K;
  onChange: (key: K) => void;
  /** Controlled phone drill-down, so a header/hero action can open the section. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const mobileOpen = openProp ?? internalOpen;
  const setMobileOpen = (next: boolean) => {
    if (openProp === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const headingId = useId();
  const byKey = new Map(sections.map((section) => [section.key, section]));
  const rendered = groups
    .map((group) => ({
      label: group.label,
      items: group.keys
        .map((key) => byKey.get(key))
        .filter((item): item is InventorySectionDef<K> => Boolean(item)),
    }))
    .filter((group) => group.items.length > 0);
  const activeSection = byKey.get(active);
  const filterTerm = filter.trim().toLocaleLowerCase("fa");
  const filteredGroups = filterTerm
    ? rendered
        .map((group) => ({
          ...group,
          items: group.items.filter((item) =>
            item.label.toLocaleLowerCase("fa").includes(filterTerm),
          ),
        }))
        .filter((group) => group.items.length > 0)
    : rendered;

  const menu = (
    <nav className={styles.railMenu} aria-labelledby={headingId}>
      <div className={styles.railHead}>
        <h2 id={headingId}>{title}</h2>
        <p>{description}</p>
      </div>
      <div className={styles.railFilter}>
        <SearchIcon size={13} aria-hidden="true" />
        <input
          type="text"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="فیلتر بخش‌های انبار…"
          aria-label="فیلتر منوی انبار"
          autoComplete="off"
        />
        {filter ? (
          <button
            type="button"
            className={styles.railFilterClear}
            onClick={() => setFilter("")}
            aria-label="پاک کردن فیلتر"
          >
            <XIcon size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {filteredGroups.length === 0 ? (
        <p className={styles.railFilterEmpty}>بخشی مطابق فیلتر پیدا نشد.</p>
      ) : null}
      <div>
        {filteredGroups.map((group) => (
          <div key={group.label} className={styles.railGroup}>
            <div className={styles.railGroupHead}>
              <span>{group.label}</span>
              <span className={styles.railGroupCount}>{toFa(group.items.length)}</span>
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = item.key === active;
                return (
                  <button
                    key={item.key}
                    id={`${idPrefix}-tab-${item.key}`}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => {
                      onChange(item.key);
                      setMobileOpen(true);
                    }}
                    className={`${styles.railItem} ${isActive ? styles.railActive : ""}`}
                  >
                    {Icon ? <Icon size={15} aria-hidden="true" /> : null}
                    <span className={styles.railItemLabel}>{item.label}</span>
                    {item.badge ? (
                      <span className={styles.railGroupCount}>{toFa(item.badge)}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </nav>
  );

  return (
    <div className={styles.rail}>
      <div className={`${styles.railMenuCol} ${mobileOpen ? styles.railMenuClosed : ""}`}>
        {menu}
      </div>
      <div
        className={`${styles.railContent} ${mobileOpen ? "" : styles.railContentClosed}`}
        role="region"
        aria-label={activeSection?.label ?? title}
      >
        <button
          type="button"
          className={`${styles.railBack} ${styles.railBackMobile}`}
          onClick={() => setMobileOpen(false)}
        >
          <ChevronRightIcon size={16} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-start">
            {activeSection?.label ?? title}
          </span>
          <span className="text-[10px] font-normal">بازگشت</span>
        </button>
        <div className={styles.contents}>{children}</div>
      </div>
    </div>
  );
}

export function InventoryDrawerField({
  label,
  htmlFor,
  hint,
  children,
  span2 = false,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  children: ReactNode;
  /** Takes both columns of the two-column drawer grid. */
  span2?: boolean;
}) {
  return (
    <div className="v18-field" style={span2 ? { gridColumn: "span 2" } : undefined}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint ? <p className="v18-field-hint">{hint}</p> : null}
    </div>
  );
}

export function InventoryDrawerFormGrid({ children }: { children: ReactNode }) {
  return <div className={styles.formGrid}>{children}</div>;
}

export function InventoryDrawerStack({ children }: { children: ReactNode }) {
  return <div className={styles.drawerBodyStack}>{children}</div>;
}

export function InventoryDrawerFooter({
  cancel,
  children,
}: {
  cancel: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-2">
      {cancel}
      <div className={styles.drawerFootGroup}>{children}</div>
    </div>
  );
}

/** Persian digits for every count this module prints. */
export function toFa(value: number | string): string {
  return String(value).replace(/[0-9]/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}

/** One lucide-compatible icon slot for the rail, kept explicit for callers. */
export type InventoryIcon = LucideIcon & ComponentType<{ size?: number | string; "aria-hidden"?: boolean }>;
