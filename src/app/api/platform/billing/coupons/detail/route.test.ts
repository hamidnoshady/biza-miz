import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  requireCapability: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  withoutTenantScopeTransaction: (
    reason: string,
    run: (client: { query: typeof mocks.query }) => unknown,
  ) => mocks.transaction(reason, run),
}));
vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));

import { GET } from "./route";

const DETAIL_URL = "https://example.test/api/platform/billing/coupons/detail";
const COUPON_ID = "22222222-2222-4222-8222-222222222222";
const BUSINESS_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN = "11111111-1111-4111-8111-111111111111";

function couponRow(overrides: Record<string, unknown> = {}) {
  return {
    id: COUPON_ID,
    code: "NOWRUZ-1405",
    description: "تخفیف نوروز",
    discount_kind: "percent",
    percent_basis_points: 2000,
    amount_rial: null,
    min_term_months: 1,
    valid_from: "2026-03-01T00:00:00.000Z",
    valid_until: null,
    max_redemptions: 100,
    max_redemptions_per_business: 2,
    redeemed_count: 3,
    status: "active",
    created_by: ADMIN,
    created_at: "2026-02-01T10:00:00.000Z",
    updated_at: "2026-12-31T12:00:00.000Z",
    active_holds: 2,
    redeemed_rows: 3,
    released_rows: 1,
    redeemed_discount_rial: 1_500_000,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.transaction.mockImplementation(
    async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
      run({ query: mocks.query }),
  );
});

describe("GET /api/platform/billing/coupons/detail", () => {
  it("requires billing.view before opening a transaction", async () => {
    mocks.requireCapability.mockResolvedValueOnce({
      error: new Response(null, { status: 403 }),
    });
    const response = await GET(new NextRequest(`${DETAIL_URL}?id=${COUPON_ID}`));
    expect(response.status).toBe(403);
    expect(mocks.requireCapability).toHaveBeenCalledWith("billing.view");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects a missing or malformed coupon id before querying", async () => {
    for (const url of [DETAIL_URL, `${DETAIL_URL}?id=not-a-uuid`]) {
      const response = await GET(new NextRequest(url));
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe("invalid_coupon_id");
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the coupon does not exist", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    const response = await GET(new NextRequest(`${DETAIL_URL}?id=${COUPON_ID}`));
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toBe("coupon_not_found");
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("returns coupon stats, recent cross-tenant redemptions and coupon audit history", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [couponRow()] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            business_id: BUSINESS_ID,
            business_name: "کسب‌وکار نمونه",
            quote_id: "55555555-5555-4555-8555-555555555555",
            status: "redeemed",
            amount_rial: "5000000",
            reserved_until: "2026-12-31T12:30:00.000Z",
            redeemed_at: "2026-12-31T12:05:00.000Z",
            created_at: "2026-12-31T12:00:00.000Z",
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "99",
            action: "billing.coupon.updated",
            entity_id: COUPON_ID,
            payload: { before: { percentBasisPoints: 1500 }, after: { percentBasisPoints: 2000 } },
            created_at: "2026-12-31T12:00:00.000Z",
            actor_name: "مدیر پلتفرم",
            actor_role: "superadmin",
          },
        ],
      });

    const response = await GET(new NextRequest(`${DETAIL_URL}?id=${COUPON_ID}`));
    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      coupon: { code: string; stats: { remainingCapacity: number } };
      redemptions: Array<Record<string, unknown>>;
      audit: Array<Record<string, unknown>>;
      limits: { history: number };
    };
    expect(data.coupon).toMatchObject({
      id: COUPON_ID,
      code: "NOWRUZ-1405",
      stats: { activeHolds: 2, redemptionRows: 3, remainingCapacity: 95 },
    });
    expect(data.redemptions[0]).toMatchObject({
      businessId: BUSINESS_ID,
      businessName: "کسب‌وکار نمونه",
      status: "redeemed",
      amountRial: 5_000_000,
      redeemedAt: "2026-12-31T12:05:00.000Z",
    });
    expect(data.audit[0]).toMatchObject({
      id: "99",
      action: "billing.coupon.updated",
      entityId: COUPON_ID,
      actorName: "مدیر پلتفرم",
      actorRole: "superadmin",
    });
    expect(data.limits.history).toBe(50);

    const couponCall = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(couponCall[0]).toContain("WHERE c.id = $1");
    expect(couponCall[1]).toEqual([COUPON_ID]);
    const redemptionCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(redemptionCall[0]).toContain("FROM billing_coupon_redemptions r");
    expect(redemptionCall[0]).toContain("LEFT JOIN businesses b ON b.id = r.business_id");
    expect(redemptionCall[0]).toContain("ORDER BY r.created_at DESC");
    expect(redemptionCall[1]).toEqual([COUPON_ID, 50]);
    const auditCall = mocks.query.mock.calls[2] as [string, unknown[]];
    expect(auditCall[0]).toContain("FROM platform_audit_log a");
    expect(auditCall[0]).toContain("a.entity = 'billing_coupons'");
    expect(auditCall[0]).toContain("a.action = ANY($2::text[])");
    expect(auditCall[1]).toEqual([
      COUPON_ID,
      [
        "billing.coupon.created",
        "billing.coupon.updated",
        "billing.coupon.paused",
        "billing.coupon.resumed",
        "billing.coupon.retired",
      ],
      50,
    ]);
  });
});
