import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { decideOrderChangeApproval, type ApprovalDecision } from "@/lib/order-approval-service";
import { orderChangeApprovalErrorMessage } from "@/lib/order-change-approvals";

const isUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * POS #1461 — approve, reject or cancel one order-change approval request.
 * Approval and application of the original change are one transaction; the
 * service enforces manager authority, no self-approval, branch isolation,
 * single use and live revalidation against the order and current policy.
 */
export const PATCH = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.ordersView);
    if (error) return error;
    const { id } = await context.params;
    if (!isUuid(id)) return NextResponse.json({ error: "approval_request_not_found", message: orderChangeApprovalErrorMessage("approval_request_not_found") }, { status: 404 });
    const location = await resolveActiveLocation(session);
    if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    if (!isRecord(rawBody)) {
      return NextResponse.json({ error: "invalid_approval_decision" }, { status: 400 });
    }
    const knownKeys = new Set(["decision", "note", "reason"]);
    if (Object.keys(rawBody).some((key) => !knownKeys.has(key))) {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    const decision = rawBody.decision;
    if (decision !== "approve" && decision !== "reject" && decision !== "cancel") {
      return NextResponse.json(
        { error: "invalid_approval_decision", message: orderChangeApprovalErrorMessage("invalid_approval_decision") },
        { status: 400 },
      );
    }
    const rawNote = rawBody.note ?? rawBody.reason;
    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== "string") {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    const note = typeof rawNote === "string" ? rawNote : null;
    if (note && note.length > 500) {
      return NextResponse.json(
        { error: "approval_reason_too_long", message: orderChangeApprovalErrorMessage("approval_reason_too_long") },
        { status: 400 },
      );
    }

    try {
      const result = await decideOrderChangeApproval({
        businessId: session.businessId,
        locationId: location.id,
        requestId: id,
        actor: { userId: session.sub, role: session.role, businessId: session.businessId },
        decision: decision as ApprovalDecision,
        note,
      });
      if (!result.ok) {
        return NextResponse.json(
          {
            ok: false,
            error: result.error,
            code: result.error,
            message: orderChangeApprovalErrorMessage(result.error),
            ...(result.request ? { status: result.request.status } : {}),
          },
          { status: result.status },
        );
      }
      return NextResponse.json({
        ok: true,
        decision: result.decision,
        requestId: result.request.id,
        status: result.request.status,
        notice: result.notice,
        message: result.notice,
        ...(result.releasedSessionId ? { releasedSessionId: result.releasedSessionId } : {}),
        ...(result.applied ? { applied: result.applied } : {}),
      });
    } catch (caught) {
      console.error("order change approval decision failed:", caught);
      return NextResponse.json(
        { error: "order_approval_decision_failed", message: orderChangeApprovalErrorMessage("order_approval_decision_failed") },
        { status: 500 },
      );
    }
  },
);
