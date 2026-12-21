import { NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { getPool } from "@/lib/db";
import { resolveActiveLocation, resolveActiveLocationForUser } from "@/lib/setup-state";
import { getItemStockCountDetail } from "@/lib/item-stock-count-service";

/** One count's lines, for the detail view. */
export const GET = withTenantScope(
  async (request: Request, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.inventoryView);
    if (error) return error;

    // Same branch authorization as the list/create routes: a member viewing a
    // selected warehouse must be able to open that branch's count detail.
    const url = new URL(request.url);
    const requestedLocation = url.searchParams.get("locationId") || url.searchParams.get("warehouseId");
    let location: Awaited<ReturnType<typeof resolveActiveLocation>> = null;
    if (requestedLocation) {
      const resolved = await resolveActiveLocationForUser(session.businessId, session.sub, requestedLocation);
      if (!resolved || resolved.id !== requestedLocation) {
        return NextResponse.json({ error: "warehouse_not_accessible" }, { status: 403 });
      }
      location = resolved;
    } else {
      location = await resolveActiveLocation(session);
    }
    if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

    const { id } = await context.params;
    const client = await getPool().connect();
    try {
      const detail = await getItemStockCountDetail(client, { locationId: location.id, countId: id });
      if (!detail) return NextResponse.json({ error: "count_not_found" }, { status: 404 });
      return NextResponse.json({ count: detail });
    } finally {
      client.release();
    }
  },
);
