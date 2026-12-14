import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { isUuid } from "@/lib/uuid";
import { authorize, denialResponse } from "@/lib/authorize";
import { listRetailStockLevels } from "@/lib/retail-stock-levels-service";

/**
 * Phase 42b — «موجودی انبار»: the per-warehouse stock level on the RETAIL
 * model. One row per active sellable item of the warehouse: quantity and
 * running cost from `item_stock` (for a batch-tracked item that is the 0078
 * rollup of its batches), value = quantity × unit cost, and a low/out level
 * from the item's reorder point (classifyStockLevel, the same rule the
 * low-stock report uses). `?locationId` targets a warehouse (the session's
 * active location by default, like the rest of the stock module); `search`
 * filters by name or SKU; the totals feed the screen's footer.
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

  const defaultLocation = await resolveActiveLocation(session);
  const url = new URL(request.url);
  const locationId = url.searchParams.get("locationId") || defaultLocation?.id || "";
  if (!locationId) {
    return NextResponse.json({
      locationId: "",
      items: [],
      totals: { count: 0, lowStockCount: 0, outOfStockCount: 0, totalUnits: "0", totalValueRial: "0" },
    });
  }
  if (!isUuid(locationId)) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const decision = await authorize(session, { locationId });
  if (!decision.ok) return denialResponse(decision);

  const search = (url.searchParams.get("search") ?? "").trim();
  const category = (url.searchParams.get("category") ?? "").trim() || null;
  const valuation = (url.searchParams.get("valuation") as "all" | "valued" | "missing" | null) ?? null;

  const result = await listRetailStockLevels(session.businessId, locationId, {
    search,
    category,
    valuation,
  });

  return NextResponse.json(result);
});
