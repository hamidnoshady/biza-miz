import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

/**
 * Issue #1578 — the Superadmin business-type visibility write.
 *
 * The route is only a guard and a translator: `signup.manage` is enforced
 * server-side, and the service owns validation, atomicity, the empty-catalogue
 * rule and the audit rows.
 */
const mocks = vi.hoisted(() => ({
  requirePlatformCapability: vi.fn(),
  saveSignupIndustryVisibility: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  withPlatformScope: (handler: unknown) => handler,
  requirePlatformCapability: mocks.requirePlatformCapability,
}));

vi.mock("@/lib/iam/signup-industries-service", () => ({
  saveSignupIndustryVisibility: mocks.saveSignupIndustryVisibility,
}));

import { PUT } from "./route";

const admin = { padmin: "22222222-2222-4222-8222-222222222222" };
const catalog = { industries: [], total: 0, visible: 0, readable: true };

function put(body: unknown): NextRequest {
  return new NextRequest("http://test.local/api/platform/signup/industries", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.saveSignupIndustryVisibility.mockResolvedValue({ ok: true, catalog });
});

describe("PUT /api/platform/signup/industries", () => {
  it("requires signup.manage and refuses without it", async () => {
    const forbidden = NextResponse.json({ error: "forbidden" }, { status: 403 });
    mocks.requirePlatformCapability.mockResolvedValue({ session: null, error: forbidden });

    const res = await PUT(put({ updates: [{ industry: "watch", visible: false }] }));
    expect(res.status).toBe(403);
    expect(mocks.requirePlatformCapability).toHaveBeenCalledWith("signup.manage");
    expect(mocks.saveSignupIndustryVisibility).not.toHaveBeenCalled();
  });

  it("passes the validated batch and the acting admin to the service and returns the catalog", async () => {
    mocks.requirePlatformCapability.mockResolvedValue({ session: admin, error: null });
    const updates = [
      { industry: "watch", visible: false },
      { industry: "jewelry", visible: true },
    ];

    const res = await PUT(put({ updates }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.saveSignupIndustryVisibility).toHaveBeenCalledWith(updates, admin.padmin);
    expect(body).toEqual({ ok: true, industries: catalog });
  });

  it("maps the empty-catalogue refusal to 409", async () => {
    mocks.requirePlatformCapability.mockResolvedValue({ session: admin, error: null });
    mocks.saveSignupIndustryVisibility.mockResolvedValue({
      ok: false,
      error: "no_visible_industries",
    });

    const res = await PUT(put({ updates: [{ industry: "watch", visible: false }] }));
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: "no_visible_industries" });
  });

  it("maps validation failures to 400", async () => {
    mocks.requirePlatformCapability.mockResolvedValue({ session: admin, error: null });
    mocks.saveSignupIndustryVisibility.mockResolvedValue({ ok: false, error: "no_updates" });

    const res = await PUT(put({ updates: [] }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: "no_updates" });
  });

  it("rejects malformed JSON without calling the service", async () => {
    mocks.requirePlatformCapability.mockResolvedValue({ session: admin, error: null });

    const res = await PUT(put("{"));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: "bad_request" });
    expect(mocks.saveSignupIndustryVisibility).not.toHaveBeenCalled();
  });
});
