import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { PERMISSIONS } from "@/lib/permissions";
import { PATCH } from "./route";

const mocks = vi.hoisted(() => ({ query: vi.fn(), requirePermission: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/auth", () => ({
  withTenantScope: (handler: (request: NextRequest) => Promise<Response>) => handler,
  requirePermission: mocks.requirePermission,
  requireAnyPermission: vi.fn(),
}));

function patch(status: string) {
  return PATCH(new Request("https://app.test/api/ai/action-audit", {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "audit-1", status, clientActorUserId: "other", result: {
      planStep: { version: 1, stepId: 1, priorAuditIds: [] }, note: "reviewed",
    } }),
  }) as NextRequest);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requirePermission.mockResolvedValue({ session: { businessId: "biz-1", sub: "actor-1" },
    membership: { permissions: new Set([PERMISSIONS.aiUse, PERMISSIONS.aiManage]) }, error: null });
});

describe("public audit updates", () => {
  it.each(["applied", "failed", "reverted"])("cannot forge plan status %s through manager PATCH", async (status) => {
    mocks.query.mockResolvedValue({ rowCount: 0 });
    expect((await patch(status)).status).toBe(404);
    expect(mocks.query).toHaveBeenCalledOnce();
    const [sql, args] = mocks.query.mock.calls[0];
    expect(sql).toContain("NOT COALESCE(result ? 'planStep', false)");
    expect(sql).toContain("$7::text IS NULL AND status = 'processing'");
    expect(args).toEqual(["audit-1", "biz-1", status, JSON.stringify({ note: "reviewed" }), null, ["proposed", "processing"], "actor-1"]);
  });

  it("permits only proposed -> dismissed for the originating actor and preserves the stored marker", async () => {
    mocks.query.mockResolvedValue({ rowCount: 1 });
    expect((await patch("dismissed")).status).toBe(200);
    const [sql, args] = mocks.query.mock.calls[0];
    expect(sql).toContain("$3 = 'dismissed' AND actor_user_id = $7::text");
    expect(sql).toContain("$4::jsonb - 'planStep'");
    expect(sql).toContain("jsonb_build_object('planStep', result->'planStep')");
    expect(args).toEqual(["audit-1", "biz-1", "dismissed", JSON.stringify({ note: "reviewed" }), null, ["proposed"], "actor-1"]);
  });

  it("retains the legacy caller's actor restriction in addition to the plan actor check", async () => {
    mocks.requirePermission.mockResolvedValue({ session: { businessId: "biz-1", sub: "actor-1" },
      membership: { permissions: new Set([PERMISSIONS.aiUse]) }, error: null });
    mocks.query.mockResolvedValue({ rowCount: 1 });
    expect((await patch("applied")).status).toBe(200);
    expect(mocks.query.mock.calls[0][1][4]).toBe("actor-1");
    expect(mocks.query.mock.calls[0][1][6]).toBe("actor-1");
  });
});
