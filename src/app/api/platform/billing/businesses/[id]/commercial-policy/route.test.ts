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

import { GET, PUT } from "./route";

const BUSINESS = "11111111-1111-4111-8111-111111111111";
const URL = `https://example.test/api/platform/billing/businesses/${BUSINESS}/commercial-policy`;

function context(id = BUSINESS) {
  return { params: Promise.resolve({ id }) };
}

function putRequest(body: unknown) {
  return new NextRequest(URL, { method: "PUT", body: JSON.stringify(body) });
}

function enrollmentRow(overrides: Record<string, unknown> = {}) {
  return {
    policy_version: 2,
    enrolled_at: "2026-12-31T12:00:00.000Z",
    note: "ثبت‌نام آزمایشی",
    independent_apps: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(
    (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
      run({ query: mocks.query }),
  );
  mocks.requireCapability.mockResolvedValue({
    session: { padmin: "admin-1" },
    error: null,
  });
  mocks.recentAuth.mockReturnValue(null);
});

describe("GET commercial policy enrolment", () => {
  it("requires billing.view, validates UUID, and maps missing enrolment to legacy 0", async () => {
    expect((await GET(new NextRequest(URL), context("bad"))).status).toBe(400);

    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: BUSINESS }] })
      .mockResolvedValueOnce({ rows: [] });
    const response = await GET(new NextRequest(URL), context());
    expect(response.status).toBe(200);
    expect(mocks.requireCapability).toHaveBeenCalledWith("billing.view");
    expect((await response.json()).policy).toMatchObject({
      policyVersion: 0,
      enrolled: false,
      source: "legacy",
    });
  });

  it("returns 404 for an unknown business", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    const response = await GET(new NextRequest(URL), context());
    expect(response.status).toBe(404);
  });
});

describe("PUT commercial policy enrolment", () => {
  it("requires billing.manage and recent auth before writes", async () => {
    mocks.requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    expect((await PUT(putRequest({ policyVersion: 2, expectedPolicyVersion: 0 }), context())).status).toBe(403);
    mocks.requireCapability.mockResolvedValueOnce({ session: { padmin: "admin-1" }, error: null });
    mocks.recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await PUT(putRequest({ policyVersion: 2, expectedPolicyVersion: 0 }), context())).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("validates UUID, version, expected version, enrolled-at token, note and independentApps", async () => {
    expect((await PUT(putRequest({ policyVersion: 2, expectedPolicyVersion: 0 }), context("bad"))).status).toBe(400);
    for (const body of [
      { policyVersion: 0, expectedPolicyVersion: 0, expectedEnrolledAt: null },
      { policyVersion: 2 },
      { policyVersion: 2, expectedPolicyVersion: 0 },
      { policyVersion: 2, expectedPolicyVersion: 0, expectedEnrolledAt: "not-a-date" },
      { policyVersion: 2, expectedPolicyVersion: 0, expectedEnrolledAt: 0 },
      { policyVersion: 2, expectedPolicyVersion: 0, expectedEnrolledAt: null, note: 1 },
      { policyVersion: 2, expectedPolicyVersion: 0, expectedEnrolledAt: null, independentApps: "yes" },
    ]) {
      expect((await PUT(putRequest(body), context())).status).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("serializes against retirement with the policy-version lock and refuses non-active versions", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: BUSINESS }] })
      .mockResolvedValueOnce({ rows: [{ status: "draft" }] });
    const draft = await PUT(
      putRequest({ policyVersion: 2, expectedPolicyVersion: 0, expectedEnrolledAt: null }),
      context(),
    );
    expect(draft.status).toBe(409);
    expect((await draft.json()).error).toBe("policy_version_not_active");
    expect(mocks.query.mock.calls[0]).toEqual([
      "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
      ["billing_policy_version:2"],
    ]);
    expect(mocks.query.mock.calls[1]).toEqual([
      "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
      [`business_commercial_policy:${BUSINESS}`],
    ]);
    expect(String(mocks.query.mock.calls[3][0])).toContain("FOR SHARE");
    expect(
      mocks.query.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes("INSERT INTO business_commercial_policies"),
      ),
    ).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects stale expected versions and same-version concurrent edits without writing or auditing", async () => {
    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: BUSINESS }] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [enrollmentRow({ policy_version: 2 })] });
    const stale = await PUT(
      putRequest({ policyVersion: 3, expectedPolicyVersion: 0, expectedEnrolledAt: null }),
      context(),
    );
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toBe("policy_enrollment_conflict");
    expect(mocks.audit).not.toHaveBeenCalled();

    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: BUSINESS }] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({
        rows: [
          enrollmentRow({
            policy_version: 2,
            enrolled_at: "2026-12-31T12:05:00.000Z",
            note: "ویرایش هم‌زمان",
          }),
        ],
      });
    const sameVersion = await PUT(
      putRequest({
        policyVersion: 2,
        expectedPolicyVersion: 2,
        expectedEnrolledAt: "2026-12-31T12:00:00.000Z",
        note: "بازنویسی",
      }),
      context(),
    );
    expect(sameVersion.status).toBe(409);
    const body = await sameVersion.json();
    expect(body.error).toBe("policy_enrollment_conflict");
    expect(body.current.note).toBe("ویرایش هم‌زمان");
    expect(
      mocks.query.mock.calls.some((call: unknown[]) =>
        String(call[0]).includes("INSERT INTO business_commercial_policies"),
      ),
    ).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("preserves independentApps when omitted, stores enrolled_by NULL, and audits before/after", async () => {
    const before = enrollmentRow({ policy_version: 1, independent_apps: true });
    const after = enrollmentRow({ policy_version: 2, independent_apps: true });
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: BUSINESS }] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [before] })
      .mockResolvedValueOnce({ rows: [after] });

    const response = await PUT(
      putRequest({
        policyVersion: 2,
        expectedPolicyVersion: 1,
        expectedEnrolledAt: "2026-12-31T12:00:00.000Z",
        note: "ثبت‌نام آزمایشی",
      }),
      context(),
    );
    expect(response.status).toBe(200);
    const insertCall = mocks.query.mock.calls.find((call: unknown[]) =>
      String(call[0]).includes("INSERT INTO business_commercial_policies"),
    );
    expect(insertCall?.[1]).toEqual([BUSINESS, 2, "ثبت‌نام آزمایشی", true]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "admin-1",
        businessId: BUSINESS,
        action: "billing.policy_enrollment.changed",
        payload: {
          before: expect.objectContaining({ policyVersion: 1, independentApps: true }),
          after: expect.objectContaining({ policyVersion: 2, independentApps: true }),
        },
      }),
      { query: mocks.query },
    );
  });
});
