import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { createProposedOrder } from "@/lib/conversations/proposed-order-service";
import { parseProposedOrderLines } from "@/lib/conversations/proposed-order-policy";

/**
 * Build a **draft** order from the conversation.
 *
 * This endpoint only stages a proposal: prices come from the catalogue, but no
 * stock, payment, invoice or journal entry is touched. Creating the real sale is
 * the separate `.../confirm` call, which requires `orders.create`.
 */
export const POST = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireInboxPermission(PERMISSIONS.crmManage);
    if (error) return error;

    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }

    const lines = parseProposedOrderLines(body.lines);
    if (!lines.ok) return NextResponse.json({ error: lines.error }, { status: 400 });

    const clientKey = typeof body.clientKey === "string" ? body.clientKey.trim() : "";
    if (!clientKey || clientKey.length > 120) {
      return NextResponse.json({ error: "invalid_client_key" }, { status: 400 });
    }

    const fulfillment = body.fulfillment === "delivery" ? "delivery" : "pickup";
    const locationId = typeof body.locationId === "string" && isUuid(body.locationId) ? body.locationId : null;
    const deliveryAddress = typeof body.deliveryAddress === "string" ? body.deliveryAddress : null;
    const note = typeof body.note === "string" ? body.note.slice(0, 500) : null;

    const result = await createProposedOrder({
      businessId: session.businessId,
      conversationId: id,
      actorMembershipId: session.sub,
      actorLabel: session.fullName ?? null,
      locationId,
      fulfillment,
      deliveryAddress,
      note,
      lines: lines.lines,
      clientKey,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ proposal: result.proposal, duplicate: result.duplicate });
  },
);
