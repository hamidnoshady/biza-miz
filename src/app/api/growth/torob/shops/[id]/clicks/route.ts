import type { NextRequest } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { readTorobClickAnalytics } from "@/lib/torob/analytics-service";
import { analyticsResponse } from "../analytics-response";

export const GET = withTenantScope(async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { session, error } = await requirePermission(PERMISSIONS.torobView);
  if (error) return error;
  const { id } = await context.params;
  return analyticsResponse(readTorobClickAnalytics({
    businessId: session.businessId, shopId: id, query: request.nextUrl.searchParams,
  }));
});
