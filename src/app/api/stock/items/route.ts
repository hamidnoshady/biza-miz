import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { query } from "@/lib/db";
import { resolveActiveLocation } from "@/lib/setup-state";
import { authorize, denialResponse } from "@/lib/authorize";
import {
  describeRetailInventoryPage,
  parseRetailInventoryPage,
  RETAIL_INVENTORY_PAGE_SIZE,
  RETAIL_INVENTORY_SEARCH_LIMIT,
} from "@/lib/retail-inventory-page";

/**
 * Sellable items (variants, not families) with stock, for the purchase/transfer
 * and count pickers.
 *
 * P0 branch security: `?locationId` (or its `?warehouseId` alias) is a
 * *request* to look at a branch, never a grant. The request is authorized
 * against the membership before any item is read, so a member restricted to
 * branch A cannot enumerate B's catalogue by naming B's id — they get the same
 * refusal the rest of the stock module gives. The query also carries the tenant
 * boundary explicitly, so an item row whose branch belongs to another business
 * can never surface even if the id is right.
 *
 * For the count workflow (#921) `forCounts` defaults to true and the list is
 * narrowed to generically countable tracking types; `forCounts=false` returns
 * the raw catalogue. The filtered types are reported back so the UI can explain
 * why they are missing. The catalogue board opts into a 50-row response via
 * `page`; only that mode accepts a literal name/SKU `search`.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.inventoryView);
  if (guard.error) return guard.error;
  const session = guard.session;

  const params = request.nextUrl.searchParams;
  const page = parseRetailInventoryPage(params);
  const search = page == null ? "" : (params.get("search") ?? "").trim();
  if (page === undefined || search.length > RETAIL_INVENTORY_SEARCH_LIMIT || search.includes("\0")) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const active = await resolveActiveLocation(session);
  const requestedLocation = params.get("locationId") || params.get("warehouseId");
  const locationId = requestedLocation || active?.id;
  if (!locationId) {
    return NextResponse.json(page === null ? { items: [] } : { items: [], pagination: describeRetailInventoryPage(page, 0) });
  }

  if (!isUuid(locationId)) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const decision = await authorize(session, { locationId });
  if (!decision.ok) return denialResponse(decision);

  const filterCounts = request.nextUrl.searchParams.get("forCounts") !== "false";
  const trackingFilter = filterCounts ? `AND i.tracking IN ('none','batch')` : "";

  type ItemRow = {
    id: string;
    name: string;
    sku: string | null;
    barcode: string | null;
    tracking: string;
    is_sellable: boolean;
    quantity: string;
    unit_cost: string | null;
    unit_price: string | null;
  };
  const catalogue = `SELECT i.id, i.name, i.sku, i.barcode, i.tracking::text AS tracking, i.is_sellable,
            COALESCE(s.quantity, 0)::text AS quantity,
            s.unit_cost::text, s.unit_price::text
       FROM items i
       JOIN locations l ON l.id = i.location_id
       LEFT JOIN item_stock s ON s.item_id = i.id
      WHERE i.location_id = $1 AND l.business_id = $2
        AND i.kind <> 'variant_parent' AND i.is_active
      ${trackingFilter}`;
  const scope = [locationId, session.businessId];
  let rows: ItemRow[];
  let pagination: ReturnType<typeof describeRetailInventoryPage> | undefined;
  if (page === null) {
    ({ rows } = await query<ItemRow>(`${catalogue} ORDER BY i.name`, scope));
  } else {
    // Count and page from the same snapshot. Search is literal, not a LIKE pattern.
    const { rows: [result] } = await query<{ total: number; items: ItemRow[] }>(
      `WITH matched AS (
         ${catalogue}
         AND ($3 = '' OR strpos(lower(i.name), lower($3)) > 0
                      OR strpos(lower(i.sku), lower($3)) > 0)
       ), tally AS (SELECT count(*)::int AS total FROM matched)
       SELECT total, to_json(ARRAY(
         SELECT m FROM matched m ORDER BY name, id
         LIMIT $4::int OFFSET (LEAST($5::bigint, GREATEST(1, ceil(total::numeric / $4::int))) - 1) * $4::int
       )) AS items FROM tally`,
      [...scope, search, RETAIL_INVENTORY_PAGE_SIZE, page],
    );
    pagination = describeRetailInventoryPage(page, result.total);
    rows = result.items;
  }

  // Explain the types the count list filtered out, so an operator who cannot
  // find an item is told why instead of guessing.
  let filteredOut: Array<{ tracking: string; count: number }> | undefined = undefined;
  if (filterCounts) {
    const { rows: filteredRows } = await query<{ tracking: string; cnt: string }>(
      `SELECT i.tracking::text AS tracking, count(*)::text AS cnt
         FROM items i
         JOIN locations l ON l.id = i.location_id
        WHERE i.location_id = $1 AND l.business_id = $2
          AND i.kind <> 'variant_parent' AND i.is_active
          AND i.tracking IN ('serial','weight')
        GROUP BY i.tracking`,
      [locationId, session.businessId],
    );
    if (filteredRows.length > 0) {
      filteredOut = filteredRows.map((r) => ({ tracking: r.tracking, count: Number(r.cnt) }));
    }
  }

  return NextResponse.json({
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      sku: r.sku,
      barcode: r.barcode ?? null,
      tracking: r.tracking,
      isSellable: r.is_sellable !== false,
      quantity: r.quantity,
      unitCost: r.unit_cost == null ? null : Number(r.unit_cost),
      unitPrice: r.unit_price == null ? null : Number(r.unit_price),
    })),
    filteredOut,
    meta: { locationId, trackingFilter: filterCounts ? "countable_only" : "all" },
    ...(pagination ? { pagination } : {}),
  });
});
