import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requirePermission } from "@/lib/auth";
import { canActInLocation } from "@/lib/authorize";
import { query } from "@/lib/db";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { workspaceOwner } from "@/app/api/workspace/guard";
import { getWorkspaceTask, requireTaskWork } from "@/lib/workspace";
import { DELETE, GET, POST } from "./route";

vi.mock("@/lib/auth", () => ({ requirePermission: vi.fn(), withTenantScope: (handler: unknown) => handler }));
vi.mock("@/lib/authorize", () => ({ canActInLocation: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: vi.fn(), withTenantTransaction: (_business: string, run: () => unknown) => run() }));
vi.mock("@/lib/setup-state", () => ({ resolveActiveLocation: vi.fn() }));
vi.mock("@/lib/ai-session-consent", () => ({ aiConsentSessionKey: () => null, hasAiSessionConsent: vi.fn() }));
vi.mock("@/app/api/workspace/guard", () => ({ workspaceOwner: vi.fn(), handleWorkspaceError: vi.fn() }));
vi.mock("@/lib/workspace", () => ({ getWorkspaceTask: vi.fn(), requireTaskWork: vi.fn() }));

const auditId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const grantId = "33333333-3333-4333-8333-333333333333";
const businessId = "business-a";
const branch = "branch-a";
const actor = "actor-a";
const payload = { taskId, status: "done" };
const target = { action_type: "task.status", proposal_payload: payload };
const rows = (...data: Record<string, unknown>[]) => ({ rows: data }) as never;
const sql = vi.mocked(query);

function guard(options: { location?: string | null; imp?: boolean; scope?: "all" | "assigned" } = {}) {
  vi.mocked(requirePermission).mockResolvedValue({
    session: { businessId, sub: actor, activeLocationId: options.location === undefined ? branch : options.location, imp: options.imp },
    membership: { locationScope: options.scope ?? "all", permissions: new Set(Object.values(PERMISSIONS)) },
    error: null,
  } as never);
}

function request(body?: Record<string, unknown>, search = `?actionType=task.status&auditId=${auditId}`) {
  return { nextUrl: new URL(`https://app.test/api/ai/action-consent${search}`), json: async () => body } as unknown as NextRequest;
}

const standing = { standing: true, auditId, expectedBusinessId: businessId, expectedLocationId: branch };

beforeEach(() => {
  vi.resetAllMocks();
  guard();
  vi.mocked(resolveActiveLocation).mockResolvedValue(null);
  vi.mocked(canActInLocation).mockResolvedValue(true);
});

describe("GET standing consent disclosure", () => {
  it("returns the authorized active branch name from the tenant, not a caller-selected branch", async () => {
    sql.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows({ name: "شعبهٔ مرکزی" }));
    const response = await GET(request(undefined, `?actionType=task.status&auditId=${auditId}&locationId=caller-branch`));
    expect(await response.json()).toEqual({ allowed: false, standingScope: { businessId, locationId: branch, name: "شعبهٔ مرکزی" } });
    expect(sql.mock.calls[2][1]).toEqual([businessId, branch]);
  });

  it("returns explicitly business-wide scope when the server has no branch and membership permits it", async () => {
    guard({ location: null });
    sql.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows());
    const response = await GET(request());
    expect(await response.json()).toEqual({ allowed: false, standingScope: { businessId, locationId: null, name: null } });
  });

  it("does not widen an inaccessible branch into a business-wide grant option", async () => {
    vi.mocked(canActInLocation).mockResolvedValue(false);
    expect(await (await GET(request())).json()).toEqual({ allowed: false });
    expect(sql).not.toHaveBeenCalled();
  });

  it("does not offer an unresolved branch name", async () => {
    sql.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows()).mockResolvedValueOnce(rows());
    expect(await (await GET(request())).json()).toEqual({ allowed: false });
  });
});

describe("POST standing consent", () => {
  it("persists only the server-resolved actor, business and branch after the task write gate", async () => {
    const task = { id: taskId };
    const owner = { userId: actor };
    vi.mocked(workspaceOwner).mockResolvedValue({ owner, error: null } as never);
    vi.mocked(getWorkspaceTask).mockResolvedValue(task as never);
    sql.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows({ id: grantId })).mockResolvedValueOnce(rows());
    const response = await POST(request({ ...standing, actorUserId: "caller-actor" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ allowed: true, id: grantId, approval: "standing" });
    expect(getWorkspaceTask).toHaveBeenCalledWith(businessId, taskId);
    expect(requireTaskWork).toHaveBeenCalledWith(owner, task, false);
    expect(sql.mock.calls[2][1]).toEqual([businessId, actor, "task.status", branch, null]);
    expect(sql.mock.calls[3][0]).toContain("audit_log");
  });

  it.each([
    ["F7 action", "ar.receipt.record", { customerId: taskId, method: "cash", amount: 100 }],
    ["known non-task action", "party.customer.create", { displayName: "Example" }],
    ["unknown action", "unknown.action", payload],
    ["extra payload key", "task.status", { ...payload, assigneeUserId: null }],
  ])("denies %s without writing a grant", async (_label, action, proposal) => {
    sql.mockResolvedValueOnce(rows({ action_type: action, proposal_payload: proposal }));
    expect((await POST(request(standing))).status).toBe(403);
    expect(sql).toHaveBeenCalledTimes(1);
    expect(workspaceOwner).not.toHaveBeenCalled();
  });

  it("cannot grant from another actor's audited proposal", async () => {
    sql.mockResolvedValueOnce(rows());
    expect((await POST(request({ ...standing, actorUserId: "actor-b" }))).status).toBe(403);
    expect(sql).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("actor_user_id = $2"), [businessId, actor, auditId]);
  });

  it("denies impersonation before consulting the proposal", async () => {
    guard({ imp: true });
    expect((await POST(request(standing))).status).toBe(403);
    expect(sql).not.toHaveBeenCalled();
  });

  it.each([
    ["missing business", { expectedBusinessId: undefined }],
    ["missing branch", { expectedLocationId: undefined }],
    ["business drift", { expectedBusinessId: "business-b" }],
    ["branch drift", { expectedLocationId: "branch-b" }],
    ["wider requested scope", { expectedLocationId: null }],
  ])("fails closed on %s", async (_label, changes) => {
    sql.mockResolvedValueOnce(rows(target));
    const response = await POST(request({ ...standing, ...changes }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "consent_scope_changed" });
    expect(sql).toHaveBeenCalledTimes(1);
    expect(workspaceOwner).not.toHaveBeenCalled();
  });
});

describe("DELETE standing consent", () => {
  it("scopes the write to the authenticated business and actor even with a supplied ID", async () => {
    sql.mockResolvedValueOnce(rows());
    expect(await (await DELETE(request({ id: grantId, businessId: "business-b", actorUserId: "actor-b" }))).json()).toEqual({ revoked: true });
    expect(sql).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("business_id = $1 AND actor_user_id = $2 AND id = $3"), [businessId, actor, grantId]);
  });

  it("rejects impersonation", async () => {
    guard({ imp: true });
    expect((await DELETE(request({ id: grantId }))).status).toBe(403);
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects an invalid grant ID", async () => {
    expect((await DELETE(request({ id: "not-a-uuid" }))).status).toBe(400);
    expect(sql).not.toHaveBeenCalled();
  });
});
