import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  requireCapability: vi.fn(),
  readOverview: vi.fn(),
  readHistory: vi.fn(),
  writePolicy: vi.fn(),
  listReleases: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformAdmin: mocks.requireAdmin,
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/desktop-update-policy-service", () => ({
  readBusinessPolicyOverview: mocks.readOverview,
  readDesktopUpdatePolicyHistory: mocks.readHistory,
  writeDesktopUpdatePolicy: mocks.writePolicy,
}));
vi.mock("@/lib/desktop-release-service", () => ({
  listDesktopReleases: mocks.listReleases,
}));

import { GET, PUT } from "./route";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const RELEASE_ID = "22222222-2222-4222-8222-222222222222";

function putRequest(body: unknown) {
  return new NextRequest("https://example.test/api/platform/updates/policy", {
    method: "PUT",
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
  target: { scope: "business", businessId: BUSINESS_ID },
  set: { hold: true },
  clear: [],
  reason: "توقف اضطراری برای بررسی",
  expectedVersion: 4,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/platform/updates/policy", () => {
  beforeEach(() => {
    mocks.requireAdmin.mockResolvedValue({ session: { padmin: "admin-1" }, error: null });
  });

  it("returns policy layers plus recent audit history", async () => {
    mocks.readOverview.mockResolvedValue({ platform: { scope: "platform", patch: {}, version: 0 }, layers: [] });
    mocks.readHistory.mockResolvedValue([{ id: "1", reason: "کاناری" }]);
    const response = await GET(new NextRequest(
      `https://example.test/api/platform/updates/policy?businessId=${BUSINESS_ID}`,
    ));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      platform: { scope: "platform", patch: {}, version: 0 },
      layers: [],
      history: [{ id: "1", reason: "کاناری" }],
    });
    expect(mocks.readHistory).toHaveBeenCalledWith(BUSINESS_ID);
  });

  it("rejects a non-UUID business id before reading", async () => {
    const response = await GET(new NextRequest("https://example.test/api/platform/updates/policy?businessId=nope"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_business" });
    expect(mocks.readOverview).not.toHaveBeenCalled();
  });
});

describe("PUT /api/platform/updates/policy", () => {
  it("requires recent authentication before writing or auditing", async () => {
    setSession(STALE());
    const response = await PUT(putRequest(validBody));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "recent_auth_required" });
    expect(mocks.writePolicy).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("writes with optimistic version, audit before/after and returns the layer", async () => {
    setSession(FRESH());
    const layer = { scope: "business", patch: { hold: true }, version: 5, reason: validBody.reason, updatedAt: "2026-12-31T00:00:00.000Z" };
    mocks.writePolicy.mockResolvedValue({ ok: true, layer, before: { hold: false } });
    const response = await PUT(putRequest(validBody));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ layer });
    expect(mocks.writePolicy).toHaveBeenCalledWith({
      target: validBody.target,
      set: { hold: true },
      clear: [],
      reason: validBody.reason,
      adminId: "admin-1",
      expectedVersion: 4,
    });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      adminId: "admin-1",
      businessId: BUSINESS_ID,
      action: "desktop_update_policy.write",
      entityId: "business:5",
    }));
  });

  it("returns 409 when the layer moved since the operator read it", async () => {
    setSession(FRESH());
    mocks.writePolicy.mockResolvedValue({ ok: false, error: "version_conflict" });
    const response = await PUT(putRequest(validBody));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "version_conflict" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses an unknown pinned release instead of saving a silent no-op", async () => {
    setSession(FRESH());
    mocks.listReleases.mockResolvedValue([]);
    const response = await PUT(putRequest({
      ...validBody,
      set: { targetReleaseId: RELEASE_ID },
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "release_not_found" });
    expect(mocks.writePolicy).not.toHaveBeenCalled();
  });
});
