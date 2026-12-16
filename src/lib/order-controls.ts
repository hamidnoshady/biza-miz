import type { Role } from "./auth";

export interface OrderControlPolicy {
  cashierDiscountLimitPercent: number;
  wholeOrderVoidRequiresManager: boolean;
  postKitchenChangeRequiresManager: boolean;
}

export const DEFAULT_ORDER_CONTROL_POLICY: OrderControlPolicy = {
  cashierDiscountLimitPercent: 10,
  wholeOrderVoidRequiresManager: true,
  postKitchenChangeRequiresManager: true,
};

export type ControlledOrderAction = "discount" | "order_void" | "item_quantity" | "item_change" | "item_void";

export const CONTROLLED_ORDER_ACTIONS: readonly ControlledOrderAction[] = [
  "discount",
  "order_void",
  "item_quantity",
  "item_change",
  "item_void",
];

/** Actions whose control is the post-kitchen edit permission/approval flow. */
export function isPostKitchenItemAction(action: ControlledOrderAction): boolean {
  return action === "item_quantity" || action === "item_change" || action === "item_void";
}

/** Convert either a percent or a Rial amount discount to its effective rate. */
export function discountPercentForControl(input: {
  type: "percent" | "amount" | null | undefined;
  value?: number | null;
  subtotal: string | number;
}): number {
  const value = Number(input.value ?? 0);
  if (input.type !== "amount") return input.type === "percent" && Number.isFinite(value) ? value : 0;
  const subtotal = Number(input.subtotal);
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(subtotal) || subtotal <= 0) return 0;
  return (value / subtotal) * 100;
}

export interface OrderControlRequest {
  policy: OrderControlPolicy;
  actorRole: Role;
  action: ControlledOrderAction;
  discountPercent?: number;
  kitchenStarted: boolean;
  /**
   * Server-loaded effective permission `orders.edit_after_kitchen`. Never
   * read from a request body; `enforceOrderControl` resolves it from the
   * membership, overrides and custom role in the database.
   */
  hasPostKitchenEditPermission?: boolean;
}

export type OrderControlReason = "discount_over_limit" | "whole_order_void" | "post_kitchen_change";

export interface OrderControlOutcome {
  blocked: boolean;
  reason: OrderControlReason | null;
  /** Why the action is allowed when it is: manager bypass, the post-kitchen permission, or no rule triggered. */
  basis: "manager" | "post_kitchen_permission" | "uncontrolled";
}

export const MAX_ORDER_VOID_REASON_LENGTH = 500;

export function normalizeVoidReason(reason: unknown): string {
  const normalized = typeof reason === "string" ? reason.trim() : "";
  if (!normalized) throw Object.assign(new Error("void_reason_required"), { code: "void_reason_required", status: 400 });
  if (normalized.length > MAX_ORDER_VOID_REASON_LENGTH) {
    throw Object.assign(new Error("void_reason_too_long"), { code: "void_reason_too_long", status: 400 });
  }
  return normalized;
}

export function isManagerRole(role: Role): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

/**
 * The one decision for an order control. Pure and exhaustive so unit tests can
 * assert every role/permission/policy combination without a database.
 */
export function evaluateOrderControl(request: OrderControlRequest): OrderControlOutcome {
  if (isManagerRole(request.actorRole)) {
    return { blocked: false, reason: null, basis: "manager" };
  }
  const { policy, action } = request;
  // Appending a new line to an open order is deliberately not controlled
  // (issue #1123): it neither alters nor voids anything the kitchen already
  // holds, and only the new lines are dispatched. "Changed after the kitchen
  // started" means the lines that were sent, so a waiter adding a round to a
  // placed order is the ordinary flow, not an approval request.
  if (
    action === "discount" &&
    Number(request.discountPercent ?? 0) > policy.cashierDiscountLimitPercent
  ) {
    return { blocked: true, reason: "discount_over_limit", basis: "uncontrolled" };
  }
  if (action === "order_void" && policy.wholeOrderVoidRequiresManager) {
    return { blocked: true, reason: "whole_order_void", basis: "uncontrolled" };
  }
  if (
    request.kitchenStarted &&
    policy.postKitchenChangeRequiresManager &&
    isPostKitchenItemAction(action)
  ) {
    if (request.hasPostKitchenEditPermission === true) {
      return { blocked: false, reason: null, basis: "post_kitchen_permission" };
    }
    return { blocked: true, reason: "post_kitchen_change", basis: "uncontrolled" };
  }
  return { blocked: false, reason: null, basis: "uncontrolled" };
}

export function assertOrderControl(request: OrderControlRequest): OrderControlOutcome {
  const outcome = evaluateOrderControl(request);
  if (outcome.blocked) {
    throw Object.assign(new Error("manager_approval_required"), {
      code: "manager_approval_required",
      status: 403,
      controlReason: outcome.reason,
    });
  }
  return outcome;
}

export function normalizeOrderControlPolicy(value: unknown): OrderControlPolicy | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Partial<OrderControlPolicy>;
  const limit = input.cashierDiscountLimitPercent;
  if (
    typeof limit !== "number" || !Number.isFinite(limit) || limit < 0 || limit > 100 ||
    typeof input.wholeOrderVoidRequiresManager !== "boolean" ||
    typeof input.postKitchenChangeRequiresManager !== "boolean"
  ) return null;
  return {
    cashierDiscountLimitPercent: limit,
    wholeOrderVoidRequiresManager: input.wholeOrderVoidRequiresManager,
    postKitchenChangeRequiresManager: input.postKitchenChangeRequiresManager,
  };
}

export function parseOrderControlPolicy(value: unknown): OrderControlPolicy {
  if (!value || typeof value !== "object") return DEFAULT_ORDER_CONTROL_POLICY;
  const input = value as Partial<OrderControlPolicy>;
  const limit = Number(input.cashierDiscountLimitPercent);
  return {
    cashierDiscountLimitPercent:
      Number.isFinite(limit) && limit >= 0 && limit <= 100
        ? limit
        : DEFAULT_ORDER_CONTROL_POLICY.cashierDiscountLimitPercent,
    wholeOrderVoidRequiresManager:
      typeof input.wholeOrderVoidRequiresManager === "boolean"
        ? input.wholeOrderVoidRequiresManager
        : DEFAULT_ORDER_CONTROL_POLICY.wholeOrderVoidRequiresManager,
    postKitchenChangeRequiresManager:
      typeof input.postKitchenChangeRequiresManager === "boolean"
        ? input.postKitchenChangeRequiresManager
        : DEFAULT_ORDER_CONTROL_POLICY.postKitchenChangeRequiresManager,
  };
}
