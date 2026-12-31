import { NextRequest, NextResponse } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { canViewCrmSection } from "@/lib/crm-permissions";
import { effectivePermissions, PERMISSIONS, ROLE_PRESET_ROLES, type Permission } from "@/lib/permissions";
import { GET as list } from "./route";
import { GET as detail, PATCH as patch } from "./[id]/route";
import { POST as note } from "./[id]/notes/route";
import { POST as draft } from "./[id]/proposed-orders/route";
import { GET as customers } from "./customers/route";
import { GET as menu } from "./menu-items/route";
import { POST as confirm } from "./proposed-orders/[id]/confirm/route";

const { requirePermission, accessData } = vi.hoisted(() => ({ requirePermission: vi.fn(), accessData: vi.fn() }));
vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requirePermission }));
vi.mock("@/lib/conversations/conversation-service", () => ({
  listInboxConversations: accessData,
  listInboxMembers: accessData,
  getInboxConversation: accessData,
  mutateConversation: accessData,
  addInternalNote: accessData,
  searchInboxCustomers: accessData,
}));
vi.mock("@/lib/conversations/proposed-order-service", () => ({ createProposedOrder: accessData, confirmProposedOrder: accessData }));
vi.mock("@/lib/db", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/db")>(), query: accessData }));

const id = "dcb65aa2-21cc-43cf-8803-7ba4bad95de8";
const ctx = { params: Promise.resolve({ id }) };
const routes = [
  ["GET", "", list, PERMISSIONS.crmView],
  ["GET", `/${id}`, detail, PERMISSIONS.crmView],
  ["PATCH", `/${id}`, patch, PERMISSIONS.crmManage],
  ["POST", `/${id}/notes`, note, PERMISSIONS.crmManage],
  ["POST", `/${id}/proposed-orders`, draft, PERMISSIONS.crmManage],
  ["GET", "/customers", customers, PERMISSIONS.crmView],
  ["GET", "/menu-items", menu, PERMISSIONS.crmManage],
  ["POST", `/proposed-orders/${id}/confirm`, confirm, PERMISSIONS.ordersCreate],
] as const;

function authorizeAs(permissions: Set<Permission>) {
  requirePermission.mockImplementation(async (permission: Permission) => permissions.has(permission)
    ? { session: { businessId: "business", sub: "member" }, membership: { permissions }, error: null }
    : { session: null, error: NextResponse.json({ error: "forbidden", code: "MISSING_PERMISSION", permission }, { status: 403 }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  accessData.mockImplementation(() => { throw new Error("Denied requests must not reach inbox data"); });
});

it.each(routes)("%s /api/crm/inbox%s denies every role that cannot open the page before accessing inbox data", async (method, suffix, handler, action) => {
  const denied = ROLE_PRESET_ROLES.filter((role) => !canViewCrmSection(effectivePermissions(role, null), "inbox"));
  expect(denied).toContain("cashier");
  expect(denied).toContain("waiter");
  for (const role of denied) {
    authorizeAs(effectivePermissions(role, null));
    const response = await handler(new NextRequest(`http://localhost/api/crm/inbox${suffix}`, { method }), ctx);
    expect(response.status, role).toBe(403);
    expect(await response.json()).toMatchObject({ error: "forbidden", code: "MISSING_PERMISSION" });
    expect(requirePermission).toHaveBeenLastCalledWith(action);
    expect(accessData).not.toHaveBeenCalled();
  }
});

it("allows the inbox gate for a scoped manager but still requires orders.create to confirm", async () => {
  const permissions = new Set<Permission>([PERMISSIONS.crmView, PERMISSIONS.crmManage, PERMISSIONS.crmExport]);
  expect(canViewCrmSection(permissions, "inbox")).toBe(true);
  authorizeAs(permissions);
  const forbidden = await confirm(new NextRequest(`http://localhost/api/crm/inbox/proposed-orders/${id}/confirm`, { method: "POST" }), ctx);
  expect(forbidden.status).toBe(403);
  expect(await forbidden.json()).toMatchObject({ permission: PERMISSIONS.ordersCreate });
  expect(accessData).not.toHaveBeenCalled();

  permissions.add(PERMISSIONS.ordersCreate);
  accessData.mockResolvedValueOnce({ ok: true, orderId: id });
  const allowed = await confirm(new NextRequest(`http://localhost/api/crm/inbox/proposed-orders/${id}/confirm`, { method: "POST" }), ctx);
  expect(allowed.status).toBe(200);
  expect(accessData).toHaveBeenCalledWith(expect.objectContaining({ businessId: "business", proposalId: id }));
});
