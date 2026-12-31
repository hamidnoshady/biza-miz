// @vitest-environment jsdom

/**
 * #1379 read-only commercial simulator UI: plan, PAYG and hybrid previews call
 * the canonical read-only API and render policy/version/wallet details without
 * triggering any mutation.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { buildPlanQuote } from "@/lib/billing/quote/plan-quote";
import { resolveCommercialCharge } from "@/lib/billing/resolver/precedence";
import { toPersianDigits } from "@/lib/digits";
import { tomanLabel } from "@/lib/platform-money";
import { BillingSimulatorTab } from "./simulator-tab";
import { SIMULATOR_SCENARIOS_STORAGE_KEY } from "./simulator-scenarios";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, data, code: undefined };
}

function charge(netRial: number) {
  return {
    ok: true,
    model: "hybrid",
    lines: [
      {
        benefitId: "services.activation.setup_once",
        kind: "setup_once",
        capabilityKey: "services.activation",
        quantity: 1,
        chargeableQuantity: 1,
        includedQuantity: 0,
        unit: "setup",
        unitAmountRial: netRial,
        unitSize: 1,
        priceState: "published",
        priceVersion: { id: "pv-1", version: 3 },
        policyVersion: 2,
        grossRial: netRial,
        allowanceRial: 0,
        inclusionRial: 0,
        discountRial: 0,
        netRial,
        coveredByPrepaidTerm: false,
        explanation: { code: "published_tariff" },
      },
    ],
    refusals: [],
    totals: { grossRial: netRial, allowanceRial: 0, inclusionRial: 0, discountRial: 0, netRial },
    walletRequirementRial: netRial,
    shortfallRial: 0,
  };
}

const PLAN_SIMULATION = {
  mode: "plan",
  readOnly: true,
  simulatedAt: "2026-01-10T10:00:00.000Z",
  planKey: "business",
  termMonths: 12,
  policyVersion: 4,
  taxRateBps: 900,
  taxRate: 0.09,
  termDiscountRate: 0.2,
  stackingPolicy: "best_single",
  promotionPolicy: {
    termDiscountRates: { 1: 0, 3: 0.1, 12: 0.2 },
    stackingPolicy: "best_single",
  },
  benefits: [
    {
      benefitId: "plan:business:capability:ai:included",
      inclusion: "included",
      approved: true,
      discountBasisPoints: 0,
      chargesTariffWhenIncluded: false,
      providerCostPolicy: null,
      policyVersion: 4,
      capabilityKey: "ai",
      serviceKind: null,
      serviceKey: null,
      meterKey: null,
    },
  ],
  quote: {
    planKey: "business",
    termMonths: 12,
    lines: [
      {
        kind: "plan_base",
        key: "business",
        quantity: 12,
        unitAmountRial: 1_000_000,
        grossRial: 12_000_000,
        discountRial: 2_400_000,
        netRial: 9_600_000,
        priceVersion: { id: "pv-plan", version: 2 },
      },
      {
        kind: "tax",
        key: "tax",
        quantity: 1,
        unitAmountRial: 864_000,
        grossRial: 864_000,
        discountRial: 0,
        netRial: 864_000,
        priceVersion: null,
      },
    ],
    totals: {
      grossRial: 12_000_000,
      discountRial: 2_400_000,
      couponDiscountRial: 0,
      taxRial: 864_000,
      netRial: 10_464_000,
    },
    period: { start: "2026-01-10T10:00:00.000Z", end: "2027-01-10T10:00:00.000Z" },
    issuedAt: "2026-01-10T10:00:00.000Z",
    expiresAt: "2026-01-10T10:15:00.000Z",
    stackingPolicy: "best_single",
  },
  refusal: null,
};

const PAYG_SIMULATION = {
  mode: "payg",
  readOnly: true,
  simulatedAt: "2026-01-10T10:00:00.000Z",
  businessId: BUSINESS,
  meterKey: "messaging.sms_segment",
  quantity: 120,
  capabilityKey: "messaging",
  planKey: "pro",
  policyVersion: 2,
  allowance: {
    includedQuantity: 100,
    usedQuantity: 80,
    overageEnabled: true,
    hardLimit: null,
    resetPeriod: "monthly",
  },
  benefit: null,
  providerCostPolicy: "pass_through",
  price: {
    id: "pv-sms",
    version: 5,
    unitAmountRial: 5_000,
    unitSize: 1,
    unit: "segment",
  },
  charge: {
    ok: false,
    model: "payg",
    lines: [
      {
        benefitId: "meter:messaging.sms_segment:overage",
        kind: "meter_overage",
        capabilityKey: "messaging",
        quantity: 20,
        chargeableQuantity: 20,
        includedQuantity: 100,
        unit: "segment",
        unitAmountRial: 5_000,
        unitSize: 1,
        priceState: "published",
        priceVersion: { id: "pv-sms", version: 5 },
        policyVersion: 2,
        grossRial: 100_000,
        allowanceRial: 0,
        inclusionRial: 0,
        discountRial: 0,
        netRial: 100_000,
        coveredByPrepaidTerm: false,
        explanation: { code: "allowance_overage" },
      },
    ],
    refusals: [
      {
        benefitId: "meter:messaging.sms_segment:ambiguous",
        code: "ambiguous_overlap",
      },
    ],
    totals: { grossRial: 100_000, allowanceRial: 0, inclusionRial: 0, discountRial: 0, netRial: 100_000 },
    walletRequirementRial: 100_000,
    shortfallRial: 0,
  },
  wallet: { requirementRial: 100_000, balanceRial: 150_000, shortfallRial: 0 },
};

const HYBRID_SIMULATION = {
  mode: "hybrid",
  readOnly: true,
  simulatedAt: "2026-01-10T10:00:00.000Z",
  businessId: BUSINESS,
  identity: { kind: "app", key: "accounting", runtimeInstanceId: "" },
  planKey: "pro",
  policyVersion: 2,
  tariff: {
    id: "tariff-1",
    version: 3,
    published: true,
    setupMode: "fixed",
    setupFixedRial: 400_000,
    setupEquivalentHours: 168,
    hourlyRateRial: 150_000,
    effectiveFrom: "2026-01-01T00:00:00.000Z",
  },
  setupBenefit: null,
  rentalBenefit: null,
  activeTerm: null,
  complimentaryGrant: null,
  activationState: "active",
  setupPaid: true,
  setup: charge(400_000),
  rental: charge(150_000),
  termOffers: [
    {
      termMonths: 1,
      priceRial: 5_000_000,
      priceVersion: 2,
      offerId: "offer-1",
      independentApp: false,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
    },
  ],
  wallet: { requirementRial: 550_000, balanceRial: 500_000, shortfallRial: 50_000 },
};

function setupApi() {
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (url === "/api/platform/billing/plans") {
      return response({ plans: [{ key: "business", name: "سازمانی" }] });
    }
    if (url === "/api/platform/billing/meters") {
      return response({ meters: [{ key: "messaging.sms_segment", name: "پیامک" }] });
    }
    if (url === "/api/platform/services") {
      return response({ services: [{ kind: "app", key: "accounting", label: "حسابداری" }] });
    }
    if (url === "/api/platform/billing/simulator" && init?.method === "POST") {
      const body = (init.body ?? {}) as { mode?: string; couponCode?: string };
      if (body.mode === "plan" && body.couponCode === "HELD") {
        return response({
          simulation: {
            ...PLAN_SIMULATION,
            termMonths: 3,
            couponPreview: {
              code: "HELD",
              found: true,
              eligible: false,
              refusal: "coupon_already_used",
              termMonths: 3,
              minTermMonths: 3,
              termEligible: true,
              status: "active",
              discountKind: "percent",
              percentBasisPoints: 1000,
              amountRial: null,
              validFrom: "2026-01-01T00:00:00.000Z",
              validUntil: null,
              expired: false,
              notYetValid: false,
              maxRedemptions: 10,
              redeemedCount: 4,
              remainingUses: 6,
              maxRedemptionsPerBusiness: 2,
              businessRedeemedCount: 0,
              activeBusinessHold: true,
              activeBusinessHoldUntil: "2027-01-01T00:00:00.000Z",
              businessRemainingUses: 1,
            },
          },
        });
      }
      if (body.mode === "plan" && body.couponCode) {
        return response({
          simulation: {
            ...PLAN_SIMULATION,
            termMonths: 3,
            couponPreview: {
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
              amountRial: null,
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
            },
          },
        });
      }
      return response({
        simulation:
          body.mode === "plan"
            ? PLAN_SIMULATION
            : body.mode === "payg"
              ? PAYG_SIMULATION
              : HYBRID_SIMULATION,
      });
    }
    return response({});
  });
}

function renderTab() {
  return render(<BillingSimulatorTab />);
}

afterEach(() => cleanup());
beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  setupApi();
});

describe("BillingSimulatorTab", () => {
  it("previews a plan quote with term discount, coupon and policy version", async () => {
    renderTab();
    const planInput = await screen.findByLabelText(/کلید پلن/);
    fireEvent.change(planInput, { target: { value: "business" } });
    fireEvent.change(screen.getByLabelText("مدت دوره"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText(/نسخهٔ سیاست/), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("کد کوپن (اختیاری)"), { target: { value: "SPRING" } });
    fireEvent.change(screen.getByLabelText(/درصد کوپن/), { target: { value: "10" } });

    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: {
            mode: "plan",
            planKey: "business",
            termMonths: 12,
            policyVersion: 4,
            coupon: { code: "SPRING", kind: "percent", value: 1000 },
          },
        }),
      ),
    );

    expect(await screen.findByText("نتیجهٔ شبیه‌سازی — اشتراک پلن")).toBeTruthy();
    expect(screen.getByText("فقط خواندنی · هیچ تغییری در داده‌ها یا کیف پول ثبت نشد.")).toBeTruthy();
    expect(screen.getByText("مبلغ قابل پرداخت")).toBeTruthy();
    expect(screen.getByText("plan:business:capability:ai:included")).toBeTruthy();
    expect(screen.getByText("v۲")).toBeTruthy();
    expect(screen.getByText(/۱٬۰۴۶٬۴۰۰ تومان/)).toBeTruthy();
  });

  it("validates a live coupon code read-only and shows eligibility, term, expiry, remaining uses and stacking", async () => {
    renderTab();
    await screen.findByLabelText(/کلید پلن/);
    fireEvent.change(screen.getByLabelText(/نحوهٔ بررسی کوپن/), { target: { value: "live" } });
    fireEvent.change(screen.getByLabelText("کد کوپن (اختیاری)"), { target: { value: "SPRING" } });
    fireEvent.change(screen.getByLabelText(/شناسهٔ کسب‌وکار \(UUID\) برای بررسی کوپن/), {
      target: { value: BUSINESS },
    });

    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: {
            mode: "plan",
            planKey: "pro",
            termMonths: 3,
            couponCode: "SPRING",
            businessId: BUSINESS,
          },
        }),
      ),
    );

    expect(await screen.findByText("اعتبارسنجی کوپن واقعی (فقط خواندنی)")).toBeTruthy();
    expect(screen.getByText("مجاز برای این کسب‌وکار و مدت")).toBeTruthy();
    expect(screen.getByText("۳ ماهه · حداقل ۳ ماهه (سازگار)")).toBeTruthy();
    expect(screen.getByText(/۶ از ۱۰ \(مصرف‌شده: ۴\)/)).toBeTruthy();
    expect(screen.getByText(/۱ از ۲ \(مصرف‌شده: ۱، رزرو فعال: ۰\)/)).toBeTruthy();
    expect(within(screen.getByLabelText("اعتبارسنجی کوپن")).getByText("بهترین تخفیف (بدون جمع)")).toBeTruthy();
    expect(screen.getByText("رزرو فعال این کسب‌وکار")).toBeTruthy();
    expect(screen.getByText("خیر")).toBeTruthy();
    expect(screen.getByText(/هیچ رزرو، مصرف یا تغییری/)).toBeTruthy();
  });

  it("shows an active same-business hold as blocking a new reservation despite positive remaining quota", async () => {
    renderTab();
    await screen.findByLabelText(/کلید پلن/);
    fireEvent.change(screen.getByLabelText(/نحوهٔ بررسی کوپن/), { target: { value: "live" } });
    fireEvent.change(screen.getByLabelText("کد کوپن (اختیاری)"), { target: { value: "HELD" } });
    fireEvent.change(screen.getByLabelText(/شناسهٔ کسب‌وکار \(UUID\) برای بررسی کوپن/), {
      target: { value: BUSINESS },
    });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    const card = await screen.findByLabelText("اعتبارسنجی کوپن");
    expect(
      within(card).getByText("رزرو فعال این کسب‌وکار برای همین کوپن مانع رزرو جدید است."),
    ).toBeTruthy();
    expect(within(card).getByText("رزرو فعال این کسب‌وکار")).toBeTruthy();
    expect(within(card).getByText(/^بله \(تا /)).toBeTruthy();
    expect(within(card).getByText(/۱ از ۲ \(مصرف‌شده: ۰، رزرو فعال: ۱\)/)).toBeTruthy();
    expect(
      within(card).getByText(/رزروهای فعال هم‌زمان \(در سطح کل یا همین کسب‌وکار\)/),
    ).toBeTruthy();
  });

  it("blocks a live coupon request with an invalid business id before calling the API", async () => {
    renderTab();
    await screen.findByLabelText(/کلید پلن/);
    fireEvent.change(screen.getByLabelText(/نحوهٔ بررسی کوپن/), { target: { value: "live" } });
    fireEvent.change(screen.getByLabelText("کد کوپن (اختیاری)"), { target: { value: "SPRING" } });
    fireEvent.change(screen.getByLabelText(/شناسهٔ کسب‌وکار \(UUID\) برای بررسی کوپن/), {
      target: { value: "bad-id" },
    });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    expect(await screen.findByText("شناسهٔ کسب‌وکار باید UUID معتبر باشد.")).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(
        ([url, init]) => url === "/api/platform/billing/simulator" && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("previews hybrid setup/rental, term offers and wallet shortfall", async () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "سرویس ترکیبی (Setup + Rental)" }));
    fireEvent.change(screen.getByLabelText("شناسهٔ کسب‌وکار (UUID)"), { target: { value: BUSINESS } });
    fireEvent.change(screen.getByLabelText("مدت فعال‌بودن (ثانیه)"), { target: { value: "7200" } });

    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: {
            mode: "hybrid",
            businessId: BUSINESS,
            kind: "app",
            key: "accounting",
            seconds: 7200,
          },
        }),
      ),
    );

    expect(await screen.findByText("نتیجهٔ شبیه‌سازی — سرویس ترکیبی (Setup + Rental)")).toBeTruthy();
    expect(screen.getByText("هزینهٔ راه‌اندازی (Setup)")).toBeTruthy();
    expect(screen.getByText("اجارهٔ زمان فعال‌بودن (Rental)")).toBeTruthy();
    expect(screen.getByText("offer-1")).toBeTruthy();
    expect(screen.getByText(/کسری ۵٬۰۰۰ تومان است/)).toBeTruthy();
    expect(screen.getByText(/تعرفهٔ منتشرشده \(نسخهٔ ۳\)/)).toBeTruthy();
  });

  it("blocks a hybrid request with an invalid business id before calling the API", async () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "سرویس ترکیبی (Setup + Rental)" }));
    fireEvent.change(screen.getByLabelText("شناسهٔ کسب‌وکار (UUID)"), { target: { value: "bad-id" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    expect(await screen.findByText("شناسهٔ کسب‌وکار باید UUID معتبر باشد.")).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(
        ([url, init]) => url === "/api/platform/billing/simulator" && init?.method === "POST",
      ),
    ).toBe(false);
  });

  it("previews PAYG allowance, published price version, refusal and wallet without mutation", async () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "مصرف PAYG" }));
    fireEvent.change(screen.getByLabelText("شناسهٔ کسب‌وکار (UUID)"), { target: { value: BUSINESS } });
    fireEvent.change(screen.getByLabelText("مقدار مصرف (واحد)"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: {
            mode: "payg",
            businessId: BUSINESS,
            meterKey: "messaging.sms_segment",
            quantity: 120,
          },
        }),
      ),
    );

    expect(await screen.findByText("نتیجهٔ شبیه‌سازی — مصرف PAYG")).toBeTruthy();
    expect(screen.getByText("سهمیهٔ پلن:")).toBeTruthy();
    expect(screen.getByText(/v۵ — .*segment/)).toBeTruthy();
    expect(screen.getByText(/هم‌پوشانی مبهم بین مزیت‌ها/)).toBeTruthy();
    expect(screen.getByText("(ambiguous_overlap)")).toBeTruthy();
    expect(screen.getAllByText(tomanLabel(100_000)).length).toBeGreaterThan(0);
    expect(
      mocks.platformFetch.mock.calls.some(([url, init]) => {
        const method = (init as { method?: string } | undefined)?.method ?? "GET";
        return method !== "GET" && !(url === "/api/platform/billing/simulator" && method === "POST");
      }),
    ).toBe(false);
  });

  it("matches canonical PAYG resolver lines, totals, refusals and wallet impact", async () => {
    const at = "2026-01-10T10:00:00.000Z";
    const identity = {
      kind: "metered_usage" as const,
      capabilityKey: "messaging",
      meterKey: "messaging.sms_segment",
      unit: "segment",
    };
    const request = {
      identity,
      quantity: 120,
      price: {
        unitAmountRial: 5_000,
        unitSize: 1,
        priceVersion: { id: "pv-sms", version: 5 },
      },
      allowance: {
        includedQuantity: 100,
        usedQuantity: 80,
        overageEnabled: true,
        hardLimit: null,
        resetPeriod: "month" as const,
      },
      at,
      policyVersion: 2,
    };
    const canonicalCharge = resolveCommercialCharge({
      model: "payg",
      requests: [request, request],
    });
    const canonicalLine = canonicalCharge.lines[0]!;
    const wallet = {
      requirementRial: canonicalCharge.walletRequirementRial,
      balanceRial: 150_000,
      shortfallRial: Math.max(0, canonicalCharge.walletRequirementRial - 150_000),
    };

    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === "/api/platform/billing/plans") return response({ plans: [] });
      if (url === "/api/platform/billing/meters") return response({ meters: [] });
      if (url === "/api/platform/services") return response({ services: [] });
      if (url === "/api/platform/billing/simulator" && init?.method === "POST") {
        return response({
          simulation: {
            ...PAYG_SIMULATION,
            simulatedAt: at,
            allowance: request.allowance,
            charge: canonicalCharge,
            wallet,
          },
        });
      }
      return response({});
    });

    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "مصرف PAYG" }));
    fireEvent.change(screen.getByLabelText("شناسهٔ کسب‌وکار (UUID)"), { target: { value: BUSINESS } });
    fireEvent.change(screen.getByLabelText("مقدار مصرف (واحد)"), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: {
            mode: "payg",
            businessId: BUSINESS,
            meterKey: "messaging.sms_segment",
            quantity: 120,
          },
        }),
      ),
    );

    expect(await screen.findByText("نتیجهٔ شبیه‌سازی — مصرف PAYG")).toBeTruthy();
    expect(canonicalCharge.refusals).toEqual([
      expect.objectContaining({ benefitId: canonicalLine.benefitId, code: "ambiguous_overlap" }),
    ]);
    expect(screen.getByText(canonicalLine.benefitId)).toBeTruthy();
    expect(screen.getByText("مازاد سهمیه")).toBeTruthy();
    expect(screen.getByText(/هم‌پوشانی مبهم بین مزیت‌ها/)).toBeTruthy();
    expect(screen.getByText("(ambiguous_overlap)")).toBeTruthy();
    expect(screen.getByText(`قابل قیمت: ${toPersianDigits(canonicalLine.chargeableQuantity)}`)).toBeTruthy();
    for (const amount of [
      canonicalLine.unitAmountRial,
      canonicalLine.grossRial,
      canonicalLine.netRial,
      canonicalCharge.totals.grossRial,
      canonicalCharge.totals.allowanceRial,
      canonicalCharge.totals.inclusionRial,
      canonicalCharge.totals.discountRial,
      canonicalCharge.totals.netRial,
      canonicalCharge.walletRequirementRial,
      wallet.balanceRial,
      wallet.shortfallRial,
    ]) {
      expect(screen.getAllByText(tomanLabel(amount)).length).toBeGreaterThan(0);
    }
    expect(
      screen.getByText(
        `موجودی کیف پول کافی نیست؛ کسری ${tomanLabel(wallet.shortfallRial)} است. در اجرای واقعی این تراکنش بدون شارژ رد می‌شود.`,
      ),
    ).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(([url, init]) => {
        const method = (init as { method?: string } | undefined)?.method ?? "GET";
        return method !== "GET" && !(url === "/api/platform/billing/simulator" && method === "POST");
      }),
    ).toBe(false);
  });

  it("renders plan totals and labels that match the canonical buildPlanQuote fixture", async () => {
    const canonicalQuote = buildPlanQuote({
      planKey: "business",
      termMonths: 12,
      monthlyBaseRial: 1_000_000,
      basePriceVersion: { id: "pv-plan", version: 2 },
      termDiscountRate: 0.2,
      taxRate: 0.09,
      stackingPolicy: "best_single",
      issuedAt: "2026-01-10T10:00:00.000Z",
    });
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === "/api/platform/billing/plans") return response({ plans: [] });
      if (url === "/api/platform/billing/meters") return response({ meters: [] });
      if (url === "/api/platform/services") return response({ services: [] });
      if (url === "/api/platform/billing/simulator" && init?.method === "POST") {
        return response({
          simulation: {
            mode: "plan",
            readOnly: true,
            simulatedAt: "2026-01-10T10:00:00.000Z",
            planKey: "business",
            termMonths: 12,
            policyVersion: 4,
            taxRateBps: 900,
            taxRate: 0.09,
            termDiscountRate: 0.2,
            stackingPolicy: "best_single",
            promotionPolicy: {
              termDiscountRates: { 1: 0, 3: 0.1, 12: 0.2 },
              stackingPolicy: "best_single",
            },
            couponPreview: null,
            benefits: [],
            quote: canonicalQuote,
            refusal: null,
          },
        });
      }
      return response({});
    });

    renderTab();
    const planInput = await screen.findByLabelText(/کلید پلن/);
    fireEvent.change(planInput, { target: { value: "business" } });
    fireEvent.change(screen.getByLabelText("مدت دوره"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText(/نسخهٔ سیاست/), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: { mode: "plan", planKey: "business", termMonths: 12, policyVersion: 4 },
        }),
      ),
    );
    expect(await screen.findByText("نتیجهٔ شبیه‌سازی — اشتراک پلن")).toBeTruthy();
    for (const total of [
      canonicalQuote.totals.grossRial,
      canonicalQuote.totals.discountRial,
      canonicalQuote.totals.couponDiscountRial,
      canonicalQuote.totals.taxRial,
      canonicalQuote.totals.netRial,
    ]) {
      expect(screen.getAllByText(tomanLabel(total)).length).toBeGreaterThan(0);
    }
    expect(
      mocks.platformFetch.mock.calls.some(([url, init]) => {
        const method = (init as { method?: string } | undefined)?.method ?? "GET";
        return method !== "GET" && !(url === "/api/platform/billing/simulator" && method === "POST");
      }),
    ).toBe(false);
  });

  it("saves, restores and deletes local-only scenarios in localStorage without server writes", async () => {
    renderTab();
    const planInput = (await screen.findByLabelText(/کلید پلن/)) as HTMLInputElement;
    expect(screen.getByText("سناریوهای ذخیره‌شده (فقط محلی)")).toBeTruthy();
    expect(screen.getByText(/localStorage/)).toBeTruthy();

    fireEvent.change(planInput, { target: { value: "business" } });
    fireEvent.change(screen.getByLabelText("مدت دوره"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("نام سناریو (فقط محلی)"), {
      target: { value: "پلن سازمانی ۱۲ ماهه" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ سناریو (فقط مرورگر)" }));

    expect(await screen.findByText(/فقط در همین مرورگر \(localStorage\) ذخیره شد/)).toBeTruthy();
    expect(screen.getByText("پلن سازمانی ۱۲ ماهه")).toBeTruthy();
    const raw = window.localStorage.getItem(SIMULATOR_SCENARIOS_STORAGE_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw ?? "[]")[0].input).toMatchObject({
      mode: "plan",
      planKey: "business",
      termMonths: "12",
    });

    fireEvent.change(planInput, { target: { value: "starter" } });
    fireEvent.change(screen.getByLabelText("مدت دوره"), { target: { value: "1" } });
    fireEvent.click(screen.getByTitle("اعمال سناریو پلن سازمانی ۱۲ ماهه"));
    await waitFor(() => expect(planInput.value).toBe("business"));
    expect((screen.getByLabelText("مدت دوره") as HTMLSelectElement).value).toBe("12");

    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ شبیه‌سازی" }));
    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/simulator",
        expect.objectContaining({
          method: "POST",
          body: { mode: "plan", planKey: "business", termMonths: 12 },
        }),
      ),
    );
    expect(
      mocks.platformFetch.mock.calls.some(([url, init]) => {
        const method = (init as { method?: string } | undefined)?.method ?? "GET";
        return method !== "GET" && !(url === "/api/platform/billing/simulator" && method === "POST");
      }),
    ).toBe(false);

    fireEvent.click(screen.getByTitle("حذف سناریو پلن سازمانی ۱۲ ماهه"));
    await waitFor(() =>
      expect(window.localStorage.getItem(SIMULATOR_SCENARIOS_STORAGE_KEY)).toBe("[]"),
    );
    expect(screen.getByText(/از حافظهٔ محلی این مرورگر حذف شد/)).toBeTruthy();
  });
});
