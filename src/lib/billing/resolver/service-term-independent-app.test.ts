import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  serviceTariffAt: vi.fn(),
  offerIndependentApp: true,
  policyIndependentApps: true,
}));

vi.mock("@/lib/db", () => ({
  query: mocks.query,
  withTenant: async (_businessId: string, run: () => unknown) => run(),
  withTenantTransaction: async (_businessId: string, run: (client: unknown) => unknown) =>
    run({ query: mocks.query }),
  withoutTenantScope: async (_reason: string, run: () => unknown) => run(),
  withoutTenantScopeTransaction: async (_reason: string, run: (client: unknown) => unknown) =>
    run({ query: mocks.query }),
}));
vi.mock("@/lib/service-activation/pricing-service", () => ({
  serviceTariffAt: mocks.serviceTariffAt,
}));

import { quoteServiceTerm } from "./service";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.offerIndependentApp = true;
  mocks.policyIndependentApps = true;
  mocks.serviceTariffAt.mockResolvedValue(null);
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes("FROM service_term_offers")) {
      const term = Number(params?.[2]);
      return {
        rows: [{
          id: `offer-${term}`,
          term_months: term,
          price_rial: term === 3 ? "15000000" : "60000000",
          version: 1,
          effective_from: "2026-01-01T00:00:00.000Z",
          independent_app: mocks.offerIndependentApp,
        }],
      };
    }
    if (sql.includes("FROM businesses")) return { rows: [{ plan: "free" }] };
    if (sql.includes("FROM business_commercial_policies")) {
      return {
        rows: [{
          policy_version: 1,
          independent_apps: mocks.policyIndependentApps,
          enrolled_at: "2026-01-01T00:00:00.000Z",
        }],
      };
    }
    if (sql.includes("FROM business_wallets")) return { rows: [{ balance_rial: "500000000" }] };
    return { rows: [] };
  });
});

describe("canonical prepaid quote for first independent-app term offers", () => {
  it.each([
    [3, "app", "accounting"],
    [12, "app", "accounting"],
    [3, "app", "website"],
    [12, "app", "website"],
    [3, "workspace", "suite"],
    [12, "workspace", "suite"],
  ] as const)(
    "keeps a %i-month first offer standalone-sellable for seeded %s:%s",
    async (termMonths, kind, key) => {
      const quote = await quoteServiceTerm({
        businessId: BUSINESS,
        identity: { kind, key },
        termMonths,
        at: "2026-12-02T00:00:00.000Z",
      });
      expect(quote.ok).toBe(true);
      expect(quote.refusal).toBeNull();
      expect(quote.offer).toMatchObject({ termMonths, independentApp: true });
      expect(quote.totals.termRial).toBeGreaterThan(0);
    },
  );

  it("still refuses standalone purchase when the offer lacks independent-app coverage", async () => {
    mocks.offerIndependentApp = false;
    const quote = await quoteServiceTerm({
      businessId: BUSINESS,
      identity: { kind: "app", key: "accounting" },
      termMonths: 3,
      at: "2026-12-02T00:00:00.000Z",
    });
    expect(quote.ok).toBe(false);
    expect(quote.refusal).toBe("no_activation");
  });
});
