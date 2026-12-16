/**
 * POS #1461 / ESH-250 — the real post-kitchen approval queue against a fresh
 * PostgreSQL database: two-role approval, apply-on-approval, audit trail,
 * tenant/branch isolation, RLS, single-use, duplicate, stale/closed/voided
 * revalidation and concurrency.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

const h = vi.hoisted(() => ({
  broadcasts: [] as Array<Record<string, unknown>>,
  active: {
    businessId: "",
    locationId: "",
    userId: "",
    role: "cashier" as "owner" | "admin" | "manager" | "accountant" | "cashier" | "waiter" | "kitchen",
    allowed: new Set<string>(),
  },
}));

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requirePermission: vi.fn(async (permission: string) => {
      if (h.active.allowed.has(permission)) {
        return {
          session: {
            businessId: h.active.businessId,
            sub: h.active.userId,
            role: h.active.role,
          },
          error: null,
        } as never;
      }
      const { NextResponse } = await import("next/server");
      return { session: null, error: NextResponse.json({ error: "forbidden" }, { status: 403 }) } as never;
    }),
    withTenantScope: (handler: (...args: never[]) => unknown) => handler,
  };
});

vi.mock("@/lib/setup-state", () => ({
  resolveActiveLocation: vi.fn(async () => ({ id: h.active.locationId, timezone: "Asia/Tehran", name: "Main" })),
}));

vi.mock("@/lib/realtime", () => ({
  broadcast: vi.fn((locationId: string, event: Record<string, unknown>) => {
    h.broadcasts.push({ locationId, ...event });
  }),
}));

vi.mock("@/lib/notification-events", () => ({ recordNotification: vi.fn() }));
vi.mock("@/lib/order-state-sync", () => ({ recordOrderState: vi.fn() }));

const POLICY_ON = {
  cashierDiscountLimitPercent: 10,
  wholeOrderVoidRequiresManager: true,
  postKitchenChangeRequiresManager: true,
};
const POLICY_OFF = {
  cashierDiscountLimitPercent: 10,
  wholeOrderVoidRequiresManager: true,
  postKitchenChangeRequiresManager: false,
};

const RLS_ROLE = "pos_order_approval_rls_role";
const RLS_PASSWORD = "rls-order-approval-password";

let databaseName: string;
let db: Client;
let appClient: Client;
let dbLib: typeof import("../src/lib/db");
let orderMutations: typeof import("../src/lib/order-mutations");
let orderDiscountService: typeof import("../src/lib/order-discount-service");
let itemRoute: typeof import("../src/app/api/orders/[id]/items/[itemId]/route");
let orderRoute: typeof import("../src/app/api/orders/[id]/route");
let approvalsRoute: typeof import("../src/app/api/orders/change-approvals/route");
let approvalIdRoute: typeof import("../src/app/api/orders/change-approvals/[id]/route");

interface Floor {
  businessId: string;
  locationId: string;
  menuItemId: string;
  cashierId: string;
  waiterId: string;
  managerId: string;
  adminId: string;
  ownerId: string;
}

function urlFor(database: string, user?: { name: string; password: string }): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  if (user) {
    url.username = user.name;
    url.password = user.password;
  }
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

async function createFloor(): Promise<Floor> {
  const biz = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id",
    [`Approval ${randomUUID().slice(0, 6)}`, `approval-${randomUUID().slice(0, 8)}`],
  );
  const businessId = biz.rows[0].id;
  const loc = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
    [businessId],
  );
  const locationId = loc.rows[0].id;
  const category = await db.query<{ id: string }>(
    "INSERT INTO menu_categories (location_id, name, tax_rate) VALUES ($1, 'نوشیدنی', 0) RETURNING id",
    [locationId],
  );
  const item = await db.query<{ id: string }>(
    "INSERT INTO menu_items (location_id, category_id, name, price) VALUES ($1, $2, 'لاته', 600000) RETURNING id",
    [locationId, category.rows[0].id],
  );
  const userIds: Record<string, string> = {};
  for (const role of ["cashier", "waiter", "manager", "admin", "owner"] as const) {
    const user = await db.query<{ id: string }>(
      `INSERT INTO users (business_id, role, full_name, pin_hash) VALUES ($1, $2, $3, 'x') RETURNING id`,
      [businessId, role, `${role}-${randomUUID().slice(0, 4)}`],
    );
    userIds[role] = user.rows[0].id;
  }
  return {
    businessId,
    locationId,
    menuItemId: item.rows[0].id,
    cashierId: userIds.cashier,
    waiterId: userIds.waiter,
    managerId: userIds.manager,
    adminId: userIds.admin,
    ownerId: userIds.owner,
  };
}

async function setPolicy(businessId: string, locationId: string | null, policy: typeof POLICY_ON | null) {
  await db.query(
    "DELETE FROM settings WHERE business_id = $1 AND location_id IS NOT DISTINCT FROM $2 AND key = 'orders.controls'",
    [businessId, locationId],
  );
  if (policy) {
    await db.query(
      "INSERT INTO settings (business_id, location_id, key, value) VALUES ($1, $2, 'orders.controls', $3::jsonb)",
      [businessId, locationId, JSON.stringify(policy)],
    );
  }
}

async function grantPermission(userId: string, permissions: string[]) {
  await db.query("UPDATE users SET permissions = $2::jsonb WHERE id = $1", [
    userId,
    JSON.stringify({ granted: permissions }),
  ]);
}

async function openOrder(floor: Floor, locationId = floor.locationId) {
  const result = await dbLib.withTenant(floor.businessId, () =>
    orderMutations.createOrder({
      locationId,
      type: "takeaway",
      discount: { type: null },
      items: [{ menuItemId: floor.menuItemId, quantity: 1 }],
      openedBy: floor.cashierId,
      clientRequestId: randomUUID(),
    }),
  );
  if (!result.ok) throw new Error(`createOrder failed: ${result.error}`);
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM order_items WHERE order_id = $1 ORDER BY created_at LIMIT 1",
    [result.data.id],
  );
  return { orderId: result.data.id, itemId: rows[0].id };
}

function actAs(
  floor: Floor,
  userId: string,
  role: FloorRole,
  allowed: string[] = [
    "orders.view",
    "orders.create",
    "orders.void",
    "orders.discount",
    "orders.void_item",
  ],
  locationId = floor.locationId,
) {
  h.active.businessId = floor.businessId;
  h.active.locationId = locationId;
  h.active.userId = userId;
  h.active.role = role;
  h.active.allowed = new Set(allowed);
}

type FloorRole = "owner" | "admin" | "manager" | "accountant" | "cashier" | "waiter" | "kitchen";

function jsonRequest(body: unknown, url = "http://localhost/api/orders") {
  return { json: async () => body, url } as never;
}

function paramsOf<T extends Record<string, string>>(params: T) {
  return { params: Promise.resolve(params) } as never;
}

async function patchItem(floor: Floor, orderId: string, itemId: string, body: unknown, userId?: string, role: FloorRole = "cashier") {
  actAs(floor, userId ?? floor.cashierId, role);
  const response = await itemRoute.PATCH(jsonRequest(body), paramsOf({ id: orderId, itemId }));
  return { status: response.status, body: await response.json() };
}

async function patchOrder(floor: Floor, orderId: string, body: unknown, userId?: string, role: FloorRole = "cashier") {
  actAs(floor, userId ?? floor.cashierId, role);
  const response = await orderRoute.PATCH(jsonRequest(body), paramsOf({ id: orderId }));
  return { status: response.status, body: await response.json() };
}

async function listApprovals(query = "", as?: { userId?: string; role?: FloorRole; locationId?: string }) {
  const floor = floorRef!;
  actAs(floor, as?.userId ?? floor.managerId, as?.role ?? "manager", undefined, as?.locationId);
  const response = await approvalsRoute.GET(
    { url: `http://localhost/api/orders/change-approvals${query ? `?${query}` : ""}` } as never,
  );
  return { status: response.status, body: await response.json() };
}

async function decideApproval(
  requestId: string,
  decision: "approve" | "reject" | "cancel",
  userId: string,
  role: FloorRole,
  note?: string,
  locationIdOverride?: string,
) {
  const floor = floorRef!;
  actAs(floor, userId, role, undefined, locationIdOverride ?? floor.locationId);
  const response = await approvalIdRoute.PATCH(
    jsonRequest({ decision, ...(note ? { note } : {}) }),
    paramsOf({ id: requestId }),
  );
  return { status: response.status, body: await response.json() };
}

let floorRef: Floor | null = null;

async function auditRows(businessId: string, action: string, entityId?: string) {
  const { rows } = await db.query<{ action: string; user_id: string | null; entity: string; entity_id: string; payload: Record<string, unknown> }>(
    `SELECT action, user_id, entity, entity_id, payload FROM audit_log
      WHERE business_id = $1 AND action = $2 ${entityId ? "AND entity_id = $3" : ""}
      ORDER BY created_at, id`,
    entityId ? [businessId, action, entityId] : [businessId, action],
  );
  return rows;
}

async function itemRow(itemId: string) {
  const { rows } = await db.query<{ status: string; quantity: number; void_reason: string | null }>(
    "SELECT status, quantity, void_reason FROM order_items WHERE id = $1",
    [itemId],
  );
  return rows[0];
}

async function approvalRow(id: string) {
  const { rows } = await db.query<{
    status: string;
    decided_by: string | null;
    decided_at: Date | null;
    applied_at: Date | null;
    decision_note: string | null;
    payload: Record<string, unknown>;
    requested_by: string;
  }>("SELECT * FROM order_change_approvals WHERE id = $1", [id]);
  return rows[0];
}

beforeAll(async () => {
  databaseName = `pos_orderapproval_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  const ownerUrl = urlFor(databaseName);
  await runMigrations({ databaseUrl: ownerUrl, quiet: true });
  await createAppRole({ databaseUrl: ownerUrl, roleName: RLS_ROLE, password: RLS_PASSWORD, quiet: true });
  process.env.DATABASE_URL = ownerUrl;
  dbLib = await import("../src/lib/db");
  orderMutations = await import("../src/lib/order-mutations");
  orderDiscountService = await import("../src/lib/order-discount-service");
  itemRoute = await import("../src/app/api/orders/[id]/items/[itemId]/route");
  orderRoute = await import("../src/app/api/orders/[id]/route");
  approvalsRoute = await import("../src/app/api/orders/change-approvals/route");
  approvalIdRoute = await import("../src/app/api/orders/change-approvals/[id]/route");
  db = new Client({ connectionString: ownerUrl });
  await db.connect();
  appClient = new Client({
    connectionString: urlFor(databaseName, { name: RLS_ROLE, password: RLS_PASSWORD }),
  });
  await appClient.connect();
}, 180_000);

afterAll(async () => {
  await appClient?.end().catch(() => undefined);
  await db?.end().catch(() => undefined);
  await dbLib?.getPool().end().catch(() => undefined);
  process.env.DATABASE_URL = rootDatabaseUrl;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await dropAppRole(maintenance, RLS_ROLE);
  } finally {
    await maintenance.end();
  }
});

beforeEach(() => {
  h.broadcasts.length = 0;
  floorRef = null;
});

async function floorWithPolicy(policy: typeof POLICY_ON | null = POLICY_ON) {
  const floor = await createFloor();
  floorRef = floor;
  await setPolicy(floor.businessId, null, policy);
  return floor;
}

describe("manager bypass, setting off, and the new direct permission", () => {
  it("lets owner, admin and manager edit a sent line directly and audits them", async () => {
    for (const [role, pick] of [
      ["owner", (f: Floor) => f.ownerId],
      ["admin", (f: Floor) => f.adminId],
      ["manager", (f: Floor) => f.managerId],
    ] as const) {
      const floor = await floorWithPolicy(POLICY_ON);
      const { orderId, itemId } = await openOrder(floor);
      const result = await patchItem(floor, orderId, itemId, { quantity: 2 }, pick(floor), role);
      expect(result.status, role).toBe(200);
      expect(result.body.ok).toBe(true);
      expect((await itemRow(itemId)).quantity).toBe(2);
      const approvals = await db.query("SELECT 1 FROM order_change_approvals WHERE order_id = $1", [orderId]);
      expect(approvals.rowCount).toBe(0);
      const audit = await auditRows(floor.businessId, "order.item_quantity_changed", itemId);
      expect(audit).toHaveLength(1);
      expect(audit[0].user_id).toBe(pick(floor));
      expect(audit[0].payload).toMatchObject({ actorRole: role, managerAuthorizedBy: pick(floor) });
    }
  });

  it("keeps behaviour unchanged when postKitchenChangeRequiresManager is off: staff edit directly without a request", async () => {
    const floor = await floorWithPolicy(POLICY_OFF);
    const { orderId, itemId } = await openOrder(floor);
    const result = await patchItem(floor, orderId, itemId, { quantity: 2 }, floor.waiterId, "waiter");
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect((await itemRow(itemId)).quantity).toBe(2);
    const approvals = await db.query("SELECT 1 FROM order_change_approvals WHERE order_id = $1", [orderId]);
    expect(approvals.rowCount).toBe(0);
    const audit = await auditRows(floor.businessId, "order.item_quantity_changed", itemId);
    expect(audit).toHaveLength(1);
  });

  it("lets a non-manager with the granted orders.edit_after_kitchen permission edit directly, audited", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    await grantPermission(floor.cashierId, ["orders.edit_after_kitchen"]);
    const { orderId, itemId } = await openOrder(floor);
    const result = await patchItem(floor, orderId, itemId, { quantity: 3 }, floor.cashierId, "cashier");
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect((await itemRow(itemId)).quantity).toBe(3);
    const approvals = await db.query("SELECT 1 FROM order_change_approvals WHERE order_id = $1", [orderId]);
    expect(approvals.rowCount).toBe(0);
    const audit = await auditRows(floor.businessId, "order.item_quantity_changed", itemId);
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toMatchObject({
      controlBasis: "orders.edit_after_kitchen",
      authorizedVia: "orders.edit_after_kitchen",
      actorRole: "cashier",
      managerAuthorizedBy: null,
    });
  });

  it("still refuses the permission a discount over the limit or a whole-order void", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    await grantPermission(floor.cashierId, ["orders.edit_after_kitchen"]);
    const { orderId } = await openOrder(floor);

    const discount = await patchOrder(floor, orderId, { discount: { type: "percent", value: 25 } });
    expect(discount.status).toBe(202);
    expect(discount.body.error).toBe("approval_requested");
    expect(discount.body.approvalRequest.action).toBe("discount");

    const voided = await patchOrder(floor, orderId, { void: { reason: "انصراف مشتری" } });
    expect(voided.status).toBe(202);
    expect(voided.body.error).toBe("approval_requested");
    expect(voided.body.approvalRequest.action).toBe("order_void");

    const { rows } = await db.query<{ status: string; discount_type: string | null }>(
      "SELECT status, discount_type FROM orders WHERE id = $1",
      [orderId],
    );
    expect(rows[0]).toEqual({ status: "open", discount_type: null });
  });
});

describe("approval request queue: create, list, approve, apply, reject, cancel, replay", () => {
  it("records a real request instead of a dead-end 403, does not apply it, lists it, and applies it on manager approval with full audit", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);

    const blocked = await patchItem(floor, orderId, itemId, { quantity: 4 });
    expect(blocked.status).toBe(202);
    expect(blocked.body).toMatchObject({
      ok: false,
      error: "approval_requested",
      code: "approval_requested",
      approvalRequested: true,
      approvalRequest: { status: "pending", action: "item_quantity", orderId, orderItemId: itemId },
    });
    expect(String(blocked.body.message)).toContain("درخواست تأیید ثبت شد");
    expect(String(blocked.body.message)).toContain("مدیر");
    const requestId = blocked.body.approvalRequestId as string;
    expect(requestId).toBeTruthy();

    // No mutation leaked into the order.
    expect((await itemRow(itemId)).quantity).toBe(1);
    const { rows: orderRows } = await db.query<{ subtotal: string; total: string }>(
      "SELECT subtotal::text, total::text FROM orders WHERE id = $1",
      [orderId],
    );
    expect(Number(orderRows[0].subtotal)).toBe(600_000);
    const pending = await approvalRow(requestId);
    expect(pending.status).toBe("pending");
    expect(pending.applied_at).toBeNull();
    expect(pending.requested_by).toBe(floor.cashierId);
    expect(pending.payload).toMatchObject({ quantity: 4 });

    const requestedAudit = await auditRows(floor.businessId, "order.change_requested", orderId);
    expect(requestedAudit).toHaveLength(1);
    expect(requestedAudit[0].user_id).toBe(floor.cashierId);
    expect(requestedAudit[0].payload).toMatchObject({ approvalRequestId: requestId, approvalAction: "item_quantity" });

    // Duplicate pending request returns the same request and writes no second row/audit.
    const duplicate = await patchItem(floor, orderId, itemId, { quantity: 4 });
    expect(duplicate.status).toBe(202);
    expect(duplicate.body.approvalRequestId).toBe(requestId);
    const dupCount = await db.query("SELECT 1 FROM order_change_approvals WHERE order_id = $1", [orderId]);
    expect(dupCount.rowCount).toBe(1);
    expect(await auditRows(floor.businessId, "order.change_requested", orderId)).toHaveLength(1);

    // The blocked staff member sees the pending request but cannot decide it.
    const listAsStaff = await listApprovals("?status=all", { userId: floor.cashierId, role: "cashier" });
    expect(listAsStaff.status).toBe(200);
    expect(listAsStaff.body.timeZone).toBe("Asia/Tehran");
    expect(listAsStaff.body.approvals).toHaveLength(1);
    expect(listAsStaff.body.approvals[0]).toMatchObject({
      id: requestId,
      status: "pending",
      statusLabel: "در انتظار تأیید مدیر",
      actionLabel: "تغییر تعداد قلم",
      requestedBy: floor.cashierId,
      canDecide: false,
      canCancel: true,
    });

    // The manager sees it and may decide.
    const listAsManager = await listApprovals("?status=pending", { userId: floor.managerId, role: "manager" });
    expect(listAsManager.body.approvals[0]).toMatchObject({ id: requestId, canDecide: true, canCancel: true });

    // A non-manager cannot approve or reject.
    for (const decision of ["approve", "reject"] as const) {
      const refusal = await decideApproval(requestId, decision, floor.cashierId, "cashier");
      expect(refusal.status).toBe(403);
      expect(refusal.body.error).toBe("approval_manager_role_required");
      expect(String(refusal.body.message)).toContain("مدیر");
    }
    // Even the requester with the direct permission is not an approver.
    await grantPermission(floor.cashierId, ["orders.edit_after_kitchen"]);
    const grantedApprove = await decideApproval(requestId, "approve", floor.cashierId, "cashier");
    expect(grantedApprove.status).toBe(403);
    expect((await approvalRow(requestId)).status).toBe("pending");

    // The requester cannot approve their own request even if acting as a manager.
    const selfApproval = await decideApproval(requestId, "approve", floor.cashierId, "manager");
    expect(selfApproval.status).toBe(403);
    expect(selfApproval.body.error).toBe("self_approval_forbidden");
    expect(String(selfApproval.body.message)).toContain("خودتان");
    expect((await approvalRow(requestId)).status).toBe("pending");

    // A different manager approves: the stored change is applied once.
    const approved = await decideApproval(requestId, "approve", floor.managerId, "manager", "تأیید شد");
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ ok: true, decision: "approve", status: "approved" });
    expect(String(approved.body.notice)).toContain("تأیید شد");
    expect((await itemRow(itemId)).quantity).toBe(4);
    const applied = await approvalRow(requestId);
    expect(applied.status).toBe("approved");
    expect(applied.decided_by).toBe(floor.managerId);
    expect(applied.decided_at).not.toBeNull();
    expect(applied.applied_at).not.toBeNull();
    expect(applied.decision_note).toBe("تأیید شد");

    const { rows: totals } = await db.query<{ subtotal: string; total: string }>(
      "SELECT subtotal::text, total::text FROM orders WHERE id = $1",
      [orderId],
    );
    expect(Number(totals[0].subtotal)).toBe(2_400_000);

    const approvedAudit = await auditRows(floor.businessId, "order.change_approved", orderId);
    expect(approvedAudit).toHaveLength(1);
    expect(approvedAudit[0].payload).toMatchObject({
      approvalRequestId: requestId,
      requestedBy: floor.cashierId,
      decidedBy: floor.managerId,
      actorRole: "manager",
      managerAuthorizedBy: floor.managerId,
    });
    const appliedAudit = await auditRows(floor.businessId, "order.change_applied", orderId);
    expect(appliedAudit).toHaveLength(1);
    expect(appliedAudit[0].payload).toMatchObject({
      approvalRequestId: requestId,
      approvalAction: "item_quantity",
      requestedBy: floor.cashierId,
      effectAction: "order.item_quantity_changed",
    });
    const effectAudit = await auditRows(floor.businessId, "order.item_quantity_changed", itemId);
    expect(effectAudit).toHaveLength(1);
    expect(effectAudit[0].payload).toMatchObject({
      approvalRequestId: requestId,
      requestedBy: floor.cashierId,
      previousQuantity: 1,
      quantity: 4,
      managerAuthorizedBy: floor.managerId,
    });

    // Single use: a second approval (different manager or replay) is refused
    // and the change is not applied again.
    const replay = await decideApproval(requestId, "approve", floor.adminId, "admin");
    expect(replay.status).toBe(409);
    expect(replay.body.error).toBe("approval_not_pending");
    expect(String(replay.body.message)).toContain("قبلاً بررسی شده");
    expect((await itemRow(itemId)).quantity).toBe(4);
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(1);
  });

  it("rejects a request without touching the order, audits the rejection, and allows a fresh request afterwards", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { void: { reason: "مشتری منصرف شد" } });
    expect(blocked.status).toBe(202);
    const requestId = blocked.body.approvalRequestId as string;
    expect(blocked.body.approvalRequest.action).toBe("item_void");
    expect((await itemRow(itemId)).status).toBe("sent");

    const rejected = await decideApproval(requestId, "reject", floor.managerId, "manager", "دلیل کافی نیست");
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ ok: true, decision: "reject", status: "rejected" });
    expect(String(rejected.body.notice)).toContain("رد شد");
    const row = await approvalRow(requestId);
    expect(row.status).toBe("rejected");
    expect(row.applied_at).toBeNull();
    expect(row.decision_note).toBe("دلیل کافی نیست");
    expect((await itemRow(itemId)).status).toBe("sent");
    const rejectedAudit = await auditRows(floor.businessId, "order.change_rejected", orderId);
    expect(rejectedAudit).toHaveLength(1);
    expect(rejectedAudit[0].payload).toMatchObject({
      approvalRequestId: requestId,
      requestedBy: floor.cashierId,
      rejectedBy: floor.managerId,
      reason: "دلیل کافی نیست",
    });
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(0);

    const deniedAfter = await decideApproval(requestId, "approve", floor.adminId, "admin");
    expect(deniedAfter.status).toBe(409);

    // A fresh identical request is allowed once the old one is decided, then approved and applied.
    const fresh = await patchItem(floor, orderId, itemId, { void: { reason: "مشتری منصرف شد" } });
    expect(fresh.status).toBe(202);
    expect(fresh.body.approvalRequestId).not.toBe(requestId);
    const approved = await decideApproval(fresh.body.approvalRequestId, "approve", floor.managerId, "manager");
    expect(approved.status).toBe(200);
    const item = await itemRow(itemId);
    expect(item.status).toBe("voided");
    expect(item.void_reason).toBe("مشتری منصرف شد");
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(1);
  });

  it("cancels only by the requester or a manager, audits it, and refuses decisions afterwards", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { quantity: 2 });
    const requestId = blocked.body.approvalRequestId as string;

    // Another non-manager cannot cancel someone else's request.
    const forbidden = await decideApproval(requestId, "cancel", floor.waiterId, "waiter");
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error).toBe("approval_cancel_forbidden");

    const cancelled = await decideApproval(requestId, "cancel", floor.cashierId, "cashier", "دیگر لازم نیست");
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ ok: true, decision: "cancel", status: "cancelled" });
    expect(String(cancelled.body.notice)).toContain("لغو شد");
    const row = await approvalRow(requestId);
    expect(row.status).toBe("cancelled");
    expect(row.applied_at).toBeNull();
    expect((await itemRow(itemId)).quantity).toBe(1);
    const cancelledAudit = await auditRows(floor.businessId, "order.change_cancelled", orderId);
    expect(cancelledAudit).toHaveLength(1);
    expect(cancelledAudit[0].user_id).toBe(floor.cashierId);
    expect(cancelledAudit[0].payload).toMatchObject({
      approvalRequestId: requestId,
      requestedBy: floor.cashierId,
      cancelledBy: floor.cashierId,
    });

    const afterCancel = await decideApproval(requestId, "approve", floor.managerId, "manager");
    expect(afterCancel.status).toBe(409);
    expect((await itemRow(itemId)).quantity).toBe(1);
  });

  it("approves and applies whole-order void and discount requests through the order PATCH route", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const voidOrder = await openOrder(floor);
    const voidBlocked = await patchOrder(floor, voidOrder.orderId, { void: { reason: "سفارش تکراری" } });
    expect(voidBlocked.status).toBe(202);
    expect(String(voidBlocked.body.message)).toContain("درخواست تأیید ثبت شد");
    const voidRequestId = voidBlocked.body.approvalRequestId as string;
    const { rows: stillOpen } = await db.query<{ status: string }>("SELECT status FROM orders WHERE id = $1", [voidOrder.orderId]);
    expect(stillOpen[0].status).toBe("open");
    const voidApproved = await decideApproval(voidRequestId, "approve", floor.managerId, "manager");
    expect(voidApproved.status).toBe(200);
    const { rows: voided } = await db.query<{ status: string; voided_reason: string; closed_by: string }>(
      "SELECT status, voided_reason, closed_by FROM orders WHERE id = $1",
      [voidOrder.orderId],
    );
    expect(voided[0]).toEqual({ status: "voided", voided_reason: "سفارش تکراری", closed_by: floor.managerId });
    expect(await auditRows(floor.businessId, "order.voided", voidOrder.orderId)).toHaveLength(1);
    expect(await auditRows(floor.businessId, "order.change_applied", voidOrder.orderId)).toHaveLength(1);

    const discountOrder = await openOrder(floor);
    const discountBlocked = await patchOrder(floor, discountOrder.orderId, {
      discount: { type: "percent", value: 25 },
    });
    expect(discountBlocked.status).toBe(202);
    expect(discountBlocked.body.approvalRequest.action).toBe("discount");
    const discountRequestId = discountBlocked.body.approvalRequestId as string;
    const { rows: beforeDiscount } = await db.query<{ discount: string; discount_type: string | null }>(
      "SELECT discount::text, discount_type FROM orders WHERE id = $1",
      [discountOrder.orderId],
    );
    expect(Number(beforeDiscount[0].discount)).toBe(0);
    expect(beforeDiscount[0].discount_type).toBeNull();
    const discountApproved = await decideApproval(discountRequestId, "approve", floor.managerId, "manager");
    expect(discountApproved.status).toBe(200);
    const { rows: afterDiscount } = await db.query<{ discount: string; discount_type: string; discount_value: string; subtotal: string }>(
      "SELECT discount::text, discount_type, discount_value::text, subtotal::text FROM orders WHERE id = $1",
      [discountOrder.orderId],
    );
    expect(afterDiscount[0].discount_type).toBe("percent");
    expect(Number(afterDiscount[0].discount_value)).toBe(25);
    expect(Number(afterDiscount[0].discount)).toBe(150_000);
    expect(await auditRows(floor.businessId, "order.discount_changed", discountOrder.orderId)).toHaveLength(1);
    expect(await auditRows(floor.businessId, "order.change_applied", discountOrder.orderId)).toHaveLength(1);
  });

  it("queues an autopilot/discount-service refusal as an approval request instead of leaving no trace", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId } = await openOrder(floor);
    const applied = await orderDiscountService.applyOrderDiscount({
      locationId: floor.locationId,
      orderId,
      discount: { type: "percent", value: 30 },
      actor: { userId: floor.cashierId, role: "cashier", businessId: floor.businessId },
    });
    expect(applied).toMatchObject({ ok: false, error: "manager_approval_required", approvalRequested: true });
    if (applied.ok) return;
    const row = await approvalRow(applied.approvalRequestId!);
    expect(row).toMatchObject({ status: "pending", action: "discount", requested_by: floor.cashierId });
  });
});

describe("live revalidation at approval: changed, closed, voided and setting-off", () => {
  it("expires a request whose order changed between request and approval", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { quantity: 3 });
    const requestId = blocked.body.approvalRequestId as string;

    // A manager edits the same line directly while the request waits.
    const direct = await patchItem(floor, orderId, itemId, { quantity: 2 }, floor.managerId, "manager");
    expect(direct.status).toBe(200);
    expect((await itemRow(itemId)).quantity).toBe(2);

    const approved = await decideApproval(requestId, "approve", floor.managerId, "manager");
    expect(approved.status).toBe(409);
    expect(approved.body.error).toBe("approval_stale");
    expect(String(approved.body.message)).toContain("منقضی");
    expect((await itemRow(itemId)).quantity).toBe(2);
    const row = await approvalRow(requestId);
    expect(row.status).toBe("expired");
    expect(row.applied_at).toBeNull();
    expect(await auditRows(floor.businessId, "order.change_expired", orderId)).toHaveLength(1);
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(0);
  });

  it("refuses to apply against a closed or voided order and expires the request", async () => {
    for (const nextStatus of ["completed", "voided"] as const) {
      const floor = await floorWithPolicy(POLICY_ON);
      const { orderId, itemId } = await openOrder(floor);
      const blocked = await patchItem(floor, orderId, itemId, { quantity: 3 });
      const requestId = blocked.body.approvalRequestId as string;
      await db.query("UPDATE orders SET status = $2 WHERE id = $1", [orderId, nextStatus]);

      const approved = await decideApproval(requestId, "approve", floor.managerId, "manager");
      expect(approved.status, nextStatus).toBe(409);
      expect(approved.body.error).toBe("order_not_open");
      expect(String(approved.body.message)).toContain("باز نیست");
      const row = await approvalRow(requestId);
      expect(row.status).toBe("expired");
      expect(row.applied_at).toBeNull();
      expect((await itemRow(itemId)).quantity).toBe(1);
    }
  });

  it("handles an already-voided item with a clear error and expires the request", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { quantity: 3 });
    const requestId = blocked.body.approvalRequestId as string;
    await db.query("UPDATE order_items SET status = 'voided', void_reason = 'ابطال مستقیم' WHERE id = $1", [itemId]);

    const approved = await decideApproval(requestId, "approve", floor.managerId, "manager");
    expect(approved.status).toBe(409);
    expect(approved.body.error).toBe("item_already_voided");
    expect(String(approved.body.message)).toContain("قبلاً باطل");
    expect((await approvalRow(requestId)).status).toBe("expired");
    expect((await itemRow(itemId)).status).toBe("voided");
  });

  it("does not let a pending request block ordinary edits when the setting is turned off", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { quantity: 3 });
    expect(blocked.status).toBe(202);
    const requestId = blocked.body.approvalRequestId as string;

    await setPolicy(floor.businessId, null, POLICY_OFF);
    const direct = await patchItem(floor, orderId, itemId, { quantity: 2 }, floor.cashierId, "cashier");
    expect(direct.status).toBe(200);
    expect(direct.body.ok).toBe(true);
    expect((await itemRow(itemId)).quantity).toBe(2);
    // The old request is still pending until decided, then revalidation sees
    // the order moved under it and expires it instead of overwriting.
    expect((await approvalRow(requestId)).status).toBe("pending");
    await setPolicy(floor.businessId, null, POLICY_ON);
    const stale = await decideApproval(requestId, "approve", floor.managerId, "manager");
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("approval_stale");
    expect((await itemRow(itemId)).quantity).toBe(2);
  });
});

describe("tenant and branch isolation, RLS", () => {
  it("keeps requests invisible and undecidable across businesses and across branches", async () => {
    const alpha = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(alpha);
    const blocked = await patchItem(alpha, orderId, itemId, { quantity: 3 });
    const requestId = blocked.body.approvalRequestId as string;

    // Another tenant with its own active location cannot list or decide it.
    const beta = await floorWithPolicy(POLICY_ON);
    const betaList = await listApprovals("?status=all", { userId: beta.managerId, role: "manager" });
    expect(betaList.status).toBe(200);
    expect(betaList.body.approvals).toHaveLength(0);
    const betaDecision = await decideApproval(requestId, "approve", beta.managerId, "manager");
    expect(betaDecision.status).toBe(404);
    expect(betaDecision.body.error).toBe("approval_request_not_found");
    expect(String(betaDecision.body.message)).toContain("پیدا نشد");
    expect((await approvalRow(requestId)).status).toBe("pending");

    // A second branch of the SAME business cannot see or decide the first branch's request.
    floorRef = alpha;
    const secondLocation = await db.query<{ id: string }>(
      "INSERT INTO locations (business_id, name) VALUES ($1, 'Branch 2') RETURNING id",
      [alpha.businessId],
    );
    const branchList = await listApprovals("?status=all", {
      userId: alpha.managerId,
      role: "manager",
      locationId: secondLocation.rows[0].id,
    });
    expect(branchList.status).toBe(200);
    expect(branchList.body.approvals).toHaveLength(0);
    const branchDecision = await decideApproval(
      requestId,
      "approve",
      alpha.managerId,
      "manager",
      undefined,
      secondLocation.rows[0].id,
    );
    expect(branchDecision.status).toBe(404);
    expect(branchDecision.body.error).toBe("approval_request_not_found");
    expect((await approvalRow(requestId)).status).toBe("pending");

    // Back in the owning branch and tenant, the manager can still decide it.
    actAs(alpha, alpha.managerId, "manager");
    const ownDecision = await decideApproval(requestId, "approve", alpha.managerId, "manager");
    expect(ownDecision.status).toBe(200);
    expect((await approvalRow(requestId)).status).toBe("approved");
    expect((await itemRow(itemId)).quantity).toBe(3);
  });

  it("enforces forced RLS with the approved tenant_isolation policy on the unprivileged app role", async () => {
    const { rows: policyRows } = await db.query<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      policy: string;
      using_expr: string;
      check_expr: string;
    }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity, p.polname AS policy,
              pg_get_expr(p.polqual, p.polrelid) AS using_expr,
              pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
         FROM pg_class c
         JOIN pg_policy p ON p.polrelid = c.oid
        WHERE c.relname = 'order_change_approvals' AND p.polname = 'tenant_isolation'`,
    );
    expect(policyRows).toHaveLength(1);
    expect(policyRows[0]).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true, policy: "tenant_isolation" });
    expect(policyRows[0].using_expr).toContain("app_current_business");
    expect(policyRows[0].check_expr).toContain("app_current_business");

    const alpha = await floorWithPolicy(POLICY_ON);
    const alphaOrder = await openOrder(alpha);
    const alphaBlocked = await patchItem(alpha, alphaOrder.orderId, alphaOrder.itemId, { quantity: 2 });
    expect(alphaBlocked.status).toBe(202);
    expect((await approvalRow(alphaBlocked.body.approvalRequestId)).status).toBe("pending");

    // Unscoped app role sees nothing; scoped to alpha sees alpha's row only.
    await appClient.query("SELECT set_config('app.rls_bypass', '', false)");
    await appClient.query("SELECT set_config('app.business_id', '', false)");
    const unscoped = await appClient.query<{ n: string }>("SELECT count(*)::text AS n FROM order_change_approvals");
    expect(Number(unscoped.rows[0].n)).toBe(0);

    await appClient.query("SELECT set_config('app.business_id', $1, false)", [alpha.businessId]);
    const scoped = await appClient.query<{ id: string }>("SELECT id FROM order_change_approvals");
    expect(scoped.rows.map((row) => row.id)).toContain(alphaBlocked.body.approvalRequestId);

    // Writing a row for another business under alpha's scope is refused by RLS.
    const beta = await floorWithPolicy(POLICY_ON);
    await appClient.query("SELECT set_config('app.business_id', $1, false)", [alpha.businessId]);
    await expect(
      appClient.query(
        `INSERT INTO order_change_approvals
           (business_id, location_id, order_id, action, payload, baseline, fingerprint, requested_by, status)
         VALUES ($1, $2, $3, 'discount', '{}'::jsonb, '{}'::jsonb, 'rls-forged', $4, 'pending')`,
        [beta.businessId, beta.locationId, alphaOrder.orderId, alpha.cashierId],
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe("concurrency guards", () => {
  it("serialises concurrent duplicate requests into one pending row and one audit row", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    actAs(floor, floor.cashierId, "cashier", ["orders.create", "orders.view"]);
    const [first, second] = await Promise.all([
      itemRoute.PATCH(jsonRequest({ quantity: 5 }), paramsOf({ id: orderId, itemId })),
      itemRoute.PATCH(jsonRequest({ quantity: 5 }), paramsOf({ id: orderId, itemId })),
    ]);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    const firstBody = await first.json();
    const secondBody = await second.json();
    expect(firstBody.approvalRequestId).toBe(secondBody.approvalRequestId);
    const { rowCount } = await db.query("SELECT 1 FROM order_change_approvals WHERE order_id = $1", [orderId]);
    expect(rowCount).toBe(1);
    expect(await auditRows(floor.businessId, "order.change_requested", orderId)).toHaveLength(1);
    expect((await itemRow(itemId)).quantity).toBe(1);
  });

  it("applies a request exactly once when two approvals race", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const blocked = await patchItem(floor, orderId, itemId, { quantity: 3 });
    const requestId = blocked.body.approvalRequestId as string;

    actAs(floor, floor.managerId, "manager");
    const [first, second] = await Promise.all([
      approvalIdRoute.PATCH(jsonRequest({ decision: "approve" }), paramsOf({ id: requestId })),
      approvalIdRoute.PATCH(jsonRequest({ decision: "approve" }), paramsOf({ id: requestId })),
    ]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const bodies = [await first.json(), await second.json()];
    const failure = bodies.find((body) => body.ok !== true);
    expect(failure.error).toBe("approval_not_pending");
    const winner = bodies.find((body) => body.ok === true);
    expect(winner.decision).toBe("approve");
    expect(String(winner.notice)).toContain("تأیید شد");
    expect((await itemRow(itemId)).quantity).toBe(3);
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(1);
    expect(await auditRows(floor.businessId, "order.item_quantity_changed", itemId)).toHaveLength(1);
    expect((await approvalRow(requestId)).status).toBe("approved");
  });

  it("lets only one of two competing requests on the same line apply; the other expires stale", async () => {
    const floor = await floorWithPolicy(POLICY_ON);
    const { orderId, itemId } = await openOrder(floor);
    const first = await patchItem(floor, orderId, itemId, { quantity: 3 }, floor.cashierId, "cashier");
    const second = await patchItem(floor, orderId, itemId, { quantity: 5 }, floor.waiterId, "waiter");
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(first.body.approvalRequestId).not.toBe(second.body.approvalRequestId);

    actAs(floor, floor.managerId, "manager");
    const [a, b] = await Promise.all([
      approvalIdRoute.PATCH(jsonRequest({ decision: "approve" }), paramsOf({ id: first.body.approvalRequestId })),
      approvalIdRoute.PATCH(jsonRequest({ decision: "approve" }), paramsOf({ id: second.body.approvalRequestId })),
    ]);
    const results = [
      { status: a.status, body: await a.json(), id: first.body.approvalRequestId as string, quantity: 3 },
      { status: b.status, body: await b.json(), id: second.body.approvalRequestId as string, quantity: 5 },
    ];
    expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    const loser = results.find((r) => r.status === 409)!;
    expect((await itemRow(itemId)).quantity).toBe(winner.quantity);
    expect((await approvalRow(winner.id)).status).toBe("approved");
    expect((await approvalRow(loser.id)).status).toBe("expired");
    expect(loser.body.error).toBe("approval_stale");
    expect(await auditRows(floor.businessId, "order.change_applied", orderId)).toHaveLength(1);
  });
});
