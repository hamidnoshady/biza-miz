import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import * as auth from "@/lib/auth";
import * as audit from "@/lib/ai-action-audit";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { POST } from "./route";
import { hasAiSessionConsent } from "@/lib/ai-session-consent";
import { canActInLocation } from "@/lib/authorize";
import { query } from "@/lib/db";
import { workspaceOwner } from "@/app/api/workspace/guard";

vi.mock("@/lib/db", async (original) => ({
  ...await original<typeof import("@/lib/db")>(),
  query: vi.fn(),
  withTenantTransaction: (_business: string, run: () => unknown) => run(),
}));
vi.mock("@/lib/authorize", async (original) => ({
  ...await original<typeof import("@/lib/authorize")>(), canActInLocation: vi.fn(),
}));
vi.mock("@/app/api/workspace/guard", async (original) => ({
  ...await original<typeof import("@/app/api/workspace/guard")>(), workspaceOwner: vi.fn(),
}));
vi.mock("@/lib/ai-session-consent", () => ({
  aiConsentSessionKey: () => "session-1", hasAiSessionConsent: vi.fn(),
}));

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return { ...actual, requirePermission: vi.fn(), withTenantScope: (handler: (...args: unknown[]) => Promise<Response>) => handler };
});
vi.mock("@/lib/ai-action-audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai-action-audit")>();
  return { ...actual, claimAiActionAudit: vi.fn(), finishAiActionAudit: vi.fn(), getAiActionAuditStatus: vi.fn(), releaseAiActionAudit: vi.fn(),
    claimAiPlanActionAudit: vi.fn(), consumeAiPlanHumanApproval: vi.fn() };
});

vi.mock("@/lib/ai-human-approval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai-human-approval")>();
  return { ...actual, recordHumanApproval: vi.fn() };
});
import { recordHumanApproval } from "@/lib/ai-human-approval";

const SESSION = { businessId: "biz-1", sub: "user-1" };

function applyRequest(auditId: string, approval?: "session" | "standing", payloadHash?: string) {
  return {
    json: async () => ({ auditId, approval, payloadHash }),
    url: "https://app.test/api/ai/proposals/apply",
    headers: { get: (name: string) => name === "cookie" ? "session=approver" : null },
  } as unknown as NextRequest;
}

function claim(actionType: string, payload: Record<string, unknown>) {
  return {
    id: "audit-1",
    actorUserId: "user-1",
    source: "chat",
    actionType,
    actionTitle: "ثبت دریافت",
    actionSummary: "summary",
    payload,
    conversationId: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requirePermission).mockResolvedValue({
    session: SESSION,
    membership: {
      permissions: new Set([
        PERMISSIONS.aiUse,
        PERMISSIONS.aiManage,
        PERMISSIONS.financeReceivablesManage,
        PERMISSIONS.partiesManage,
      ]),
    },
    error: null,
  } as never);
  vi.mocked(audit.finishAiActionAudit).mockResolvedValue(true);
  vi.mocked(recordHumanApproval).mockResolvedValue({ ok: true, gated: false });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ receipt: { id: "receipt-1" } }) }),
  );
});

describe("POST /api/ai/proposals/apply with standing consent", () => {
  const taskId = "11111111-1111-4111-8111-111111111111";
  const taskPayload = { taskId, status: "done" };
  const branch = "branch-1";
  const sql = vi.mocked(query);

  beforeEach(() => {
    sql.mockReset();
    vi.mocked(auth.requirePermission).mockResolvedValue({
      session: { ...SESSION, activeLocationId: branch },
      membership: { permissions: new Set([
        PERMISSIONS.aiUse, PERMISSIONS.aiManage, PERMISSIONS.workspaceManage,
        PERMISSIONS.financeReceivablesManage, PERMISSIONS.partiesManage,
      ]) },
      error: null,
    } as never);
    vi.mocked(canActInLocation).mockResolvedValue(true);
    vi.mocked(workspaceOwner).mockResolvedValue({ owner: {}, error: null } as never);
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("task.status", taskPayload));
  });

  it("authorizes and audits use before dispatch, then records the application without a human approval", async () => {
    sql.mockResolvedValueOnce({ rows: [{ id: "grant-1" }] } as never).mockResolvedValueOnce({ rows: [] } as never);
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);

    expect((await POST(applyRequest("audit-1", "standing"))).status).toBe(200);
    expect(audit.claimAiActionAudit).toHaveBeenCalledWith({ businessId: "biz-1", id: "audit-1", actorUserId: "user-1", canManage: false });
    expect(workspaceOwner).toHaveBeenCalledWith(PERMISSIONS.workspaceManage, expect.anything());
    expect(sql.mock.calls[0][1]).toEqual(["biz-1", "user-1", "task.status", branch]);
    expect(sql.mock.calls[1][1]).toEqual([
      "biz-1", "user-1", "ai.standing_consent.used", "grant-1",
      JSON.stringify({ auditId: "audit-1", actionType: "task.status", locationId: branch }),
    ]);
    expect(sql.mock.invocationCallOrder[1]).toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[0]);
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toBe(`https://app.test/api/workspace/tasks/${taskId}`);
    expect(init).toMatchObject({ method: "PATCH", body: JSON.stringify(taskPayload), headers: { "X-AI-Proposal-Audit": "audit-1" } });
    expect(audit.finishAiActionAudit).toHaveBeenCalledWith({
      businessId: "biz-1", id: "audit-1", status: "applied", result: { endpoint: `/api/workspace/tasks/${taskId}`, status: 200 },
    });
    expect(audit.releaseAiActionAudit).not.toHaveBeenCalled();
    expect(recordHumanApproval).not.toHaveBeenCalled();
  });

  it("releases the claim without dispatch when no live grant matches (missing, revoked or expired)", async () => {
    // These three DB states all return no row; runtime filtering is tested against Postgres.
    sql.mockResolvedValueOnce({ rows: [] } as never);
    const response = await POST(applyRequest("audit-1", "standing"));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "standing_consent_required" });
    expect(sql).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/revoked_at IS NULL.*expires_at > clock_timestamp\(\)/s), ["biz-1", "user-1", "task.status", branch]);
    expect(audit.releaseAiActionAudit).toHaveBeenCalledExactlyOnceWith("biz-1", "audit-1");
    expect(audit.finishAiActionAudit).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["ar.receipt.record", { customerId: taskId, amount: 100, method: "cash" }],
    ["party.customer.create", { displayName: "Example" }],
  ])("rejects %s without using an automatic grant or recording a human click", async (action, payload) => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim(action, payload));
    const response = await POST(applyRequest("audit-1", "standing", "a".repeat(64)));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "standing_consent_required" });
    expect(audit.releaseAiActionAudit).toHaveBeenCalledExactlyOnceWith("biz-1", "audit-1");
    expect(sql).not.toHaveBeenCalled();
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("POST /api/ai/proposals/apply idempotency", () => {
  it("refuses revoked or expired automatic consent before claiming or mutating", async () => {
    vi.mocked(hasAiSessionConsent).mockResolvedValue(false);
    const response = await POST(applyRequest("audit-1", "session"));
    expect(response.status).toBe(403);
    expect(audit.claimAiActionAudit).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rechecks automatic consent at the execution boundary", async () => {
    vi.mocked(hasAiSessionConsent).mockResolvedValue(true);
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("task.status", { taskId: "task-1", status: "done" }));
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.workspaceManage]),
    }, error: null } as never);
    expect((await POST(applyRequest("audit-1", "session"))).status).toBe(200);
    expect(hasAiSessionConsent).toHaveBeenCalledWith(expect.objectContaining({ businessId: "biz-1", actorUserId: "user-1", sessionId: "session-1" }));
  });
  it("injects a stable proposal-derived key for destinations that require one", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(
      claim("ar.receipt.record", { customerId: "customer-1", method: "cash", amount: 100_000 }),
    );
    const response = await POST(applyRequest("audit-1"));
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String((init as RequestInit).body))).toMatchObject({
      customerId: "customer-1",
      idempotencyKey: "ai-proposal:audit-1",
    });
  });

  it("leaves other destinations' payloads untouched", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(
      claim("party.customer.create", { displayName: "مشتری تازه" }),
    );
    const response = await POST(applyRequest("audit-9"));
    expect(response.status).toBe(200);
    const [, init] = vi.mocked(fetch).mock.calls[0];
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ displayName: "مشتری تازه" });
  });

  it("GH #1567 F7 — a gated proposal whose stored payload no longer binds never reaches its route", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("ar.receipt.record", { customerId: "customer-1", method: "cash", amount: 100_000 }));
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: false, error: "approval_payload_mismatch" });
    const response = await POST(applyRequest("audit-1"));
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(audit.finishAiActionAudit).toHaveBeenCalled();
  });

  it("GH #1567 F7 — a stale screen goes back to the queue instead of failing", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("ar.receipt.record", { customerId: "customer-1", method: "cash", amount: 100_000 }));
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: false, error: "approval_stale" });
    const response = await POST(applyRequest("audit-1"));
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(audit.releaseAiActionAudit).toHaveBeenCalledWith("biz-1", "audit-1");
  });

  it("GH #1567 F7 — the approval must present the displayed hash (fail closed) and it is passed through", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("ar.receipt.record", { customerId: "customer-1", method: "cash", amount: 100_000 }));
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: false, error: "approval_binding_required" });
    const response = await POST(applyRequest("audit-1"));
    expect(response.status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(recordHumanApproval).toHaveBeenCalledWith(expect.objectContaining({ requirePresentedHash: true, presentedPayloadHash: null }));

    vi.mocked(recordHumanApproval).mockClear();
    const hash = "a".repeat(64);
    await POST(new Request("http://localhost/api/ai/proposals/apply", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ auditId: "audit-1", payloadHash: hash }),
    }) as never);
    expect(recordHumanApproval).toHaveBeenCalledWith(expect.objectContaining({ requirePresentedHash: true, presentedPayloadHash: hash }));
  });
});

describe("ordered plan apply", () => {
  const hash = "b".repeat(64);
  beforeEach(() => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(null);
    vi.mocked(audit.claimAiPlanActionAudit).mockResolvedValue({
      kind: "claimed", payloadHash: hash,
      claim: { ...claim("ar.receipt.record", { customerId: "customer-1", method: "cash", amount: 100_000 }), source: "manual" },
    });
    vi.mocked(audit.consumeAiPlanHumanApproval).mockResolvedValue(true);
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: true, gated: true });
  });

  it.each(["session", "standing"] as const)("never authorizes a step using %s consent", async (approval) => {
    vi.mocked(hasAiSessionConsent).mockResolvedValue(true);
    vi.mocked(audit.claimAiPlanActionAudit).mockResolvedValue({ kind: "refused", error: "plan_individual_approval_required", status: "proposed" });
    const response = await POST(applyRequest("audit-1", approval, hash));
    expect(response.status).toBe(403);
    expect(audit.claimAiPlanActionAudit).toHaveBeenCalledWith({
      id: "audit-1", businessId: "biz-1", actorUserId: "user-1", automaticApproval: true, payloadHash: hash,
    });
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["plan_order_blocked", "plan_dependency_blocked", "approval_stale"] as const)("returns the verified status for %s before recording approval", async (error) => {
    vi.mocked(audit.claimAiPlanActionAudit).mockResolvedValue({ kind: "refused", error, status: "proposed" });
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error, status: "proposed" });
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(audit.finishAiActionAudit).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not let an AI manager use the plan claim without being the original actor", async () => {
    vi.mocked(audit.claimAiPlanActionAudit).mockResolvedValue({ kind: "not_plan" });
    vi.mocked(audit.getAiActionAuditStatus).mockResolvedValue(null);
    expect((await POST(applyRequest("audit-1", undefined, hash))).status).toBe(404);
    expect(audit.claimAiPlanActionAudit).toHaveBeenCalledWith({
      id: "audit-1", businessId: "biz-1", actorUserId: "user-1", automaticApproval: false, payloadHash: hash,
    });
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rechecks per-step permissions and reports durable failure before approving", async () => {
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.aiManage]),
    }, error: null } as never);
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "forbidden", status: "failed" });
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("spends the exact actor/payload F7 approval once before canonical dispatch", async () => {
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(await response.json()).toMatchObject({ ok: true, auditPersisted: true });
    expect(recordHumanApproval).toHaveBeenCalledWith(expect.objectContaining({ presentedPayloadHash: hash, requirePresentedHash: true }));
    expect(audit.consumeAiPlanHumanApproval).toHaveBeenCalledOnce();
    expect(audit.consumeAiPlanHumanApproval).toHaveBeenCalledWith({
      businessId: "biz-1", actorUserId: "user-1", id: "audit-1", actionType: "ar.receipt.record", payloadHash: hash,
    });
    expect(vi.mocked(recordHumanApproval).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(audit.consumeAiPlanHumanApproval).mock.invocationCallOrder[0]);
    expect(vi.mocked(audit.consumeAiPlanHumanApproval).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(fetch).mock.invocationCallOrder[0]);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("never dispatches when the spend CAS loses", async () => {
    vi.mocked(audit.consumeAiPlanHumanApproval).mockResolvedValue(false);
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "approval_not_consumed", status: "failed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the exact one-shot plan claim for a pricing action outside legacy F7", async () => {
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.menuEdit]),
    }, error: null } as never);
    const payload = { menuItemId: "item-1", price: 120_000 };
    vi.mocked(audit.claimAiPlanActionAudit).mockResolvedValue({
      kind: "claimed", payloadHash: hash, claim: claim("menu.item.priceUpdate", payload),
    });
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: true, gated: false });
    expect((await POST(applyRequest("audit-1", undefined, hash))).status).toBe(200);
    expect(audit.claimAiPlanActionAudit).toHaveBeenCalledWith(expect.objectContaining({ payloadHash: hash, automaticApproval: false }));
    expect(audit.consumeAiPlanHumanApproval).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual(payload);
  });

  it("reports a verified destination failure and does not release the claim", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "invalid_input" }), { status: 400 }));
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(await response.json()).toMatchObject({ error: "destination_failed", status: "failed" });
    expect(audit.releaseAiActionAudit).not.toHaveBeenCalled();
  });

  it("does not unlock successors on an ambiguous destination 5xx", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 500 }));
    vi.mocked(audit.getAiActionAuditStatus).mockResolvedValue("processing");
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(await response.json()).toMatchObject({ error: "proposal_unconfirmed", status: "processing" });
    expect(audit.finishAiActionAudit).not.toHaveBeenCalled();
  });

  it("leaves an ambiguous transport outcome processing and never unlocks successors", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("timeout"));
    vi.mocked(audit.getAiActionAuditStatus).mockResolvedValue("processing");
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: "proposal_unconfirmed", status: "processing" });
    expect(audit.finishAiActionAudit).not.toHaveBeenCalled();
    expect(audit.releaseAiActionAudit).not.toHaveBeenCalled();
  });

  it("never converts a successful write with failed audit finalization into a retry", async () => {
    vi.mocked(audit.finishAiActionAudit).mockRejectedValueOnce(new Error("audit unavailable"));
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(await response.json()).toMatchObject({ ok: true, auditPersisted: false });
    expect(audit.finishAiActionAudit).toHaveBeenCalledOnce();
    expect(audit.releaseAiActionAudit).not.toHaveBeenCalled();
  });
});

const ID = "11111111-1111-4111-8111-111111111111";
const TARGET = "22222222-2222-4222-8222-222222222222";

const confirmedRoutes = [
  {
    type: "reservation.reschedule", method: "PATCH", route: "/api/reservations/[id]",
    permission: "reservationsManage", guards: ["resolveActiveLocation(session)", "return updateReservation("],
    payload: { reservationId: ID, reservedAt: "2027-01-03T11:00:00Z" }, body: { reservedAt: "2027-01-03T11:00:00Z" },
    invalid: { status: "cancelled" },
  },
  {
    type: "table.merge", method: "PATCH", route: "/api/table-sessions/[id]",
    permission: "tablesManage", guards: ["resolveActiveLocation(session)", "checkTableSectionAuthorization(", "await mergeTableIntoSession("],
    payload: { tableSessionId: ID, action: "merge", tableId: TARGET }, body: { action: "merge", tableId: TARGET },
    invalid: { action: "close" },
  },
  {
    type: "courier.assign", method: "PATCH", route: "/api/deliveries/[id]",
    permission: "deliveryManage", guards: ["resolveActiveLocation(session)", "await assignCourier("],
    payload: { deliveryId: ID, action: "assign", courierId: null }, body: { action: "assign", courierId: null },
    invalid: { action: "status" },
  },
  {
    type: "messaging.campaign.create", method: "POST", route: "/api/messaging",
    permission: "campaignsManage", guards: ["await createMessageCampaign("],
    payload: { action: "campaign", channel: "sms", name: "Draft", templateId: ID, segmentId: TARGET },
    body: { action: "campaign", channel: "sms", name: "Draft", templateId: ID, segmentId: TARGET },
    invalid: { action: "launch", campaignId: ID },
  },
  {
    type: "project.memory.add", method: "POST", route: "/api/ai/projects/[id]/memory",
    permission: "workspaceManage", guards: ['requireProjectCapability(owner, id, "edit")', "await addMemory("],
    payload: { projectId: ID, content: "Keep the glossary short" }, body: { content: "Keep the glossary short", source: "ai" },
    invalid: { source: "user" },
  },
  {
    type: "project.task.add", method: "POST", route: "/api/ai/projects/[id]/tasks",
    permission: "workspaceManage", guards: ['requireProjectCapability(owner, id, "edit")', "await addTask("],
    payload: { projectId: ID, title: "Update the glossary" }, body: { title: "Update the glossary", source: "ai" },
    invalid: { projectId: "../tasks" },
  },
  {
    type: "website.post.publish", method: "POST", route: "/api/cms/website/drafts/[id]/publish", routeId: "post-1",
    permission: "cmsPublish", guards: ["await publishWebsitePost("],
    payload: { postId: "post-1" }, body: {}, invalid: { postId: ".." },
  },
] as const;

describe("#1724 confirmed route executors", () => {
  it.each(confirmedRoutes)("dispatches $type to its permission-guarded canonical mutation", async (testCase) => {
    const { type, method, route, permission, guards, payload, body } = testCase;
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim(type, payload));
    // AI administration alone does not grant the destination capability.
    const permissions = new Set<Permission>([PERMISSIONS.aiUse, PERMISSIONS.aiManage]);
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: { permissions }, error: null } as never);
    expect((await POST(applyRequest("audit-1"))).status).toBe(403);
    expect(recordHumanApproval).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    permissions.add(PERMISSIONS[permission]);
    expect((await POST(applyRequest("audit-1"))).status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    const id = "routeId" in testCase ? testCase.routeId : ID;
    expect(String(url)).toBe(`https://app.test${route.replace("[id]", id)}`);
    expect(init).toMatchObject({ method, redirect: "error", headers: { cookie: "session=approver", "X-AI-Proposal-Audit": "audit-1" } });
    expect(JSON.parse(String(init?.body))).toEqual(body);
    expect(recordHumanApproval).toHaveBeenCalledWith({
      businessId: "biz-1", auditId: "audit-1", approverUserId: "user-1", presentedPayloadHash: null, requirePresentedHash: true,
    });

    const write = readFileSync(`src/app${route}/route.ts`, "utf8")
      .split(`export const ${method} = withTenantScope`)[1]?.split("\nexport const ")[0];
    expect(write).toBeDefined();
    expect(write).toContain(permission === "workspaceManage"
      ? "workspaceOwner(PERMISSIONS.workspaceManage, request)"
      : `requirePermission(PERMISSIONS.${permission})`);
    for (const guard of guards) expect(write).toContain(guard);
  });

  it.each(confirmedRoutes)("rejects a payload outside the $type contract before dispatch", async ({ type, permission, payload, invalid }) => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim(type, { ...payload, ...invalid }));
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS[permission]]),
    }, error: null } as never);
    expect((await POST(applyRequest("audit-1"))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    expect(audit.finishAiActionAudit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", result: { reason: "invalid_payload" } }));
  });

  it("keeps the canonical floor-section denial authoritative", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("table.merge", { tableSessionId: ID, action: "merge", tableId: TARGET }));
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.tablesManage]),
    }, error: null } as never);
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "section_not_assigned" }), { status: 403 }));
    expect((await POST(applyRequest("audit-1"))).status).toBe(422);
    expect(audit.finishAiActionAudit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", result: {
      endpoint: `/api/table-sessions/${ID}`, status: 403, error: "section_not_assigned",
    } }));
  });

  it("never forwards an F7 action via a session-only adapter even with the presented hash", async () => {
    const hash = "a".repeat(64);
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("website.post.publish", { postId: "post-1" }));
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.cmsPublish]),
    }, error: null } as never);
    vi.mocked(recordHumanApproval).mockResolvedValue({ ok: true, gated: true });
    const response = await POST(applyRequest("audit-1", undefined, hash));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "approval_executor_required" });
    expect(recordHumanApproval).toHaveBeenCalledWith(expect.objectContaining({ presentedPayloadHash: hash, requirePresentedHash: true }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed on a previously stored setup proposal even for an administrator", async () => {
    vi.mocked(audit.claimAiActionAudit).mockResolvedValue(claim("setup.business", { businessName: "Old proposal" }));
    vi.mocked(auth.requirePermission).mockResolvedValue({ session: SESSION, membership: {
      permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.aiManage, PERMISSIONS.settingsManage]),
    }, error: null } as never);
    expect((await POST(applyRequest("audit-1"))).status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });
});
