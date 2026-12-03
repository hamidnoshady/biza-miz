import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { buildDashboardHome } from "@/lib/dashboard-home-service";
import { isDashboardPeriod, type DashboardPeriod } from "@/lib/dashboard-home-shared";

/**
 * GET /api/dashboard/home — the unified dashboard's one read.
 *
 * The same `ai.use` entitlement that opens `/dashboard` gates it, and each
 * scope inside the payload is filtered by the member's own app permission in
 * `buildDashboardHome`. Read-only: the dashboard never writes, and every
 * number is borrowed from the app that owns it.
 */
export const dynamic = "force-dynamic";

export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, membership, error } = await requirePermission(PERMISSIONS.aiUse);
  if (error) return error;

  const rawPeriod = request.nextUrl.searchParams.get("period");
  const period: DashboardPeriod = isDashboardPeriod(rawPeriod) ? rawPeriod : "week";
  const home = await buildDashboardHome({
    session,
    permissions: membership.permissions,
    period,
  });

  return NextResponse.json(
    { home },
    { headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
});
