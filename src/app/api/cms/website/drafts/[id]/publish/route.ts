import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { publishWebsitePost, websiteStatusFor } from "@/lib/website/content-service";

/**
 * `POST /api/cms/website/drafts/[id]/publish` — `website.post.publish`.
 *
 * #1724 — the assistant can only reach this route through a signed-in person's
 * confirm click. Its session-bound adapter is not an unattended or MCP executor.
 */
export const POST = withTenantScope(async (_request: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
  const { session, error } = await requirePermission(PERMISSIONS.cmsPublish);
  if (error) return error;

  const { id } = await ctx.params;
  const result = await publishWebsitePost(session.businessId, id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: websiteStatusFor(result.error) });
  return NextResponse.json({ post: result.data });
});
