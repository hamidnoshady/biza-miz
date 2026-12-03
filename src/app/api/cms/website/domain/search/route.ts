import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { searchWebsiteDomain } from "@/lib/website/domain-service";

/**
 * `GET /api/cms/website/domain/search?domain=&period=` — availability and price
 * in one round trip. The CMS checks the public registry (IRNIC WHOIS / RDAP),
 * so this works for a name the platform has never seen; the wallet balance is
 * included so the screen can offer a top-up before an order exists.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.cmsView);
  if (error) return error;

  const params = new URL(request.url).searchParams;
  const result = await searchWebsiteDomain(session.businessId, {
    domain: params.get("domain") ?? "",
    period: Number(params.get("period") ?? "1"),
  });
  if (!result.ok) {
    const status =
      result.error === "cms_not_configured"
        ? 503
        : result.error === "cms_unreachable"
          ? 502
          : 400;
    return NextResponse.json({ error: result.error }, { status });
  }
  const response = NextResponse.json({ search: result.data });
  response.headers.set("Cache-Control", "no-store");
  return response;
});
