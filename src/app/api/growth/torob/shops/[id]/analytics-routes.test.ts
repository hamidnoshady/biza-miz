import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { query } from "@/lib/db";
import * as analytics from "@/lib/torob/analytics-service";
import { GET as clicks } from "./clicks/route";
import { GET as reports } from "./price-reports/route";

vi.mock("@/lib/auth", () => ({ withTenantScope: (handler: unknown) => handler, requirePermission: vi.fn() }));
vi.mock("@/lib/db", () => ({ query: vi.fn() }));
const fetchMock = vi.fn<typeof fetch>();
const context = { params: Promise.resolve({ id: "merchant" }) };
const req = (search = "") => new NextRequest(`https://tenant.example/api/growth/torob/shops/merchant/${search}`);
const row = { id: "merchant", business_id: "tenant-a", domain: "merchant.test", enabled: true, authorization_state: "authorized", auth_mode: "partner" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("TOROB_PARTNER_TOKEN", "fixture-only");
  vi.stubEnv("TOROB_SHOP_API_BASE_URL", "https://provider.test/v1/");
  vi.mocked(requirePermission).mockResolvedValue({ session: { businessId: "tenant-a" }, error: null } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each([["clicks", clicks, "?date=2026-01-01"], ["price-reports", reports, ""]] as const)("%s read guard", (_, get, search) => {
  it("denies a missing torob.view permission before a shop lookup", async () => {
    vi.mocked(requirePermission).mockResolvedValue({ error: NextResponse.json({}, { status: 403 }) } as never);
    expect((await get(req(search), context)).status).toBe(403);
    expect(requirePermission).toHaveBeenCalledWith(PERMISSIONS.torobView);
    expect(query).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("only looks up the session's tenant and shop together; a miss is an uncached 404", async () => {
    vi.mocked(query).mockResolvedValue({ rows: [] } as never);
    const response = await get(req(search), context);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("WHERE id = $1 AND business_id = $2"), ["merchant", "tenant-a"]);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "shop_not_found" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an attempt to pick another tenant", async () => {
    const response = await get(req(`${search || "?"}&businessId=other`), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_request" });
    expect(query).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

it("exposes a real empty page privately, never as cached merchant data", async () => {
  vi.mocked(query).mockResolvedValue({ rows: [row] } as never);
  fetchMock.mockResolvedValueOnce(Response.json({ count: 0, unanswered_count: 0, results: [] }));
  const response = await reports(req(), context);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject({ state: "available", data: { count: 0, unansweredCount: 0 } });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("surfaces provider throttling as 429 with no invented count", async () => {
  vi.spyOn(analytics, "readTorobClickAnalytics").mockResolvedValueOnce({
    state: "unavailable", error: "rate_limited", checkedAt: "2026-10-01T12:00:00Z", data: null,
  });
  const response = await clicks(req("?date=2026-10-01"), context);
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ state: "unavailable", error: "rate_limited", data: null });
});

it("redacts internal errors without logging the tenant's secrets to the response", async () => {
  vi.mocked(query).mockRejectedValueOnce(new Error("fixture-only internal SQL"));
  const response = await reports(req(), context);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "unavailable" });
  expect(fetchMock).not.toHaveBeenCalled();
});
