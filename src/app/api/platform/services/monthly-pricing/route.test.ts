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

describe("platform prepaid service offers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireCapability.mockResolvedValue({ session: { padmin: "admin" } });
  });

  it("reads the current one-month offer by default for the requested service", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const response = await GET(new NextRequest(
      "https://example.test/api/platform/services/monthly-pricing?kind=app&key=website",
    ));
    expect(await response.json()).toEqual({ price: null });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("term_months = $3"), ["app", "website", 1]);
  });

  it("reads a term-specific offer and includes its term in the response", async () => {
    const offer = {
      id: "offer-3", termMonths: 3, version: 2, priceRial: "18000000", published: true,
      independentApp: false, effectiveFrom: "2026-12-01T09:00:00Z",
    };
    query.mockResolvedValueOnce({ rows: [offer] });
    const response = await GET(new NextRequest(
      "https://example.test/api/platform/services/monthly-pricing?kind=app&key=accounting&termMonths=3",
    ));
    expect(await response.json()).toEqual({ price: { ...offer, priceRial: 18_000_000 } });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("term_months = $3"), ["app", "accounting", 3]);
  });

  it("rejects an unknown term before reading an offer", async () => {
    const response = await GET(new NextRequest(
      "https://example.test/api/platform/services/monthly-pricing?kind=app&key=accounting&termMonths=6",
    ));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_term" });
    expect(query).not.toHaveBeenCalled();
  });

  it("requires billing permission and recent authentication", async () => {
    requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    expect((await POST(request(tariff))).status).toBe(403);
    recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await POST(request(tariff))).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects invalid amounts, terms and unknown service keys before writing", async () => {
    expect((await POST(request({ ...tariff, priceRial: "6000000" }))).status).toBe(400);
    expect((await POST(request({ ...tariff, termMonths: 6 }))).status).toBe(400);
    expect((await POST(request({ ...tariff, termMonths: "3" }))).status).toBe(400);
    expect((await POST(request({ ...tariff, key: "unknown" }))).status).toBe(404);
    expect(query).not.toHaveBeenCalled();
  });

  it("refuses a stale price edit before closing or inserting an offer", async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ version: 2 }] });
    const response = await POST(request(tariff));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "price_version_conflict", currentVersion: 2 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining("pg_advisory_xact_lock"), [
      "service_term_offer:app:accounting:1",
    ]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("versions the one-month offer and audits the amount in the same transaction", async () => {
    const effectiveFrom = "2026-11-29 09:00:00.123456+00";
    const previous = {
      id: "old", termMonths: 1, version: 1, priceRial: "5000000", published: true,
      independentApp: false, effectiveFrom: "2026-11-28T09:00:00Z",
    };
    const current = {
      id: "offer", termMonths: 1, version: 2, priceRial: "6000000", published: true,
      independentApp: false, effectiveFrom,
    };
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
      "app", "accounting", 1, effectiveFrom,
    ]);
    expect(query).toHaveBeenNthCalledWith(5, expect.stringContaining("INSERT INTO service_term_offers"), [
      "app", "accounting", 1, 2, 6_000_000, true, effectiveFrom, "admin", false,
    ]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "service.monthly_price.publish",
      entityId: "offer",
      payload: expect.objectContaining({
        termMonths: 1,
        before: { ...previous, priceRial: 5_000_000 },
        after: { ...current, priceRial: 6_000_000 },
      }),
    }), { query });
  });

  it("publishes a three-month prepaid package with its own version stream and audit", async () => {
    const effectiveFrom = "2026-12-01 09:00:00.123456+00";
    const current = {
      id: "offer-3", termMonths: 3, version: 1, priceRial: "18000000", published: true,
      independentApp: false, effectiveFrom,
    };
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ effectiveFrom }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [current] });

    const response = await POST(request({ ...tariff, termMonths: 3, priceRial: 18_000_000 }));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ price: { ...current, priceRial: 18_000_000 } });
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining("pg_advisory_xact_lock"), [
      "service_term_offer:app:accounting:3",
    ]);
    expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining("term_months = $3"), [
      "app", "accounting", 3,
    ]);
    expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining("(term_months = 1) DESC"), [
      "app", "accounting",
    ]);
    expect(query).toHaveBeenNthCalledWith(5, expect.stringContaining("effective_until"), [
      "app", "accounting", 3, effectiveFrom,
    ]);
    expect(query).toHaveBeenNthCalledWith(6, expect.stringContaining("INSERT INTO service_term_offers"), [
      "app", "accounting", 3, 1, 18_000_000, true, effectiveFrom, "admin", false,
    ]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "service.prepaid_term.publish",
      entityId: "offer-3",
      payload: expect.objectContaining({
        termMonths: 3,
        before: null,
        after: { ...current, priceRial: 18_000_000 },
      }),
    }), { query });
  });

  it.each([
    [3, "accounting", 18_000_000],
    [12, "website", 80_000_000],
    [12, "suite", 90_000_000],
  ] as const)(
    "inherits independent-app classification for a first %i-month offer on seeded %s",
    async (termMonths, serviceKey, priceRial) => {
      const kind = serviceKey === "suite" ? "workspace" : "app";
      const effectiveFrom = "2026-12-01 11:00:00.123456+00";
      const current = {
        id: `offer-${kind}-${serviceKey}-${termMonths}`,
        termMonths,
        version: 1,
        priceRial: String(priceRial),
        published: true,
        independentApp: true,
        effectiveFrom,
      };
      query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ independentApp: true }] })
        .mockResolvedValueOnce({ rows: [{ effectiveFrom }] })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [current] });

      const response = await POST(request({
        kind,
        key: serviceKey,
        termMonths,
        priceRial,
        expectedVersion: 0,
        published: true,
      }));
      expect(response.status).toBe(201);
      expect(query).toHaveBeenNthCalledWith(3, expect.stringContaining("(term_months = 1) DESC"), [
        kind, serviceKey,
      ]);
      expect(query).toHaveBeenNthCalledWith(6, expect.stringContaining("INSERT INTO service_term_offers"), [
        kind, serviceKey, termMonths, 1, priceRial, true, effectiveFrom, "admin", true,
      ]);
      expect(audit).toHaveBeenCalledWith(expect.objectContaining({
        action: "service.prepaid_term.publish",
        payload: expect.objectContaining({ termMonths, before: null }),
      }), { query });
    },
  );

  it("revisions a published twelve-month package while preserving independent-app classification", async () => {
    const effectiveFrom = "2026-12-01 10:00:00.654321+00";
    const previous = {
      id: "old-12", termMonths: 12, version: 1, priceRial: "200000000", published: true,
      independentApp: true, effectiveFrom: "2026-11-01T09:00:00Z",
    };
    const current = {
      id: "offer-12", termMonths: 12, version: 2, priceRial: "220000000", published: true,
      independentApp: true, effectiveFrom,
    };
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [previous] })
      .mockResolvedValueOnce({ rows: [{ effectiveFrom }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [current] });

    const response = await POST(request({
      ...tariff,
      termMonths: 12,
      priceRial: 220_000_000,
      expectedVersion: 1,
    }));
    expect(response.status).toBe(201);
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining("pg_advisory_xact_lock"), [
      "service_term_offer:app:accounting:12",
    ]);
    expect(query).toHaveBeenNthCalledWith(5, expect.stringContaining("INSERT INTO service_term_offers"), [
      "app", "accounting", 12, 2, 220_000_000, true, effectiveFrom, "admin", true,
    ]);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "service.prepaid_term.publish",
      payload: expect.objectContaining({
        termMonths: 12,
        before: { ...previous, priceRial: 200_000_000 },
        after: { ...current, priceRial: 220_000_000 },
      }),
    }), { query });
  });
});
