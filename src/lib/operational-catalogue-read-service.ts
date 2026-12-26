import Decimal from "decimal.js";
import { query } from "./db";
import { isUuid } from "./uuid";
import { listItems, listWeightItems } from "./items-service";
import { redactSerialCost, redactWeightCost } from "./catalogue-cost-policy";
import { listWatchAttributes } from "./watch-attributes-service";
import { listSerialUnits } from "./watch-sales-service";
import {
  operationalAdapterForIndustry,
  paginate,
  parsePaging,
  unsupportedAdapterAnswer,
  vehiclePermissionRefusal,
  type OperationalAdapter,
  type OperationalReadAccess,
  type Page,
  type StatusFilter,
} from "./operational-read-adapters";
import {
  AUTOMOTIVE_CATALOGUE_DEFINITIONS,
  getAutomotiveCatalogueSummary,
  getAutomotiveProduct,
  listAutomotiveCatalogueRows,
} from "./operational-automotive-read-service";
import type { Industry } from "./industries";

/**
 * ESH-249 / #1674 — canonical operational catalogue reads for the tenant MCP
 * and any API caller that needs the same view. Per-adapter semantics:
 *
 *   retail-variants: one record per `items` row at the branch; a family
 *     (`kind = 'variant_parent'`) is a catalogue record but NOT a sellable
 *     stock row. SKUs are unique per row (skus are not enforced unique by the
 *     schema, so `distinctSkuCount` reports actual uniqueness).
 *   watch: records are MODELS (`tracking = 'serial'`); physical units are
 *     `item_serials` rows. A model is never counted as one unit.
 *   jewelry: records are physical weighted pieces (`tracking = 'weight'`).
 *   food-service: records are `menu_items`; stock for recipes lives in the
 *     F&B `inventory_items` model, not on the menu item.
 */

export interface CatalogueReadContext {
  businessId: string;
  locationId: string;
  industry: Industry | null;
  /**
   * ESH-249 follow-up (#1674) — executor-resolved vehicle permissions. The
   * automotive adapter requires `canViewVehicles` (vehicles.view) and only
   * exposes cost/margin fields when `canSeeVehicleCost` (vehicles.cost_view)
   * is true; all other adapters ignore this field.
   */
  access?: OperationalReadAccess;
  /** Uses the same grants as the Accounting catalogue; absent means redacted. */
  canSeeCatalogueCost?: boolean;
}

export interface CatalogueListQuery {
  search: string;
  status: StatusFilter;
  type: "all" | "family" | "sellable";
  category: string;
  limit: number;
  offset: number;
}

export function parseCatalogueListQuery(args: Record<string, unknown>): CatalogueListQuery {
  const { limit, offset } = parsePaging(args.limit, args.offset);
  const rawType = args.type;
  return {
    search: typeof (args.query ?? args.q ?? args.search) === "string"
      ? String(args.query ?? args.q ?? args.search).trim().slice(0, 120)
      : "",
    status: args.status === "inactive" || args.status === "all" ? args.status : "active",
    type: rawType === "family" || rawType === "sellable" ? rawType : "all",
    category: typeof args.category === "string" ? args.category.trim() : "",
    limit,
    offset: Math.max(0, offset),
  };
}

export interface CatalogueDefinitions {
  record: string;
  quantity: string;
  value: string;
}

export interface CatalogueSummary {
  supported: true;
  adapter: Exclude<OperationalAdapter, "unsupported">;
  scope: { locationId: string; branchScoped: true };
  definitions: CatalogueDefinitions;
  unsupportedMetrics: string[];
  counts: Record<string, number | string>;
}

type SupportedAdapter = CatalogueSummary["adapter"];

function supportedAdapter(adapter: OperationalAdapter): adapter is SupportedAdapter {
  return adapter !== "unsupported";
}

const DEFINITIONS: Record<SupportedAdapter, CatalogueDefinitions> = {
  "retail-variants": {
    record: "one items row at the branch: product_family (variant_parent), variant (variant_child) or simple product",
    quantity: "on-hand units from item_stock for sellable rows; a product family carries no stock of its own",
    value: "stock value is reported by the stock tools, not the catalogue",
  },
  watch: {
    record: "one watch model (items.tracking = 'serial'); physical units are separate item_serials rows",
    quantity: "count of physical serial units by status; one model is never one unit",
    value: "sum of recorded unit_cost of in_stock serial units, reported by the stock tools",
  },
  jewelry: {
    record: "one physical weighted piece (items.tracking = 'weight') with purity and gross/net weight",
    quantity: "one piece; grams are reported as grossWeight/netWeight, not as piece count",
    value: "estimated value of an in_stock piece: netWeight x unitCostPerGram + stoneCost; unset cost is flagged",
  },
  "food-service": {
    record: "one menu_items row at the branch, with its category",
    quantity: "menu items are sellable recipes, not stock rows; raw-material stock lives in the F&B inventory adapter",
    value: "menu price is a selling price in integer Rial, not inventory value",
  },
  automotive: AUTOMOTIVE_CATALOGUE_DEFINITIONS,
};

export async function listOperationalProducts(
  ctx: CatalogueReadContext,
  listQuery: CatalogueListQuery,
): Promise<
  | { supported: false; adapter: OperationalAdapter; code: string; message: string }
  | {
      supported: true;
      adapter: SupportedAdapter;
      scope: { locationId: string; branchScoped: true };
      filters: Omit<CatalogueListQuery, "limit" | "offset">;
      definitions: CatalogueDefinitions;
      unsupportedMetrics: string[];
      unsupportedFilters: string[];
      counts: Record<string, number | string>;
      page: Page<Record<string, unknown>>;
    }
> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) return unsupportedAdapterAnswer(adapter, "catalogue.list");
  if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
    return vehiclePermissionRefusal("catalogue.list");
  }
  const base = {
    supported: true as const,
    adapter,
    scope: { locationId: ctx.locationId, branchScoped: true as const },
    definitions: DEFINITIONS[adapter],
  };
  const filters = {
    search: listQuery.search,
    status: listQuery.status,
    type: listQuery.type,
    category: listQuery.category,
  };

  if (adapter === "retail-variants") {
    const rows = await listRetailProducts(ctx, listQuery);
    const counts = { ...(await retailCounts(ctx.locationId)) };
    return {
      ...base,
      filters,
      unsupportedMetrics: ["catalogue value (use list_stock_levels / get_stock_summary)"],
      unsupportedFilters: [],
      counts,
      page: paginate(rows, listQuery.limit, listQuery.offset),
    };
  }

  if (adapter === "watch") {
    const models = await watchModelRows(ctx.locationId);
    const filtered = models
      .filter((m) => matchesWatch(m, listQuery))
      .map((m) => ({ ...m, recordType: "watch_model" }));
    const units = await listSerialUnits(ctx.locationId);
    const unitCounts = countSerialUnits(units);
    const counts = {
      modelRecords: models.length,
      activeModelRecords: models.filter((m) => m.isActive).length,
      inactiveModelRecords: models.filter((m) => !m.isActive).length,
      physicalUnits: units.length,
      inStockUnits: unitCounts.in_stock,
      reservedUnits: unitCounts.reserved,
      soldUnits: unitCounts.sold,
      inRepairUnits: unitCounts.in_repair,
      modelsWithoutUnits: models.filter((m) => !units.some((u) => u.itemId === m.id)).length,
    };
    return {
      ...base,
      filters,
      unsupportedMetrics: [
        "model-level aggregate quantity from item_stock (quantity is physical serial units)",
        "catalogue monetary value (use get_stock_summary)",
      ],
      unsupportedFilters: [],
      counts,
      page: paginate(filtered, listQuery.limit, listQuery.offset),
    };
  }

  if (adapter === "jewelry") {
    const pieces = await listWeightItems(ctx.locationId);
    const filtered = pieces.filter((p) => {
      if (listQuery.status === "active" && !p.isActive) return false;
      if (listQuery.status === "inactive" && p.isActive) return false;
      if (listQuery.search) {
        const needle = listQuery.search.toLowerCase();
        if (!`${p.name} ${p.sku ?? ""}`.toLowerCase().includes(needle)) return false;
      }
      return true;
    });
    const counts = await jewelryCounts(ctx.locationId);
    return {
      ...base,
      filters,
      unsupportedMetrics: ["piece market value from live gold rate (estimated cost-basis value is in get_stock_summary)"],
      unsupportedFilters: [],
      counts,
      page: paginate(
        redactWeightCost(filtered, ctx.canSeeCatalogueCost === true).map((p) => ({ ...p, recordType: "weight_piece" })),
        listQuery.limit,
        listQuery.offset,
      ),
    };
  }

  if (adapter === "automotive") {
    const built = await listAutomotiveCatalogueRows(ctx, listQuery);
    return {
      ...base,
      filters,
      unsupportedMetrics: built.unsupportedMetrics,
      unsupportedFilters: built.unsupportedFilters,
      counts: built.counts,
      page: paginate(built.rows, listQuery.limit, listQuery.offset),
    };
  }

  // food-service
  const rows = await listMenuProductRows(ctx, listQuery);
  const counts = await menuCounts(ctx.locationId);
  return {
    ...base,
    filters,
    unsupportedMetrics: [
      "inventory stock quantity on a menu item (read raw materials through list_stock_levels)",
      "catalogue monetary valuation",
    ],
    unsupportedFilters: [],
    counts,
    page: paginate(rows, listQuery.limit, listQuery.offset),
  };
}

export async function getOperationalCatalogueSummary(
  ctx: CatalogueReadContext,
): Promise<CatalogueSummary | ReturnType<typeof unsupportedAdapterAnswer>> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) return unsupportedAdapterAnswer(adapter, "catalogue.summary");
  if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
    return vehiclePermissionRefusal("catalogue.summary");
  }
  const base = {
    supported: true as const,
    adapter,
    scope: { locationId: ctx.locationId, branchScoped: true as const },
    definitions: DEFINITIONS[adapter],
  };
  if (adapter === "automotive") {
    const built = await getAutomotiveCatalogueSummary(ctx);
    return { ...base, unsupportedMetrics: built.unsupportedMetrics, counts: { ...built.counts } };
  }
  if (adapter === "retail-variants") {
    return {
      ...base,
      unsupportedMetrics: ["catalogue value (use get_stock_summary)"],
      counts: { ...(await retailCounts(ctx.locationId)) },
    };
  }
  if (adapter === "watch") {
    const models = await watchModelRows(ctx.locationId);
    const units = await listSerialUnits(ctx.locationId);
    const byStatus = countSerialUnits(units);
    return {
      ...base,
      unsupportedMetrics: ["model-level stock quantity from item_stock", "catalogue monetary value (use get_stock_summary)"],
      counts: {
        modelRecords: models.length,
        activeModelRecords: models.filter((m) => m.isActive).length,
        inactiveModelRecords: models.filter((m) => !m.isActive).length,
        physicalUnits: units.length,
        inStockUnits: byStatus.in_stock,
        reservedUnits: byStatus.reserved,
        soldUnits: byStatus.sold,
        inRepairUnits: byStatus.in_repair,
        modelsWithoutUnits: models.filter((m) => !units.some((u) => u.itemId === m.id)).length,
      },
    };
  }
  if (adapter === "jewelry") {
    return {
      ...base,
      unsupportedMetrics: ["piece market value from live gold rate"],
      counts: { ...(await jewelryCounts(ctx.locationId)) },
    };
  }
  return { ...base, unsupportedMetrics: ["inventory stock quantity on a menu item"], counts: { ...(await menuCounts(ctx.locationId)) } };
}

export async function getOperationalProduct(
  ctx: CatalogueReadContext,
  productId: string,
): Promise<
  | { ok: true; adapter: SupportedAdapter; definitions: CatalogueDefinitions; product: Record<string, unknown> }
  | { ok: false; error: string; message?: string }
> {
  const adapter = operationalAdapterForIndustry(ctx.industry);
  if (!supportedAdapter(adapter)) {
    const unsupported = unsupportedAdapterAnswer(adapter, "catalogue.get");
    return { ok: false, error: unsupported.code, message: unsupported.message };
  }
  if (adapter === "automotive" && !ctx.access?.canViewVehicles) {
    const refusal = vehiclePermissionRefusal("catalogue.get");
    return { ok: false, error: refusal.code, message: refusal.message };
  }
  const id = productId.trim();
  if (!isUuid(id)) return { ok: false, error: "invalid_product_id" };

  if (adapter === "automotive") {
    const outcome = await getAutomotiveProduct(ctx, id);
    if (!outcome.ok) return { ok: false, error: outcome.error };
    return { ok: true, adapter, definitions: DEFINITIONS[adapter], product: outcome.product };
  }

  if (adapter === "retail-variants") {
    const { rows } = await query<{
      id: string; parent_item_id: string | null; parent_name: string | null; name: string; sku: string | null;
      barcode: string | null; kind: string; tracking: string; is_active: boolean; collection: string | null;
      season: string | null; quantity: string; unit_cost: string | null; unit_price: string | null;
      reorder_point: string | null;
    }>(
      `SELECT i.id, i.parent_item_id, p.name AS parent_name, i.name, i.sku, i.barcode, i.kind,
              i.tracking::text AS tracking, i.is_active, i.collection, i.season,
              COALESCE(s.quantity,0)::text AS quantity, s.unit_cost::text AS unit_cost,
              s.unit_price::text AS unit_price, s.reorder_point::text AS reorder_point
         FROM items i
         JOIN locations l ON l.id = i.location_id AND l.business_id = $2
         LEFT JOIN items p ON p.id = i.parent_item_id
         LEFT JOIN item_stock s ON s.item_id = i.id
        WHERE i.id = $1 AND i.location_id = $3`,
      [id, ctx.businessId, ctx.locationId],
    );
    const r = rows[0];
    if (!r) return { ok: false, error: "product_not_found" };
    const { rows: attrs } = await query<{ name: string; value: string }>(
      `SELECT name, value FROM item_variant_attributes WHERE item_id = $1 ORDER BY name`,
      [id],
    );
    let variants: Record<string, unknown>[] = [];
    if (r.kind === "variant_parent") {
      const { rows: children } = await query<{
        id: string; name: string; sku: string | null; is_active: boolean; quantity: string;
        unit_price: string | null;
      }>(
        `SELECT c.id, c.name, c.sku, c.is_active, COALESCE(s.quantity,0)::text AS quantity, s.unit_price::text AS unit_price
           FROM items c LEFT JOIN item_stock s ON s.item_id = c.id
          WHERE c.parent_item_id = $1 AND c.location_id = $2
          ORDER BY c.name`,
        [id, ctx.locationId],
      );
      variants = children.map((c) => ({
        id: c.id, name: c.name, sku: c.sku, isActive: c.is_active,
        quantity: c.quantity, unitPriceRial: c.unit_price == null ? null : Number(c.unit_price),
      }));
    }
    const recordType = r.kind === "variant_parent" ? "family" : r.kind === "variant_child" ? "variant" : "simple";
    return {
      ok: true,
      adapter,
      definitions: DEFINITIONS[adapter],
      product: {
        recordType,
        id: r.id,
        parentItemId: r.parent_item_id,
        parentName: r.parent_name,
        name: r.name,
        sku: r.sku,
        barcode: r.barcode,
        kind: r.kind,
        tracking: r.tracking,
        isActive: r.is_active,
        collection: r.collection,
        season: r.season,
        quantity: r.quantity,
        unitCostRial: !ctx.canSeeCatalogueCost || r.unit_cost == null ? null : Number(r.unit_cost),
        unitPriceRial: r.unit_price == null ? null : Number(r.unit_price),
        reorderPoint: r.reorder_point ?? "0",
        attributes: attrs,
        variants,
      },
    };
  }

  if (adapter === "watch") {
    const models = await watchModelRows(ctx.locationId);
    const model = models.find((m) => m.id === id);
    if (!model) return { ok: false, error: "product_not_found" };
    const units = (await listSerialUnits(ctx.locationId)).filter((u) => u.itemId === id);
    return {
      ok: true,
      adapter,
      definitions: DEFINITIONS[adapter],
      product: { ...model, recordType: "watch_model", units: redactSerialCost(units, ctx.canSeeCatalogueCost === true) },
    };
  }

  if (adapter === "jewelry") {
    const piece = (await listWeightItems(ctx.locationId)).find((p) => p.id === id);
    if (!piece) return { ok: false, error: "product_not_found" };
    const [visiblePiece] = redactWeightCost([piece], ctx.canSeeCatalogueCost === true);
    return { ok: true, adapter, definitions: DEFINITIONS[adapter], product: { ...visiblePiece, recordType: "weight_piece" } };
  }

  const { rows } = await query<{
    id: string; name: string; sku: string | null; category_id: string | null; category_name: string | null;
    price: string; is_active: boolean;
  }>(
    `SELECT mi.id, mi.name, mi.sku, mi.category_id, mc.name AS category_name, mi.price::text AS price, mi.is_active
       FROM menu_items mi
       JOIN locations l ON l.id = mi.location_id AND l.business_id = $2
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id AND mc.location_id = mi.location_id
      WHERE mi.id = $1 AND mi.location_id = $3`,
    [id, ctx.businessId, ctx.locationId],
  );
  const item = rows[0];
  if (!item) return { ok: false, error: "product_not_found" };
  return {
    ok: true,
    adapter,
    definitions: DEFINITIONS[adapter],
    product: {
      recordType: "menu_item",
      id: item.id,
      name: item.name,
      sku: item.sku,
      categoryId: item.category_id,
      categoryName: item.category_name,
      priceRial: Number(item.price),
      isActive: item.is_active,
    },
  };
}

// ---------------------------------------------------------------------------
// Adapter queries
// ---------------------------------------------------------------------------

async function listRetailProducts(
  ctx: CatalogueReadContext,
  listQuery: CatalogueListQuery,
): Promise<Record<string, unknown>[]> {
  const clauses = [
    "i.location_id = $1",
    "l.business_id = $2",
    "i.kind IN ('simple','variant_parent','variant_child')",
  ];
  const params: unknown[] = [ctx.locationId, ctx.businessId];
  if (listQuery.status === "active") clauses.push("i.is_active");
  if (listQuery.status === "inactive") clauses.push("NOT i.is_active");
  if (listQuery.type === "family") clauses.push("i.kind = 'variant_parent'");
  if (listQuery.type === "sellable") clauses.push("i.kind <> 'variant_parent'");
  if (listQuery.search) {
    params.push(`%${listQuery.search}%`);
    clauses.push(
      `(i.name ILIKE $${params.length} OR COALESCE(i.sku,'') ILIKE $${params.length} OR COALESCE(i.barcode,'') ILIKE $${params.length} OR COALESCE(p.name,'') ILIKE $${params.length})`,
    );
  }
  if (listQuery.category) {
    params.push(listQuery.category);
    clauses.push(`COALESCE(i.collection, i.season, '') = $${params.length}`);
  }
  const { rows } = await query<{
    id: string; parent_item_id: string | null; parent_name: string | null; name: string; sku: string | null;
    barcode: string | null; kind: string; tracking: string; is_active: boolean; collection: string | null;
    season: string | null; quantity: string; unit_cost: string | null; unit_price: string | null; total_count: string;
  }>(
    `SELECT i.id, i.parent_item_id, p.name AS parent_name, i.name, i.sku, i.barcode, i.kind,
            i.tracking::text AS tracking, i.is_active, i.collection, i.season,
            COALESCE(s.quantity,0)::text AS quantity, s.unit_cost::text AS unit_cost,
            s.unit_price::text AS unit_price, count(*) OVER()::text AS total_count
       FROM items i
       JOIN locations l ON l.id = i.location_id
       LEFT JOIN items p ON p.id = i.parent_item_id
       LEFT JOIN item_stock s ON s.item_id = i.id
      WHERE ${clauses.join(" AND ")}
      ORDER BY COALESCE(p.name, i.name), i.kind DESC, i.name`,
    params,
  );
  return rows.map((r) => ({
    recordType: r.kind === "variant_parent" ? "family" : r.kind === "variant_child" ? "variant" : "simple",
    id: r.id,
    parentItemId: r.parent_item_id,
    parentName: r.parent_name,
    name: r.name,
    sku: r.sku,
    barcode: r.barcode,
    tracking: r.tracking,
    isActive: r.is_active,
    collection: r.collection,
    season: r.season,
    quantity: r.quantity,
    unitCostRial: !ctx.canSeeCatalogueCost || r.unit_cost == null ? null : Number(r.unit_cost),
    unitPriceRial: r.unit_price == null ? null : Number(r.unit_price),
  }));
}

async function listMenuProductRows(
  ctx: CatalogueReadContext,
  listQuery: CatalogueListQuery,
): Promise<Record<string, unknown>[]> {
  const clauses = ["mi.location_id = $1", "l.business_id = $2"];
  const params: unknown[] = [ctx.locationId, ctx.businessId];
  if (listQuery.status === "active") clauses.push("mi.is_active");
  if (listQuery.status === "inactive") clauses.push("NOT mi.is_active");
  if (listQuery.search) {
    params.push(`%${listQuery.search}%`);
    clauses.push(
      `(mi.name ILIKE $${params.length} OR COALESCE(mi.sku,'') ILIKE $${params.length} OR COALESCE(mc.name,'') ILIKE $${params.length})`,
    );
  }
  if (listQuery.category) {
    if (isUuid(listQuery.category)) {
      params.push(listQuery.category);
      clauses.push(`mi.category_id = $${params.length}`);
    } else {
      params.push(listQuery.category);
      clauses.push(`mc.name = $${params.length}`);
    }
  }
  const { rows } = await query<{
    id: string; name: string; sku: string | null; category_id: string | null; category_name: string | null;
    price: string; is_active: boolean;
  }>(
    `SELECT mi.id, mi.name, mi.sku, mi.category_id, mc.name AS category_name, mi.price::text AS price, mi.is_active
       FROM menu_items mi
       JOIN locations l ON l.id = mi.location_id
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id AND mc.location_id = mi.location_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY COALESCE(mc.sort_order, 0), mc.name, mi.sort_order, mi.name`,
    params,
  );
  return rows.map((r) => ({
    recordType: "menu_item",
    id: r.id,
    name: r.name,
    sku: r.sku,
    categoryId: r.category_id,
    categoryName: r.category_name,
    priceRial: Number(r.price),
    isActive: r.is_active,
  }));
}

async function watchModelRows(locationId: string): Promise<
  Array<{
    id: string; name: string; sku: string | null; isActive: boolean; serviceIntervalMonths: number | null;
    attributes: Record<string, unknown> | null;
  }>
> {
  const [items, attributes] = await Promise.all([listItems(locationId), listWatchAttributes(locationId)]);
  return items
    .filter((i) => i.tracking === "serial")
    .map((i) => ({
      id: i.id,
      name: i.name,
      sku: i.sku,
      isActive: i.isActive,
      serviceIntervalMonths: i.serviceIntervalMonths,
      attributes: (attributes.get(i.id) as unknown as Record<string, unknown> | undefined) ?? null,
    }));
}

function matchesWatch(
  model: { name: string; sku: string | null; isActive: boolean; attributes: Record<string, unknown> | null },
  listQuery: CatalogueListQuery,
): boolean {
  if (listQuery.status === "active" && !model.isActive) return false;
  if (listQuery.status === "inactive" && model.isActive) return false;
  if (listQuery.search) {
    const ref = typeof model.attributes?.referenceNo === "string" ? model.attributes.referenceNo : "";
    const haystack = `${model.name} ${model.sku ?? ""} ${ref}`;
    if (!haystack.toLowerCase().includes(listQuery.search.toLowerCase())) return false;
  }
  return true;
}

function countSerialUnits(units: Array<{ status: string }>): Record<string, number> {
  const counts: Record<string, number> = { in_stock: 0, reserved: 0, sold: 0, in_repair: 0 };
  for (const unit of units) counts[unit.status] = (counts[unit.status] ?? 0) + 1;
  return counts;
}

async function retailCounts(locationId: string): Promise<Record<string, number>> {
  const { rows } = await query<{
    records: string; families: string; variants: string; simple: string; active: string; inactive: string;
    with_sku: string; distinct_skus: string;
  }>(
    `SELECT count(*)::text AS records,
            count(*) FILTER (WHERE i.kind = 'variant_parent')::text AS families,
            count(*) FILTER (WHERE i.kind = 'variant_child')::text AS variants,
            count(*) FILTER (WHERE i.kind = 'simple')::text AS simple,
            count(*) FILTER (WHERE i.is_active)::text AS active,
            count(*) FILTER (WHERE NOT i.is_active)::text AS inactive,
            count(*) FILTER (WHERE i.sku IS NOT NULL AND btrim(i.sku) <> '')::text AS with_sku,
            count(DISTINCT lower(btrim(i.sku))) FILTER (WHERE i.sku IS NOT NULL AND btrim(i.sku) <> '')::text AS distinct_skus
       FROM items i WHERE i.location_id = $1`,
    [locationId],
  );
  const r = rows[0];
  return {
    records: Number(r?.records ?? 0),
    families: Number(r?.families ?? 0),
    variants: Number(r?.variants ?? 0),
    simple: Number(r?.simple ?? 0),
    sellableRecords: Number(r?.variants ?? 0) + Number(r?.simple ?? 0),
    active: Number(r?.active ?? 0),
    inactive: Number(r?.inactive ?? 0),
    withSku: Number(r?.with_sku ?? 0),
    missingSku: Number(r?.records ?? 0) - Number(r?.with_sku ?? 0),
    distinctSkus: Number(r?.distinct_skus ?? 0),
  };
}

async function jewelryCounts(locationId: string): Promise<Record<string, number | string>> {
  const pieces = await listWeightItems(locationId);
  let gross = new Decimal(0);
  let net = new Decimal(0);
  for (const p of pieces) {
    gross = gross.plus(p.grossWeight || 0);
    net = net.plus(p.netWeight || 0);
  }
  return {
    records: pieces.length,
    activeRecords: pieces.filter((p) => p.isActive).length,
    inactiveRecords: pieces.filter((p) => !p.isActive).length,
    inStockPieces: pieces.filter((p) => p.status === "in_stock").length,
    reservedPieces: pieces.filter((p) => p.status === "reserved").length,
    soldPieces: pieces.filter((p) => p.status === "sold").length,
    totalGrossWeight: gross.toFixed(),
    totalNetWeight: net.toFixed(),
    weightUnit: "gram",
  };
}

async function menuCounts(locationId: string): Promise<Record<string, number>> {
  const { rows } = await query<{ records: string; active: string; with_sku: string; categories: string }>(
    `SELECT count(*)::text AS records,
            count(*) FILTER (WHERE mi.is_active)::text AS active,
            count(*) FILTER (WHERE mi.sku IS NOT NULL AND btrim(mi.sku) <> '')::text AS with_sku,
            (SELECT count(*)::text FROM menu_categories mc WHERE mc.location_id = $1) AS categories
       FROM menu_items mi WHERE mi.location_id = $1`,
    [locationId],
  );
  const r = rows[0];
  return {
    records: Number(r?.records ?? 0),
    active: Number(r?.active ?? 0),
    inactive: Number(r?.records ?? 0) - Number(r?.active ?? 0),
    withSku: Number(r?.with_sku ?? 0),
    missingSku: Number(r?.records ?? 0) - Number(r?.with_sku ?? 0),
    categories: Number(r?.categories ?? 0),
  };
}
