import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock("@/lib/db", () => ({
  query: mocks.query,
  withTenant: async (_businessId: string, run: () => unknown) => run(),
  withTenantTransaction: vi.fn(),
}));

import { previewCoupon, redeemCouponForQuote, resolveCoupon } from "./coupon-service";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";
const NOW = new Date("2026-12-31T12:00:00.000Z");

function couponRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "coupon-1",
    code: "SPRING",
    discount_kind: "percent",
    percent_basis_points: 1000,
    amount_rial: null,
    min_term_months: 3,
    valid_from: "2026-01-01T00:00:00.000Z",
    valid_until: "2027-01-01T00:00:00.000Z",
    max_redemptions: 10,
    max_redemptions_per_business: 2,
    redeemed_count: 4,
    status: "active",
    ...overrides,
  };
}

interface BusinessUsage {
  used?: number;
  activeUntil?: string | null;
}

function setup(
  row: Record<string, unknown> | null,
  businessUsage: number | BusinessUsage = 0,
  otherBusiness?: { businessId: string; usage: BusinessUsage },
) {
  const primary: BusinessUsage =
    typeof businessUsage === "number" ? { used: businessUsage } : businessUsage;
  mocks.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
    if (sql.includes("FROM billing_coupons")) return { rows: row ? [row] : [] };
    if (sql.includes("FROM billing_coupon_redemptions")) {
      const businessId = String(params[1] ?? "");
      const usage =
        otherBusiness && businessId === otherBusiness.businessId
          ? otherBusiness.usage
          : primary;
      if (sql.includes("status = 'reserved'")) {
        const activeUntil = usage.activeUntil ?? null;
        const cutoff = typeof params[2] === "string" ? Date.parse(params[2]) : 0;
        if (activeUntil && Date.parse(activeUntil) > cutoff) {
          return { rows: [{ reserved_until: activeUntil }] };
        }
        return { rows: [] };
      }
      return { rows: [{ used: String(usage.used ?? 0) }] };
    }
    return { rows: [] };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("resolveCoupon", () => {
  it("resolves an eligible live coupon to its id and quote shape", async () => {
    setup(couponRow(), 1);
    await expect(
      resolveCoupon({ code: " SPRING ", businessId: BUSINESS, termMonths: 3, now: NOW }),
    ).resolves.toEqual({
      ok: true,
      couponId: "coupon-1",
      coupon: { code: "SPRING", kind: "percent", value: 1000 },
    });
  });

  it("keeps canonical refusal codes for term and per-business limits", async () => {
    setup(couponRow(), 0);
    await expect(
      resolveCoupon({ code: "SPRING", businessId: BUSINESS, termMonths: 1, now: NOW }),
    ).resolves.toEqual({ ok: false, error: "coupon_term_not_eligible" });

    setup(couponRow({ max_redemptions_per_business: 1 }), 1);
    await expect(
      resolveCoupon({ code: "SPRING", businessId: BUSINESS, termMonths: 3, now: NOW }),
    ).resolves.toEqual({ ok: false, error: "coupon_already_used" });
  });
});

describe("previewCoupon", () => {
  it("returns live eligibility, term compatibility, expiry and remaining uses without writing", async () => {
    setup(couponRow(), 1);
    const preview = await previewCoupon({
      code: "  SPRING  ",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(preview).toMatchObject({
      code: "SPRING",
      found: true,
      eligible: true,
      refusal: null,
      termMonths: 3,
      minTermMonths: 3,
      termEligible: true,
      status: "active",
      discountKind: "percent",
      percentBasisPoints: 1000,
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2027-01-01T00:00:00.000Z",
      expired: false,
      notYetValid: false,
      maxRedemptions: 10,
      redeemedCount: 4,
      remainingUses: 6,
      maxRedemptionsPerBusiness: 2,
      businessRedeemedCount: 1,
      activeBusinessHold: false,
      activeBusinessHoldUntil: null,
      businessRemainingUses: 1,
      coupon: { code: "SPRING", kind: "percent", value: 1000 },
    });
    expect(
      mocks.query.mock.calls.every(([sql]) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(String(sql))),
    ).toBe(true);
  });

  it("reports term incompatibility while preserving the coupon terms", async () => {
    setup(couponRow(), 1);
    const preview = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 1,
      now: NOW,
    });
    expect(preview).toMatchObject({
      found: true,
      eligible: false,
      refusal: "coupon_term_not_eligible",
      termMonths: 1,
      minTermMonths: 3,
      termEligible: false,
      remainingUses: 6,
      coupon: null,
    });
  });

  it("reports an expired or not-yet-valid coupon with its validity window", async () => {
    setup(couponRow({ valid_until: "2026-12-01T00:00:00.000Z" }), 0);
    const expired = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 12,
      now: NOW,
    });
    expect(expired).toMatchObject({
      eligible: false,
      refusal: "coupon_expired",
      expired: true,
      notYetValid: false,
      validUntil: "2026-12-01T00:00:00.000Z",
    });

    setup(couponRow({ valid_from: "2027-01-01T00:00:00.000Z", valid_until: null }), 0);
    const early = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 12,
      now: NOW,
    });
    expect(early).toMatchObject({
      eligible: false,
      refusal: "coupon_not_yet_valid",
      expired: false,
      notYetValid: true,
      validUntil: null,
    });
  });

  it("reports exhausted global capacity and per-business quota separately", async () => {
    setup(couponRow({ max_redemptions: 5, redeemed_count: 5 }), 0);
    const exhausted = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(exhausted).toMatchObject({
      eligible: false,
      refusal: "coupon_exhausted",
      remainingUses: 0,
      businessRemainingUses: 2,
      coupon: null,
    });

    setup(couponRow({ max_redemptions_per_business: 1 }), 1);
    const usedByBusiness = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(usedByBusiness).toMatchObject({
      eligible: false,
      refusal: "coupon_already_used",
      remainingUses: 6,
      businessRedeemedCount: 1,
      businessRemainingUses: 0,
      coupon: null,
    });
  });

  it("counts an active same-business hold and refuses a new reservation with positive remaining quota", async () => {
    setup(couponRow(), { used: 0, activeUntil: "2027-01-01T00:00:00.000Z" });
    const preview = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(preview).toMatchObject({
      found: true,
      eligible: false,
      refusal: "coupon_already_used",
      maxRedemptionsPerBusiness: 2,
      businessRedeemedCount: 0,
      activeBusinessHold: true,
      activeBusinessHoldUntil: "2027-01-01T00:00:00.000Z",
      businessRemainingUses: 1,
      remainingUses: 6,
      coupon: null,
    });
    const activeHoldSql = mocks.query.mock.calls
      .map(([sql]) => String(sql))
      .filter((sql) => sql.includes("status = 'reserved'"));
    expect(activeHoldSql).toHaveLength(1);
    expect(activeHoldSql[0]).toContain("reserved_until > $3");
    expect(
      mocks.query.mock.calls.every(([sql]) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(String(sql))),
    ).toBe(true);
  });

  it("ignores an expired same-business hold because reservation releases it first", async () => {
    setup(couponRow(), { used: 0, activeUntil: "2026-12-31T11:00:00.000Z" });
    const preview = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(preview).toMatchObject({
      eligible: true,
      refusal: null,
      activeBusinessHold: false,
      activeBusinessHoldUntil: null,
      businessRemainingUses: 2,
      coupon: { code: "SPRING", kind: "percent", value: 1000 },
    });
  });

  it("keeps another business's active hold out of this business's quota and eligibility", async () => {
    const OTHER = "11111111-1111-4111-8111-111111111111";
    setup(
      couponRow(),
      { used: 0, activeUntil: null },
      { businessId: OTHER, usage: { used: 0, activeUntil: "2027-01-01T00:00:00.000Z" } },
    );
    const business = await previewCoupon({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(business).toMatchObject({
      eligible: true,
      refusal: null,
      activeBusinessHold: false,
      activeBusinessHoldUntil: null,
      businessRedeemedCount: 0,
      businessRemainingUses: 2,
    });

    const other = await previewCoupon({
      code: "SPRING",
      businessId: OTHER,
      termMonths: 3,
      now: NOW,
    });
    expect(other).toMatchObject({
      eligible: false,
      refusal: "coupon_already_used",
      activeBusinessHold: true,
      activeBusinessHoldUntil: "2027-01-01T00:00:00.000Z",
      businessRedeemedCount: 0,
      businessRemainingUses: 1,
      coupon: null,
    });
  });

  it("returns a not-found preview without throwing or writing", async () => {
    setup(null, 0);
    const preview = await previewCoupon({
      code: "MISSING",
      businessId: BUSINESS,
      termMonths: 3,
      now: NOW,
    });
    expect(preview).toMatchObject({
      code: "MISSING",
      found: false,
      eligible: false,
      refusal: "coupon_not_found",
      remainingUses: null,
      coupon: null,
    });
  });
});

describe("redeemCouponForQuote capacity boundary", () => {
  it("lets every live hold settle when max_redemptions equals redeemed_count + live holds", async () => {
    let redeemed = 3;
    let holds = 4;
    const maxRedemptions = redeemed + holds;
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("UPDATE billing_coupon_redemptions")) {
          if (holds === 0) return { rows: [] };
          holds -= 1;
          return { rows: [{ id: `redemption-${holds}` }] };
        }
        if (sql.includes("UPDATE billing_coupons")) {
          if (redeemed >= maxRedemptions) return { rows: [] };
          redeemed += 1;
          return { rows: [{ id: "coupon-1" }] };
        }
        return { rows: [] };
      }),
    };

    for (let index = 0; index < 4; index += 1) {
      await expect(
        redeemCouponForQuote(client as never, {
          couponId: "coupon-1",
          quoteId: `quote-${index}`,
          businessId: BUSINESS,
        }),
      ).resolves.toEqual({ ok: true });
    }
    expect(redeemed).toBe(7);
    expect(holds).toBe(0);
  });

  it("refuses the hold that no longer fits once the cap is below redeemed_count + live holds", async () => {
    // 3 already redeemed + 4 live holds but a stale cap of 6: the fourth
    // reservation that was valid when quoted can no longer settle.
    let redeemed = 3;
    let holds = 4;
    const maxRedemptions = 6;
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("UPDATE billing_coupon_redemptions")) {
          if (holds === 0) return { rows: [] };
          holds -= 1;
          return { rows: [{ id: `redemption-${holds}` }] };
        }
        if (sql.includes("UPDATE billing_coupons")) {
          if (redeemed >= maxRedemptions) return { rows: [] };
          redeemed += 1;
          return { rows: [{ id: "coupon-1" }] };
        }
        return { rows: [] };
      }),
    };

    for (let index = 0; index < 3; index += 1) {
      await expect(
        redeemCouponForQuote(client as never, {
          couponId: "coupon-1",
          quoteId: `quote-${index}`,
          businessId: BUSINESS,
        }),
      ).resolves.toEqual({ ok: true });
    }
    await expect(
      redeemCouponForQuote(client as never, {
        couponId: "coupon-1",
        quoteId: "quote-3",
        businessId: BUSINESS,
      }),
    ).resolves.toEqual({ ok: false, error: "coupon_exhausted" });
    expect(redeemed).toBe(6);
  });
});
