import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  requireCapability: vi.fn(),
  updateRollout: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/desktop-release-service", () => ({
  updateDesktopReleaseRollout: mocks.updateRollout,
}));

import { PATCH } from "./route";

const RELEASE_ID = "22222222-2222-4222-8222-222222222222";

function request(body: unknown) {
  return new NextRequest(`https://example.test/api/platform/updates/releases/${RELEASE_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({ id: RELEASE_ID }) };

function setSession(recentAuthAt: number) {
  mocks.requireCapability.mockResolvedValue({
    session: { padmin: "admin-1", role: "owner", recentAuthAt },
    error: null,
  });
}

const FRESH = () => Math.floor(Date.now() / 1000);
const STALE = () => Math.floor(Date.now() / 1000) - 60 * 60;

const pilot = { status: "published", rolloutState: "pilot", rolloutPercentage: 5 };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/platform/updates/releases/[id]", () => {
  it("requires recent authentication before changing release rollout", async () => {
    setSession(STALE());
    const response = await PATCH(request(pilot), context);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "recent_auth_required" });
    expect(mocks.updateRollout).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("advances a release to the guarded pilot stage and audits the rollout", async () => {
    setSession(FRESH());
    const release = { id: RELEASE_ID, status: "published", rolloutState: "pilot", rolloutPercentage: 5 };
    mocks.updateRollout.mockResolvedValue(release);
    const response = await PATCH(request(pilot), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ release });
    expect(mocks.updateRollout).toHaveBeenCalledWith(RELEASE_ID, pilot);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "desktop_release.rollout.update",
      entityId: RELEASE_ID,
      payload: { status: "published", rolloutState: "pilot", rolloutPercentage: 5 },
    }));
  });

  it("refuses an out-of-band pilot percentage before touching the release", async () => {
    setSession(FRESH());
    const response = await PATCH(request({ ...pilot, rolloutPercentage: 60 }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_rollout_percentage" });
    expect(mocks.updateRollout).not.toHaveBeenCalled();
  });

  it("returns not_found for a missing release", async () => {
    setSession(FRESH());
    mocks.updateRollout.mockResolvedValue(null);
    const response = await PATCH(request(pilot), context);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
