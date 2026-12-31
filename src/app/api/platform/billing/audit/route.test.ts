import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ query: mocks.query }));
vi.mock("@/lib/platform-auth", () => ({
  requirePlatformAdmin: mocks.requireAdmin,
  withPlatformScope: (handler: unknown) => handler,
}));

import { GET } from "./route";

const AUDIT_URL = "https://example.test/api/platform/billing/audit";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue({ session: { padmin: "admin-1" } });
  mocks.query.mockResolvedValue({ rows: [] });
});

describe("GET /api/platform/billing/audit", () => {
  it("includes coupon catalogue actions in the billing audit filter and catalogue", async () => {
    const response = await GET(
      new NextRequest(`${AUDIT_URL}?action=billing.coupon.paused&entity=billing_coupons`),
    );
    expect(response.status).toBe(200);
    const data = (await response.json()) as { actions: string[]; entries: unknown[] };
    expect(data.actions).toEqual(
      expect.arrayContaining([
        "billing.coupon.created",
        "billing.coupon.updated",
        "billing.coupon.paused",
        "billing.coupon.resumed",
        "billing.coupon.retired",
      ]),
    );
    const call = mocks.query.mock.calls[0] as [string, unknown[]];
    const params = call[1] as unknown[];
    expect(params[0]).toEqual(
      expect.arrayContaining([
        "billing.coupon.created",
        "billing.coupon.updated",
        "billing.coupon.paused",
        "billing.coupon.resumed",
        "billing.coupon.retired",
      ]),
    );
    expect(params[2]).toBe("billing.coupon.paused");
    expect(params[4]).toBe("billing_coupons");
  });

  it("still rejects unknown audit actions", async () => {
    const response = await GET(new NextRequest(`${AUDIT_URL}?action=not.an.action`));
    expect(response.status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
