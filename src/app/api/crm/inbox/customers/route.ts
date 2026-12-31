import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { searchInboxCustomers } from "@/lib/conversations/conversation-service";

/**
 * Possible customers for a manual identity match.
 *
 * A search result is a *candidate*, never a decision: linking one is a separate
 * `crm.manage` write, and nothing here merges records. The underlying search is
 * the CRM's own directory search, so inactive and already-merged people are not
 * offered.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireInboxPermission(PERMISSIONS.crmView);
  if (error) return error;

  const q = (request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 120);
  if (!q) return NextResponse.json({ customers: [] });

  return NextResponse.json({ customers: await searchInboxCustomers(session.businessId, q) });
});
