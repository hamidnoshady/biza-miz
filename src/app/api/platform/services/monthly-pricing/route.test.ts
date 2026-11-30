import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { audit, query, requireCapability, recentAuth } = vi.hoisted(() => ({
  audit: vi.fn(),
  query: vi.fn(),
  requireCapability: vi.fn(),
  recentAuth: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  withoutTenantScopeTransaction: (_reason: string, run: (client: { query: typeof query }) => unknown) =>
    run({ query }),
}));
vi.mock("@/lib/platform-auth", () => ({
  platformAudit: audit,
  requirePlatformCapability: requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: recentAuth }));

import { GET, POST } from "./route";

const tariff = {
  kind: "app", key: "accounting", priceRial: 6_000_000, expectedVersion: 0, published: true,
};

function request(body: unknown) {
  return new NextRequest("https://example.test/api/platform/services/monthly-pricing", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("platform monthly service price", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireCapability.mockResolvedValue({ session: { padmin: "admin" } });
  });

  it("reads only the current version for the requested service", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const response = await GET(new NextRequest(
      "https://example.test/api/platform/services/monthly-pricing?kind=app&key=website",
    ));
    expect(await response.json()).toEqual({ price: null });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("term_months = 1"), ["app", "website"]);
  });

  it("requires billing permission and recent authentication", async () => {
    requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    expect((await POST(request(tariff))).status).toBe(403);
    recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await POST(request(tariff))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects invalid amounts and unknown service keys before writing", async () => {
    expect((await POST(request({ ...tariff, priceRial: "6000000" }))).status).toBe(400);
    expect((await POST(request({ ...tariff, key: "unknown" }))).status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses a stale price edit before closing or inserting an offer", async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ version: 2 }] });
    const response = await POST(request(tariff));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "price_version_conflict", currentVersion: 2 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(audit).not.toHaveBeenCalled();
  });

  it("versions the one-month offer and audits the amount in the same transaction", async () => {
    const effectiveFrom = "2026-11-29 09:00:00.123456+00";
    const previous = {
      id: "old", version: 1, priceRial: "5000000", published: true,
      effectiveFrom: "2026-11-28T09:00:00Z",
    };
    const current = { id: "offer", version: 2, priceRial: "6000000", published: true, effectiveFrom };
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [previous] })
      .mockResolvedValueOnce({ rows: [{ effectiveFrom }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [current] });

    const response = await POST(request({ ...tariff, expectedVersion: 1 }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ price: { ...current, priceRial: 6_000_000 } });
    expect(query).toHaveBeenNthCalledWith(4, expect.stringContaining("effective_until"), [
      "app", "accounting", effectiveFrom,
    ]);
    expect(query).toHaveBeenNthCalledWith(5, expect.stringContaining("INSERT INTO service_term_offers"), [
      "app", "accounting", 2, 6_000_000, true, effectiveFrom, "admin", false,
    ]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      entityId: "offer",
      payload: expect.objectContaining({
        before: { ...previous, priceRial: 5_000_000 },
        after: { ...current, priceRial: 6_000_000 },
      }),
    }), { query });
  });
});
