import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Role } from "./auth";
import {
  isControlledOrderAction,
  stableStringify,
  type OrderChangeApprovalPayload,
  type OrderChangeApprovalStatus,
} from "./order-change-approvals";
import { isPostKitchenItemAction, type ControlledOrderAction } from "./order-controls";
import { recordOrderAudit, type OrderActor } from "./order-control-service";

export interface OrderChangeApprovalRow {
  id: string;
  business_id: string;
  location_id: string;
  order_id: string;
  order_item_id: string | null;
  action: ControlledOrderAction;
  payload: OrderChangeApprovalPayload;
  baseline: OrderApprovalBaseline;
  fingerprint: string;
  reason: string | null;
  status: OrderChangeApprovalStatus;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: string | Date | null;
  decision_note: string | null;
  applied_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

/**
 * The live facts captured when the request is recorded. Approval compares the
 * still-locked order/item against this snapshot; a moved bill is stale rather
 * than silently overwritten by an old request.
 */
export interface OrderApprovalBaseline {
  orderStatus: string;
  orderSubtotal: string;
  orderDiscountType: string | null;
  orderDiscountValue: string | null;
  orderTotal: string;
  itemStatus?: string | null;
  itemQuantity?: number | null;
  itemNote?: string | null;
}

export interface ApprovalRequestActor extends OrderActor {
  userId: string;
}

export function approvalFingerprint(input: {
  action: ControlledOrderAction;
  orderItemId: string | null;
  payload: Record<string, unknown>;
}): string {
  return createHash("sha256")
    .update(
      stableStringify({
        action: input.action,
        orderItemId: input.orderItemId ?? null,
        payload: input.payload,
      }),
    )
    .digest("hex");
}

export class OrderChangeApprovalError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "OrderChangeApprovalError";
    this.code = code;
    this.status = status;
  }
}

function controlFailure(code: string, status: number): never {
  throw Object.assign(new Error(code), { code, status });
}

/** Capture the current order (and item, for item actions) as the request baseline. */
export async function captureOrderApprovalBaseline(
  client: PoolClient,
  input: {
    businessId: string;
    locationId: string;
    orderId: string;
    orderItemId: string | null;
    action: ControlledOrderAction;
  },
): Promise<OrderApprovalBaseline> {
  // Tenant AND branch are part of the lookup: an id from another business or
  // another branch of the same business is simply not found.
  const { rows: orderRows } = await client.query<{
    id: string;
    status: string;
    subtotal: string;
    discount_type: string | null;
    discount_value: string | null;
    total: string;
  }>(
    `SELECT o.id, o.status, o.subtotal::text AS subtotal, o.discount_type,
            o.discount_value::text AS discount_value, o.total::text AS total
       FROM orders o
       JOIN locations l ON l.id = o.location_id AND l.business_id = $3
      WHERE o.id = $1 AND o.location_id = $2`,
    [input.orderId, input.locationId, input.businessId],
  );
  const order = orderRows[0];
  if (!order) controlFailure("order_not_found", 404);
  if (order.status !== "open") controlFailure("order_not_open", 409);

  const baseline: OrderApprovalBaseline = {
    orderStatus: order.status,
    orderSubtotal: order.subtotal,
    orderDiscountType: order.discount_type,
    orderDiscountValue: order.discount_value,
    orderTotal: order.total,
  };

  if (isPostKitchenItemAction(input.action)) {
    if (!input.orderItemId) controlFailure("item_not_found", 404);
    const { rows: itemRows } = await client.query<{
      id: string;
      status: string;
      quantity: number;
      note: string | null;
    }>(
      `SELECT id, status, quantity, note
         FROM order_items
        WHERE id = $1 AND order_id = $2 AND location_id = $3`,
      [input.orderItemId, input.orderId, input.locationId],
    );
    const item = itemRows[0];
    if (!item) controlFailure("item_not_found", 404);
    if (item.status === "voided") controlFailure("item_already_voided", 409);
    baseline.itemStatus = item.status;
    baseline.itemQuantity = Number(item.quantity);
    baseline.itemNote = item.note;
  }
  return baseline;
}

/**
 * Record a pending approval request on the caller's open transaction. The
 * caller must already hold the order lock (the same `lockOpenOrder` every
 * mutation takes) so the baseline cannot move between read and insert.
 *
 * Duplicate submissions of the same change by the same requester return the
 * existing pending row (`duplicate: true`) without a second audit row, backed
 * by the partial unique index in migration 0343.
 */
export async function createOrderChangeApprovalRequestInTransaction(
  client: PoolClient,
  input: {
    actor: ApprovalRequestActor;
    locationId: string;
    orderId: string;
    orderItemId?: string | null;
    action: ControlledOrderAction;
    payload: OrderChangeApprovalPayload;
    reason?: string | null;
  },
): Promise<{ request: OrderChangeApprovalRow; duplicate: boolean }> {
  if (!isControlledOrderAction(input.action)) controlFailure("invalid_approval_action", 400);
  if (!input.actor.userId) controlFailure("approval_requester_required", 401);
  const orderItemId = isPostKitchenItemAction(input.action) ? input.orderItemId ?? null : null;
  if (isPostKitchenItemAction(input.action) && !orderItemId) controlFailure("item_not_found", 404);
  const reason = typeof input.reason === "string" ? input.reason.trim() || null : null;
  if (reason && reason.length > 500) controlFailure("approval_reason_too_long", 400);

  const baseline = await captureOrderApprovalBaseline(client, {
    businessId: input.actor.businessId,
    locationId: input.locationId,
    orderId: input.orderId,
    orderItemId,
    action: input.action,
  });
  const payload = input.payload as Record<string, unknown>;
  const fingerprint = approvalFingerprint({ action: input.action, orderItemId, payload });
  const { rows: inserted, rowCount } = await client.query<OrderChangeApprovalRow>(
    `INSERT INTO order_change_approvals
       (business_id, location_id, order_id, order_item_id, action, payload, baseline, fingerprint, reason, requested_by, status)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, 'pending')
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      input.actor.businessId,
      input.locationId,
      input.orderId,
      orderItemId,
      input.action,
      JSON.stringify(payload),
      JSON.stringify(baseline),
      fingerprint,
      reason,
      input.actor.userId,
    ],
  );

  let request = inserted[0];
  let duplicate = false;
  if (!request) {
    const { rows: existing } = await client.query<OrderChangeApprovalRow>(
      `SELECT * FROM order_change_approvals
        WHERE business_id = $1 AND location_id = $2 AND order_id = $3
          AND action = $4 AND order_item_id IS NOT DISTINCT FROM $5::uuid
          AND requested_by = $6 AND fingerprint = $7 AND status = 'pending'
        LIMIT 1`,
      [
        input.actor.businessId,
        input.locationId,
        input.orderId,
        input.action,
        orderItemId,
        input.actor.userId,
        fingerprint,
      ],
    );
    request = existing[0];
    duplicate = true;
    if (!request) controlFailure("approval_request_conflict", 409);
  }

  if (!duplicate) {
    await recordOrderAudit(client, {
      actor: input.actor,
      locationId: input.locationId,
      action: "order.change_requested",
      entityType: "order",
      entityId: input.orderId,
      reason,
      metadata: {
        approvalRequestId: request.id,
        approvalAction: input.action,
        controlAction: input.action,
        orderItemId,
        payload,
        fingerprint,
        requestedBy: input.actor.userId,
        status: "pending",
      },
    });
  }
  void rowCount;
  return { request, duplicate };
}
