import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { confirmProposedOrder } from "@/lib/conversations/proposed-order-service";

/**
 * The explicit confirmation step.
 *
 * Requires inbox access and `orders.create`: this is the moment a draft
 * becomes a sale, and the canonical order service then owns stock, totals and
 * every financial effect. The draft's own id is the idempotency key, so a
 * double-click or a retried request returns the order the first attempt made.
 */
export const POST = withTenantScope(
  async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireInboxPermission(PERMISSIONS.ordersCreate);
    if (error) return error;

    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    const result = await confirmProposedOrder({
      businessId: session.businessId,
      proposalId: id,
      actorMembershipId: session.sub,
      actorLabel: session.fullName ?? null,
      actorRole: session.role,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json(result);
  },
);
