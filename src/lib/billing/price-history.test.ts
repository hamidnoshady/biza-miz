import { beforeEach, describe, expect, it, vi } from "vitest";
import { monthWindow } from "./resolver/calendar";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("../db", () => ({ query: mocks.query }));

import {
  parseServiceIdentityKey,
  readPriceHistory,
  validatePriceHistoryQuery,
} from "./price-history";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const NOW_ISO = NOW.toISOString();

function assertSelectOnly(sql: string) {
  expect(sql.trim().startsWith("SELECT")).toBe(true);
  expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockResolvedValue({ rows: [] });
});

describe("price-history query validation", () => {
  it("accepts canonical target types, trims keys and validates service terms", () => {
    expect(validatePriceHistoryQuery({ targetType: "plan", targetKey: " pro " })).toEqual({
      ok: true,
      value: { targetType: "plan", targetKey: "pro" },
    });
    expect(
      validatePriceHistoryQuery({
        targetType: "service_term",
        targetKey: "app:accounting",
        termMonths: "12",
      }),
    ).toEqual({
      ok: true,
      value: { targetType: "service_term", targetKey: "app:accounting", termMonths: 12 },
    });
    expect(parseServiceIdentityKey("app:accounting")).toEqual({ kind: "app", key: "accounting" });
  });

  it("rejects unknown types, empty keys, malformed services and invalid terms", () => {
    expect(validatePriceHistoryQuery({ targetType: "x", targetKey: "pro" })).toEqual({
      ok: false,
      error: "invalid_target_type",
    });
    expect(validatePriceHistoryQuery({ targetType: "plan", targetKey: "  " })).toEqual({
      ok: false,
      error: "invalid_target_key",
    });
    expect(validatePriceHistoryQuery({ targetType: "service", targetKey: "accounting" })).toEqual({
      ok: false,
      error: "invalid_service",
    });
    expect(
      validatePriceHistoryQuery({
        targetType: "service_term",
        targetKey: "app:accounting",
        termMonths: "6",
      }),
    ).toEqual({ ok: false, error: "invalid_term" });
  });
});

describe("readPriceHistory", () => {
  it("returns current/historical plan versions and only carrying customer businesses", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM billing_price_versions")) {
        return {
          rows: [
            {
              id: "v2",
              version: 2,
              unit: "month",
              unit_amount_rial: "2500000",
              unit_size: "1",
              effective_from: "2026-12-01T00:00:00.000Z",
              effective_until: null,
              metadata: {},
            },
            {
              id: "v1",
              version: 1,
              unit: "month",
              unit_amount_rial: "2000000",
              unit_size: "1",
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: "2026-12-01T00:00:00.000Z",
              metadata: {},
            },
          ],
        };
      }
      if (sql.includes("FROM businesses b")) {
        return {
          rows: [
            {
              id: "b-active",
              name: "فعال",
              status: "active",
              current_period_end: "2027-01-15T00:00:00.000Z",
              cancel_at_period_end: false,
              auto_renew: false,
              grace_end: null,
              trial_end: null,
            },
            {
              id: "b-cancelled",
              name: "لغوشده",
              status: "cancelled",
              current_period_end: "2027-01-15T00:00:00.000Z",
              cancel_at_period_end: false,
              auto_renew: false,
              grace_end: null,
              trial_end: null,
            },
            {
              id: "b-legacy",
              name: "قدیمی",
              status: null,
              current_period_end: null,
              cancel_at_period_end: null,
              auto_renew: null,
              grace_end: null,
              trial_end: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const result = await readPriceHistory({ targetType: "plan", targetKey: "pro", now: NOW });
    expect(result.readOnly).toBe(true);
    expect(result.asOf).toBe(NOW_ISO);
    expect(result.versions.map((v) => [v.id, v.current, v.inForce, v.open])).toEqual([
      ["v2", true, true, true],
      ["v1", false, false, false],
    ]);
    expect(result.current).toMatchObject({ id: "v2", amountRial: 2_500_000 });
    expect(result.affected.basis).toBe("plan_subscription");
    expect(result.affected.totalBusinesses).toBe(2);
    expect(result.affected.businesses.map((b) => b.businessId)).toEqual(["b-active", "b-legacy"]);
    expect(result.affected.caveats).toContain("read_only_no_writes");
  });

  it("returns meter versions and current-Tehran-month usage businesses", async () => {
    const window = monthWindow(NOW);
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM billing_price_versions")) {
        return {
          rows: [
            {
              id: "m1",
              version: 1,
              unit: "segment",
              unit_amount_rial: "1500",
              unit_size: "1",
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: null,
              metadata: {},
            },
          ],
        };
      }
      if (sql.includes("FROM billing_usage_events e")) {
        expect(params).toEqual([
          "messaging.sms_segment",
          window.startUtc.toISOString(),
          window.nextStartUtc.toISOString(),
          501,
        ]);
        return {
          rows: [
            { id: "b1", name: "الف", quantity: "120", events: "3" },
            { id: "b2", name: "ب", quantity: "50", events: "1" },
          ],
        };
      }
      return { rows: [] };
    });

    const result = await readPriceHistory({
      targetType: "meter",
      targetKey: "messaging.sms_segment",
      now: NOW,
    });
    expect(result.target.label).toBe("قطعه پیامک");
    expect(result.versions[0]).toMatchObject({ id: "m1", current: true, amountRial: 1500 });
    expect(result.affected.basis).toBe("meter_usage_current_month");
    expect(result.affected.businesses).toEqual([
      expect.objectContaining({
        businessId: "b1",
        usageQuantity: 120,
        usageEvents: 3,
      }),
      expect.objectContaining({
        businessId: "b2",
        usageQuantity: 50,
        usageEvents: 1,
      }),
    ]);
  });

  it("returns service tariff history and groups non-purged activations by business", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM service_price_schedules")) {
        return {
          rows: [
            {
              id: "s2",
              version: 2,
              setup_mode: "hour_equivalent",
              setup_fixed_rial: "0",
              setup_equivalent_hours: "168",
              hourly_rate_rial: "150000",
              published: false,
              effective_from: "2027-01-01T00:00:00.000Z",
              effective_until: null,
              note: "draft",
            },
            {
              id: "s1",
              version: 1,
              setup_mode: "fixed",
              setup_fixed_rial: "400000",
              setup_equivalent_hours: "0",
              hourly_rate_rial: "120000",
              published: true,
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: "2027-01-01T00:00:00.000Z",
              note: null,
            },
          ],
        };
      }
      if (sql.includes("FROM business_service_activations a")) {
        return {
          rows: [
            {
              business_id: "b1",
              business_name: "الف",
              activation_id: "a1",
              state: "active",
              setup_paid: true,
              has_open_interval: true,
            },
            {
              business_id: "b1",
              business_name: "الف",
              activation_id: "a2",
              state: "suspended_insufficient_credit",
              setup_paid: false,
              has_open_interval: false,
            },
            {
              business_id: "b2",
              business_name: "ب",
              activation_id: "a3",
              state: "disabled_retained",
              setup_paid: true,
              has_open_interval: false,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const result = await readPriceHistory({
      targetType: "service",
      targetKey: "app:accounting",
      now: NOW,
    });
    expect(result.versions.map((v) => [v.id, v.current, v.published])).toEqual([
      ["s2", false, false],
      ["s1", true, true],
    ]);
    expect(result.current).toMatchObject({ id: "s1", setupFixedRial: 400_000, hourlyRateRial: 120_000 });
    expect(result.affected.businesses[0]).toMatchObject({
      businessId: "b1",
      activationStates: ["active", "suspended_insufficient_credit"],
      setupPaid: true,
      hasOpenInterval: true,
    });
    expect(result.affected.totalBusinesses).toBe(2);
  });

  it("returns prepaid term offer history and active-term businesses", async () => {
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM service_term_offers")) {
        expect(params).toEqual(["app", "accounting", 3]);
        return {
          rows: [
            {
              id: "t1",
              version: 1,
              term_months: 3,
              price_rial: "15000000",
              published: true,
              independent_app: true,
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: null,
              note: null,
            },
          ],
        };
      }
      if (sql.includes("FROM business_service_terms t")) {
        expect(params?.[3]).toBe(NOW_ISO);
        return {
          rows: [
            {
              business_id: "b1",
              business_name: "الف",
              term_months: 3,
              price_rial: "15000000",
              price_version: 1,
              period_end: "2027-02-01T00:00:00.000Z",
              auto_renew: true,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const result = await readPriceHistory({
      targetType: "service_term",
      targetKey: "app:accounting",
      termMonths: 3,
      now: NOW,
    });
    expect(result.target).toMatchObject({
      type: "service_term",
      key: "app:accounting",
      termMonths: 3,
    });
    expect(result.versions[0]).toMatchObject({
      id: "t1",
      current: true,
      termMonths: 3,
      independentApp: true,
      amountRial: 15_000_000,
    });
    expect(result.affected.basis).toBe("service_term_active");
    expect(result.affected.businesses[0].activeTerm).toMatchObject({
      termMonths: 3,
      priceRial: 15_000_000,
      priceVersion: 1,
      autoRenew: true,
    });
  });

  it("uses the plan prefix of a capability/addon target for the affected-business preview", async () => {
    mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM billing_price_versions")) {
        expect(params).toEqual(["capability", "pro:advanced_reports"]);
        return {
          rows: [
            {
              id: "c1",
              version: 1,
              unit: "month",
              unit_amount_rial: "500000",
              unit_size: "1",
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: null,
              metadata: { planKey: "pro", featureKey: "advanced_reports" },
            },
          ],
        };
      }
      if (sql.includes("FROM businesses b")) {
        expect(params?.[0]).toBe("pro");
        return {
          rows: [
            {
              id: "b1",
              name: "الف",
              status: "active",
              current_period_end: "2027-01-15T00:00:00.000Z",
              cancel_at_period_end: false,
              auto_renew: true,
              grace_end: null,
              trial_end: null,
            },
          ],
        };
      }
      return { rows: [] };
    });

    const result = await readPriceHistory({
      targetType: "capability",
      targetKey: "pro:advanced_reports",
      now: NOW,
    });
    expect(result.versions[0]).toMatchObject({
      id: "c1",
      current: true,
      metadata: { planKey: "pro", featureKey: "advanced_reports" },
    });
    expect(result.affected.businesses.map((b) => b.businessId)).toEqual(["b1"]);
  });

  it("marks a scheduled future version as not current and an unpublished draft as not current", async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM billing_price_versions")) {
        return {
          rows: [
            {
              id: "future",
              version: 2,
              unit: "month",
              unit_amount_rial: "3000000",
              unit_size: "1",
              effective_from: "2027-01-01T00:00:00.000Z",
              effective_until: null,
              metadata: {},
            },
            {
              id: "old",
              version: 1,
              unit: "month",
              unit_amount_rial: "2000000",
              unit_size: "1",
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: "2027-01-01T00:00:00.000Z",
              metadata: {},
            },
          ],
        };
      }
      return { rows: [] };
    });
    const plan = await readPriceHistory({ targetType: "plan", targetKey: "pro", now: NOW });
    expect(plan.current?.id).toBe("old");
    expect(plan.versions.find((v) => v.id === "future")?.inForce).toBe(false);

    mocks.query.mockImplementation(async (sql: string) => {
      assertSelectOnly(sql);
      if (sql.includes("FROM service_price_schedules")) {
        return {
          rows: [
            {
              id: "draft",
              version: 1,
              setup_mode: "fixed",
              setup_fixed_rial: "0",
              setup_equivalent_hours: "0",
              hourly_rate_rial: "0",
              published: false,
              effective_from: "2026-01-01T00:00:00.000Z",
              effective_until: null,
              note: null,
            },
          ],
        };
      }
      return { rows: [] };
    });
    const service = await readPriceHistory({
      targetType: "service",
      targetKey: "app:accounting",
      now: NOW,
    });
    expect(service.current).toBeNull();
    expect(service.versions[0]).toMatchObject({ inForce: true, current: false, published: false });
  });
});
