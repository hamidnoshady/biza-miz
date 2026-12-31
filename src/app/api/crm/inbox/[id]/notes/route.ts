import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { withTenantScope } from "@/lib/auth";
import { requireInboxPermission } from "@/lib/conversations/inbox-authorization";
import { PERMISSIONS } from "@/lib/permissions";
import { isUuid } from "@/lib/uuid";
import { addInternalNote } from "@/lib/conversations/conversation-service";

const MAX_NOTE = 2000;

/**
 * An internal note on a conversation.
 *
 * Carries an idempotency key (body or `Idempotency-Key` header) so a retried
 * submission appends one note, not two. The note is internal: it is never sent
 * to a provider, and its delivery state is `not_applicable` by construction.
 */
export const POST = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requireInboxPermission(PERMISSIONS.crmManage);
    if (error) return error;

    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "not_found" }, { status: 404 });

    let body: { body?: unknown; idempotencyKey?: unknown };
    try {
      body = (await request.json()) as { body?: unknown; idempotencyKey?: unknown };
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }

    const text = typeof body.body === "string" ? body.body.trim() : "";
    if (!text) return NextResponse.json({ error: "empty_note" }, { status: 400 });
    if (text.length > MAX_NOTE) return NextResponse.json({ error: "note_too_long" }, { status: 400 });

    const headerKey = request.headers.get("idempotency-key");
    const supplied = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
    const key = (supplied || headerKey?.trim() || "").slice(0, 200) || `note:${randomUUID()}`;

    const result = await addInternalNote({
      businessId: session.businessId,
      conversationId: id,
      actorMembershipId: session.sub,
      actorLabel: session.fullName ?? null,
      body: text,
      idempotencyKey: key,
    });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.error === "not_found" ? 404 : 400 },
      );
    }
    return NextResponse.json({ ok: true });
  },
);
