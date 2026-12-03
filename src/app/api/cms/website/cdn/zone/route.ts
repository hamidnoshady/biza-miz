import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { cmsEnsureCdnZone, cmsRequestCdnSync, cmsSiteCdn } from "@/lib/cms/website-service";

/**
 * `POST /api/cms/website/cdn/zone` — put the site's own domain behind the
 * platform's shared ArvanCloud account (CDN on by default). The CMS queues the
 * provider sync; this responds with the zone state the CMS already knows.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.cmsConfigure);
  if (error) return error;

  let zoneName = "";
  try {
    const body = (await request.json()) as { zoneName?: unknown };
    if (typeof body.zoneName === "string") zoneName = body.zoneName.trim();
  } catch {
    // The caller may omit the body; the wizard sends the connected site domain.
  }

  if (!zoneName) {
    const site = await cmsSiteCdn(session.businessId);
    if (site.ok && site.data.zoneName) zoneName = site.data.zoneName;
  }
  if (!zoneName) {
    return NextResponse.json({ error: "invalid_domain" }, { status: 400 });
  }

  const result = await cmsEnsureCdnZone(session.businessId, zoneName);
  if (!result.ok) {
    const status =
      result.error === "not_connected" ? 409 : result.error === "cms_unreachable" ? 502 : 400;
    return NextResponse.json({ error: result.error }, { status });
  }

  const status = await cmsSiteCdn(session.businessId);
  return NextResponse.json(
    {
      cdn: status.ok ? status.data : null,
      created: result.data.created,
    },
    { status: result.data.created ? 201 : 200 },
  );
});

/** `POST /api/cms/website/cdn/sync` — ask the CMS to re-check a self-served zone. */
export const PUT = withTenantScope(async () => {
  const { session, error } = await requirePermission(PERMISSIONS.cmsConfigure);
  if (error) return error;
  const result = await cmsRequestCdnSync(session.businessId);
  if (!result.ok) {
    const status = result.error === "not_connected" ? 409 : result.error === "cms_unreachable" ? 502 : 400;
    return NextResponse.json({ error: result.error }, { status });
  }
  return NextResponse.json({ ok: true });
});
