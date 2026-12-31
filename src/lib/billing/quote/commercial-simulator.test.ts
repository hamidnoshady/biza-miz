import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  withTenant: vi.fn(),
  readCommercialSettings: vi.fn(),
  readPromotionPolicy: vi.fn(),
  termDiscountRateFor: vi.fn(),
  readPlanBenefits: vi.fn(),
  quotePlanSubscription: vi.fn(),
  resolveMeterCharge: vi.fn(),
  resolveServiceRentalCharge: vi.fn(),
  setupChargeFromContext: vi.fn(),
  readServiceTermOffer: vi.fn(),
  previewCoupon: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  query: mocks.query,
  withTenant: mocks.withTenant,
}));
vi.mock("@/lib/billing/runtime", () => ({
  readCommercialSettings: mocks.readCommercialSettings,
}));
vi.mock("@/lib/billing/resolver/service", () => ({
  readPlanBenefits: mocks.readPlanBenefits,
  readServiceTermOffer: mocks.readServiceTermOffer,
  resolveMeterCharge: mocks.resolveMeterCharge,
  resolveServiceRentalCharge: mocks.resolveServiceRentalCharge,
  setupChargeFromContext: mocks.setupChargeFromContext,
}));
vi.mock("@/lib/billing/quote/plan-quote-service", () => ({
  quotePlanSubscription: mocks.quotePlanSubscription,
}));
vi.mock("@/lib/billing/quote/promotion-policy", () => ({
  readPromotionPolicy: mocks.readPromotionPolicy,
  termDiscountRateFor: mocks.termDiscountRateFor,
}));
vi.mock("@/lib/billing/quote/coupon-service", () => ({
  previewCoupon: mocks.previewCoupon,
}));

import { runCommercialSimulation } from "./commercial-simulator";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";

function benefitRow(overrides: Record<string, unknown> = {}) {
  return {
    benefitId: "plan:pro:capability:ai:included",
    inclusion: "included",
    discountBasisPoints: 0,
    chargesTariffWhenIncluded: false,
    approved: true,
    policyVersion: 2,
    capabilityKey: "ai",
    serviceKind: null,
    serviceKey: null,
    meterKey: null,
    providerCostPolicy: null,
    ...overrides,
  };
}

function resolvedCharge(netRial: number, overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    model: "hybrid",
    lines: [],
    refusals: [],
    totals: { grossRial: netRial, allowanceRial: 0, inclusionRial: 0, discountRial: 0, netRial },
    walletRequirementRial: netRial,
    walletBalanceRial: null,
    shortfallRial: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.withTenant.mockImplementation(async (_businessId: string, fn: () => Promise<unknown>) => fn());
  mocks.query.mockResolvedValue({ rows: [{ balance_rial: "25000" }] });
});

describe("runCommercialSimulation", () => {
  it("composes a plan quote from promotion policy, tax and benefits without writing", async () => {
    const promotionPolicy = {
      termDiscountRates: { 1: 0, 3: 0.1, 12: 0.2 },
      stackingPolicy: "best_single",
    };
    const quote = {
      planKey: "pro",
      termMonths: 3,
      lines: [],
      totals: { grossRial: 1000, discountRial: 100, couponDiscountRial: 0, taxRial: 81, netRial: 981 },
      period: { start: "2026-01-01T00:00:00.000Z", end: "2026-04-01T00:00:00.000Z" },
      issuedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
      stackingPolicy: "best_single",
    };
    mocks.readPromotionPolicy.mockResolvedValue(promotionPolicy);
    mocks.readCommercialSettings.mockResolvedValue({ tax_rate_bps: 900 });
    mocks.readPlanBenefits.mockResolvedValue(
      new Map([[benefitRow().benefitId, benefitRow()]]),
    );
    mocks.termDiscountRateFor.mockReturnValue(0.1);
    mocks.quotePlanSubscription.mockResolvedValue({ ok: true, quote });

    const result = await runCommercialSimulation({
      mode: "plan",
      planKey: " pro ",
      termMonths: 3,
      policyVersion: 2,
      coupon: { code: "SPRING", kind: "percent", value: 1000 },
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(result.mode).toBe("plan");
    if (result.mode !== "plan") throw new Error("unexpected mode");
    expect(result.readOnly).toBe(true);
    expect(result.planKey).toBe("pro");
    expect(result.taxRate).toBeCloseTo(0.09);
    expect(result.termDiscountRate).toBe(0.1);
    expect(result.benefits).toHaveLength(1);
    expect(result.benefits[0].benefitId).toBe(benefitRow().benefitId);
    expect(result.quote).toEqual(quote);
    expect(result.refusal).toBeNull();
    expect(mocks.readPlanBenefits).toHaveBeenCalledWith("pro", 2);
    expect(mocks.termDiscountRateFor).toHaveBeenCalledWith(promotionPolicy, 3);
    expect(mocks.quotePlanSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        planKey: "pro",
        termMonths: 3,
        termDiscountRate: 0.1,
        taxRate: 0.09,
        stackingPolicy: "best_single",
        coupon: { code: "SPRING", kind: "percent", value: 1000 },
      }),
    );
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("validates a live coupon code read-only and applies it only when eligible", async () => {
    const promotionPolicy = {
      termDiscountRates: { 1: 0, 3: 0.1, 12: 0.2 },
      stackingPolicy: "best_single" as const,
    };
    const quote = {
      planKey: "pro",
      termMonths: 3,
      lines: [],
      totals: { grossRial: 1000, discountRial: 100, couponDiscountRial: 80, taxRial: 74, netRial: 894 },
      period: { start: "2026-01-01T00:00:00.000Z", end: "2026-04-01T00:00:00.000Z" },
      issuedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
      stackingPolicy: "best_single" as const,
    };
    const preview = {
      code: "SPRING",
      found: true,
      eligible: true,
      refusal: null,
      termMonths: 3,
      minTermMonths: 1,
      termEligible: true,
      status: "active" as const,
      discountKind: "percent" as const,
      percentBasisPoints: 1000,
      amountRial: null,
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: null,
      expired: false,
      notYetValid: false,
      maxRedemptions: 10,
      redeemedCount: 2,
      remainingUses: 8,
      maxRedemptionsPerBusiness: 1,
      businessRedeemedCount: 0,
      activeBusinessHold: false,
      activeBusinessHoldUntil: null,
      businessRemainingUses: 1,
      coupon: { code: "SPRING", kind: "percent" as const, value: 1000 },
    };
    mocks.readPromotionPolicy.mockResolvedValue(promotionPolicy);
    mocks.readCommercialSettings.mockResolvedValue({ tax_rate_bps: 900 });
    mocks.readPlanBenefits.mockResolvedValue(new Map());
    mocks.termDiscountRateFor.mockReturnValue(0.1);
    mocks.previewCoupon.mockResolvedValue(preview);
    mocks.quotePlanSubscription.mockResolvedValue({ ok: true, quote });

    const now = new Date("2026-01-01T00:00:00.000Z");
    const result = await runCommercialSimulation({
      mode: "plan",
      planKey: "pro",
      termMonths: 3,
      policyVersion: 2,
      businessId: BUSINESS,
      couponCode: "  SPRING  ",
      now,
    });

    expect(mocks.previewCoupon).toHaveBeenCalledWith({
      code: "SPRING",
      businessId: BUSINESS,
      termMonths: 3,
      now,
    });
    expect(mocks.quotePlanSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        coupon: { code: "SPRING", kind: "percent", value: 1000 },
        stackingPolicy: "best_single",
      }),
    );
    expect(result.mode).toBe("plan");
    if (result.mode !== "plan") throw new Error("unexpected mode");
    expect(result.couponPreview).toEqual(preview);
    expect(result.quote).toEqual(quote);
  });

  it("does not apply a live coupon blocked by an active same-business hold", async () => {
    const promotionPolicy = {
      termDiscountRates: { 1: 0, 3: 0.1, 12: 0.2 },
      stackingPolicy: "best_single" as const,
    };
    const quote = {
      planKey: "pro",
      termMonths: 3,
      lines: [],
      totals: { grossRial: 1000, discountRial: 100, couponDiscountRial: 0, taxRial: 81, netRial: 981 },
      period: { start: "2026-01-01T00:00:00.000Z", end: "2026-04-01T00:00:00.000Z" },
      issuedAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-01T00:15:00.000Z",
      stackingPolicy: "best_single" as const,
    };
    const preview = {
      code: "SPRING",
      found: true,
      eligible: false,
      refusal: "coupon_already_used",
      termMonths: 3,
      minTermMonths: 3,
      termEligible: true,
      status: "active" as const,
      discountKind: "percent" as const,
      percentBasisPoints: 1000,
      amountRial: null,
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: null,
      expired: false,
      notYetValid: false,
      maxRedemptions: 10,
      redeemedCount: 2,
      remainingUses: 8,
      maxRedemptionsPerBusiness: 2,
      businessRedeemedCount: 0,
      activeBusinessHold: true,
      activeBusinessHoldUntil: "2026-01-01T00:15:00.000Z",
      businessRemainingUses: 1,
      coupon: null,
    };
    mocks.readPromotionPolicy.mockResolvedValue(promotionPolicy);
    mocks.readCommercialSettings.mockResolvedValue({ tax_rate_bps: 900 });
    mocks.readPlanBenefits.mockResolvedValue(new Map());
    mocks.termDiscountRateFor.mockReturnValue(0.1);
    mocks.previewCoupon.mockResolvedValue(preview);
    mocks.quotePlanSubscription.mockResolvedValue({ ok: true, quote });

    const result = await runCommercialSimulation({
      mode: "plan",
      planKey: "pro",
      termMonths: 3,
      couponCode: "SPRING",
      businessId: BUSINESS,
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(mocks.quotePlanSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ coupon: null }),
    );
    expect(result.mode).toBe("plan");
    if (result.mode !== "plan") throw new Error("unexpected mode");
    expect(result.couponPreview).toEqual(preview);
  });

  it("runs payg through resolveMeterCharge and reports wallet shortfall", async () => {
    const charge = resolvedCharge(50_000);
    mocks.resolveMeterCharge.mockResolvedValue({
      context: {
        planKey: "business",
        policyVersion: 3,
        meterKey: "messaging.sms_segment",
        capabilityKey: "messaging",
        price: { id: "price-1", version: 4, unitAmountRial: 5_000, unitSize: 10, unit: "segment" },
        allowance: { includedQuantity: 50, usedQuantity: 10, overageEnabled: true, hardLimit: null, resetPeriod: "month" },
        benefit: benefitRow({ benefitId: "meter-benefit" }),
        providerCostPolicy: "pass_through",
      },
      charge,
    });

    const result = await runCommercialSimulation({
      mode: "payg",
      businessId: BUSINESS,
      meterKey: "messaging.sms_segment",
      quantity: 100,
      at: "2026-01-10T00:00:00.000Z",
    });

    expect(result.mode).toBe("payg");
    if (result.mode !== "payg") throw new Error("unexpected mode");
    expect(result.readOnly).toBe(true);
    expect(result.planKey).toBe("business");
    expect(result.price).toEqual({
      id: "price-1",
      version: 4,
      unitAmountRial: 5_000,
      unitSize: 10,
      unit: "segment",
    });
    expect(result.charge).toEqual(charge);
    expect(result.wallet).toEqual({ requirementRial: 50_000, balanceRial: 25_000, shortfallRial: 25_000 });
    expect(mocks.resolveMeterCharge).toHaveBeenCalledWith({
      businessId: BUSINESS,
      meterKey: "messaging.sms_segment",
      quantity: 100,
      capabilityKey: undefined,
      at: "2026-01-10T00:00:00.000Z",
    });
    expect(mocks.withTenant).toHaveBeenCalledWith(BUSINESS, expect.any(Function));
  });

  it("composes hybrid setup, rental, coverage and published term offers", async () => {
    const setup = resolvedCharge(40_000);
    const rental = resolvedCharge(15_000);
    const offer = (termMonths: 1 | 3 | 12) => ({
      id: `offer-${termMonths}`,
      termMonths,
      independentApp: false,
      priceRial: termMonths * 500_000,
      priceVersion: 2,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
    });
    const context = {
      businessId: BUSINESS,
      planKey: "pro",
      policyVersion: 2,
      identity: { kind: "app", key: "accounting", runtimeInstanceId: "" },
      tariff: {
        id: "tariff-1",
        version: 3,
        published: true,
        setupMode: "fixed",
        setupFixedRial: 40_000,
        setupEquivalentHours: 168,
        hourlyRateRial: 15_000,
        effectiveFrom: "2026-01-01T00:00:00.000Z",
      },
      setupBenefit: benefitRow({ benefitId: "setup-benefit" }),
      rentalBenefit: null,
      activeTerm: null,
      complimentaryGrant: null,
      activationState: "active",
      setupPaid: true,
    };
    mocks.resolveServiceRentalCharge.mockResolvedValue({ context, charge: rental });
    mocks.setupChargeFromContext.mockReturnValue(setup);
    mocks.readServiceTermOffer.mockImplementation(async (_identity: unknown, termMonths: number) =>
      termMonths === 3 ? null : offer(termMonths as 1 | 12),
    );

    const result = await runCommercialSimulation({
      mode: "hybrid",
      businessId: BUSINESS,
      identity: { kind: "app", key: "accounting" },
      seconds: 3_600,
      at: "2026-01-10T00:00:00.000Z",
    });

    expect(result.mode).toBe("hybrid");
    if (result.mode !== "hybrid") throw new Error("unexpected mode");
    expect(result.readOnly).toBe(true);
    expect(result.identity).toEqual({ kind: "app", key: "accounting", runtimeInstanceId: "" });
    expect(result.setup).toEqual(setup);
    expect(result.rental).toEqual(rental);
    expect(result.termOffers.map((item) => item.termMonths)).toEqual([1, 12]);
    expect(result.termOffers[0]).toEqual({
      termMonths: 1,
      priceRial: 500_000,
      priceVersion: 2,
      offerId: "offer-1",
      independentApp: false,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
    });
    expect(result.wallet).toEqual({ requirementRial: 55_000, balanceRial: 25_000, shortfallRial: 30_000 });
    expect(mocks.resolveServiceRentalCharge).toHaveBeenCalledTimes(1);
    expect(mocks.setupChargeFromContext).toHaveBeenCalledWith(context, "2026-01-10T00:00:00.000Z");
    expect(mocks.readServiceTermOffer).toHaveBeenCalledTimes(3);
  });
});
