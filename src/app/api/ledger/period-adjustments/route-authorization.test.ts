import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import * as service from "@/lib/period-adjustments-service";
import { GET as list, POST as create } from "./route";
import { GET as detail, PATCH } from "./[id]/route";
import { POST as generate } from "./[id]/generate/route";
import { POST as settle } from "./[id]/occurrences/[occurrenceId]/settle/route";

const grants = vi.hoisted(() => new Set<Permission>());
vi.mock("@/lib/auth", () => ({
  withTenantScope: (handler: (...args: never[]) => Promise<Response>) => handler,
  requirePermission: async (permission: Permission) => grants.has(permission)
    ? { session: { businessId: "tenant", sub: "user" }, error: null }
    : { session: null, error: new Response(null, { status: 403 }) },
}));
vi.mock("@/lib/automotive-access", () => ({
  branchAccessForSession: async () => ({ allowedLocationIds: ["branch"] }),
}));
vi.mock("@/lib/period-adjustments-service", () => ({
  listPeriodAdjustments: vi.fn(async () => ({ schedules: [] })),
  getPeriodAdjustment: vi.fn(async () => ({ schedule: {} })),
  createPeriodAdjustment: vi.fn(async () => ({})),
  previewPeriodAdjustment: vi.fn(async () => ({})),
  updatePeriodAdjustment: vi.fn(async () => ({})),
  amendPeriodAdjustment: vi.fn(async () => ({})),
  setPeriodAdjustmentStatus: vi.fn(async () => ({})),
  generateForSchedule: vi.fn(async () => ({})),
  settleOccurrence: vi.fn(async () => ({})),
}));

const context = { params: Promise.resolve({ id: "schedule", occurrenceId: "occurrence" }) };
function request(body: unknown, method = "PATCH") {
  return new NextRequest("http://localhost/api/ledger/period-adjustments", {
    method, body: JSON.stringify(body), headers: { "Idempotency-Key": "retry-key" },
  });
}

beforeEach(() => {
  grants.clear();
  vi.clearAllMocks();
});

describe("period adjustment authorization", () => {
  it.each(["activate", "resume", "amend"])("requires posting authority for %s", async (action) => {
    const body = { action, input: {} };
    grants.add(PERMISSIONS.ledgerPropose);
    grants.add(PERMISSIONS.ledgerApprove);
    expect((await PATCH(request(body), context)).status).toBe(403);
    expect(service.setPeriodAdjustmentStatus).not.toHaveBeenCalled();
    expect(service.amendPeriodAdjustment).not.toHaveBeenCalled();
    expect(service.updatePeriodAdjustment).not.toHaveBeenCalled();
    grants.clear();
    grants.add(PERMISSIONS.ledgerPost);
    expect((await PATCH(request(body), context)).status).toBe(200);
    if (action === "amend") expect(service.amendPeriodAdjustment).toHaveBeenCalledOnce();
    else expect(service.setPeriodAdjustmentStatus).toHaveBeenCalledWith({
      businessId: "tenant", actorUserId: "user", id: "schedule", target: "active",
    });
  });

  it.each(["edit", "pause", "complete", "cancel"])("keeps %s proposer-only", async (action) => {
    const body = { action, input: {} };
    grants.add(PERMISSIONS.ledgerPost);
    expect((await PATCH(request(body), context)).status).toBe(403);
    grants.clear();
    grants.add(PERMISSIONS.ledgerPropose);
    expect((await PATCH(request(body), context)).status).toBe(200);
    expect(action === "edit" ? service.updatePeriodAdjustment : service.setPeriodAdjustmentStatus).toHaveBeenCalledOnce();
  });

  it.each(["constructor", "__proto__", "unknown", undefined])("rejects %s instead of editing", async (action) => {
    grants.add(PERMISSIONS.ledgerPropose);
    expect((await PATCH(request({ action, input: {} }), context)).status).toBe(400);
    expect(service.updatePeriodAdjustment).not.toHaveBeenCalled();
    expect(service.setPeriodAdjustmentStatus).not.toHaveBeenCalled();
  });

  it("requires post for generation and passes the session actor", async () => {
    grants.add(PERMISSIONS.ledgerPropose);
    expect((await generate(request({}, "POST"), context)).status).toBe(403);
    expect(service.generateForSchedule).not.toHaveBeenCalled();
    grants.add(PERMISSIONS.ledgerPost);
    expect((await generate(request({}, "POST"), context)).status).toBe(200);
    expect(service.generateForSchedule).toHaveBeenCalledWith(expect.objectContaining({
      businessId: "tenant", scheduleId: "schedule", actorUserId: "user",
    }));
  });

  it("keeps draft creation and settlement reference recording behind propose", async () => {
    const reference = { settlementReference: "invoice" };
    grants.add(PERMISSIONS.ledgerView);
    expect((await create(request({}, "POST"))).status).toBe(403);
    expect((await settle(request(reference, "POST"), context)).status).toBe(403);
    expect(service.createPeriodAdjustment).not.toHaveBeenCalled();
    expect(service.settleOccurrence).not.toHaveBeenCalled();
    grants.add(PERMISSIONS.ledgerPropose);
    expect((await create(request({}, "POST"))).status).toBe(201);
    expect(service.createPeriodAdjustment).toHaveBeenCalledWith(expect.objectContaining({
      createdBy: "user", businessId: "tenant", idempotencyKey: "retry-key",
    }));
    expect((await settle(request(reference, "POST"), context)).status).toBe(200);
    expect(service.settleOccurrence).toHaveBeenCalledOnce();
  });

  it("rejects malformed or out-of-range pagination before any service call", async () => {
    grants.add(PERMISSIONS.ledgerView);
    for (const params of ["limit=abc", "limit=201", "offset=-1", "offset=0.5", "offset=9007199254740992"]) {
      const response = await list(new NextRequest(`http://localhost/api/ledger/period-adjustments?${params}`));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_pagination" });
    }
    expect(service.listPeriodAdjustments).not.toHaveBeenCalled();
  });

  it("passes the session branch scope to both reads", async () => {
    grants.add(PERMISSIONS.ledgerView);
    const req = new NextRequest("http://localhost/api/ledger/period-adjustments?locationIds=other");
    await list(req);
    await detail(req, context);
    const scope = expect.objectContaining({ businessId: "tenant", locationIds: ["branch"] });
    expect(service.listPeriodAdjustments).toHaveBeenCalledWith(scope);
    expect(service.getPeriodAdjustment).toHaveBeenCalledWith(scope);
  });
});
