import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  requireAdmin: vi.fn(),
  requireCapability: vi.fn(),
  createRelease: vi.fn(),
  fleet: vi.fn(),
  validate: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformAdmin: mocks.requireAdmin,
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/desktop-release-service", () => ({
  createDesktopRelease: mocks.createRelease,
  desktopFleetCompliance: mocks.fleet,
  validateDesktopReleaseInput: mocks.validate,
}));

import { GET, POST } from "./route";

function request(body: unknown) {
  return new NextRequest("https://example.test/api/platform/updates", {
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

const release = {
  id: "22222222-2222-4222-8222-222222222222",
  version: "1.2.0",
  buildCommit: "abcdef0",
  buildId: "build-1",
  channel: "stable",
  status: "draft",
  rolloutState: "internal",
  rolloutPercentage: 0,
  installer: { sha256: "a".repeat(64), expectedPublisherThumbprint: "A".repeat(40) },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/platform/updates", () => {
  it("returns the fleet only after a platform admin guard passes", async () => {
    mocks.requireAdmin.mockResolvedValue({ session: { padmin: "admin-1" }, error: null });
    mocks.fleet.mockResolvedValue({ devices: [], releases: [], summary: { installations: 0 } });
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ devices: [], releases: [], summary: { installations: 0 } });
  });
});

describe("POST /api/platform/updates", () => {
  it("requires recent authentication before registering a release", async () => {
    setSession(STALE());
    const response = await POST(request({ version: "1.2.0" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "recent_auth_required" });
    expect(mocks.validate).not.toHaveBeenCalled();
    expect(mocks.createRelease).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("registers an internal/0% draft and audits its immutable identity", async () => {
    setSession(FRESH());
    const input = { version: "1.2.0", status: "draft" };
    mocks.validate.mockReturnValue({ ok: true, input });
    mocks.createRelease.mockResolvedValue(release);
    const response = await POST(request(input));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ release });
    expect(mocks.createRelease).toHaveBeenCalledWith(input, "admin-1");
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "desktop_release.create",
      entityId: release.id,
    }));
  });

  it("maps duplicate registration to a conflict without a second audit row", async () => {
    setSession(FRESH());
    mocks.validate.mockReturnValue({ ok: true, input: {} });
    mocks.createRelease.mockRejectedValue(new Error("duplicate key value violates unique constraint"));
    const response = await POST(request({}));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "release_exists" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("returns validation errors before writing", async () => {
    setSession(FRESH());
    mocks.validate.mockReturnValue({ ok: false, error: "invalid_installer_url" });
    const response = await POST(request({}));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_installer_url" });
    expect(mocks.createRelease).not.toHaveBeenCalled();
  });
});
