import { NextRequest, NextResponse } from "next/server";
import {
  requireAnyPermission,
  requirePermission,
  withTenantScope,
} from "@/lib/auth";
import {
  finishAiActionAudit,
  listAiActionAudit,
  type AiActionAuditTerminalStatus,
} from "@/lib/ai-action-audit";
import { PERMISSIONS } from "@/lib/permissions";

const TERMINAL_STATUSES: AiActionAuditTerminalStatus[] = [
  "applied",
  "failed",
  "dismissed",
  "reverted",
];

/** Members with AI usage/audit capability can review only their own proposals;
 * AI managers can review the tenant-wide activity. */
export const GET = withTenantScope(async () => {
  const guard = await requireAnyPermission(PERMISSIONS.aiUsageView, PERMISSIONS.aiManage);
  if (guard.error) return guard.error;
  const entries = await listAiActionAudit(
    guard.session.businessId,
    30,
    guard.membership.permissions.has(PERMISSIONS.aiManage) ? undefined : guard.session.sub,
  );
  return NextResponse.json({ entries });
});

/**
 * Retains legacy terminal updates. An ordered plan row is different: only its
 * originating actor may dismiss it here; canonical apply owns execution and
 * finalization. The audit update enforces both rules in the same SQL write.
 */
export const PATCH = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;

  let body: { id?: unknown; status?: unknown; result?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const id = typeof body.id === "string" ? body.id.trim() : "";
  const status =
    typeof body.status === "string" &&
    TERMINAL_STATUSES.includes(body.status as AiActionAuditTerminalStatus)
      ? (body.status as AiActionAuditTerminalStatus)
      : null;
  if (!id || id.length > 100 || !status) {
    return NextResponse.json({ error: "invalid_audit_update" }, { status: 400 });
  }
  const result =
    body.result && typeof body.result === "object" && !Array.isArray(body.result)
      ? Object.fromEntries(Object.entries(body.result).filter(([key]) => key !== "planStep"))
      : undefined;

  const updated = await finishAiActionAudit({
    businessId: guard.session.businessId,
    id,
    status,
    result,
    clientActorUserId: guard.session.sub,
    actorUserId: guard.membership.permissions.has(PERMISSIONS.aiManage) ? undefined : guard.session.sub,
  });
  if (!updated) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ ok: true });
});
