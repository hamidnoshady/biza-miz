import { describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { enforceOrderControl, loadActorEffectivePermissions, recordOrderAudit } from "./order-control-service";
import { PERMISSIONS } from "./permissions";

interface Call {
  sql: string;
  params: unknown[];
}

function scriptedClient(respond: (sql: string, params: unknown[]) => Record<string, unknown>[]) {
  const calls: Call[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      return { rows: respond(sql, params), rowCount: 1 };
    },
  } as unknown as PoolClient;
  return { client, calls };
}

const actor = {
  userId: "33333333-3333-4333-8333-333333333333",
  role: "cashier" as const,
  businessId: "11111111-1111-4111-8111-111111111111",
};
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";
const ORDER_ID = "44444444-4444-4444-8444-444444444444";

describe("order-control service", () => {
  it("reads the branch override before the business fallback and enforces it in the same client", async () => {
    const { client, calls } = scriptedClient((sql) => {
      if (sql.includes("FROM settings")) {
        return [{ value: {
          cashierDiscountLimitPercent: 5,
          wholeOrderVoidRequiresManager: true,
          postKitchenChangeRequiresManager: true,
        } }];
      }
      return [{ kitchen_started: false }];
    });

    await expect(enforceOrderControl(client, {
      actor,
      locationId: LOCATION_ID,
      orderId: ORDER_ID,
      action: "discount",
      discountPercent: 6,
    })).rejects.toThrow("manager_approval_required");

    expect(calls).toHaveLength(2);
    expect(calls[0]?.sql).toContain("location_id = $2 OR location_id IS NULL");
    expect(calls[0]?.sql).toContain("ORDER BY (location_id = $2) DESC");
    expect(calls[0]?.params).toEqual([actor.businessId, LOCATION_ID]);
    expect(calls[1]?.params).toEqual([ORDER_ID]);
  });

  it("writes the audited actor, reason, and metadata to the tenant audit_log schema", async () => {
    const { client, calls } = scriptedClient(() => []);
    await recordOrderAudit(client, {
      actor: { ...actor, role: "manager" },
      locationId: LOCATION_ID,
      action: "order.voided",
      entityType: "order",
      entityId: ORDER_ID,
      reason: "ثبت اشتباه",
      metadata: { orderNumber: "42" },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.sql).toContain("INSERT INTO audit_log");
    expect(calls[0]?.sql).toContain("user_id");
    const payload = JSON.parse(String(calls[0]?.params[6]));
    expect(payload).toMatchObject({
      orderNumber: "42",
      reason: "ثبت اشتباه",
      actorRole: "manager",
      managerAuthorizedBy: actor.userId,
    });
  });
});

describe("order-control service — server-loaded post-kitchen permission (POS #1461)", () => {
  const policyOn = {
    cashierDiscountLimitPercent: 10,
    wholeOrderVoidRequiresManager: true,
    postKitchenChangeRequiresManager: true,
  };

  function kitchenClient(userRow: Record<string, unknown> | null) {
    return scriptedClient((sql) => {
      if (sql.includes("FROM settings")) return [{ value: policyOn }];
      if (sql.includes("FROM order_items")) return [{ kitchen_started: true }];
      if (sql.includes("FROM users u")) {
        expect(sql).toContain("LEFT JOIN tenant_roles");
        expect(sql).toContain("custom_role_permissions");
        expect(sql).toContain("WHERE u.id = $1 AND u.business_id = $2");
        return userRow ? [userRow] : [];
      }
      return [];
    });
  }

  it("allows a non-manager with the granted effective permission and reports the permission basis", async () => {
    const { client, calls } = kitchenClient({
      role: "cashier",
      permissions: { granted: [PERMISSIONS.ordersEditAfterKitchen] },
      custom_role_permissions: null,
    });

    const result = await enforceOrderControl(client, {
      actor,
      locationId: LOCATION_ID,
      orderId: ORDER_ID,
      action: "item_quantity",
    });
    expect(result.outcome).toEqual({ blocked: false, reason: null, basis: "post_kitchen_permission" });
    expect(result.kitchenStarted).toBe(true);
    expect(calls.some((call) => call.sql.includes("FROM users u"))).toBe(true);
    const userCall = calls.find((call) => call.sql.includes("FROM users u"));
    expect(userCall?.params).toEqual([actor.userId, actor.businessId]);
  });

  it("refuses a non-manager without the permission and refuses a revoked grant", async () => {
    for (const userRow of [
      { role: "cashier", permissions: {}, custom_role_permissions: null },
      {
        role: "cashier",
        permissions: {
          granted: [PERMISSIONS.ordersEditAfterKitchen],
          revoked: [PERMISSIONS.ordersEditAfterKitchen],
        },
        custom_role_permissions: null,
      },
      { role: "kitchen", permissions: {}, custom_role_permissions: null },
    ]) {
      const { client } = kitchenClient(userRow);
      await expect(
        enforceOrderControl(client, {
          actor,
          locationId: LOCATION_ID,
          orderId: ORDER_ID,
          action: "item_void",
        }),
      ).rejects.toMatchObject({
        message: "manager_approval_required",
        code: "manager_approval_required",
        status: 403,
        controlReason: "post_kitchen_change",
      });
    }
  });

  it("honours a custom role's base permission set and ignores client-forged fields", async () => {
    const { client } = kitchenClient({
      role: "waiter",
      permissions: {},
      custom_role_permissions: [PERMISSIONS.ordersView, PERMISSIONS.ordersCreate, PERMISSIONS.ordersEditAfterKitchen],
    });
    const forged = {
      ...actor,
      role: "waiter" as const,
      permissions: new Set([PERMISSIONS.ordersEditAfterKitchen]),
      hasPostKitchenEditPermission: true,
    };
    const result = await enforceOrderControl(client, {
      actor: forged,
      locationId: LOCATION_ID,
      orderId: ORDER_ID,
      action: "item_change",
    });
    expect(result.outcome.basis).toBe("post_kitchen_permission");

    const noCustom = kitchenClient({ role: "waiter", permissions: {}, custom_role_permissions: null });
    await expect(
      enforceOrderControl(noCustom.client, {
        actor: forged,
        locationId: LOCATION_ID,
        orderId: ORDER_ID,
        action: "item_change",
      }),
    ).rejects.toThrow("manager_approval_required");
  });

  it("does not load permissions for a manager bypass or when the setting is off", async () => {
    const { client, calls } = kitchenClient({ role: "cashier", permissions: {}, custom_role_permissions: null });
    const manager = await enforceOrderControl(client, {
      actor: { ...actor, role: "admin" },
      locationId: LOCATION_ID,
      orderId: ORDER_ID,
      action: "item_change",
    });
    expect(manager.outcome.basis).toBe("manager");
    expect(calls.filter((call) => call.sql.includes("FROM users u"))).toHaveLength(0);

    const off = scriptedClient((sql) => {
      if (sql.includes("FROM settings")) return [{ value: { ...policyOn, postKitchenChangeRequiresManager: false } }];
      if (sql.includes("FROM order_items")) return [{ kitchen_started: true }];
      return [];
    });
    const allowed = await enforceOrderControl(off.client, {
      actor,
      locationId: LOCATION_ID,
      orderId: ORDER_ID,
      action: "item_quantity",
    });
    expect(allowed.outcome.blocked).toBe(false);
    expect(off.calls.filter((call) => call.sql.includes("FROM users u"))).toHaveLength(0);
  });

  it("loads effective permissions from the membership row, custom role and overrides", async () => {
    const { client } = kitchenClient({
      role: "cashier",
      permissions: { granted: [PERMISSIONS.ordersEditAfterKitchen] },
      custom_role_permissions: [PERMISSIONS.ordersView],
    });
    const permissions = await loadActorEffectivePermissions(client, actor);
    expect(permissions.has(PERMISSIONS.ordersEditAfterKitchen)).toBe(true);

    const customOnly = kitchenClient({
      role: "cashier",
      permissions: {},
      custom_role_permissions: [PERMISSIONS.ordersView, PERMISSIONS.ordersEditAfterKitchen],
    });
    const customPermissions = await loadActorEffectivePermissions(customOnly.client, actor);
    expect(customPermissions.has(PERMISSIONS.ordersEditAfterKitchen)).toBe(true);
    expect(customPermissions.has(PERMISSIONS.ordersView)).toBe(true);

    const fallback = kitchenClient(null);
    const fallbackPermissions = await loadActorEffectivePermissions(fallback.client, actor);
    expect(fallbackPermissions.has(PERMISSIONS.ordersEditAfterKitchen)).toBe(false);
  });
});
