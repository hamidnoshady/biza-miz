import { NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { query } from "@/lib/db";
import { PERMISSIONS } from "@/lib/permissions";
import {
  listBusinessServices,
  listServiceRuntimeSummary,
} from "@/lib/service-activation/activation-service";

/**
 * The business's «سرویس‌ها» list (issue #1041): the four apps, the separately
 * priced My Workspace capabilities and any agent/routine the business runs,
 * each with its live state, whether setup was already paid, its retention
 * deadline and the hours it has accrued.
 *
 * Read-only and permission-gated by `billing.view`: the state itself is not
 * secret from a member who may see the ledger, and the spending decision is
 * enforced server-side on the mutation routes.
 */
export const GET = withTenantScope(async () => {
  const { session, error } = await requirePermission(PERMISSIONS.billingView);
  if (error) return error;

  const [services, runtime, monthly] = await Promise.all([
    listBusinessServices(session.businessId),
    listServiceRuntimeSummary(session.businessId),
    query<{ service_kind: string; service_key: string }>(
      `SELECT DISTINCT o.service_kind, o.service_key FROM service_term_offers o
        JOIN business_commercial_policies p ON p.business_id = $1 AND p.independent_apps
        JOIN businesses b ON b.id = p.business_id AND b.plan NOT IN ('pro', 'business')
        WHERE o.independent_app AND o.published AND o.term_months = 1
          AND o.effective_from <= now() AND (o.effective_until IS NULL OR o.effective_until > now())`,
      [session.businessId],
    ),
  ]);
  const offered = new Set(monthly.rows.map((offer) => offer.service_kind + ":" + offer.service_key));
  return NextResponse.json({
    services: services.map((service) => ({
      ...service,
      monthlyOffered: offered.has(service.identity.kind + ":" + service.identity.key),
    })),
    runtime,
  });
});
