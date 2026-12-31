// @vitest-environment jsdom

/**
 * #1379 read-only price-history card: reads canonical version history and the
 * affected-business snapshot through GET only, without any mutation request.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { BillingPriceHistoryCard, type PriceHistoryResult } from "./price-history-card";

function ok(data: unknown) {
  return { ok: true, status: 200, data };
}

const PLAN_RESULT: PriceHistoryResult = {
  readOnly: true,
  asOf: "2026-12-31T12:00:00.000Z",
  target: { type: "plan", key: "pro", label: null },
  versions: [
    {
      id: "v2",
      source: "billing_price_versions",
      version: 2,
      amountRial: 2_500_000,
      unit: "month",
      unitSize: 1,
      effectiveFrom: "2026-12-01T00:00:00.000Z",
      effectiveUntil: null,
      open: true,
      inForce: true,
      current: true,
      published: null,
      termMonths: null,
      setupMode: null,
      setupFixedRial: null,
      setupEquivalentHours: null,
      hourlyRateRial: null,
      independentApp: null,
      note: null,
    },
    {
      id: "v1",
      source: "billing_price_versions",
      version: 1,
      amountRial: 2_000_000,
      unit: "month",
      unitSize: 1,
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      effectiveUntil: "2026-12-01T00:00:00.000Z",
      open: false,
      inForce: false,
      current: false,
      published: null,
      termMonths: null,
      setupMode: null,
      setupFixedRial: null,
      setupEquivalentHours: null,
      hourlyRateRial: null,
      independentApp: null,
      note: "نسخهٔ قبلی",
    },
  ],
  current: {
    id: "v2",
    source: "billing_price_versions",
    version: 2,
    amountRial: 2_500_000,
    unit: "month",
    unitSize: 1,
    effectiveFrom: "2026-12-01T00:00:00.000Z",
    effectiveUntil: null,
    open: true,
    inForce: true,
    current: true,
    published: null,
    termMonths: null,
    setupMode: null,
    setupFixedRial: null,
    setupEquivalentHours: null,
    hourlyRateRial: null,
    independentApp: null,
    note: null,
  },
  affected: {
    basis: "plan_subscription",
    asOf: "2026-12-31T12:00:00.000Z",
    totalBusinesses: 2,
    limit: 100,
    businesses: [
      {
        businessId: "b1",
        name: "کسب‌وکار الف",
        basis: "plan_subscription",
        subscriptionStatus: "active",
        usageQuantity: null,
        usageEvents: null,
        activationStates: [],
        setupPaid: null,
        hasOpenInterval: null,
        activeTerm: null,
      },
      {
        businessId: "b2",
        name: "کسب‌وکار ب",
        basis: "plan_subscription",
        subscriptionStatus: null,
        usageQuantity: null,
        usageEvents: null,
        activationStates: [],
        setupPaid: null,
        hasOpenInterval: null,
        activeTerm: null,
      },
    ],
    truncated: false,
    caveats: ["read_only_no_writes"],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformFetch.mockResolvedValue(ok(PLAN_RESULT));
});

afterEach(() => cleanup());

describe("BillingPriceHistoryCard", () => {
  it("reads plan version history and affected businesses with a GET-only request", async () => {
    render(
      <BillingPriceHistoryCard
        plans={[{ key: "business", name: "سازمانی" }]}
        meters={[{ key: "messaging.sms_segment", name: "پیامک" }]}
        services={[{ kind: "app", key: "accounting", label: "حسابداری" }]}
      />,
    );

    expect(screen.getByText(/این بخش فقط می‌خواند/)).toBeTruthy();
    expect(screen.getByLabelText("نوع هدف قیمت")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/price-history?targetType=plan&targetKey=pro",
      ),
    );
    expect(mocks.platformFetch).toHaveBeenCalledTimes(1);
    expect(mocks.platformFetch.mock.calls.every(([, init]) => init == null || init.method == null || init.method === "GET")).toBe(true);

    expect(await screen.findByText(/نسخهٔ جاری/)).toBeTruthy();
    expect(screen.getByText("نسخهٔ قبلی")).toBeTruthy();
    expect(screen.getAllByText("فعلی").length).toBeGreaterThan(0);
    expect(screen.getByText("کسب‌وکار الف")).toBeTruthy();
    expect(screen.getByText("وضعیت اشتراک: active")).toBeTruthy();
    expect(screen.getByText("بدون رکورد اشتراک (پلن قدیمی)")).toBeTruthy();
    expect(screen.getByText(/۲ کسب‌وکار در این پیش‌نمایش/)).toBeTruthy();
  });

  it("loads a service-term history with the selected term and renders active terms", async () => {
    mocks.platformFetch.mockResolvedValue(
      ok({
        ...PLAN_RESULT,
        target: { type: "service_term", key: "app:accounting", label: null, termMonths: 3 },
        versions: [
          {
            ...PLAN_RESULT.versions[0],
            id: "t1",
            source: "service_term_offers",
            amountRial: 15_000_000,
            termMonths: 3,
            independentApp: true,
            published: true,
          },
        ],
        affected: {
          ...PLAN_RESULT.affected,
          basis: "service_term_active",
          businesses: [
            {
              ...PLAN_RESULT.affected.businesses[0],
              basis: "service_term_active",
              activeTerm: {
                termMonths: 3,
                priceRial: 15_000_000,
                priceVersion: 1,
                periodEnd: "2027-02-01T00:00:00.000Z",
                autoRenew: true,
              },
            },
          ],
        },
      } satisfies PriceHistoryResult),
    );

    render(
      <BillingPriceHistoryCard
        services={[{ kind: "app", key: "accounting", label: "حسابداری" }]}
      />,
    );

    fireEvent.change(screen.getByLabelText("نوع هدف قیمت"), {
      target: { value: "service_term" },
    });
    expect((screen.getByLabelText(/کلید هدف قیمت/) as HTMLInputElement).value).toBe("app:accounting");
    fireEvent.change(screen.getByLabelText("مدت ترم"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/price-history?targetType=service_term&targetKey=app%3Aaccounting&termMonths=3",
      ),
    );
    expect(await screen.findByText(/۳ ماهه، ۱٬۵۰۰٬۰۰۰ تومان/)).toBeTruthy();
    expect(screen.getByText(/تمدید خودکار/)).toBeTruthy();
    expect(screen.getByText(/اپ مستقل/)).toBeTruthy();
  });

  it("shows an open stale capability/addon interval as non-current history without affected plans", async () => {
    mocks.platformFetch.mockResolvedValue(
      ok({
        ...PLAN_RESULT,
        target: {
          type: "capability",
          key: "pro:advanced_reports",
          label: null,
          configuration: { state: "missing", pricingModel: null },
        },
        versions: [
          {
            ...PLAN_RESULT.versions[0],
            id: "stale-addon",
            amountRial: 500_000,
            unit: "use",
            current: false,
            inForce: true,
          },
        ],
        current: null,
        affected: {
          ...PLAN_RESULT.affected,
          totalBusinesses: 0,
          businesses: [],
          caveats: ["read_only_no_writes", "no_current_plan_feature_config"],
        },
      } satisfies PriceHistoryResult),
    );
    render(<BillingPriceHistoryCard />);

    fireEvent.change(screen.getByLabelText("نوع هدف قیمت"), {
      target: { value: "capability" },
    });
    fireEvent.change(screen.getByLabelText(/کلید هدف قیمت/), {
      target: { value: "pro:advanced_reports" },
    });
    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));

    expect(
      await screen.findByText("بازهٔ باز تاریخی؛ پیکربندی فعلی این قابلیت حذف شده است"),
    ).toBeTruthy();
    expect(screen.getByText("در بازه — بدون پیکربندی فعلی")).toBeTruthy();
    expect(screen.queryByText("فعلی")).toBeNull();
    expect(screen.getByText(/هیچ کسب‌وکار فعلی با این هدف تطابق ندارد/)).toBeTruthy();
  });

  it("validates a missing key or malformed service identity without calling the API", async () => {
    render(<BillingPriceHistoryCard services={[{ kind: "app", key: "accounting" }]} />);

    fireEvent.change(screen.getByLabelText(/کلید هدف قیمت/), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));
    expect(await screen.findByText("کلید هدف قیمت را وارد کنید.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("نوع هدف قیمت"), { target: { value: "service" } });
    fireEvent.change(screen.getByLabelText(/کلید هدف قیمت/), { target: { value: "accounting" } });
    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));
    expect(await screen.findByText(/شناسهٔ سرویس باید به شکل/)).toBeTruthy();
    expect(mocks.platformFetch).not.toHaveBeenCalled();
  });

  it("shows the API refusal without inventing history and never sends a write", async () => {
    mocks.platformFetch.mockResolvedValue({
      ok: false,
      status: 403,
      code: "forbidden",
      data: undefined,
    });
    render(<BillingPriceHistoryCard />);

    fireEvent.click(screen.getByRole("button", { name: "نمایش تاریخچه و اثرپذیرها" }));
    expect(await screen.findByText("دسترسی مشاهدهٔ صورت‌حساب را ندارید.")).toBeTruthy();
    expect(screen.queryByText("نسخه‌های قیمت")).toBeNull();
    expect(mocks.platformFetch).toHaveBeenCalledWith(
      "/api/platform/billing/price-history?targetType=plan&targetKey=pro",
    );
  });
});
