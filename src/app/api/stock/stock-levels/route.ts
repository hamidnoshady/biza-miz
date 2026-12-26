import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { isUuid } from "@/lib/uuid";
import { authorize, denialResponse } from "@/lib/authorize";
import { listRetailStockLevels, pageRetailStockLevels } from "@/lib/retail-stock-levels-service";
import { describeRetailInventoryPage, parseRetailInventoryPage, RETAIL_INVENTORY_SEARCH_LIMIT } from "@/lib/retail-inventory-page";

/**
 * Phase 42b — «موجودی انبار»: the per-warehouse stock level on the RETAIL
 * model. One row per active sellable item of the warehouse: quantity and
 * running cost from `item_stock` (for a batch-tracked item that is the 0078
 * rollup of its batches), value = quantity × unit cost, and a low/out level
 * from the item's reorder point (classifyStockLevel, the same rule the
 * low-stock report uses). `?locationId` targets a warehouse (the session's
 * active location by default, like the rest of the stock module); `search`
 * filters by name or SKU in the legacy response. The board opts into `page`
 * for 50 rows, with normalized search and global status/sort handling.
 * Board totals remain scoped to warehouse, category and valuation.
 *
 * The read itself lives in `listRetailStockLevels` so the tenant MCP stock
 * tools answer from the same query and totals (ESH-249).
 *
 * P0 branch security: authorizes requested warehouse.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.inventoryView);
  if (guard.error) return guard.error;
  const session = guard.session;

  const url = new URL(request.url);
  const params = url.searchParams;
  const page = parseRetailInventoryPage(params);
  const search = (params.get("search") ?? "").trim();
  const category = (params.get("category") ?? "").trim() || null;
  const valuation = (params.get("valuation") as "all" | "valued" | "missing" | null) ?? null;
  const status = (page !== null && params.get("status")) || "all";
  const sort = (page !== null && params.get("sort")) || "status";
  const direction = (page !== null && params.get("direction")) || "asc";
  if (page === undefined ||
    (page !== null && (search.length > RETAIL_INVENTORY_SEARCH_LIMIT || (category?.length ?? 0) > RETAIL_INVENTORY_SEARCH_LIMIT ||
      search.includes("\0") || category?.includes("\0") ||
      (valuation !== null && valuation !== "all" && valuation !== "valued" && valuation !== "missing"))) ||
    (status !== "all" && status !== "low" && status !== "out" && status !== "ok") ||
    (sort !== "name" && sort !== "qty" && sort !== "status" && sort !== "unitCost" && sort !== "value") ||
    (direction !== "asc" && direction !== "desc")) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const defaultLocation = await resolveActiveLocation(session);
  const locationId = params.get("locationId") || defaultLocation?.id || "";
  if (!locationId) {
    return NextResponse.json({
      locationId: "",
      items: [],
      totals: { count: 0, lowStockCount: 0, outOfStockCount: 0, totalUnits: "0", totalValueRial: "0" },
      ...(page === null ? {} : { pagination: describeRetailInventoryPage(page, 0) }),
    });
  }
  if (!isUuid(locationId)) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const decision = await authorize(session, { locationId });
  if (!decision.ok) return denialResponse(decision);

  const result = await listRetailStockLevels(session.businessId, locationId, {
    // The legacy SQL search is unchanged. The board's opt-in search uses the
    // existing Persian normalization, with totals for the category/valuation scope.
    search: page === null ? search : undefined,
    category,
    valuation,
  });

  return NextResponse.json(page === null ? result : pageRetailStockLevels(result, {
    page, search, status, sort, direction: direction === "asc" ? 1 : -1,
  }));
});
