import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { query, withTenantTransaction } from "@/lib/db";
import { aiActionPermission } from "@/lib/ai-capabilities";
import { canGrantAiSessionConsent, AI_CONSENT_UUID as UUID } from "@/lib/ai-session-consent-shared";
import {
  grantStandingConsent, hasStandingConsent, listStandingConsent, revokeStandingConsent,
  standingConsentScope, standingConsentTarget, permitsStandingConsent,
} from "@/lib/ai-standing-consent";
import { workspaceOwner, handleWorkspaceError } from "@/app/api/workspace/guard";
import { getWorkspaceTask, requireTaskWork } from "@/lib/workspace";
import { aiConsentSessionKey as sessionKey, hasAiSessionConsent } from "@/lib/ai-session-consent";

function canUseAction(actionType: unknown, permissions: ReadonlySet<string>): actionType is "task.status" {
  if (!canGrantAiSessionConsent(actionType)) return false;
  const required = aiActionPermission(actionType);
  return !!required && permissions.has(required);
}

function expiry(value: unknown): string | null | false {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > Date.now() + 5_000 ? new Date(time).toISOString() : false;
}

/** Resolve the target from a *current* audited proposal, never from a caller
 * selected featureId, taskId, URL or stale credential. */
async function auditedTaskScope(
  businessId: string,
  actorUserId: string,
  auditId: string,
): Promise<{ actionType: string; scopeRef: string } | null> {
  if (!UUID.test(auditId)) return null;
  const { rows } = await query<{ action_type: string; proposal_payload: { taskId?: unknown } }>(
    `SELECT action_type, proposal_payload FROM ai_action_audit
      WHERE business_id = $1 AND actor_user_id = $2 AND id = $3
        AND status = 'proposed'`,
    [businessId, actorUserId, auditId],
  );
  const row = rows[0];
  if (!row || row.action_type !== "task.status") return null;
  const taskId = row.proposal_payload?.taskId;
  if (typeof taskId !== "string" || !UUID.test(taskId)) return null;
  return { actionType: row.action_type, scopeRef: taskId };
}

/** Read consent without widening rights: current domain permission is mandatory. */
export const GET = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  if (request.nextUrl.searchParams.get("standing") === "true") {
    if (guard.session.imp) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const grants = await listStandingConsent({ businessId: guard.session.businessId, actorUserId: guard.session.sub });
    return NextResponse.json({ grants });
  }
  const actionType = request.nextUrl.searchParams.get("actionType");
  const auditId = request.nextUrl.searchParams.get("auditId") ?? "";
  const sessionId = sessionKey(guard.session);
  let standingScope: { businessId: string; locationId: string | null; name: string | null } | undefined;
  if (canUseAction(actionType, guard.membership.permissions) && UUID.test(auditId)) {
    const scope = await standingConsentScope(guard.session, guard.membership);
    if (scope && await hasStandingConsent(scope, auditId, actionType, guard.membership.permissions)) {
      return NextResponse.json({ allowed: true, approval: "standing" });
    }
    if (scope) {
      const name = scope.locationId ? (await query<{ name: string }>(
        `SELECT name FROM locations WHERE business_id = $1 AND id = $2 AND is_active`,
        [scope.businessId, scope.locationId],
      )).rows[0]?.name : null;
      if (!scope.locationId || name) standingScope = { businessId: scope.businessId, locationId: scope.locationId, name };
    }
  }
  if (!sessionId || !canUseAction(actionType, guard.membership.permissions)) {
    return NextResponse.json({ allowed: false, standingScope });
  }
  const allowed = await hasAiSessionConsent({
    businessId: guard.session.businessId, actorUserId: guard.session.sub,
    sessionId, auditId, permissions: guard.membership.permissions,
  });
  return NextResponse.json({ allowed, standingScope });
});

/** Explicit in-chat consent to one narrowly allowlisted action type. */
export const POST = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  const sessionId = sessionKey(guard.session);
  const body = (await request.json().catch(() => null)) as { auditId?: unknown; standing?: unknown; expectedBusinessId?: unknown; expectedLocationId?: unknown; expiresAt?: unknown } | null;
  const auditId = typeof body?.auditId === "string" ? body.auditId.trim() : "";
  if (!UUID.test(auditId)) return NextResponse.json({ error: "invalid_audit_id" }, { status: 400 });
  if (body?.standing === true) {
    const expiresAt = expiry(body.expiresAt);
    if (expiresAt === false) return NextResponse.json({ error: "invalid_expiry" }, { status: 400 });
    const scope = await standingConsentScope(guard.session, guard.membership);
    const target = scope && await standingConsentTarget(scope, auditId);
    const denied = () => NextResponse.json({ error: "consent_not_permitted" }, { status: 403 });
    if (!scope || !target || !permitsStandingConsent(target.action_type, target.proposal_payload, guard.membership.permissions)) return denied();
    // A changed active branch must never widen the scope shown on the card.
    if (body.expectedBusinessId !== scope.businessId || body.expectedLocationId !== scope.locationId) {
      return NextResponse.json({ error: "consent_scope_changed" }, { status: 409 });
    }
    // Same live mutation gate and project role as the destination PATCH.
    const access = await workspaceOwner(PERMISSIONS.workspaceManage, request);
    if (access.error) return access.error;
    try {
      const task = await getWorkspaceTask(scope.businessId, String(target.proposal_payload.taskId));
      if (!task) return denied();
      await requireTaskWork(access.owner, task, false);
    } catch (error) {
      return handleWorkspaceError(error);
    }
    let id: string | null;
    try {
      id = await grantStandingConsent(scope, auditId, guard.membership.permissions, expiresAt);
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "23514") {
        return NextResponse.json({ error: "invalid_expiry" }, { status: 400 });
      }
      throw error;
    }
    return id ? NextResponse.json({ allowed: true, id, approval: "standing" }) : denied();
  }
  if (!sessionId) return NextResponse.json({ error: "session_consent_unavailable" }, { status: 403 });
  const target = await auditedTaskScope(guard.session.businessId, guard.session.sub, auditId);
  if (!target || !canUseAction(target.actionType, guard.membership.permissions)) {
    return NextResponse.json({ error: "consent_not_permitted" }, { status: 403 });
  }
  // This grant is limited to this audited task, NOT all task.status mutations
  // in the business. /proposals/apply performs live domain permission checks.
  await withTenantTransaction(guard.session.businessId, async () => {
    await query(
    `INSERT INTO ai_action_session_grants
       (business_id, actor_user_id, employee_session_id, action_type, scope_ref, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '2 hours')
       ON CONFLICT (business_id, actor_user_id, employee_session_id, action_type, scope_ref)
       DO UPDATE SET expires_at = LEAST(EXCLUDED.expires_at, now() + interval '2 hours'),
                     granted_at = now(), revoked_at = NULL`,
    [guard.session.businessId, guard.session.sub, sessionId, target.actionType, target.scopeRef],
    );
    await query(
      `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
       VALUES ($1, $2, 'ai.session_consent.granted', 'ai_action', $3, $4::jsonb)`,
      [guard.session.businessId, guard.session.sub, auditId, JSON.stringify({
        actionType: target.actionType, scopeRef: target.scopeRef, maxDurationHours: 2,
      })],
    );
  });
  const actionType = target.actionType;
  return NextResponse.json({ allowed: true, actionType });
});

/** Manual revocation of an action family's remaining session consent. */
export const DELETE = withTenantScope(async (request: NextRequest) => {
  const guard = await requirePermission(PERMISSIONS.aiUse);
  if (guard.error) return guard.error;
  const sessionId = sessionKey(guard.session);
  const body = (await request.json().catch(() => null)) as { actionType?: unknown; id?: unknown } | null;
  if (body?.id !== undefined) {
    if (guard.session.imp) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    if (typeof body.id !== "string" || !UUID.test(body.id)) {
      return NextResponse.json({ error: "invalid_request" }, { status: 400 });
    }
    await revokeStandingConsent({ businessId: guard.session.businessId, actorUserId: guard.session.sub }, body.id);
    return NextResponse.json({ revoked: true });
  }
  if (!sessionId || !canGrantAiSessionConsent(body?.actionType)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  await withTenantTransaction(guard.session.businessId, async () => {
    await query(
    `UPDATE ai_action_session_grants SET revoked_at = now()
      WHERE business_id = $1 AND actor_user_id = $2 AND employee_session_id = $3 AND action_type = $4`,
    [guard.session.businessId, guard.session.sub, sessionId, body.actionType],
    );
    await query(
      `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
       VALUES ($1, $2, 'ai.session_consent.revoked', 'ai_action', $3, $4::jsonb)`,
      [guard.session.businessId, guard.session.sub, body.actionType,
        JSON.stringify({ actionType: body.actionType, employeeSessionId: sessionId })],
    );
  });
  return NextResponse.json({ revoked: true });
});
