import type { PoolClient } from "pg";
import type { Role } from "./auth";
import {
  assertOrderControl,
  isManagerRole,
  isPostKitchenItemAction,
  parseOrderControlPolicy,
  type ControlledOrderAction,
  type OrderControlOutcome,
  type OrderControlPolicy,
} from "./order-controls";
import { effectivePermissions, parseOverrides, PERMISSIONS, type Permission } from "./permissions";

export interface OrderActor {
  userId: string | null;
  role: Role;
  businessId: string;
}

export interface OrderControlEnforcementResult {
  policy: OrderControlPolicy;
  kitchenStarted: boolean;
  outcome: OrderControlOutcome;
}

/**
 * Effective permissions of an acting member, read from the database on the
 * caller's transaction client: the current membership role, its per-member
 * overrides and its active custom role — the same shape `src/lib/authorize.ts`
 * loads for a request. Client-provided permission lists are never consulted.
 */
export async function loadActorEffectivePermissions(
  client: PoolClient,
  actor: Pick<OrderActor, "userId" | "role" | "businessId">,
): Promise<Set<Permission>> {
  const fallback = effectivePermissions(actor.role, null, null);
  if (!actor.userId) return fallback;
  const { rows } = await client.query<{
    role: Role;
    permissions: unknown;
    custom_role_permissions: string[] | null;
  }>(
    `SELECT u.role,
            u.permissions,
            CASE WHEN u.custom_role_id IS NULL THEN NULL
                 WHEN tr.is_active THEN ARRAY(SELECT jsonb_array_elements_text(tr.permissions))
                 ELSE ARRAY[]::text[] END AS custom_role_permissions
       FROM users u
       LEFT JOIN tenant_roles tr ON tr.id = u.custom_role_id AND tr.business_id = u.business_id
      WHERE u.id = $1 AND u.business_id = $2`,
    [actor.userId, actor.businessId],
  );
  const row = rows[0];
  if (!row) return fallback;
  return effectivePermissions(row.role ?? actor.role, parseOverrides(row.permissions), row.custom_role_permissions);
}

export async function enforceOrderControl(
  client: PoolClient,
  input: {
    actor: OrderActor;
    locationId: string;
    orderId: string;
    action: ControlledOrderAction;
    discountPercent?: number;
  },
): Promise<OrderControlEnforcementResult> {
  // A branch override wins; the business-wide control is the fallback. Keep
  // both reads on the caller's transaction client so the policy check and the
  // mutation commit or roll back together.
  const { rows: settings } = await client.query<{ value: unknown }>(
    `SELECT value FROM settings
      WHERE business_id = $1 AND key = 'orders.controls'
        AND (location_id = $2 OR location_id IS NULL)
      ORDER BY (location_id = $2) DESC
      LIMIT 1`,
    [input.actor.businessId, input.locationId],
  );
  const { rows: kitchen } = await client.query<{ kitchen_started: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM order_items
        WHERE order_id = $1
          AND status <> 'voided'
          AND (status IN ('sent', 'preparing', 'ready', 'served') OR sent_to_kitchen_at IS NOT NULL)
     ) AS kitchen_started`,
    [input.orderId],
  );
  const policy = parseOrderControlPolicy(settings[0]?.value);
  const kitchenStarted = kitchen[0]?.kitchen_started ?? false;
  let hasPostKitchenEditPermission = false;
  if (
    !isManagerRole(input.actor.role) &&
    policy.postKitchenChangeRequiresManager &&
    kitchenStarted &&
    isPostKitchenItemAction(input.action)
  ) {
    const permissions = await loadActorEffectivePermissions(client, input.actor);
    hasPostKitchenEditPermission = permissions.has(PERMISSIONS.ordersEditAfterKitchen);
  }
  const outcome = assertOrderControl({
    policy,
    actorRole: input.actor.role,
    action: input.action,
    discountPercent: input.discountPercent,
    kitchenStarted,
    hasPostKitchenEditPermission,
  });
  return { policy, kitchenStarted, outcome };
}

export async function recordOrderAudit(
  client: PoolClient,
  input: {
    actor: OrderActor;
    locationId: string;
    action: string;
    entityType: "order" | "order_item";
    entityId: string;
    reason?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  // The tenant audit schema is audit_log(business_id, location_id, user_id,
  // action, entity, entity_id, payload). `audit_events` is not a tenant table.
  await client.query(
    `INSERT INTO audit_log
       (business_id, location_id, user_id, action, entity, entity_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.actor.businessId,
      input.locationId,
      input.actor.userId,
      input.action,
      input.entityType,
      input.entityId,
      JSON.stringify({
        ...input.metadata,
        reason: input.reason ?? null,
        actorRole: input.actor.role,
        managerAuthorizedBy: isManagerRole(input.actor.role) ? input.actor.userId : null,
      }),
    ],
  );
}
