import { isKnownAction } from "./ai";
import { requiresHumanApproval } from "./ai-approval-policy";
import { aiActionPermission } from "./ai-capabilities";
import { AI_CONSENT_UUID, canGrantStandingConsent } from "./ai-session-consent-shared";
import type { SessionPayload } from "./auth-edge";
import { canActInLocation, type MembershipContext } from "./authorize";
import { query, withTenantTransaction } from "./db";
import { resolveActiveLocation } from "./setup-state";

type Actor = { businessId: string; actorUserId: string };
type Scope = Actor & { locationId: string | null };
type Target = { action_type: string; proposal_payload: Record<string, unknown> };
type Grant = { id: string; action_type: string; location_id: string | null; expires_at: string | null };

/** Scope is server-derived, not selected by the proposal or request body. A
 * removed/inaccessible active branch must not silently become tenant-wide. */
export async function standingConsentScope(session: SessionPayload, membership: MembershipContext): Promise<Scope | null> {
  if (session.imp) return null;
  const locationId = session.activeLocationId ?? session.locationId ?? (await resolveActiveLocation(session))?.id ?? null;
  if (locationId ? !await canActInLocation(membership, locationId) : membership.locationScope !== "all") return null;
  return { businessId: session.businessId, actorUserId: session.sub, locationId };
}

export function permitsStandingConsent(actionType: string, payload: unknown, permissions: ReadonlySet<string>): boolean {
  if (!isKnownAction(actionType) || requiresHumanApproval(actionType) || !canGrantStandingConsent(actionType, payload)) return false;
  const required = aiActionPermission(actionType);
  return !!required && permissions.has(required);
}

export async function standingConsentTarget(scope: Actor, auditId: string): Promise<Target | null> {
  if (!AI_CONSENT_UUID.test(auditId)) return null;
  const { rows } = await query<Target>(
    `SELECT action_type, proposal_payload FROM ai_action_audit
      WHERE business_id = $1 AND actor_user_id = $2 AND id = $3 AND status = 'proposed'`,
    [scope.businessId, scope.actorUserId, auditId],
  );
  return rows[0] ?? null;
}

// A NULL scope means this business-wide Workspace action can use the grant
// from any currently authorized branch. A branch grant never matches NULL or a
// different branch. Projects themselves have membership roles, not branches.
const LIVE_GRANT = `business_id = $1 AND actor_user_id = $2 AND action_type = $3
  AND (location_id IS NULL OR location_id = $4::uuid)
  AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())`;

export async function hasStandingConsent(scope: Scope, auditId: string, actionType: string, permissions: ReadonlySet<string>): Promise<boolean> {
  const target = await standingConsentTarget(scope, auditId);
  if (!target || target.action_type !== actionType || !permitsStandingConsent(actionType, target.proposal_payload, permissions)) return false;
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM ai_standing_action_grants WHERE ${LIVE_GRANT} LIMIT 1`,
    [scope.businessId, scope.actorUserId, actionType, scope.locationId],
  );
  return !!rows[0];
}

async function logStandingConsent(actor: Actor, verb: "granted" | "revoked" | "used", id: string, payload: Record<string, unknown>) {
  await query(
    `INSERT INTO audit_log (business_id, user_id, action, entity, entity_id, payload)
     VALUES ($1, $2, $3, 'ai_standing_action_grant', $4, $5::jsonb)`,
    [actor.businessId, actor.actorUserId, `ai.standing_consent.${verb}`, id, JSON.stringify(payload)],
  );
}

export async function grantStandingConsent(scope: Scope, auditId: string, permissions: ReadonlySet<string>, expiresAt: string | null): Promise<string | null> {
  return withTenantTransaction(scope.businessId, async () => {
    const target = await standingConsentTarget(scope, auditId);
    if (!target || !permitsStandingConsent(target.action_type, target.proposal_payload, permissions)) return null;
    const { rows } = await query<{ id: string }>(
      `INSERT INTO ai_standing_action_grants (business_id, actor_user_id, action_type, location_id, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (business_id, actor_user_id, action_type,
         COALESCE(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
       DO UPDATE SET granted_at = now(), expires_at = EXCLUDED.expires_at, revoked_at = NULL
       RETURNING id`,
      [scope.businessId, scope.actorUserId, target.action_type, scope.locationId, expiresAt],
    );
    const id = rows[0].id;
    await logStandingConsent(scope, "granted", id, { auditId, actionType: target.action_type, locationId: scope.locationId, expiresAt });
    return id;
  });
}

export async function listStandingConsent(actor: Actor): Promise<Grant[]> {
  const { rows } = await query<Grant>(
    `SELECT id, action_type, location_id, expires_at FROM ai_standing_action_grants
      WHERE business_id = $1 AND actor_user_id = $2 AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > clock_timestamp())
      ORDER BY granted_at DESC`,
    [actor.businessId, actor.actorUserId],
  );
  return rows;
}

export async function revokeStandingConsent(actor: Actor, id: string): Promise<void> {
  await withTenantTransaction(actor.businessId, async () => {
    const { rows } = await query<Grant>(
      `UPDATE ai_standing_action_grants SET revoked_at = now()
        WHERE business_id = $1 AND actor_user_id = $2 AND id = $3 AND revoked_at IS NULL
        RETURNING id, action_type, location_id, expires_at`,
      [actor.businessId, actor.actorUserId, id],
    );
    if (rows[0]) await logStandingConsent(actor, "revoked", id, { actionType: rows[0].action_type, locationId: rows[0].location_id });
  });
}

/** Called only after canonical apply claims the proposal and checks access.
 * The row lock orders an execution authorization against a concurrent revoke.
 * A revoke prevents new authorizations, not an already authorized dispatch. */
export async function authorizeStandingConsentUse(scope: Scope, claimed: {
  id: string; actorUserId: string; actionType: string; payload: unknown;
}, permissions: ReadonlySet<string>): Promise<boolean> {
  if (claimed.actorUserId !== scope.actorUserId || !permitsStandingConsent(claimed.actionType, claimed.payload, permissions)) return false;
  return withTenantTransaction(scope.businessId, async () => {
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM ai_standing_action_grants WHERE ${LIVE_GRANT}
        ORDER BY location_id NULLS LAST LIMIT 1 FOR UPDATE`,
      [scope.businessId, scope.actorUserId, claimed.actionType, scope.locationId],
    );
    if (!rows[0]) return false;
    await logStandingConsent(scope, "used", rows[0].id, { auditId: claimed.id, actionType: claimed.actionType, locationId: scope.locationId });
    return true;
  });
}
