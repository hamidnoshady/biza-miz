import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  query: vi.fn(),
  requireCapability: vi.fn(),
  recentAuth: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  withoutTenantScopeTransaction: (
    reason: string,
    run: (client: { query: typeof mocks.query }) => unknown,
  ) => mocks.transaction(reason, run),
}));
vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: mocks.recentAuth }));

import { GET, POST } from "./route";

const LIST_URL = "https://example.test/api/platform/billing/coupons";
const COUPON_ID = "22222222-2222-4222-8222-222222222222";
const UPDATED_AT = "2026-12-31T12:00:00.000Z";
const ADMIN = "11111111-1111-4111-8111-111111111111";

function postRequest(body: unknown) {
  return new NextRequest(LIST_URL, { method: "POST", body: JSON.stringify(body) });
}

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
    max_redemptions_per_business: 1,
    redeemed_count: 3,
    status: "active",
    created_by: ADMIN,
    created_at: "2026-02-01T10:00:00.000Z",
    updated_at: UPDATED_AT,
    active_holds: 2,
    redeemed_rows: 3,
    released_rows: 1,
    redeemed_discount_rial: 1_500_000,
    ...overrides,
  };
}

function validCreate(overrides: Record<string, unknown> = {}) {
  return {
    action: "create",
    code: " nowruz-1405 ",
    description: "تخفیف نوروز",
    discountKind: "percent",
    percentBasisPoints: 2000,
    minTermMonths: 1,
    validFrom: "2026-03-01T00:00:00.000Z",
    validUntil: null,
    maxRedemptions: 100,
    maxRedemptionsPerBusiness: 1,
    status: "active",
    ...overrides,
  };
}

function validUpdate(overrides: Record<string, unknown> = {}) {
  return {
    action: "update",
    id: COUPON_ID,
    expectedUpdatedAt: UPDATED_AT,
    expectedRedeemedCount: 3,
    description: "تخفیف نوروز ویرایش‌شده",
    discountKind: "percent",
    percentBasisPoints: 2500,
    minTermMonths: 3,
    validFrom: "2026-03-01T00:00:00.000Z",
    validUntil: "2026-04-01T00:00:00.000Z",
    maxRedemptions: 120,
    maxRedemptionsPerBusiness: 2,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
  mocks.recentAuth.mockReturnValue(null);
  mocks.audit.mockResolvedValue(undefined);
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.transaction.mockImplementation(
    async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
      run({ query: mocks.query }),
  );
});

describe("GET /api/platform/billing/coupons", () => {
  it("requires billing.view before opening a transaction", async () => {
    mocks.requireCapability.mockResolvedValueOnce({
      error: new Response(null, { status: 403 }),
    });
    const response = await GET(new Request(`${LIST_URL}?limit=25`));
    expect(response.status).toBe(403);
    expect(mocks.requireCapability).toHaveBeenCalledWith("billing.view");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects malformed query, status, limit and offset before querying", async () => {
    for (const query of [
      `q=${"a".repeat(101)}`,
      "status=deleted",
      "limit=0",
      "limit=101",
      "offset=-1",
      "limit=abc",
    ]) {
      const response = await GET(new Request(`${LIST_URL}?${query}`));
      expect(response.status, query).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("lists paged coupons with search/status filters and redemption stats", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ total: 7 }] })
      .mockResolvedValueOnce({ rows: [couponRow()] });

    const response = await GET(
      new Request(`${LIST_URL}?status=active&limit=25&offset=0&q=${encodeURIComponent("نوروز")}`),
    );
    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      coupons: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
      query: string;
      status: string;
    };
    expect(data.total).toBe(7);
    expect(data.limit).toBe(25);
    expect(data.offset).toBe(0);
    expect(data.query).toBe("نوروز");
    expect(data.status).toBe("active");
    expect(data.coupons[0]).toMatchObject({
      id: COUPON_ID,
      code: "NOWRUZ-1405",
      discountKind: "percent",
      percentBasisPoints: 2000,
      amountRial: null,
      minTermMonths: 1,
      maxRedemptions: 100,
      maxRedemptionsPerBusiness: 1,
      redeemedCount: 3,
      status: "active",
      updatedAt: UPDATED_AT,
      stats: {
        activeHolds: 2,
        redemptionRows: 3,
        releasedAttempts: 1,
        redeemedDiscountRial: 1_500_000,
        remainingCapacity: 95,
      },
    });
    const secondCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(secondCall[0]).toContain("billing_coupon_redemptions");
    expect(secondCall[0]).toContain("reserved_until > now()");
    expect(secondCall[1]).toEqual(["active", "%نوروز%", 25, 0]);
  });

  it("escapes LIKE wildcards in the search term and reports unlimited capacity as null", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({
        rows: [couponRow({ max_redemptions: null, redeemed_count: 0, active_holds: 0 })],
      });
    const response = await GET(
      new Request(`${LIST_URL}?q=${encodeURIComponent("50%_x")}&status=paused&offset=25`),
    );
    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      coupons: Array<{ stats: { remainingCapacity: number | null } }>;
    };
    expect(data.coupons[0].stats.remainingCapacity).toBeNull();
    const secondCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(secondCall[1]).toEqual(["paused", "%50\\%\\_x%", 50, 25]);
  });
});

describe("POST /api/platform/billing/coupons", () => {
  it("requires billing.manage and recent auth before opening a transaction", async () => {
    mocks.requireCapability.mockResolvedValueOnce({
      error: new Response(null, { status: 403 }),
    });
    expect((await POST(postRequest(validCreate()))).status).toBe(403);
    expect(mocks.recentAuth).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();

    mocks.recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await POST(postRequest(validCreate()))).status).toBe(401);
    expect(mocks.recentAuth).toHaveBeenCalledWith({ padmin: ADMIN });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("validates actions and fields strictly before any transaction", async () => {
    const invalidBodies: unknown[] = [
      null,
      [],
      { action: "delete" },
      validCreate({ code: "A" }),
      validCreate({ code: "BAD CODE" }),
      validCreate({ code: "کد-فارسی" }),
      validCreate({ description: 12 }),
      validCreate({ description: "x".repeat(501) }),
      validCreate({ discountKind: "other" }),
      validCreate({ percentBasisPoints: 0 }),
      validCreate({ percentBasisPoints: 10001 }),
      validCreate({ percentBasisPoints: 2000, amountRial: 5000 }),
      validCreate({ discountKind: "fixed", amountRial: 5000 }),
      validCreate({ discountKind: "fixed", percentBasisPoints: null, amountRial: 0 }),
      validCreate({ minTermMonths: 2 }),
      validCreate({ validFrom: "not-a-date" }),
      validCreate({ validUntil: "2026-03-01T00:00:00.000Z" }),
      validCreate({ maxRedemptions: 0 }),
      validCreate({ maxRedemptionsPerBusiness: 0 }),
      validCreate({ status: "retired" }),
      validUpdate({ id: "not-a-uuid" }),
      validUpdate({ expectedUpdatedAt: "not-a-date" }),
      validUpdate({ expectedRedeemedCount: -1 }),
      validUpdate({ percentBasisPoints: null }),
    ];
    for (const body of invalidBodies) {
      const response = await POST(postRequest(body));
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("creates a normalized coupon, checks duplicates under lock, and audits before/after", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow()] });

    const response = await POST(postRequest(validCreate()));
    expect(response.status).toBe(200);
    const data = (await response.json()) as { coupon: { code: string; status: string } };
    expect(data.coupon.code).toBe("NOWRUZ-1405");
    expect(data.coupon.status).toBe("active");

    const lockCall = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(lockCall[0]).toContain("pg_advisory_xact_lock");
    expect(lockCall[1]).toEqual(["billing_coupon_code:nowruz-1405"]);
    const existingCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(existingCall[0]).toContain("WHERE code = $1");
    expect(existingCall[1]).toEqual(["NOWRUZ-1405"]);
    const insertCall = mocks.query.mock.calls[2] as [string, unknown[]];
    expect(insertCall[0]).toContain("INSERT INTO billing_coupons");
    expect(insertCall[1]).toEqual([
      "NOWRUZ-1405",
      "تخفیف نوروز",
      "percent",
      2000,
      null,
      1,
      "2026-03-01T00:00:00.000Z",
      null,
      100,
      1,
      "active",
      ADMIN,
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: ADMIN,
        action: "billing.coupon.created",
        entity: "billing_coupons",
        entityId: COUPON_ID,
        payload: expect.objectContaining({
          before: null,
          after: expect.objectContaining({ code: "NOWRUZ-1405", percentBasisPoints: 2000 }),
        }),
      }),
      { query: mocks.query },
    );
  });

  it("returns 409 with the current row when the coupon code already exists", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "paused" })] });

    const response = await POST(postRequest(validCreate()));
    expect(response.status).toBe(409);
    const data = (await response.json()) as {
      error: string;
      current: { code: string; status: string };
    };
    expect(data.error).toBe("coupon_code_conflict");
    expect(data.current).toMatchObject({ code: "NOWRUZ-1405", status: "paused" });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("updates editable fields with optimistic tokens and records before/after audit", async () => {
    const updatedRow = couponRow({
      description: "تخفیف نوروز ویرایش‌شده",
      percent_basis_points: 2500,
      min_term_months: 3,
      valid_until: "2026-04-01T00:00:00.000Z",
      max_redemptions: 120,
      max_redemptions_per_business: 2,
      updated_at: "2026-12-31T12:00:01.000Z",
    });
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow()] })
      .mockResolvedValueOnce({ rows: [{ live: "4" }] })
      .mockResolvedValueOnce({ rows: [{ max_used: "1" }] })
      .mockResolvedValueOnce({ rows: [updatedRow] });

    const response = await POST(postRequest(validUpdate()));
    expect(response.status).toBe(200);
    const data = (await response.json()) as { coupon: Record<string, unknown> };
    expect(data.coupon).toMatchObject({
      description: "تخفیف نوروز ویرایش‌شده",
      percentBasisPoints: 2500,
      minTermMonths: 3,
      updatedAt: "2026-12-31T12:00:01.000Z",
    });

    const detailCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(detailCall[0]).toContain("FOR UPDATE");
    expect(detailCall[1]).toEqual([COUPON_ID]);
    const holdsCall = mocks.query.mock.calls[2] as [string, unknown[]];
    expect(holdsCall[0]).toContain("FROM billing_coupon_redemptions");
    expect(holdsCall[0]).toContain("status = 'reserved'");
    expect(holdsCall[0]).toContain("reserved_until > now()");
    expect(holdsCall[1]).toEqual([COUPON_ID]);
    const businessCall = mocks.query.mock.calls[3] as [string, unknown[]];
    expect(businessCall[0]).toContain("GROUP BY business_id");
    expect(businessCall[0]).toContain("status = 'reserved'");
    expect(businessCall[0]).toContain("reserved_until > now()");
    expect(businessCall[1]).toEqual([COUPON_ID]);
    const updateCall = mocks.query.mock.calls[4] as [string, unknown[]];
    expect(updateCall[0]).toContain("UPDATE billing_coupons");
    expect(updateCall[0]).toContain("GREATEST(clock_timestamp(), updated_at");
    expect(updateCall[1]).toEqual([
      COUPON_ID,
      "تخفیف نوروز ویرایش‌شده",
      "percent",
      2500,
      null,
      3,
      "2026-03-01T00:00:00.000Z",
      "2026-04-01T00:00:00.000Z",
      120,
      2,
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "billing.coupon.updated",
        entityId: COUPON_ID,
        payload: expect.objectContaining({
          before: expect.objectContaining({ percentBasisPoints: 2000, redeemedCount: 3 }),
          after: expect.objectContaining({ percentBasisPoints: 2500 }),
        }),
      }),
      { query: mocks.query },
    );
  });

  it("rejects stale updated-at or redeemed-count tokens with 409 and no write", async () => {
    for (const override of [
      { expectedUpdatedAt: "2026-12-31T11:59:59.000Z" },
      { expectedRedeemedCount: 2 },
    ]) {
      vi.clearAllMocks();
      mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
      mocks.recentAuth.mockReturnValue(null);
      mocks.audit.mockResolvedValue(undefined);
      mocks.transaction.mockImplementation(
        async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
          run({ query: mocks.query }),
      );
      mocks.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [couponRow()] });

      const response = await POST(postRequest(validUpdate(override)));
      expect(response.status).toBe(409);
      const data = (await response.json()) as {
        error: string;
        current: { updatedAt: string; redeemedCount: number };
      };
      expect(data.error).toBe("coupon_conflict");
      expect(data.current).toMatchObject({ updatedAt: UPDATED_AT, redeemedCount: 3 });
      expect(mocks.query).toHaveBeenCalledTimes(2);
      expect(mocks.audit).not.toHaveBeenCalled();
    }
  });

  it("refuses editing retired coupons and lowering capacity below redeemed count", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "retired" })] });
    const retired = await POST(postRequest(validUpdate()));
    expect(retired.status).toBe(409);
    expect(((await retired.json()) as { error: string }).error).toBe("coupon_retired");

    vi.clearAllMocks();
    mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
    mocks.recentAuth.mockReturnValue(null);
    mocks.audit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(
      async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
        run({ query: mocks.query }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ redeemed_count: 10 })] })
      .mockResolvedValueOnce({ rows: [{ live: "0" }] });
    const capacity = await POST(
      postRequest(validUpdate({ expectedRedeemedCount: 10, maxRedemptions: 5 })),
    );
    expect(capacity.status).toBe(409);
    expect(((await capacity.json()) as { error: string }).error).toBe(
      "coupon_capacity_conflict",
    );
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("counts live holds under the coupon lock when lowering the cap, allowing exactly redeemed + live holds", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ redeemed_count: 3 })] })
      .mockResolvedValueOnce({ rows: [{ live: "4" }] });
    const below = await POST(
      postRequest(validUpdate({ expectedRedeemedCount: 3, maxRedemptions: 6 })),
    );
    expect(below.status).toBe(409);
    expect(((await below.json()) as { error: string }).error).toBe("coupon_capacity_conflict");
    const detailCall = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(detailCall[0]).toContain("FOR UPDATE");
    const holdsCall = mocks.query.mock.calls[2] as [string, unknown[]];
    expect(holdsCall[0]).toContain("FROM billing_coupon_redemptions");
    expect(holdsCall[0]).toContain("status = 'reserved'");
    expect(holdsCall[0]).toContain("reserved_until > now()");
    expect(holdsCall[1]).toEqual([COUPON_ID]);
    expect(
      mocks.query.mock.calls.some(([sql]) => String(sql).includes("UPDATE billing_coupons")),
    ).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
    mocks.recentAuth.mockReturnValue(null);
    mocks.audit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(
      async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
        run({ query: mocks.query }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ redeemed_count: 3 })] })
      .mockResolvedValueOnce({ rows: [{ live: "4" }] })
      .mockResolvedValueOnce({ rows: [{ max_used: "1" }] })
      .mockResolvedValueOnce({
        rows: [
          couponRow({
            redeemed_count: 3,
            max_redemptions: 7,
            updated_at: "2026-12-31T12:00:01.000Z",
          }),
        ],
      });
    const boundary = await POST(
      postRequest(validUpdate({ expectedRedeemedCount: 3, maxRedemptions: 7 })),
    );
    expect(boundary.status).toBe(200);
    expect(((await boundary.json()) as { coupon: { maxRedemptions: number } }).coupon).toMatchObject({
      maxRedemptions: 7,
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "billing.coupon.updated", entityId: COUPON_ID }),
      { query: mocks.query },
    );
  });

  it("rejects lowering the per-business cap below redeemed + live holds, allowing equality", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ redeemed_count: 3 })] })
      .mockResolvedValueOnce({ rows: [{ live: "1" }] })
      .mockResolvedValueOnce({ rows: [{ max_used: "3" }] });
    const below = await POST(
      postRequest(validUpdate({ expectedRedeemedCount: 3, maxRedemptionsPerBusiness: 2 })),
    );
    expect(below.status).toBe(409);
    expect(((await below.json()) as { error: string }).error).toBe(
      "coupon_business_capacity_conflict",
    );
    expect(
      mocks.query.mock.calls.some(([sql]) => String(sql).includes("UPDATE billing_coupons")),
    ).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();

    vi.clearAllMocks();
    mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
    mocks.recentAuth.mockReturnValue(null);
    mocks.audit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(
      async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
        run({ query: mocks.query }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ redeemed_count: 3 })] })
      .mockResolvedValueOnce({ rows: [{ live: "1" }] })
      .mockResolvedValueOnce({ rows: [{ max_used: "3" }] })
      .mockResolvedValueOnce({
        rows: [
          couponRow({
            redeemed_count: 3,
            max_redemptions_per_business: 3,
            updated_at: "2026-12-31T12:00:01.000Z",
          }),
        ],
      });
    const equal = await POST(
      postRequest(validUpdate({ expectedRedeemedCount: 3, maxRedemptionsPerBusiness: 3 })),
    );
    expect(equal.status).toBe(200);
    expect(
      ((await equal.json()) as { coupon: { maxRedemptionsPerBusiness: number } }).coupon,
    ).toMatchObject({ maxRedemptionsPerBusiness: 3 });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "billing.coupon.updated", entityId: COUPON_ID }),
      { query: mocks.query },
    );
  });

  it("returns 404 for a missing coupon", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const response = await POST(
      postRequest({
        action: "pause",
        id: COUPON_ID,
        expectedUpdatedAt: UPDATED_AT,
        expectedRedeemedCount: 3,
      }),
    );
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toBe("coupon_not_found");
  });

  it("applies explicit status transitions with before/after audit and rejects invalid ones", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow()] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "paused", updated_at: "2026-12-31T12:00:01.000Z" })] });
    const paused = await POST(
      postRequest({
        action: "pause",
        id: COUPON_ID,
        expectedUpdatedAt: UPDATED_AT,
        expectedRedeemedCount: 3,
      }),
    );
    expect(paused.status).toBe(200);
    expect(((await paused.json()) as { coupon: { status: string } }).coupon.status).toBe(
      "paused",
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "billing.coupon.paused",
        payload: expect.objectContaining({
          before: expect.objectContaining({ status: "active" }),
          after: expect.objectContaining({ status: "paused" }),
        }),
      }),
      { query: mocks.query },
    );

    vi.clearAllMocks();
    mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
    mocks.recentAuth.mockReturnValue(null);
    mocks.audit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(
      async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
        run({ query: mocks.query }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "active" })] });
    const resumeActive = await POST(
      postRequest({
        action: "resume",
        id: COUPON_ID,
        expectedUpdatedAt: UPDATED_AT,
        expectedRedeemedCount: 3,
      }),
    );
    expect(resumeActive.status).toBe(409);
    expect(((await resumeActive.json()) as { error: string }).error).toBe(
      "coupon_status_conflict",
    );
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("retires a coupon permanently and refuses a second retire", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow()] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "retired", updated_at: "2026-12-31T12:00:01.000Z" })] });
    const retired = await POST(
      postRequest({
        action: "retire",
        id: COUPON_ID,
        expectedUpdatedAt: UPDATED_AT,
        expectedRedeemedCount: 3,
      }),
    );
    expect(retired.status).toBe(200);
    expect(((await retired.json()) as { coupon: { status: string } }).coupon.status).toBe(
      "retired",
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "billing.coupon.retired" }),
      { query: mocks.query },
    );

    vi.clearAllMocks();
    mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN } });
    mocks.recentAuth.mockReturnValue(null);
    mocks.audit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(
      async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
        run({ query: mocks.query }),
    );
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [couponRow({ status: "retired" })] });
    const again = await POST(
      postRequest({
        action: "retire",
        id: COUPON_ID,
        expectedUpdatedAt: UPDATED_AT,
        expectedRedeemedCount: 3,
      }),
    );
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("coupon_status_conflict");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
