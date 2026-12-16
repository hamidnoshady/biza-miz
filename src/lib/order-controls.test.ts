import { describe, expect, it } from "vitest";
import type { Role } from "./auth";
import {
  assertOrderControl,
  discountPercentForControl,
  evaluateOrderControl,
  normalizeOrderControlPolicy,
  normalizeVoidReason,
  type ControlledOrderAction,
  type OrderControlPolicy,
} from "./order-controls";

const policy: OrderControlPolicy = {
  cashierDiscountLimitPercent: 10,
  wholeOrderVoidRequiresManager: true,
  postKitchenChangeRequiresManager: true,
};

describe("order controls", () => {
  it("requires a meaningful reason for order and item voids", () => {
    expect(() => normalizeVoidReason(" \t ")).toThrowError("void_reason_required");
    expect(normalizeVoidReason("  اشتباه ثبت شد  ")).toBe("اشتباه ثبت شد");
    expect(() => normalizeVoidReason("x".repeat(501))).toThrowError("void_reason_too_long");
  });

  it("enforces cashier discount thresholds", () => {
    expect(() =>
      assertOrderControl({
        policy,
        actorRole: "cashier",
        action: "discount",
        discountPercent: 11,
        kitchenStarted: false,
      }),
    ).toThrowError("manager_approval_required");

    expect(() =>
      assertOrderControl({
        policy,
        actorRole: "cashier",
        action: "discount",
        discountPercent: 10,
        kitchenStarted: false,
      }),
    ).not.toThrow();
  });

  it("counts sent-to-kitchen item changes and recognizes an administrator as managerial", () => {
    for (const action of ["item_quantity", "item_change", "item_void"] as const) {
      expect(() => assertOrderControl({
        policy,
        actorRole: "cashier",
        action,
        kitchenStarted: true,
      })).toThrowError("manager_approval_required");
    }
    expect(() => assertOrderControl({
      policy,
      actorRole: "admin",
      action: "order_void",
      kitchenStarted: true,
    })).not.toThrow();
  });

  it("converts percent and amount discounts to the configured threshold", () => {
    expect(discountPercentForControl({ type: "percent", value: 10, subtotal: "1000" })).toBe(10);
    expect(discountPercentForControl({ type: "amount", value: 100, subtotal: "1000" })).toBe(10);
    expect(discountPercentForControl({ type: "amount", value: 200, subtotal: "1000" })).toBe(20);
    expect(discountPercentForControl({ type: "amount", value: 100, subtotal: "0" })).toBe(0);
  });

  it("validates configurable policy values instead of silently coercing malformed settings", () => {
    expect(normalizeOrderControlPolicy(policy)).toEqual(policy);
    expect(normalizeOrderControlPolicy({ ...policy, cashierDiscountLimitPercent: 101 })).toBeNull();
    expect(normalizeOrderControlPolicy({ ...policy, wholeOrderVoidRequiresManager: "yes" })).toBeNull();
    expect(normalizeOrderControlPolicy(null)).toBeNull();
  });

  it("requires manager authority for whole-order void and post-kitchen changes", () => {
    for (const action of ["order_void", "item_quantity", "item_void"] as const) {
      expect(() =>
        assertOrderControl({
          policy,
          actorRole: "cashier",
          action,
          kitchenStarted: action !== "order_void",
        }),
      ).toThrowError("manager_approval_required");
      expect(() =>
        assertOrderControl({
          policy,
          actorRole: "manager",
          action,
          kitchenStarted: true,
        }),
      ).not.toThrow();
    }
  });
});

/**
 * POS #1461 / ESH-250 — Hamid's 16 Dec decision (option C, both, with
 * postKitchenChangeRequiresManager as the master switch). Exhaustive over the
 * roles a membership can hold and the three post-kitchen line actions.
 */
describe("post-kitchen change permission and master switch (POS #1461)", () => {
  const ALL_ROLES: Role[] = ["owner", "admin", "manager", "accountant", "cashier", "waiter", "kitchen"];
  const MANAGER_ROLES: Role[] = ["owner", "admin", "manager"];
  const NON_MANAGER_ROLES: Role[] = ["accountant", "cashier", "waiter", "kitchen"];
  const ITEM_ACTIONS: ControlledOrderAction[] = ["item_quantity", "item_change", "item_void"];
  const policyOn: OrderControlPolicy = { ...policy, postKitchenChangeRequiresManager: true };
  const policyOff: OrderControlPolicy = { ...policy, postKitchenChangeRequiresManager: false };

  it("setting off lets every staff role edit a sent line directly, with or without the permission", () => {
    for (const role of ALL_ROLES) {
      for (const action of ITEM_ACTIONS) {
        for (const hasPostKitchenEditPermission of [false, true]) {
          const outcome = evaluateOrderControl({
            policy: policyOff,
            actorRole: role,
            action,
            kitchenStarted: true,
            hasPostKitchenEditPermission,
          });
          expect(outcome.blocked, `${role} ${action}`).toBe(false);
          expect(() =>
            assertOrderControl({
              policy: policyOff,
              actorRole: role,
              action,
              kitchenStarted: true,
              hasPostKitchenEditPermission,
            }),
          ).not.toThrow();
        }
      }
    }
  });

  it("setting on + orders.edit_after_kitchen lets every non-manager role edit directly, audited as permission basis", () => {
    for (const role of NON_MANAGER_ROLES) {
      for (const action of ITEM_ACTIONS) {
        const outcome = assertOrderControl({
          policy: policyOn,
          actorRole: role,
          action,
          kitchenStarted: true,
          hasPostKitchenEditPermission: true,
        });
        expect(outcome, `${role} ${action}`).toEqual({
          blocked: false,
          reason: null,
          basis: "post_kitchen_permission",
        });
      }
    }
  });

  it("setting on without the permission requires an approval request for every non-manager role", () => {
    for (const role of NON_MANAGER_ROLES) {
      for (const action of ITEM_ACTIONS) {
        for (const hasPostKitchenEditPermission of [undefined, false]) {
          let thrown: unknown;
          try {
            assertOrderControl({
              policy: policyOn,
              actorRole: role,
              action,
              kitchenStarted: true,
              hasPostKitchenEditPermission,
            });
          } catch (error) {
            thrown = error;
          }
          expect(thrown, `${role} ${action}`).toBeInstanceOf(Error);
          expect((thrown as Error).message).toBe("manager_approval_required");
          expect(thrown).toMatchObject({
            code: "manager_approval_required",
            status: 403,
            controlReason: "post_kitchen_change",
          });
        }
      }
    }
  });

  it("owner, admin and manager bypass every control with or without the permission", () => {
    for (const role of MANAGER_ROLES) {
      for (const action of ["discount", "order_void", ...ITEM_ACTIONS] as ControlledOrderAction[]) {
        for (const hasPostKitchenEditPermission of [undefined, false, true]) {
          const outcome = evaluateOrderControl({
            policy: policyOn,
            actorRole: role,
            action,
            discountPercent: action === "discount" ? 100 : undefined,
            kitchenStarted: true,
            hasPostKitchenEditPermission,
          });
          expect(outcome, `${role} ${action}`).toEqual({ blocked: false, reason: null, basis: "manager" });
        }
      }
    }
  });

  it("never lets the post-kitchen permission bypass the discount or whole-order-void rules", () => {
    for (const role of NON_MANAGER_ROLES) {
      for (const hasPostKitchenEditPermission of [false, true]) {
        const discount = evaluateOrderControl({
          policy: policyOn,
          actorRole: role,
          action: "discount",
          discountPercent: 11,
          kitchenStarted: true,
          hasPostKitchenEditPermission,
        });
        expect(discount).toEqual({ blocked: true, reason: "discount_over_limit", basis: "uncontrolled" });

        const withinLimit = evaluateOrderControl({
          policy: policyOn,
          actorRole: role,
          action: "discount",
          discountPercent: 10,
          kitchenStarted: true,
          hasPostKitchenEditPermission,
        });
        expect(withinLimit.blocked).toBe(false);

        const wholeVoid = evaluateOrderControl({
          policy: policyOn,
          actorRole: role,
          action: "order_void",
          kitchenStarted: true,
          hasPostKitchenEditPermission,
        });
        expect(wholeVoid).toEqual({ blocked: true, reason: "whole_order_void", basis: "uncontrolled" });
      }
    }

    // The switch is the master switch for post-kitchen line edits only: the
    // discount and whole-order-void controls keep their own flags.
    expect(
      evaluateOrderControl({
        policy: policyOff,
        actorRole: "cashier",
        action: "discount",
        discountPercent: 50,
        kitchenStarted: true,
        hasPostKitchenEditPermission: true,
      }).blocked,
    ).toBe(true);
    expect(
      evaluateOrderControl({
        policy: policyOff,
        actorRole: "cashier",
        action: "order_void",
        kitchenStarted: true,
        hasPostKitchenEditPermission: true,
      }).blocked,
    ).toBe(true);

    const voidNotControlled = evaluateOrderControl({
      policy: { ...policyOn, wholeOrderVoidRequiresManager: false },
      actorRole: "waiter",
      action: "order_void",
      kitchenStarted: true,
    });
    expect(voidNotControlled.blocked).toBe(false);
  });

  it("still allows an unsent line (kitchen not started) without the permission", () => {
    for (const role of NON_MANAGER_ROLES) {
      for (const action of ITEM_ACTIONS) {
        expect(
          evaluateOrderControl({
            policy: policyOn,
            actorRole: role,
            action,
            kitchenStarted: false,
            hasPostKitchenEditPermission: false,
          }).blocked,
        ).toBe(false);
      }
    }
  });
});