import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { requirePermission } from "@/lib/auth";
import { previewAutomation } from "@/lib/ai-automations-service";

/**
 * A dry run: report whether this automation's conditions hold RIGHT NOW and
 * what it would propose — without proposing anything. The editor uses it to
 * answer "would this fire today?".
 */
export const GET = withTenantScope(
  async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const guard = await requirePermission(PERMISSIONS.aiAutomationsManage);
    if (guard.error) return guard.error;
    const { id } = await context.params;
    const isOwner = (guard.membership?.role ?? guard.session.role) === "owner";
    const preview = await previewAutomation(guard.session.businessId, id, new Date(), isOwner);
    if (!preview) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json({ preview });
  },
);
