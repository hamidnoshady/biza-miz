import Decimal from "decimal.js";
import { query } from "./db";
import { isUuid } from "./uuid";
import { classifyStockLevel } from "./retail-stock";
import { listRetailStockLevels } from "./retail-stock-levels-service";
import { listItems, listWeightItems } from "./items-service";
import { listWatchAttributes } from "./watch-attributes-service";
import { listSerialUnits } from "./watch-sales-service";
import {
  operationalAdapterForIndustry,
  paginate,
  parsePaging,
  unsupportedAdapterAnswer,
  vehiclePermissionRefusal,
  type OperationalAdapter,
  type Page,
} from "./operational-read-adapters";
import {
  AUTOMOTIVE_STOCK_DEFINITIONS,
  buildAutomotiveStockSet,
  getAutomotiveStockItem,
} from "./operational-automotive-read-service";
import { listDerivedStockMovements } from "./operational-stock-movements-service";
import type { CatalogueReadContext } from "./operational-catalogue-read-service";

/**
 * ESH-249 / #1674 — canonical operational stock reads. The retail path is the
 * exact query extracted from `GET /api/stock/stock-levels`
 * (`listRetailStockLevels`), so the screen API and the MCP tools cannot drift.
 *
 * Per-adapter metric definitions (also returned on every answer):
 *
 *   retail-variants: one row per active sellable item (`kind <> 'variant_parent'`),
 *     quantity = `item_stock.quantity` (batch rollup), value = `total_value_rial`
 *     else quantity x unit_cost; low/out per classifyStockLevel(reorder point).
 *   watch: one row per MODEL, quantity = count of physical `item_serials`
 *     units with status `in_stock` (never item_stock), value = sum of recorded
 *     `unit_cost` on those in_stock units (missing cost flagged). There is no
 *     model-level reorder point or average unit cost.
 *   jewelry: one row per physical `tracking='weight'` piece; quantity is 1 when
 *     status is `in_stock` else 0 (pieces, never grams); value = netWeight x
 *     unitCostPerGram + stoneCost for in-stock pieces, missing cost flagged.
 *   food-service: raw-material `inventory_items`; quantity = signed sum of
 *     `stock_movements` via `v_inventory_valuation.stock_qty`; value =
 *     `v_inventory_valuation.valuation`. Quantities span mixed units (kg, g,
 *     litre, unit) so a single totalUnits figure is explicitly unsupported.
 */

export type SupportedStockAdapter = "retail-variants" | "watch" | "jewelry" | "food-service" | "automotive";

const STOCK_DEFINITIONS: Record<SupportedStockAdapter, { quantity: string; value: string }> = {
  automotive: AUTOMOTIVE_STOCK_DEFINITIONS,
  "retail-variants": {
    quantity: "on-hand quantity from item_stock for one active sellable item (variant_parent rows have no stock of their own)",
    value: "item_stock.total_value_rial when present, else quantity x unit_cost; totals sum exact Decimal strings",
  },
  watch: {
    quantity: "count of physical item_serials rows of this model whose status is in_stock; reserved and sold units are reported separately and excluded",
    value: "sum of recorded unit_cost of the in_stock serial units of this model (units with no cost are excluded and flagged hasMissingCost)",
  },
  jewelry: {
    quantity: "pieces in stock: 1 when the piece status is in_stock, else 0; grams are reported separately (grossWeight, netWeight)",
    value: "estimated cost-basis value of an in_stock piece = netWeight x unitCostPerGram + stoneCost; unset unitCostPerGram is flagged, not guessed",
  },
  "food-service": {
    quantity: "physical quantity from v_inventory_valuation.stock_qty (signed sum of stock_movements for the inventory item), in the item's own unit",
    value: "v_inventory_valuation.valuation in Rial (FIFO lot value or weighted-average carrying value per the tenant's costing setting)",
  },
};

export interface StockListQuery {
  search: string;
  category: string;
  valuation: "all" | "valued" | "missing";
  limit: number;
  offset: number;
}

export function parseStockListQuery(args: Record<string, unknown>): StockListQuery {
  const { limit, offset } = parsePaging(args.limit, args.offset);
  const searchRaw = args.query ?? args.q ?? args.search;
  return {
    search: typeof searchRaw === "string" ? searchRaw.trim().slice(0, 120) : "",
    category: typeof args.category === "string" ? args.category.trim() : "",
    valuation: args.valuation === "valued" || args.valuation === "missing" ? args.valuation : "all",
    limit,
    offset: Math.max(0, offset),
  };
}

interface StockSet {
  supported: true;
  adapter: SupportedStockAdapter;
  scope: { locationId: string; branchScoped: true };
  definitions: { quantity: string; value: string };
  unsupportedMetrics: string[];
  unsupportedFilters: string[];
  rows: Record<string, unknown>[];
  totals: Record<string, unknown>;
}

type UnsupportedAnswer = ReturnType<typeof unsupportedAdapterAnswer>;

function supportedAdapter(adapter: OperationalAdapter): adapter is SupportedStockAdapter {
  return adapter !== "unsupported";
}

function countStatuses(units: Array<{ status: string }>): { inStock: number; reserved: number; sold: number; inRepair: number; total: number } {
  const result = { inStock: 0, reserved: 0, sold: 0, inRepair: 0, total: units.length };
  for (const unit of units) {
    if (unit.status === "in_stock") result.inStock += 1;
    else if (unit.status === "reserved") result.reserved += 1;
    else if (unit.status === "sold") result.sold += 1;
    else if (unit.status === "in_repair") result.inRepair += 1;
  }
  return result;
}

async function buildWatchStockRows(
  locationId: string,
  filters: { search?: string; includeInactive?: boolean } = {},
): Promise<{ rows: Record<string, unknown>[]; totals: Record<string, unknown>; unsupportedMetrics: string[] }> {
  const [items, attributes, units] = await Promise.all([
    listItems(locationId),
    listWatchAttributes(locationId),
    listSerialUnits(locationId),
  ]);
  const models = items.filter((i) => i.tracking === "serial");
  const needle = (filters.search ?? "").toLowerCase();
  const rows: Record<string, unknown>[] = [];
  for (const model of models) {
    const attrs = attributes.get(model.id);
    if (!filters.includeInactive && !model.isActive) continue;
    if (needle) {
      const ref = attrs?.referenceNo ?? "";
      if (!`${model.name} ${model.sku ?? ""} ${ref}`.toLowerCase().includes(needle)) continue;
    }
    const modelUnits = units.filter((u) => u.itemId === model.id);
    const counts = countStatuses(modelUnits);
    const inStockUnits = modelUnits.filter((u) => u.status === "in_stock");
    let valueExact = new Decimal(0);
    let missingCost = false;
    for (const unit of inStockUnits) {
      if (unit.unitCost == null) missingCost = true;
      else valueExact = valueExact.plus(String(unit.unitCost));
    }
    const qty = String(counts.inStock);
    rows.push({
      id: model.id,
      name: model.name,
      sku: model.sku,
      tracking: "serial",
      isActive: model.isActive,
      quantity: qty,
      unitCost: null,
      reorderPoint: "0",
      valueRial: Number(valueExact.toFixed(0)),
      valueRialText: valueExact.toFixed(0),
      category: null,
      hasMissingCost: missingCost,
      level: classifyStockLevel(qty, 0),
      unitCounts: {
        inStock: counts.inStock,
        reserved: counts.reserved,
        sold: counts.sold,
        inRepair: counts.inRepair,
        total: counts.total,
      },
      attributes: attrs ?? null,
    });
  }
  const totalValue = rows.reduce((sum, r) => sum.plus(String(r.valueRialText)), new Decimal(0));
  const totalUnits = rows.reduce((sum, r) => sum + Number(r.quantity), 0);
  const totals = {
    count: rows.length,
    lowStockCount: 0,
    outOfStockCount: rows.filter((r) => r.quantity === "0").length,
    totalUnits: String(totalUnits),
    totalValueRial: totalValue.toFixed(0),
    modelsWithMissingCost: rows.filter((r) => r.hasMissingCost).length,
    physicalUnits: units.length,
  };
  return {
    rows,
    totals,
    unsupportedMetrics: [
      "reorder point / low-stock threshold per watch model",
      "average unit cost at model level (value is the sum of in_stock unit costs)",
    ],
  };
}

async function buildJewelryStockRows(
  locationId: string,
  filters: { search?: string; includeInactive?: boolean } = {},
): Promise<{ rows: Record<string, unknown>[]; totals: Record<string, unknown>; unsupportedMetrics: string[] }> {
  const pieces = await listWeightItems(locationId);
  const needle = (filters.search ?? "").toLowerCase();
  const rows: Record<string, unknown>[] = [];
  for (const piece of pieces) {
    if (!filters.includeInactive && !piece.isActive) continue;
    if (needle && !`${piece.name} ${piece.sku ?? ""} ${piece.purity}`.toLowerCase().includes(needle)) continue;
    const inStock = piece.status === "in_stock";
    const qty = inStock ? "1" : "0";
    let exact = "0";
    let missingCost = false;
    if (inStock) {
      if (piece.unitCostPerGram == null) missingCost = true;
      else {
        exact = new Decimal(piece.netWeight || "0")
          .times(piece.unitCostPerGram)
          .plus(piece.stoneCost ?? 0)
          .toFixed(0);
      }
    }
    rows.push({
      id: piece.id,
      name: piece.name,
      sku: piece.sku,
      tracking: "weight",
      isActive: piece.isActive,
      quantity: qty,
      unitCost: null,
      unitCostPerGram: piece.unitCostPerGram,
      reorderPoint: "0",
      valueRial: Number(exact),
      valueRialText: exact,
      category: piece.purity,
      hasMissingCost: missingCost,
      level: classifyStockLevel(qty, 0),
      lifecycleStatus: piece.status,
      grossWeight: piece.grossWeight,
      netWeight: piece.netWeight,
      purity: piece.purity,
      stoneCost: piece.stoneCost,
      consignorId: piece.consignorId,
      consignorName: piece.consignorName,
    });
  }
  const totalValue = rows.reduce((sum, r) => sum.plus(String(r.valueRialText)), new Decimal(0));
  const inStockCount = rows.filter((r) => r.quantity === "1").length;
  return {
    rows,
    totals: {
      count: rows.length,
      lowStockCount: 0,
      outOfStockCount: rows.filter((r) => r.lifecycleStatus === "sold").length,
      totalUnits: String(inStockCount),
      totalValueRial: totalValue.toFixed(0),
      piecesWithMissingCost: rows.filter((r) => r.hasMissingCost).length,
    },
    unsupportedMetrics: [
      "live gold-rate market value (value is recorded cost basis only)",
      "gram-level aggregate quantity (weights are per piece; totalUnits counts pieces)",
    ],
  };
}

async function buildFoodStockRows(
  businessId: string,
  locationId: string,
  filters: { search?: string } = {},
): Promise<{ rows: Record<string, unknown>[]; totals: Record<string, unknown>; unsupportedMetrics: string[] }> {
  const clauses = ["ii.location_id = $1", "l.business_id = $2", "ii.is_active"];
  const params: unknown[] = [locationId, businessId];
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(`(ii.name ILIKE $${params.length} OR COALESCE(ii.sku,'') ILIKE $${params.length})`);
  }
  const { rows } = await query<{
    id: string; name: string; sku: string | null; unit: string; quantity: string; valuation: string | null;
    reorder_point: string;
  }>(
    `SELECT ii.id, ii.name, ii.sku, ii.unit,
            COALESCE(v.stock_qty, 0)::text AS quantity,
            v.valuation::text AS valuation,
            COALESCE(ii.reorder_level, 0)::text AS reorder_point
       FROM inventory_items ii
       JOIN locations l ON l.id = ii.location_id
       LEFT JOIN v_inventory_valuation v ON v.inventory_item_id = ii.id
      WHERE ${clauses.join(" AND ")}
      ORDER BY ii.name`,
    params,
  );
  const byUnit: Record<string, string> = {};
  let totalValue = new Decimal(0);
  const mapped = rows.map((r) => {
    const valuation = new Decimal(r.valuation ?? "0");
    totalValue = totalValue.plus(valuation);
    const qty = new Decimal(r.quantity || "0");
    byUnit[r.unit] = new Decimal(byUnit[r.unit] ?? "0").plus(qty).toFixed().replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
    const level = classifyStockLevel(r.quantity, r.reorder_point);
    return {
      id: r.id,
      name: r.name,
      sku: r.sku,
      tracking: "bulk",
      unit: r.unit,
      quantity: r.quantity,
      unitCost: qty.gt(0) ? Math.round(valuation.div(qty).toNumber()) : null,
      reorderPoint: r.reorder_point,
      valueRial: Number(valuation.toFixed(0)),
      valueRialText: valuation.toFixed(0),
      category: null,
      hasMissingCost: false,
      level,
    };
  });
  return {
    rows: mapped,
    totals: {
      count: mapped.length,
      lowStockCount: mapped.filter((r) => r.level === "low").length,
      outOfStockCount: mapped.filter((r) => r.level === "out").length,
      totalUnits: null,
      totalQuantityByUnit: byUnit,
      totalValueRial: totalValue.toFixed(0),
    },
    unsupportedMetrics: [
      "totalUnits as one number: food-service quantities mix units (kg, g, litre, unit); use totalQuantityByUnit",
      "category filter: inventory_items has no category column",
      "valuation filter (valued/missing): not defined for the F&B inventory adapter",
    ],
  };
}

async function buildStockSet(ctx: CatalogueReadContext, q: StockListQuery): Promise<StockSet | UnsupportedAnswer> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) return unsupportedAdapterAnswer(adapter, "stock.list");
  if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
    return vehiclePermissionRefusal("stock.list");
  }
  const common = {
    supported: true as const,
    adapter,
    scope: { locationId: ctx.locationId, branchScoped: true as const },
    definitions: STOCK_DEFINITIONS[adapter],
  };

  if (adapter === "automotive") {
    const built = await buildAutomotiveStockSet(ctx, { search: q.search });
    const unsupportedFilters: string[] = [];
    if (q.category) unsupportedFilters.push("category");
    if (q.valuation !== "all") unsupportedFilters.push("valuation");
    return { ...common, ...built, unsupportedFilters };
  }

  if (adapter === "retail-variants") {
    const result = await listRetailStockLevels(ctx.businessId, ctx.locationId, {
      search: q.search,
      category: q.category || null,
      valuation: q.valuation === "all" ? null : q.valuation,
    });
    return {
      ...common,
      unsupportedMetrics: [],
      unsupportedFilters: [],
      rows: result.items as unknown as Record<string, unknown>[],
      totals: result.totals as unknown as Record<string, unknown>,
    };
  }

  if (adapter === "watch") {
    const built = await buildWatchStockRows(ctx.locationId, { search: q.search });
    const unsupportedFilters: string[] = [];
    if (q.category) unsupportedFilters.push("category");
    if (q.valuation !== "all") unsupportedFilters.push("valuation");
    return { ...common, ...built, unsupportedFilters };
  }

  if (adapter === "jewelry") {
    const built = await buildJewelryStockRows(ctx.locationId, { search: q.search });
    const unsupportedFilters: string[] = [];
    if (q.category) unsupportedFilters.push("category");
    if (q.valuation !== "all") unsupportedFilters.push("valuation");
    return { ...common, ...built, unsupportedFilters };
  }

  const built = await buildFoodStockRows(ctx.businessId, ctx.locationId, { search: q.search });
  const unsupportedFilters: string[] = [];
  if (q.category) unsupportedFilters.push("category");
  if (q.valuation !== "all") unsupportedFilters.push("valuation");
  return { ...common, ...built, unsupportedFilters };
}

export async function listOperationalStockLevels(
  ctx: CatalogueReadContext,
  q: StockListQuery,
): Promise<
  | UnsupportedAnswer
  | {
      supported: true;
      adapter: SupportedStockAdapter;
      scope: { locationId: string; branchScoped: true };
      definitions: { quantity: string; value: string };
      unsupportedMetrics: string[];
      unsupportedFilters: string[];
      totals: Record<string, unknown>;
      page: Page<Record<string, unknown>>;
    }
> {
  const built = await buildStockSet(ctx, q);
  if (!("rows" in built)) return built;
  return {
    supported: true,
    adapter: built.adapter,
    scope: built.scope,
    definitions: built.definitions,
    unsupportedMetrics: built.unsupportedMetrics,
    unsupportedFilters: built.unsupportedFilters,
    totals: built.totals,
    page: paginate(built.rows, q.limit, q.offset),
  };
}

export async function getOperationalStockSummary(
  ctx: CatalogueReadContext,
): Promise<
  | UnsupportedAnswer
  | {
      supported: true;
      adapter: SupportedStockAdapter;
      scope: { locationId: string; branchScoped: true };
      definitions: { quantity: string; value: string };
      unsupportedMetrics: string[];
      totals: Record<string, unknown>;
    }
> {
  const built = await buildStockSet(ctx, {
    search: "", category: "", valuation: "all", limit: 1, offset: 0,
  });
  if (!("rows" in built)) return built;
  return {
    supported: true,
    adapter: built.adapter,
    scope: built.scope,
    definitions: built.definitions,
    unsupportedMetrics: built.unsupportedMetrics,
    totals: built.totals,
  };
}

export async function getOperationalStockItem(
  ctx: CatalogueReadContext,
  productId: string,
): Promise<
  | { ok: true; adapter: SupportedStockAdapter; definitions: { quantity: string; value: string }; item: Record<string, unknown> }
  | { ok: false; error: string; message?: string }
> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) {
    const unsupported = unsupportedAdapterAnswer(adapter, "stock.get");
    return { ok: false, error: unsupported.code, message: unsupported.message };
  }
  if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
    const refusal = vehiclePermissionRefusal("stock.get");
    return { ok: false, error: refusal.code, message: refusal.message };
  }
  const id = productId.trim();
  if (!isUuid(id)) return { ok: false, error: "invalid_product_id" };

  if (adapter === "automotive") {
    const outcome = await getAutomotiveStockItem(ctx, id);
    if (!outcome.ok) return { ok: false, error: outcome.error };
    return { ok: true, adapter, definitions: STOCK_DEFINITIONS[adapter], item: outcome.item };
  }

  if (adapter === "retail-variants") {
    const full = await listRetailStockLevels(ctx.businessId, ctx.locationId);
    const found = full.items.find((item) => item.id === id);
    if (!found) {
      const { rows } = await query<{ kind: string; is_active: boolean }>(
        `SELECT i.kind, i.is_active FROM items i
           JOIN locations l ON l.id = i.location_id AND l.business_id = $2
          WHERE i.id = $1 AND i.location_id = $3`,
        [id, ctx.businessId, ctx.locationId],
      );
      const row = rows[0];
      if (row?.kind === "variant_parent") {
        return { ok: false, error: "product_is_family", message: "این شناسه یک خانوادهٔ محصول است، نه یک ردیف موجودی؛ موجودی هر تنوع را جدا بخوانید." };
      }
      if (row && !row.is_active) return { ok: false, error: "stock_item_inactive", message: "این محصول غیرفعال است و در ردیف‌های موجودی فعال نمی‌آید." };
      return { ok: false, error: "stock_item_not_found" };
    }
    return { ok: true, adapter, definitions: STOCK_DEFINITIONS[adapter], item: found as unknown as Record<string, unknown> };
  }

  if (adapter === "watch") {
    const built = await buildWatchStockRows(ctx.locationId, { includeInactive: true });
    const item = built.rows.find((r) => r.id === id);
    if (!item) return { ok: false, error: "stock_item_not_found" };
    return { ok: true, adapter, definitions: STOCK_DEFINITIONS[adapter], item };
  }

  if (adapter === "jewelry") {
    const built = await buildJewelryStockRows(ctx.locationId, { includeInactive: true });
    const item = built.rows.find((r) => r.id === id);
    if (!item) return { ok: false, error: "stock_item_not_found" };
    return { ok: true, adapter, definitions: STOCK_DEFINITIONS[adapter], item };
  }

  const { rows } = await query<{
    id: string; name: string; sku: string | null; unit: string; quantity: string; valuation: string | null;
    reorder_point: string; is_active: boolean;
  }>(
    `SELECT ii.id, ii.name, ii.sku, ii.unit,
            COALESCE(v.stock_qty, 0)::text AS quantity,
            v.valuation::text AS valuation,
            COALESCE(ii.reorder_level, 0)::text AS reorder_point,
            ii.is_active
       FROM inventory_items ii
       JOIN locations l ON l.id = ii.location_id
       LEFT JOIN v_inventory_valuation v ON v.inventory_item_id = ii.id
      WHERE ii.id = $1 AND ii.location_id = $2 AND l.business_id = $3`,
    [id, ctx.locationId, ctx.businessId],
  );
  const r = rows[0];
  if (!r) return { ok: false, error: "stock_item_not_found" };
  const qty = new Decimal(r.quantity || "0");
  const valuation = new Decimal(r.valuation ?? "0");
  return {
    ok: true,
    adapter,
    definitions: STOCK_DEFINITIONS[adapter],
    item: {
      id: r.id,
      name: r.name,
      sku: r.sku,
      tracking: "bulk",
      unit: r.unit,
      isActive: r.is_active,
      quantity: r.quantity,
      unitCost: qty.gt(0) ? Math.round(valuation.div(qty).toNumber()) : null,
      reorderPoint: r.reorder_point,
      valueRial: Number(valuation.toFixed(0)),
      valueRialText: valuation.toFixed(0),
      category: null,
      hasMissingCost: false,
      level: classifyStockLevel(r.quantity, r.reorder_point),
    },
  };
}

export async function listOperationalStockMovements(
  ctx: CatalogueReadContext,
  args: Record<string, unknown>,
): Promise<
  | UnsupportedAnswer
  | {
      supported: true;
      adapter: SupportedStockAdapter;
      page: Page<Record<string, unknown>>;
      definitions: string;
      unsupportedMetrics: string[];
      sources?: string[];
      scope?: { locationId: string; branchScoped: true };
      filters?: { itemId: string | null; dateFrom: string | null; dateTo: string | null };
    }
  | { error: string }
> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) return unsupportedAdapterAnswer(adapter, "stock.movements");

  // ESH-249 follow-up (#1674): retail, watch and jewellery derive movement
  // history from their immutable source documents; automotive derives it from
  // its acquisition/transfer/sale/hold documents. F&B keeps its real
  // `stock_movements` ledger below.
  if (adapter !== "food-service") {
    if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
      return vehiclePermissionRefusal("stock.movements");
    }
    const derived = await listDerivedStockMovements(ctx, adapter, args);
    if ("error" in derived) return derived;
    return {
      supported: true,
      adapter,
      scope: derived.scope,
      filters: derived.filters,
      page: derived.page as unknown as Page<Record<string, unknown>>,
      definitions: derived.definitions,
      sources: derived.sources,
      unsupportedMetrics: derived.unsupportedMetrics,
    };
  }

  const { limit, offset } = parsePaging(args.limit, args.offset, 50, 200);
  const clauses = ["sm.location_id = $1", "l.business_id = $2"];
  const params: unknown[] = [ctx.locationId, ctx.businessId];
  const itemId = typeof args.itemId === "string" ? args.itemId.trim() : "";
  if (itemId) {
    if (!isUuid(itemId)) return { error: "invalid_product_id" };
    params.push(itemId);
    clauses.push(`sm.inventory_item_id = $${params.length}`);
  }
  const dateFrom = typeof args.dateFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.dateFrom) ? args.dateFrom : null;
  const dateTo = typeof args.dateTo === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.dateTo) ? args.dateTo : null;
  if (dateFrom) {
    params.push(dateFrom);
    clauses.push(`sm.occurred_at::date >= $${params.length}::date`);
  }
  if (dateTo) {
    params.push(dateTo);
    clauses.push(`sm.occurred_at::date <= $${params.length}::date`);
  }
  const { rows } = await query<{
    id: string; inventory_item_id: string; item_name: string; unit: string; type: string; quantity: string;
    unit_cost: string | null; source_type: string | null; source_id: string | null; note: string | null;
    occurred_at: string; created_by: string | null;
  }>(
    `SELECT sm.id::text AS id, sm.inventory_item_id, ii.name AS item_name, ii.unit, sm.type::text AS type,
            sm.quantity::text AS quantity, sm.unit_cost::text AS unit_cost, sm.source_type, sm.source_id,
            sm.note, sm.occurred_at::text AS occurred_at, sm.created_by
       FROM stock_movements sm
       JOIN inventory_items ii ON ii.id = sm.inventory_item_id AND ii.location_id = sm.location_id
       JOIN locations l ON l.id = sm.location_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY sm.occurred_at DESC, sm.id DESC`,
    params,
  );
  const mapped = rows.map((r) => ({
    id: r.id,
    inventoryItemId: r.inventory_item_id,
    itemName: r.item_name,
    unit: r.unit,
    type: r.type,
    quantity: r.quantity,
    unitCost: r.unit_cost == null ? null : Number(r.unit_cost),
    sourceType: r.source_type,
    sourceId: r.source_id,
    note: r.note,
    occurredAt: r.occurred_at,
    createdBy: r.created_by,
  }));
  return {
    supported: true,
    adapter,
    page: paginate(mapped, limit, offset),
    definitions: "stock_movements rows of the F&B inventory adapter, newest first; quantity is signed in the item's unit; page.total is the full matching row count",
    unsupportedMetrics: [],
  };
}
