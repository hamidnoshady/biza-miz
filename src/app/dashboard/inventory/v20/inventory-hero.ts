/**
 * The inventory V20 hero strip's arithmetic — framework-free so the kitchen
 * and the test read the same rule.
 *
 * The overview totals the warehouses' own figures. When every active
 * warehouse's stock-levels read succeeded, those reads are used for the
 * status split as well, so value, item count and «کافی/کم‌موجودی/ناموجود»
 * describe the same set. A failed read falls back to the warehouse list's own
 * real figures and leaves the out-of-stock count unknown (never zero).
 */

export interface HeroWarehouse {
  id: string;
  is_active: boolean;
  item_count: string | number;
  stock_value_rial: string | number;
  low_stock_count: string | number;
  /** Exclusive out-of-stock count from the warehouse list (same classifier as stock-levels). */
  out_of_stock_count?: string | number | null;
}

export interface HeroLevelTotals {
  count: number;
  lowStockCount: number;
  outOfStockCount?: number;
  totalValueRial: string;
}

export interface HeroFigures {
  valueRial: string;
  itemCount: number;
  warehouseCount: number;
  lowCount: number;
  /** `null` when no stock-levels read succeeded — unknown is not zero. */
  outCount: number | null;
  okCount: number | null;
}

function num(value: string | number | undefined | null): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function aggregateHero(
  warehouses: readonly HeroWarehouse[],
  levels: readonly HeroLevelTotals[] | null,
): HeroFigures {
  const active = warehouses.filter((warehouse) => warehouse.is_active);
  if (levels && levels.length === active.length) {
    const totals = levels.reduce(
      (sum, level) => ({
        value: sum.value + num(level.totalValueRial),
        items: sum.items + level.count,
        low: sum.low + level.lowStockCount,
        out: sum.out + (level.outOfStockCount ?? 0),
      }),
      { value: 0, items: 0, low: 0, out: 0 },
    );
    return {
      valueRial: String(Math.round(totals.value)),
      itemCount: totals.items,
      warehouseCount: active.length,
      lowCount: totals.low,
      outCount: totals.out,
      okCount: Math.max(totals.items - totals.low - totals.out, 0),
    };
  }
  const totals = active.reduce(
    (sum, warehouse) => ({
      value: sum.value + num(warehouse.stock_value_rial),
      items: sum.items + num(warehouse.item_count),
      low: sum.low + num(warehouse.low_stock_count),
    }),
    { value: 0, items: 0, low: 0 },
  );
  const hasOutCounts = active.every(
    (warehouse) =>
      warehouse.out_of_stock_count !== undefined && warehouse.out_of_stock_count !== null,
  );
  const outCount = hasOutCounts
    ? active.reduce((sum, warehouse) => sum + num(warehouse.out_of_stock_count), 0)
    : null;
  return {
    valueRial: String(Math.round(totals.value)),
    itemCount: totals.items,
    warehouseCount: active.length,
    lowCount: totals.low,
    outCount,
    okCount: outCount === null ? null : Math.max(totals.items - totals.low - outCount, 0),
  };
}

/** Whole-percent share for the composition meters; `null` when there is nothing to divide. */
export function sharePercent(part: number | null, total: number | null): number | null {
  if (part === null || total === null || total <= 0) return null;
  return Math.round((part * 100) / total);
}
