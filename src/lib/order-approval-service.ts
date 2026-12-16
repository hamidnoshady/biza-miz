/**
 * POS #1461 / ESH-250 — the real manager approval queue for controlled order
 * changes. Creation lives in `order-change-approval-store.ts` (it runs on the
 * blocked mutation's own transaction); this module lists the branch queue and
 * performs the single-use approve / reject / cancel decisions.
 *
 * Approval and application are ONE transaction: the request row is locked
 * `FOR UPDATE`, the live order is locked with the same `lockOpenOrder` every
 * order mutation uses, the captured baseline is revalidated, the original
 * change is applied through the shared mutation helpers, the request moves
 * `pending -> approved` with `applied_at`, and every step writes audit rows.
 * A replay or a second manager finds the request no longer pending.
 */
import type { PoolClient } from "pg";
import { getPool, query } from "./db";
import type { Role } from "./auth";
import {
  isManagerRole,
  isPostKitchenItemAction,
  normalizeVoidReason,
  parseOrderControlPolicy,
  type OrderControlPolicy,
} from "./order-controls";
import {
  ORDER_CHANGE_APPROVAL_ACTION_LABELS,
  ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE,
  ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE,
  ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE,
  ORDER_CHANGE_APPROVAL_STATUS_LABELS,
  type OrderChangeApprovalStatus,
  type OrderChangeApprovalView,
} from "./order-change-approvals";
import {
  OrderChangeApprovalError,
  type OrderApprovalBaseline,
  type OrderChangeApprovalRow,
} from "./order-change-approval-store";
import { recordOrderAudit } from "./order-control-service";
import { applyOrderItemChangeInTransaction } from "./order-mutations";
import { lockOpenOrder, type LockedOpenOrder } from "./order-lock";
import { recomputeOrderTotals } from "./order-totals";
import { normalizeDiscountInput } from "./order-discount-service";
import { recordOrderState } from "./order-state-sync";
import { releaseSessionIfIdle } from "./table-session-service";
import { broadcast } from "./realtime";

export interface ApprovalDecisionActor {
  userId: string;
  role: Role;
  businessId: string;
}

export type ApprovalDecision = "approve" | "reject" | "cancel";

function iso(value: string | Date | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

export type ListOrderChangeApprovalsInput = {
  businessId: string;
  locationId: string;
  actor: { userId: string; role: Role };
  status?: OrderChangeApprovalStatus | "all";
  orderId?: string | null;
  limit?: number;
};

export async function listOrderChangeApprovals(
  input: ListOrderChangeApprovalsInput,
): Promise<OrderChangeApprovalView[]> {
  const status = input.status && input.status !== "all" ? input.status : null;
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 50), 1), 200);
  const { rows } = await query<OrderChangeApprovalRow & {
    order_number: string;
    item_name: string | null;
    requested_by_name: string | null;
    decided_by_name: string | null;
  } & Record<string, unknown>>(
    `SELECT a.*, o.order_number::text AS order_number, oi.name_snapshot AS item_name,
            ru.full_name AS requested_by_name, du.full_name AS decided_by_name
       FROM order_change_approvals a
       JOIN orders o ON o.id = a.order_id AND o.location_id = a.location_id
       LEFT JOIN order_items oi ON oi.id = a.order_item_id AND oi.order_id = a.order_id
       LEFT JOIN users ru ON ru.id = a.requested_by AND ru.business_id = a.business_id
       LEFT JOIN users du ON du.id = a.decided_by AND du.business_id = a.business_id
      WHERE a.business_id = $1 AND a.location_id = $2
        AND ($3::text IS NULL OR a.status = $3)
        AND ($4::uuid IS NULL OR a.order_id = $4)
      ORDER BY (a.status = 'pending') DESC, a.created_at DESC
      LIMIT $5`,
    [input.businessId, input.locationId, status, input.orderId ?? null, limit],
  );
  const isManager = isManagerRole(input.actor.role);
  return rows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    orderNumber: row.order_number,
    orderItemId: row.order_item_id,
    itemName: row.item_name,
    action: row.action,
    actionLabel: ORDER_CHANGE_APPROVAL_ACTION_LABELS[row.action],
    payload: row.payload ?? {},
    reason: row.reason,
    status: row.status,
    statusLabel: ORDER_CHANGE_APPROVAL_STATUS_LABELS[row.status],
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name,
    decidedBy: row.decided_by,
    decidedByName: row.decided_by_name,
    decidedAt: iso(row.decided_at),
    appliedAt: iso(row.applied_at),
    decisionNote: row.decision_note,
    createdAt: iso(row.created_at) ?? new Date().toISOString(),
    canDecide: row.status === "pending" && isManager && row.requested_by !== input.actor.userId,
    canCancel: row.status === "pending" && (isManager || row.requested_by === input.actor.userId),
  }));
}

function orderBaselineMatches(baseline: OrderApprovalBaseline, order: LockedOpenOrder): boolean {
  return (
    baseline.orderStatus === "open" &&
    String(baseline.orderSubtotal) === String(order.subtotal) &&
    (baseline.orderDiscountType ?? null) === (order.discount_type ?? null) &&
    (baseline.orderDiscountValue === null ? null : String(baseline.orderDiscountValue)) ===
      (order.discount_value === null ? null : String(order.discount_value)) &&
    String(baseline.orderTotal) === String(order.total)
  );
}

async function expireRequestInTransaction(
  client: PoolClient,
  input: {
    request: OrderChangeApprovalRow;
    actor: ApprovalDecisionActor;
    locationId: string;
    because: string;
    note?: string | null;
  },
): Promise<OrderChangeApprovalRow | null> {
  const { rows } = await client.query<OrderChangeApprovalRow>(
    `UPDATE order_change_approvals
        SET status = 'expired', decided_by = $2, decided_at = now(),
            decision_note = $3, updated_at = now()
      WHERE id = $1 AND status = 'pending'
      RETURNING *`,
    [input.request.id, input.actor.userId, (input.note ?? input.because).slice(0, 500)],
  );
  if (!rows[0]) return null;
  await recordOrderAudit(client, {
    actor: input.actor,
    locationId: input.locationId,
    action: "order.change_expired",
    entityType: "order",
    entityId: input.request.order_id,
    reason: input.because,
    metadata: {
      approvalRequestId: input.request.id,
      approvalAction: input.request.action,
      controlAction: input.request.action,
      requestedBy: input.request.requested_by,
      orderItemId: input.request.order_item_id,
      expiredBecause: input.because,
    },
  });
  return rows[0];
}

export type ApprovalDecisionResult =
  | {
      ok: true;
      decision: ApprovalDecision;
      request: OrderChangeApprovalRow;
      notice: string;
      releasedSessionId?: string | null;
      applied?: { totals?: unknown; voided?: boolean; replacementItemId?: string | null };
    }
  | { ok: false; error: string; status: number; request?: OrderChangeApprovalRow | null };

export async function decideOrderChangeApproval(input: {
  businessId: string;
  locationId: string;
  requestId: string;
  actor: ApprovalDecisionActor;
  decision: ApprovalDecision;
  note?: string | null;
}): Promise<ApprovalDecisionResult> {
  if (input.decision !== "approve" && input.decision !== "reject" && input.decision !== "cancel") {
    return { ok: false, error: "invalid_approval_decision", status: 400 };
  }
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) || null : null;
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const { rows: initialRows } = await client.query<OrderChangeApprovalRow>(
      `SELECT * FROM order_change_approvals
        WHERE id = $1 AND business_id = $2 AND location_id = $3`,
      [input.requestId, input.businessId, input.locationId],
    );
    const initial = initialRows[0];
    if (!initial) {
      await client.query("ROLLBACK");
      return { ok: false, error: "approval_request_not_found", status: 404 };
    }
    if (initial.status !== "pending") {
      await client.query("ROLLBACK");
      return { ok: false, error: "approval_not_pending", status: 409, request: initial };
    }

    if (input.decision === "cancel") {
      const requester = initial.requested_by === input.actor.userId;
      if (!requester && !isManagerRole(input.actor.role)) {
        await client.query("ROLLBACK");
        return { ok: false, error: "approval_cancel_forbidden", status: 403 };
      }
      const { rows } = await client.query<OrderChangeApprovalRow>(
        `UPDATE order_change_approvals
            SET status = 'cancelled', decided_by = $2, decided_at = now(),
                decision_note = $3, updated_at = now()
          WHERE id = $1 AND business_id = $4 AND location_id = $5 AND status = 'pending'
          RETURNING *`,
        [input.requestId, input.actor.userId, note, input.businessId, input.locationId],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return { ok: false, error: "approval_not_pending", status: 409 };
      }
      await recordOrderAudit(client, {
        actor: input.actor,
        locationId: input.locationId,
        action: "order.change_cancelled",
        entityType: "order",
        entityId: rows[0].order_id,
        reason: note,
        metadata: {
          approvalRequestId: rows[0].id,
          approvalAction: rows[0].action,
          controlAction: rows[0].action,
          requestedBy: rows[0].requested_by,
          orderItemId: rows[0].order_item_id,
          cancelledBy: input.actor.userId,
        },
      });
      await client.query("COMMIT");
      return {
        ok: true,
        decision: "cancel",
        request: rows[0],
        notice: ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE,
      };
    }

    // Approve and reject are manager decisions, never the requester's own.
    if (!isManagerRole(input.actor.role)) {
      await client.query("ROLLBACK");
      return { ok: false, error: "approval_manager_role_required", status: 403 };
    }
    if (initial.requested_by && initial.requested_by === input.actor.userId) {
      await client.query("ROLLBACK");
      return { ok: false, error: "self_approval_forbidden", status: 403 };
    }

    if (input.decision === "reject") {
      const { rows } = await client.query<OrderChangeApprovalRow>(
        `UPDATE order_change_approvals
            SET status = 'rejected', decided_by = $2, decided_at = now(),
                decision_note = $3, updated_at = now()
          WHERE id = $1 AND business_id = $4 AND location_id = $5 AND status = 'pending'
          RETURNING *`,
        [input.requestId, input.actor.userId, note, input.businessId, input.locationId],
      );
      if (!rows[0]) {
        await client.query("ROLLBACK");
        return { ok: false, error: "approval_not_pending", status: 409 };
      }
      await recordOrderAudit(client, {
        actor: input.actor,
        locationId: input.locationId,
        action: "order.change_rejected",
        entityType: "order",
        entityId: rows[0].order_id,
        reason: note,
        metadata: {
          approvalRequestId: rows[0].id,
          approvalAction: rows[0].action,
          controlAction: rows[0].action,
          requestedBy: rows[0].requested_by,
          orderItemId: rows[0].order_item_id,
          rejectedBy: input.actor.userId,
        },
      });
      await client.query("COMMIT");
      return {
        ok: true,
        decision: "reject",
        request: rows[0],
        notice: ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE,
      };
    }

    // ---- approve: lock order first (same order as every mutation), then the
    // request row, revalidate live state, apply, stamp approved + applied. ----
    const locked = await lockOpenOrder(client, input.locationId, initial.order_id);
    if (!locked.ok) {
      if (locked.error === "order_not_open") {
        await client.query("ROLLBACK");
        // Mark it expired in its own short transaction so the queue no longer
        // offers an approval that can never apply.
        const expireClient = await getPool().connect();
        try {
          await expireClient.query("BEGIN");
          const { rows: current } = await expireClient.query<OrderChangeApprovalRow>(
            `SELECT * FROM order_change_approvals WHERE id = $1 AND business_id = $2 AND location_id = $3 FOR UPDATE`,
            [input.requestId, input.businessId, input.locationId],
          );
          if (current[0] && current[0].status === "pending") {
            const expired = await expireRequestInTransaction(expireClient, {
              request: current[0],
              actor: input.actor,
              locationId: input.locationId,
              because: "order_not_open",
            });
            await expireClient.query("COMMIT");
            return { ok: false, error: "order_not_open", status: 409, request: expired };
          }
          await expireClient.query("ROLLBACK");
        } finally {
          expireClient.release();
        }
        return { ok: false, error: "approval_not_pending", status: 409 };
      }
      await client.query("ROLLBACK");
      return { ok: false, error: locked.error, status: locked.status };
    }

    const { rows: lockedRequestRows } = await client.query<OrderChangeApprovalRow>(
      `SELECT * FROM order_change_approvals
        WHERE id = $1 AND business_id = $2 AND location_id = $3 FOR UPDATE`,
      [input.requestId, input.businessId, input.locationId],
    );
    const request = lockedRequestRows[0];
    if (!request || request.status !== "pending") {
      await client.query("ROLLBACK");
      return { ok: false, error: "approval_not_pending", status: 409, request: request ?? initial };
    }
    if (request.requested_by && request.requested_by === input.actor.userId) {
      await client.query("ROLLBACK");
      return { ok: false, error: "self_approval_forbidden", status: 403 };
    }

    const expire = async (because: string, noteText?: string | null): Promise<ApprovalDecisionResult> => {
      const expired = await expireRequestInTransaction(client, {
        request,
        actor: input.actor,
        locationId: input.locationId,
        because,
        note: noteText ?? because,
      });
      await client.query("COMMIT");
      return { ok: false, error: because, status: 409, request: expired };
    };

    const baseline = request.baseline ?? {};
    // Re-read the live policy at approval time (branch override wins, then
    // business fallback) and record it on the decision. A branch that turned
    // the switch off no longer blocks ordinary edits; an already-queued change
    // still needs this manager's decision and is applied under the current
    // policy, never under a client-supplied copy.
    const { rows: policyRows } = await client.query<{ value: unknown }>(
      `SELECT value FROM settings
        WHERE business_id = $1 AND key = 'orders.controls'
          AND (location_id = $2 OR location_id IS NULL)
        ORDER BY (location_id = $2) DESC
        LIMIT 1`,
      [input.businessId, input.locationId],
    );
    const policyAtApproval: OrderControlPolicy = parseOrderControlPolicy(policyRows[0]?.value);

    let applied: { totals?: unknown; voided?: boolean; replacementItemId?: string | null } = {};
    let releasedSessionId: string | null = null;
    let effectAction = "";

    if (isPostKitchenItemAction(request.action)) {
      const itemId = request.order_item_id;
      if (!itemId) return expire("approval_stale");
      const { rows: itemRows } = await client.query<{
        id: string;
        status: string;
        quantity: number;
        note: string | null;
      }>(
        `SELECT id, status, quantity, note
           FROM order_items
          WHERE id = $1 AND order_id = $2 AND location_id = $3 FOR UPDATE`,
        [itemId, request.order_id, input.locationId],
      );
      const item = itemRows[0];
      if (!item) return expire("approval_stale", "قلم سفارش دیگر وجود ندارد.");
      if (item.status === "voided") return expire("item_already_voided");
      if (
        baseline.itemStatus !== item.status ||
        Number(baseline.itemQuantity) !== Number(item.quantity) ||
        (baseline.itemNote ?? null) !== (item.note ?? null)
      ) {
        return expire("approval_stale", "قلم سفارش از زمان ثبت درخواست تغییر کرده است.");
      }
      if (!orderBaselineMatches(baseline, locked.order)) {
        return expire("approval_stale", "سفارش از زمان ثبت درخواست تغییر کرده است.");
      }
      const payload = request.payload ?? {};
      const result = await applyOrderItemChangeInTransaction(client, {
        locationId: input.locationId,
        orderId: request.order_id,
        orderItemId: itemId,
        quantity: payload.quantity,
        note: payload.note,
        modifiers: payload.modifiers,
        modifierIds: payload.modifierIds,
        void: payload.void,
        actor: { ...input.actor, businessId: input.businessId },
        auditMetadata: {
          approvalRequestId: request.id,
          approvalAction: request.action,
          requestedBy: request.requested_by,
        },
      });
      if (!result.ok) {
        return expire(result.error, result.error);
      }
      applied = result.data;
      effectAction =
        request.action === "item_void"
          ? "order.item_voided"
          : payload.modifiers !== undefined || payload.modifierIds !== undefined
            ? "order.item_modifiers_changed"
            : request.action === "item_quantity"
              ? "order.item_quantity_changed"
              : "order.item_changed";
    } else if (request.action === "order_void") {
      if (!orderBaselineMatches(baseline, locked.order)) {
        return expire("approval_stale", "سفارش از زمان ثبت درخواست تغییر کرده است.");
      }
      let reason: string;
      try {
        reason = normalizeVoidReason(request.payload?.void?.reason ?? request.reason);
      } catch {
        return expire("void_reason_required");
      }
      const { rows: voidedRows, rowCount } = await client.query<{
        order_number: string;
        total: string;
      }>(
        `UPDATE orders SET status = 'voided', voided_reason = $2, closed_by = $3, closed_at = now()
          WHERE id = $1 AND status = 'open'
          RETURNING order_number::text AS order_number, total::text AS total`,
        [request.order_id, reason, input.actor.userId],
      );
      if (rowCount !== 1) return expire("order_not_open");
      effectAction = "order.voided";
      await recordOrderAudit(client, {
        actor: input.actor,
        locationId: input.locationId,
        action: "order.voided",
        entityType: "order",
        entityId: request.order_id,
        reason,
        metadata: {
          orderNumber: voidedRows[0].order_number,
          totalRial: voidedRows[0].total,
          approvalRequestId: request.id,
          approvalAction: request.action,
          requestedBy: request.requested_by,
        },
      });
      if (locked.order.table_session_id) {
        const released = await releaseSessionIfIdle(
          client,
          input.locationId,
          locked.order.table_session_id,
          input.actor.userId,
        );
        if (released) releasedSessionId = released.sessionId;
      }
    } else if (request.action === "discount") {
      if (!orderBaselineMatches(baseline, locked.order)) {
        return expire("approval_stale", "سفارش از زمان ثبت درخواست تغییر کرده است.");
      }
      const discountInput = normalizeDiscountInput(request.payload?.discount ?? {});
      if (!discountInput) return expire("invalid_discount");
      const totals = await recomputeOrderTotals(client, request.order_id, discountInput);
      applied = { totals };
      effectAction = "order.discount_changed";
      await recordOrderAudit(client, {
        actor: input.actor,
        locationId: input.locationId,
        action: "order.discount_changed",
        entityType: "order",
        entityId: request.order_id,
        metadata: {
          previousDiscountType: locked.order.discount_type,
          previousDiscountValue: locked.order.discount_value,
          discountType: discountInput.type,
          discountValue: discountInput.type === null ? 0 : discountInput.value,
          discountAmountRial: totals.discount,
          subtotalRial: totals.subtotal,
          approvalRequestId: request.id,
          approvalAction: request.action,
          requestedBy: request.requested_by,
        },
      });
      await recordOrderState(client, {
        locationId: input.locationId,
        orderId: request.order_id,
        actor: { userId: input.actor.userId, role: input.actor.role },
      });
    } else {
      return expire("approval_stale");
    }

    const { rows: approvedRows, rowCount: approvedCount } = await client.query<OrderChangeApprovalRow>(
      `UPDATE order_change_approvals
          SET status = 'approved', decided_by = $2, decided_at = now(),
              applied_at = now(), decision_note = $3, updated_at = now()
        WHERE id = $1 AND status = 'pending'
        RETURNING *`,
      [request.id, input.actor.userId, note],
    );
    if (approvedCount !== 1) {
      await client.query("ROLLBACK");
      return { ok: false, error: "approval_not_pending", status: 409 };
    }
    await recordOrderAudit(client, {
      actor: input.actor,
      locationId: input.locationId,
      action: "order.change_approved",
      entityType: "order",
      entityId: request.order_id,
      reason: note,
      metadata: {
        approvalRequestId: request.id,
        approvalAction: request.action,
        controlAction: request.action,
        requestedBy: request.requested_by,
        orderItemId: request.order_item_id,
        decidedBy: input.actor.userId,
        policyAtApproval,
      },
    });
    await recordOrderAudit(client, {
      actor: input.actor,
      locationId: input.locationId,
      action: "order.change_applied",
      entityType: "order",
      entityId: request.order_id,
      metadata: {
        approvalRequestId: request.id,
        approvalAction: request.action,
        controlAction: request.action,
        requestedBy: request.requested_by,
        orderItemId: request.order_item_id,
        effectAction,
        payload: request.payload,
        appliedResult: applied,
        policyAtApproval,
      },
    });
    if (request.action === "order_void") {
      await recordOrderState(client, {
        locationId: input.locationId,
        orderId: request.order_id,
        actor: { userId: input.actor.userId, role: input.actor.role },
      });
    }
    await client.query("COMMIT");

    if (request.action === "item_void" && request.order_item_id) {
      broadcast(input.locationId, {
        type: "order.item_status",
        orderId: request.order_id,
        itemId: request.order_item_id,
        status: "voided",
      });
    } else {
      broadcast(input.locationId, { type: "order.updated", orderId: request.order_id });
    }
    if (releasedSessionId) {
      broadcast(input.locationId, { type: "table_session.updated", sessionId: releasedSessionId });
    }
    return {
      ok: true,
      decision: "approve",
      request: approvedRows[0],
      notice: ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE,
      releasedSessionId,
      applied,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    if (err instanceof OrderChangeApprovalError) {
      return { ok: false, error: err.code, status: err.status };
    }
    throw err;
  } finally {
    client.release();
  }
}
