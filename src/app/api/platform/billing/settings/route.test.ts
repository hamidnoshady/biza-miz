import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  previewCommercialQuote: vi.fn(),
  readCommercialSettings: vi.fn(),
  requirePlatformAdmin: vi.fn(),
  requirePlatformCapability: vi.fn(),
  saveCommercialSettings: vi.fn(),
}));

vi.mock("@/lib/billing/runtime", () => ({
  previewCommercialQuote: mocks.previewCommercialQuote,
  readCommercialSettings: mocks.readCommercialSettings,
  saveCommercialSettings: mocks.saveCommercialSettings,
}));
vi.mock("@/lib/platform-auth", () => ({
  requirePlatformAdmin: mocks.requirePlatformAdmin,
  requirePlatformCapability: mocks.requirePlatformCapability,
  withPlatformScope: (handler: unknown) => handler,
}));

import { PUT } from "./route";

const URL = "https://example.test/api/platform/billing/settings";

function putRequest(body: unknown) {
  return new NextRequest(URL, { method: "PUT", body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requirePlatformCapability.mockResolvedValue({
    session: { padmin: "admin" },
    error: null,
  });
  mocks.requirePlatformAdmin.mockResolvedValue({
    session: { padmin: "admin" },
    error: null,
  });
  mocks.saveCommercialSettings.mockResolvedValue(undefined);
  mocks.readCommercialSettings.mockResolvedValue({
    term_discount_bps_1: 0,
    term_discount_bps_3: 1250,
    term_discount_bps_12: 2500,
    coupon_stacking_enabled: true,
  });
});

describe("commercial settings term discounts", () => {
  it("requires billing.manage before writing", async () => {
    mocks.requirePlatformCapability.mockResolvedValueOnce({
      error: new Response(null, { status: 403 }),
    });
    const response = await PUT(putRequest({ termDiscountBps3: 1000 }));
    expect(response.status).toBe(403);
    expect(mocks.saveCommercialSettings).not.toHaveBeenCalled();
  });

  it("persists 1/3/12-month basis points and the stacking flag", async () => {
    const response = await PUT(
      putRequest({
        termDiscountBps1: 0,
        termDiscountBps3: 1250,
        termDiscountBps12: 2500,
        couponStackingEnabled: true,
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.saveCommercialSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        termDiscountBps1: 0,
        termDiscountBps3: 1250,
        termDiscountBps12: 2500,
        couponStackingEnabled: true,
      }),
    );
    expect((await response.json()).settings).toMatchObject({
      term_discount_bps_3: 1250,
      term_discount_bps_12: 2500,
      coupon_stacking_enabled: true,
    });
  });

  it("rejects rates outside 0..10000 basis points", async () => {
    const response = await PUT(putRequest({ termDiscountBps12: 10_001 }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_number" });
    expect(mocks.saveCommercialSettings).not.toHaveBeenCalled();
  });

  it("keeps omitted fields undefined so partial updates preserve other rules", async () => {
    const response = await PUT(putRequest({ termDiscountBps3: 0 }));
    expect(response.status).toBe(200);
    const saved = mocks.saveCommercialSettings.mock.calls[0][0];
    expect(saved).toMatchObject({ termDiscountBps3: 0 });
    expect(saved.invoicePrefix).toBeUndefined();
    expect(saved.taxRateBps).toBeUndefined();
    expect(saved.couponStackingEnabled).toBeUndefined();
  });
});
