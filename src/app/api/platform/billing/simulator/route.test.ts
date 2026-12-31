import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  simulate: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.guard,
  withPlatformScope: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
}));
vi.mock("@/lib/billing/quote/commercial-simulator", () => ({
  runCommercialSimulation: mocks.simulate,
}));

import { POST } from "./route";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";

function request(body: unknown) {
  return new Request("http://localhost/api/platform/billing/simulator", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue({ session: { adminId: "admin-1" }, error: null });
});

describe("POST /api/platform/billing/simulator", () => {
  it("requires billing.view before reading or simulating", async () => {
    mocks.guard.mockResolvedValue({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    });
    const res = await POST(request({ mode: "plan", planKey: "pro", termMonths: 3 }));
    expect(res.status).toBe(403);
    expect(mocks.guard).toHaveBeenCalledWith("billing.view");
    expect(mocks.simulate).not.toHaveBeenCalled();
  });

  it("normalizes and runs a read-only plan simulation with coupon", async () => {
    const simulation = { mode: "plan", readOnly: true, quote: null, refusal: "plan_not_found" };
    mocks.simulate.mockResolvedValue(simulation);
    const res = await POST(
      request({
        mode: "plan",
        planKey: "  pro  ",
        termMonths: 3,
        policyVersion: "2",
        coupon: { code: "  SPRING ", kind: "percent", value: 1000 },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ simulation });
    expect(mocks.simulate).toHaveBeenCalledWith({
      mode: "plan",
      planKey: "pro",
      termMonths: 3,
      policyVersion: 2,
      coupon: { code: "SPRING", kind: "percent", value: 1000 },
    });
  });

  it("validates a live coupon code read-only for a business and forwards it to the simulator", async () => {
    const simulation = {
      mode: "plan",
      readOnly: true,
      quote: null,
      refusal: "plan_not_found",
      couponPreview: {
        code: "SPRING",
        eligible: true,
        activeBusinessHold: false,
        activeBusinessHoldUntil: null,
      },
    };
    mocks.simulate.mockResolvedValue(simulation);
    const res = await POST(
      request({
        mode: "plan",
        planKey: "pro",
        termMonths: 3,
        businessId: `  ${BUSINESS}  `,
        couponCode: "  SPRING  ",
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.simulate).toHaveBeenCalledWith({
      mode: "plan",
      planKey: "pro",
      termMonths: 3,
      policyVersion: 0,
      coupon: null,
      couponCode: "SPRING",
      businessId: BUSINESS,
    });
  });

  it("rejects invalid plan inputs and coupons without simulating", async () => {
    for (const body of [
      { mode: "plan", planKey: "", termMonths: 3 },
      { mode: "plan", planKey: "pro", termMonths: 6 },
      { mode: "plan", planKey: "pro", termMonths: 3, policyVersion: -1 },
      { mode: "plan", planKey: "pro", termMonths: 3, coupon: { code: "X", kind: "percent", value: 10_001 } },
      { mode: "plan", planKey: "pro", termMonths: 3, couponCode: "SPRING" },
      { mode: "plan", planKey: "pro", termMonths: 3, couponCode: "SPRING", businessId: "not-a-uuid" },
      {
        mode: "plan",
        planKey: "pro",
        termMonths: 3,
        couponCode: "SPRING",
        businessId: BUSINESS,
        coupon: { code: "SPRING", kind: "percent", value: 1000 },
      },
      { mode: "plan", planKey: "pro", termMonths: 3, couponCode: 123, businessId: BUSINESS },
      { mode: "nope" },
    ]) {
      const res = await POST(request(body));
      expect(res.status).toBe(400);
    }
    expect(mocks.simulate).not.toHaveBeenCalled();
  });

  it("runs payg only for a valid business UUID and non-negative integer quantity", async () => {
    const simulation = { mode: "payg", readOnly: true };
    mocks.simulate.mockResolvedValue(simulation);

    const invalid = await POST(request({ mode: "payg", businessId: "not-a-uuid", meterKey: "m", quantity: 1 }));
    expect(invalid.status).toBe(400);
    const invalidQty = await POST(request({ mode: "payg", businessId: BUSINESS, meterKey: "m", quantity: -1 }));
    expect(invalidQty.status).toBe(400);
    expect(mocks.simulate).not.toHaveBeenCalled();

    const res = await POST(
      request({
        mode: "payg",
        businessId: BUSINESS,
        meterKey: "messaging.sms_segment",
        quantity: "100",
        capabilityKey: "messaging",
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.simulate).toHaveBeenCalledWith({
      mode: "payg",
      businessId: BUSINESS,
      meterKey: "messaging.sms_segment",
      quantity: 100,
      capabilityKey: "messaging",
    });
  });

  it("validates hybrid service identity and seconds, then runs the simulation", async () => {
    const simulation = { mode: "hybrid", readOnly: true };
    mocks.simulate.mockResolvedValue(simulation);

    const invalidService = await POST(
      request({ mode: "hybrid", businessId: BUSINESS, kind: "app", key: "no-such-app", seconds: 60 }),
    );
    expect(invalidService.status).toBe(400);
    expect(mocks.simulate).not.toHaveBeenCalled();

    const res = await POST(
      request({ mode: "hybrid", businessId: BUSINESS, kind: "app", key: "accounting", seconds: "3600" }),
    );
    expect(res.status).toBe(200);
    expect(mocks.simulate).toHaveBeenCalledWith({
      mode: "hybrid",
      businessId: BUSINESS,
      identity: { kind: "app", key: "accounting" },
      seconds: 3600,
    });
  });
});
