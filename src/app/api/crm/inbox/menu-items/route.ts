import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { query } from "@/lib/db";

/**
 * Active catalogue items for one branch, used by the draft-order editor.
 *
 * The prices returned here are a *display* of the catalogue — the draft's
 * preview and, later, the order's totals are computed on the server by
 * `resolveCartItems`, so a tampered price cannot reach a sale.
 *
 * Guarded by `crm.manage` because the only caller is the draft editor; it is
 * the section's own write capability rather than the menu app's read key, so a
 * CRM manager does not need menu administration rights to take an order.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireInboxPermission(PERMISSIONS.crmManage);
  if (error) return error;

  const locationId = request.nextUrl.searchParams.get("locationId") ?? "";
  if (!isUuid(locationId)) return NextResponse.json({ error: "invalid_location" }, { status: 400 });

  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 80);
  const { rows } = await query<{ id: string; name: string; price: string }>(
    `SELECT mi.id, mi.name, mi.price::text AS price
       FROM menu_items mi
       JOIN locations l ON l.id = mi.location_id
      WHERE mi.location_id = $1 AND l.business_id = $2 AND mi.is_active
        AND ($3 = '' OR mi.name ILIKE $4)
      ORDER BY mi.name
      LIMIT 20`,
    [locationId, session.businessId, q, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
  );

  return NextResponse.json({
    items: rows.map((row) => ({ id: row.id, name: row.name, price: Number(row.price) })),
  });
});
