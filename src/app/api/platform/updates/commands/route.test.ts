import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  requireCapability: vi.fn(),
  createCommand: vi.fn(),
  listCommands: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformAdmin: vi.fn(),
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/desktop-update-command-service", () => ({
  createDesktopUpdateCommand: mocks.createCommand,
  listDeviceUpdateCommands: mocks.listCommands,
}));

import { POST } from "./route";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const DEVICE_ID = "33333333-3333-4333-8333-333333333333";

function request(body: unknown) {
  return new NextRequest("https://example.test/api/platform/updates/commands", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function setSession(recentAuthAt: number) {
  mocks.requireCapability.mockResolvedValue({
    session: { padmin: "admin-1", role: "owner", recentAuthAt },
    error: null,
  });
}

const FRESH = () => Math.floor(Date.now() / 1000);
const STALE = () => Math.floor(Date.now() / 1000) - 60 * 60;

const validBody = {
  businessId: BUSINESS_ID,
  siteDeviceId: DEVICE_ID,
  command: "recheck",
  reason: "بررسی پس از رفع خطای شبکه",
  idempotencyKey: "idem-12345678",
  ttlMinutes: 60,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/platform/updates/commands", () => {
  it("requires recent authentication before queueing or auditing a device command", async () => {
    setSession(STALE());
    const response = await POST(request(validBody));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "recent_auth_required" });
    expect(mocks.createCommand).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("queues a guarded recheck command with expiry, idempotency key and audit", async () => {
    setSession(FRESH());
    mocks.createCommand.mockResolvedValue({
      id: "cmd-1", sequence: 3, command: "recheck", status: "queued",
      expires_at: "2026-12-31T01:00:00.000Z",
    });
    const response = await POST(request(validBody));
    expect(response.status).toBe(201);
    expect((await response.json()).command.id).toBe("cmd-1");
    expect(mocks.createCommand).toHaveBeenCalledWith(expect.objectContaining({
      businessId: BUSINESS_ID,
      siteDeviceId: DEVICE_ID,
      command: "recheck",
      idempotencyKey: "idem-12345678",
      reason: validBody.reason,
      adminId: "admin-1",
      expiresAt: expect.any(Date),
    }));
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "desktop_update_command.request",
      businessId: BUSINESS_ID,
      entityId: DEVICE_ID,
    }));
  });

  it("rejects install/restart commands that the backend does not support", async () => {
    setSession(FRESH());
    const response = await POST(request({ ...validBody, command: "install_now" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_target" });
    expect(mocks.createCommand).not.toHaveBeenCalled();
  });

  it("reports a missing or revoked active device distinctly", async () => {
    setSession(FRESH());
    mocks.createCommand.mockResolvedValue(null);
    const response = await POST(request(validBody));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "active_device_not_found" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
