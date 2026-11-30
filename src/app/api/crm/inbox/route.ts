import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { parseInboxFilters } from "@/lib/conversations/inbox-filters";
import { listInboxConversations, listInboxMembers } from "@/lib/conversations/conversation-service";

/**
 * The unified inbox read model (issue #1087).
 *
 * Permission-scoped by `crm.view`: the section itself is management-tier (the
 * same base read plus a management capability as the pipeline), because it
 * carries customers' purchase history and draft orders. Every row is scoped to
 * the session's business both explicitly and by RLS.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.crmView);
  if (error) return error;

  const parsed = parseInboxFilters(request.nextUrl.searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: "bad_filter", field: parsed.error }, { status: 400 });
  }

  const [result, members] = await Promise.all([
    listInboxConversations(session.businessId, parsed.filters),
    listInboxMembers(session.businessId),
  ]);

  return NextResponse.json({
    ...result,
    filters: parsed.filters,
    members: members.map((member) => ({
      id: member.id,
      name: member.name,
      role: member.role,
      isActive: member.isActive,
    })),
  });
});
