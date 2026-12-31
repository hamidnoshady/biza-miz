import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { isConversationStatus } from "@/lib/conversations/order-status";
import { getInboxConversation, mutateConversation } from "@/lib/conversations/conversation-service";

/**
 * One conversation, and the staff actions that change it.
 *
 * Reads are `crm.view`; every write is `crm.manage`, matching the section's
 * declared write capability. Identity linking is deliberately a *write*: it
 * decides who a person is, which must not happen on a read-only grant.
 */
export const GET = withTenantScope(async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { session, error } = await requireInboxPermission(PERMISSIONS.crmView);
  if (error) return error;

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const conversation = await getInboxConversation(session.businessId, id);
  if (!conversation) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ conversation });
});

type MutationBody =
  | { action: "assign"; memberId?: string | null }
  | { action: "status"; status?: string }
  | { action: "read" }
  | { action: "link_party"; partyId?: string }
  | { action: "request_identity_review" };

export const PATCH = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireInboxPermission(PERMISSIONS.crmManage);
    if (error) return error;

    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    let body: MutationBody;
    try {
      body = (await request.json()) as MutationBody;
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }

    let mutation:
      | { action: "assign"; memberId: string | null }
      | { action: "status"; status: "open" | "pending" | "resolved" }
      | { action: "read" }
      | { action: "link_party"; partyId: string }
      | { action: "request_identity_review" };

    if (body?.action === "assign") {
      const memberId = body.memberId ?? null;
      if (memberId !== null && !isUuid(memberId)) {
        return NextResponse.json({ error: "invalid_member" }, { status: 400 });
      }
      mutation = { action: "assign", memberId };
    } else if (body?.action === "status") {
      if (!isConversationStatus(body.status)) {
        return NextResponse.json({ error: "invalid_status" }, { status: 400 });
      }
      mutation = { action: "status", status: body.status };
    } else if (body?.action === "read") {
      mutation = { action: "read" };
    } else if (body?.action === "link_party") {
      if (!body.partyId || !isUuid(body.partyId)) {
        return NextResponse.json({ error: "invalid_party" }, { status: 400 });
      }
      mutation = { action: "link_party", partyId: body.partyId };
    } else if (body?.action === "request_identity_review") {
      mutation = { action: "request_identity_review" };
    } else {
      return NextResponse.json({ error: "invalid_action" }, { status: 400 });
    }

    const result = await mutateConversation({
      businessId: session.businessId,
      conversationId: id,
      actorMembershipId: session.sub,
      actorLabel: session.fullName ?? null,
      mutation,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error === "not_found" ? 404 : result.error === "invalid_party" ? 400 : 409 },
      );
    }
    return NextResponse.json({ ok: true });
  },
);
