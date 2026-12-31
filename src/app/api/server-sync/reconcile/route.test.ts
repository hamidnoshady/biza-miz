import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  gate: vi.fn(),
  profile: vi.fn(),
  master: vi.fn(),
  push: vi.fn(),
  pull: vi.fn(),
  reconcile: vi.fn(),
  deadLetter: vi.fn(),
  resolveConflict: vi.fn(),
  withLock: vi.fn(),
  lockKey: vi.fn((businessId: string) => `sync:server-round:${businessId}`),
}));

vi.mock("@/lib/auth", () => ({
  requireRole: mocks.requireRole,
  withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
}));
vi.mock("@/lib/db-locks", () => ({
  LOCK_KEYS: { serverSyncRound: mocks.lockKey },
  withDistributedLock: mocks.withLock,
}));
vi.mock("@/lib/sync-events", () => ({ reconcileDeferredSyncEvents: mocks.reconcile }));
vi.mock("@/lib/server-sync", () => ({
  runOperationalSyncGate: mocks.gate,
  runServerPush: mocks.push,
  runServerPull: mocks.pull,
  updateSyncDeadLetter: mocks.deadLetter,
}));
vi.mock("@/lib/master-sync-transport", () => ({ runMasterSync: mocks.master }));
vi.mock("@/lib/master-sync-service", () => ({ resolveMasterConflict: mocks.resolveConflict }));
vi.mock("@/lib/site-profile-service", () => ({ runSiteProfileSync: mocks.profile }));

import { POST } from "./route";

const SESSION = { businessId: "biz-1", sub: "owner-1" };

function post(action: string, extra: Record<string, unknown> = {}) {
  return POST(new NextRequest("https://site.test/api/server-sync/reconcile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, ...extra }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireRole.mockResolvedValue({ session: SESSION, error: null });
  mocks.gate.mockResolvedValue({ ready: true, reason: "reconciled", siteDeviceId: "site-1", error: null });
  mocks.profile.mockResolvedValue({ lastError: null });
  mocks.master.mockResolvedValue({ status: "ok", pushed: 2, pulled: 3 });
  mocks.push.mockResolvedValue({ status: "ok", pushed: 2 });
  mocks.pull.mockResolvedValue({ status: "ok", pulled: 3 });
  let held = false;
  mocks.withLock.mockImplementation(async (_key: string, run: () => Promise<unknown>) => {
    if (held) return { ok: false, reason: "busy" };
    held = true;
    try {
      return { ok: true, value: await run() };
    } finally {
      held = false;
    }
  });
});

describe("POST /api/server-sync/reconcile directional sync", () => {
  it("runs only Local → Cloud steps for send and reports verified", async () => {
    const response = await post("send");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(mocks.lockKey).toHaveBeenCalledWith("biz-1");
    expect(mocks.master).toHaveBeenCalledWith("biz-1", expect.any(Date), {
      direction: "send",
      force: true,
    });
    expect(mocks.push).toHaveBeenCalledWith("biz-1", { force: true });
    expect(mocks.pull).not.toHaveBeenCalled();
    expect(mocks.profile).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      direction: "send",
      state: "verified",
      push: { pushed: 2 },
      pull: null,
    });
  });

  it("runs only Cloud → Local steps for receive and reports verified", async () => {
    const response = await post("receive");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(mocks.profile).toHaveBeenCalledWith("biz-1", expect.any(Date), { force: true });
    expect(mocks.master).toHaveBeenCalledWith("biz-1", expect.any(Date), {
      direction: "receive",
      force: true,
    });
    expect(mocks.pull).toHaveBeenCalledWith("biz-1", { force: true });
    expect(mocks.push).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      direction: "receive",
      state: "verified",
      push: null,
      pull: { pulled: 3 },
    });
  });

  it("keeps sync-now as both and reports partial on a step error instead of fake success", async () => {
    mocks.push.mockResolvedValue({ status: "error", error: "network" });
    const response = await post("sync-now");
    const body = await response.json();
    expect(mocks.profile).toHaveBeenCalledWith("biz-1", expect.any(Date), { force: true });
    expect(mocks.master).toHaveBeenCalledWith("biz-1", expect.any(Date), {
      direction: "both",
      force: true,
    });
    expect(mocks.push).toHaveBeenCalledWith("biz-1", { force: true });
    expect(mocks.pull).toHaveBeenCalledWith("biz-1", { force: true });
    expect(body).toMatchObject({
      direction: "both",
      state: "partial",
      push: { status: "error" },
    });
  });

  it("counts a thrown step as partial rather than a successful response", async () => {
    mocks.pull.mockRejectedValue(new Error("database unavailable"));
    const response = await post("receive");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      direction: "receive",
      state: "partial",
      pull: { status: "error", error: "database unavailable" },
    });
  });

  it("counts a failed site-profile refresh as partial", async () => {
    mocks.profile.mockResolvedValue({ lastError: "site_profile_rejected: HTTP 503" });
    const response = await post("receive");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      direction: "receive",
      state: "partial",
      profile: { lastError: "site_profile_rejected: HTTP 503" },
    });
  });

  it("does not report verified when a pulled event was dead-lettered", async () => {
    mocks.pull.mockResolvedValue({ status: "ok", pulled: 2, deadLettered: 1 });
    const response = await post("receive");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      direction: "receive",
      state: "partial",
      pull: { status: "ok", pulled: 2, deadLettered: 1 },
    });
  });

  it("does not report verified when pushed events were deferred, dead-lettered, or conflicted", async () => {
    mocks.push.mockResolvedValue({
      status: "ok",
      pushed: 3,
      deferred: 1,
      deadLettered: 1,
      conflict: 1,
    });
    const response = await post("send");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      direction: "send",
      state: "partial",
      push: { deferred: 1, deadLettered: 1, conflict: 1 },
    });
  });

  it.each([
    ["deferred", { deferred: 1 }],
    ["conflict", { conflict: 1 }],
  ])("does not report verified when master data left %s changes", async (_label, issues) => {
    mocks.master.mockResolvedValue({ status: "ok", pushed: 1, pulled: 1, ...issues });
    const response = await post("sync-now");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      direction: "both",
      state: "partial",
      master: issues,
    });
  });

  it("refuses a second concurrent request for the same business", async () => {
    let release!: () => void;
    const running = new Promise<void>((resolve) => { release = resolve; });
    mocks.push.mockImplementationOnce(async () => {
      await running;
      return { status: "ok", pushed: 1 };
    });
    const first = post("send");
    await vi.waitFor(() => expect(mocks.push).toHaveBeenCalledTimes(1));
    const second = await post("receive");
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: "sync_in_progress" });
    release();
    expect((await first).status).toBe(200);
  });

  it("does not bypass a blocked security gate", async () => {
    mocks.gate.mockResolvedValue({ ready: false, reason: "iam_failed", siteDeviceId: "site-1", error: null });
    const response = await post("receive");
    expect(response.status).toBe(409);
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it("fails closed when the single-flight lock is unavailable", async () => {
    mocks.withLock.mockResolvedValue({ ok: false, reason: "unavailable", error: "pool down" });
    const response = await post("send");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "sync_lock_unavailable" });
    expect(mocks.gate).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
