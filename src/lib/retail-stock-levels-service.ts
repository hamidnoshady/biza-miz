import Decimal from "decimal.js";
import { query } from "./db";
import { classifyStockLevel } from "./retail-stock";
import { normalizePosSearchText } from "./pos-selection";
import {
  describeRetailInventoryPage,
  RETAIL_INVENTORY_PAGE_SIZE,
  RETAIL_TRACKING_LABELS,
  type RetailInventoryPage,
  type RetailStockSort,
  type RetailStockStatus,
} from "./retail-inventory-page";

/**
 * The retail stock-level read (Phase 42b, «موجودی انبار»), extracted from
 * `GET /api/stock/stock-levels` so the screen's API and the tenant MCP
 * operational stock tools answer from one canonical query and one set of
 * totals. The route keeps its HTTP guards (permission, branch authorization,
 * `?locationId` parsing); this service assumes the caller already resolved an
 * authorized branch and the tenant scope.
 *
 * Semantics, unchanged from the route:
 *   * one row per ACTIVE sellable item of the warehouse (`kind <> 'variant_parent'`);
 *   * quantity and running value come from `item_stock` (for batch-tracked
 *     items that is the batch rollup);
 *   * value = `total_value_rial` when present, else quantity x unit_cost;
 *   * low/out follows `classifyStockLevel` against the item's reorder point;
 *   * totals sum exact Decimal strings, never narrowed JS numbers.
 */
export interface RetailStockLevelFilters {
  search?: string;
  category?: string | null;
  valuation?: "all" | "valued" | "missing" | null;
}

export interface RetailStockLevelItem {
  id: string;
  name: string;
  sku: string | null;
  tracking: string;
  quantity: string;
  unitCost: number | null;
  reorderPoint: string;
  valueRial: number;
  valueRialText: string;
  category: string | null;
  hasMissingCost: boolean;
  level: "out" | "low" | "ok";
}

export interface RetailStockLevelTotals {
  count: number;
  lowStockCount: number;
  outOfStockCount: number;
  totalUnits: string;
  totalValueRial: string;
}

export interface RetailStockLevelsResult {
  locationId: string;
  items: RetailStockLevelItem[];
  totals: RetailStockLevelTotals;
}

export interface PagedRetailStockLevels extends RetailStockLevelsResult {
  pagination: RetailInventoryPage;
}

const STATUS_ORDER: Record<RetailStockLevelItem["level"], number> = { out: 0, low: 1, ok: 2 };
const SORT: Record<RetailStockSort, (a: RetailStockLevelItem, b: RetailStockLevelItem) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, "fa"),
  qty: (a, b) => Number(a.quantity) - Number(b.quantity),
  status: (a, b) => STATUS_ORDER[a.level] - STATUS_ORDER[b.level],
  unitCost: (a, b) => (a.unitCost ?? -1) - (b.unitCost ?? -1),
  value: (a, b) => a.valueRial - b.valueRial,
};

/** Apply the stock board's search and ordering to the authorized result, not just the current page. */
export function pageRetailStockLevels(
  result: RetailStockLevelsResult,
  { page, search, status, sort, direction }: {
    page: number; search: string; status: RetailStockStatus; sort: RetailStockSort; direction: 1 | -1;
  },
): PagedRetailStockLevels {
  const term = normalizePosSearchText(search);
  const items = result.items.filter((item) => {
    if (status !== "all" && item.level !== status) return false;
    if (!term) return true;
    const text = [item.name, item.sku, item.category, RETAIL_TRACKING_LABELS[item.tracking] ?? item.tracking]
      .filter(Boolean).join(" ");
    return normalizePosSearchText(text).includes(term);
  });
  items.sort((a, b) => SORT[sort](a, b) * direction ||
    a.name.localeCompare(b.name, "fa") || a.id.localeCompare(b.id));
  const pagination = describeRetailInventoryPage(page, items.length);
  const start = (pagination.page - 1) * RETAIL_INVENTORY_PAGE_SIZE;
  return { ...result, items: items.slice(start, start + RETAIL_INVENTORY_PAGE_SIZE), pagination };
}

export async function listRetailStockLevels(
  businessId: string,
  locationId: string,
  filters: RetailStockLevelFilters = {},
): Promise<RetailStockLevelsResult> {
  const search = (filters.search ?? "").trim();
  const category = (filters.category ?? "").trim() || null;
  const valuation = filters.valuation ?? null;

  const clauses = [
    "i.location_id = $1",
    "i.is_active",
    "i.kind <> 'variant_parent'",
    "EXISTS (SELECT 1 FROM locations l WHERE l.id = i.location_id AND l.business_id = $2)",
  ];
  const params: unknown[] = [locationId, businessId];
  if (search) {
    params.push(`%${search}%`);
    clauses.push(
      `(i.name ILIKE $${params.length} OR i.sku ILIKE $${params.length} OR COALESCE(i.collection,'') ILIKE $${params.length})`,
    );
  }
  if (category) {
    params.push(category);
    clauses.push(`COALESCE(i.collection, i.season) = $${params.length}`);
  }
  if (valuation === "valued") clauses.push("s.unit_cost IS NOT NULL");
  if (valuation === "missing") clauses.push("s.unit_cost IS NULL");

  const { rows } = await query<{
    id: string;
    name: string;
    sku: string | null;
    tracking: string;
    quantity: string;
    unit_cost: string | null;
    total_value_rial: string | null;
    reorder_point: string;
    category: string | null;
    has_missing_cost: boolean;
    value_rial_text: string;
  }>(
    `SELECT i.id, i.name, i.sku, i.tracking::text,
            COALESCE(s.quantity, 0)::text AS quantity,
            s.unit_cost::text, s.total_value_rial::text AS total_value_rial, COALESCE(s.reorder_point, 0)::text AS reorder_point,
            COALESCE(i.collection, i.season)::text AS category,
            (s.unit_cost IS NULL) AS has_missing_cost,
            COALESCE(s.total_value_rial::text, ROUND(COALESCE(s.quantity,0) * COALESCE(s.unit_cost,0))::text, '0') AS value_rial_text
       FROM items i
       LEFT JOIN item_stock s ON s.item_id = i.id
      WHERE ${clauses.join(" AND ")}
      ORDER BY i.name`,
    params,
  );

  /**
   * Value per row is money, so it is computed as a Decimal string and only
   * *narrowed* to a JS number for the existing clients. `total_value_rial` is
   * the exact running total the receipt/issue services maintain; the
   * quantity x unit cost product is the fallback for rows that predate the
   * column. `totals.totalValueRial` below sums the strings, not the narrowed
   * numbers, so a large Rial book totals exactly even where an individual
   * row's value no longer fits a double.
   */
  const valued = rows.map((r) => {
    let exact: string;
    if (r.total_value_rial != null) {
      exact = r.total_value_rial;
    } else if (r.unit_cost == null) {
      exact = "0";
    } else {
      try {
        exact = new Decimal(r.quantity).times(r.unit_cost).toFixed(0);
      } catch {
        exact = String(Math.round(Number(r.quantity) * Number(r.unit_cost)));
      }
    }
    return { row: r, exact };
  });

  const items: RetailStockLevelItem[] = valued.map(({ row: r, exact }) => {
    const valueRial = Number(exact);
    return {
      id: r.id,
      name: r.name,
      sku: r.sku,
      tracking: r.tracking,
      quantity: r.quantity,
      unitCost: r.unit_cost == null ? null : Math.round(Number(r.unit_cost)),
      reorderPoint: r.reorder_point,
      valueRial,
      valueRialText: r.value_rial_text,
      category: r.category,
      hasMissingCost: r.has_missing_cost,
      level: classifyStockLevel(r.quantity, r.reorder_point),
    };
  });

  let totalUnits = new Decimal(0);
  let totalValue = new Decimal(0);
  let lowStockCount = 0;
  let outOfStockCount = 0;
  items.forEach((item, index) => {
    totalUnits = totalUnits.plus(item.quantity);
    totalValue = totalValue.plus(valued[index].exact);
    if (item.level === "low") lowStockCount += 1;
    if (item.level === "out") outOfStockCount += 1;
  });

  return {
    locationId,
    items,
    totals: {
      count: items.length,
      lowStockCount,
      outOfStockCount,
      totalUnits: totalUnits.toFixed().replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1"),
      totalValueRial: totalValue.toFixed(0),
    },
  };
}
