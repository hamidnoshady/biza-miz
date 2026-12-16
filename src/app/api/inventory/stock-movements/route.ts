import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { query } from "@/lib/db";
import { isUuid } from "@/lib/uuid";
import { actionableLocationIds } from "@/lib/authorize";
import { resolveActiveLocation } from "@/lib/setup-state";
import { integerRialText, isStockMovementType } from "@/lib/stock-movements";

/**
 * «سند انبار» / cardex — the append-only stock ledger, newest first.
 *
 * Read-only: it renders `stock_movements` (the table every inventory mutation
 * already writes) joined to the item for its name/sku/unit and to the actor.
 * The running balance is the database's window function, so the screen and any
 * later report agree on what "after this row" means.
 *
 * Branch scope is the member's permitted branches, never the request: a named
 * `locationId` outside that set is refused rather than silently ignored.
 */
const ROW_LIMIT = 200;

export const GET = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.inventoryView);
  if (guard.error) return guard.error;
  const { session, membership } = guard;

  const permitted = await actionableLocationIds(membership);
  if (permitted.length === 0) return NextResponse.json({ rows: [], balanceKnown: true });

  const url = new URL(request.url);
  const requested = url.searchParams.get("locationId");
  if (requested !== null && requested !== "" && !isUuid(requested)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const active = requested || (await resolveActiveLocation(session))?.id || permitted[0];
  if (!active || !permitted.includes(active)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const type = url.searchParams.get("type");
  if (type && !isStockMovementType(type)) {
    return NextResponse.json({ error: "invalid_type" }, { status: 400 });
  }
  const search = (url.searchParams.get("q") ?? "").trim().slice(0, 120);

  const { rows } = await query<{
    id: string;
    occurred_at: string;
    type: string;
    quantity: string;
    unit_cost: string | null;
    value_rial: string | null;
    item_name: string;
    sku: string | null;
    unit: string;
    source_type: string | null;
    note: string | null;
    created_by_name: string | null;
    balance: string;
  }>(
    `SELECT id, occurred_at, type, quantity, unit_cost, value_rial,
            item_name, sku, unit, source_type, note, created_by_name, balance
       FROM (
         SELECT sm.id::text AS id,
                sm.occurred_at,
                sm.type::text AS type,
                sm.quantity::text AS quantity,
                CASE WHEN sm.unit_cost IS NULL THEN NULL
                     ELSE round(sm.unit_cost)::text END AS unit_cost,
                CASE WHEN sm.unit_cost IS NULL THEN NULL
                     ELSE round(abs(sm.quantity) * sm.unit_cost)::text END AS value_rial,
                ii.name AS item_name,
                ii.sku,
                ii.unit,
                sm.source_type,
                sm.note,
                u.full_name AS created_by_name,
                SUM(sm.quantity) OVER (
                  PARTITION BY sm.inventory_item_id
                  ORDER BY sm.occurred_at, sm.id
                )::text AS balance
           FROM stock_movements sm
           JOIN inventory_items ii ON ii.id = sm.inventory_item_id
           LEFT JOIN users u ON u.id = sm.created_by
          WHERE sm.location_id = $1
       ) ledger
      WHERE ($2::text IS NULL OR type = $2)
        AND ($3::text = '' OR item_name ILIKE '%' || $3 || '%'
             OR COALESCE(sku, '') ILIKE '%' || $3 || '%'
             OR COALESCE(note, '') ILIKE '%' || $3 || '%')
      ORDER BY occurred_at DESC, id DESC
      LIMIT ${ROW_LIMIT}`,
    [active, type || null, search],
  );

  // Belt-and-braces for money columns: even a legacy/raw numeric cast with a
  // fractional tail must reach the screen as integer Rial text, never as a
  // value the money formatter rejects and crashes on.
  return NextResponse.json({
    rows: rows.map((row) => ({
      ...row,
      unit_cost: integerRialText(row.unit_cost),
      value_rial: integerRialText(row.value_rial),
    })),
    limit: ROW_LIMIT,
  });
});
