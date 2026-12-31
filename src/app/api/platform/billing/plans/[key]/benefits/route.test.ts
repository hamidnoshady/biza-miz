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
  withoutTenantScopeTransaction: (reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
    mocks.transaction(reason, run),
}));
vi.mock("@/lib/platform-auth", () => ({
  platformAudit: mocks.audit,
  requirePlatformCapability: mocks.requireCapability,
  withPlatformScope: (handler: unknown) => handler,
}));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: mocks.recentAuth }));

import { GET, POST } from "./route";

const PLAN_KEY = "business";
const BENEFIT_ID = "service:app:accounting/setup_once@services.activation";
const URL = `https://example.test/api/platform/billing/plans/${PLAN_KEY}/benefits`;

interface Row {
  benefit_id: string;
  benefit_kind: string;
  capability_key: string;
  service_kind: string | null;
  service_key: string | null;
  meter_key: string | null;
  inclusion: "included" | "discounted" | "uncovered";
  discount_basis_points: number;
  charges_tariff_when_included: boolean;
  provider_cost_policy: "pass_through" | "absorbed" | null;
  approved: boolean;
  policy_version: number;
  updated_by: string | null;
  updated_at: string;
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    benefit_id: BENEFIT_ID,
    benefit_kind: "setup_once",
    capability_key: "services.activation",
    service_kind: "app",
    service_key: "accounting",
    meter_key: null,
    inclusion: "included",
    discount_basis_points: 0,
    charges_tariff_when_included: false,
    provider_cost_policy: null,
    approved: true,
    policy_version: 0,
    updated_by: "admin",
    updated_at: "2026-12-31T12:00:00.000Z",
    ...overrides,
  };
}

function postRequest(body: unknown) {
  return new NextRequest(URL, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const validBody = {
  benefitId: BENEFIT_ID,
  inclusion: "included",
  discountBasisPoints: 0,
  chargesTariffWhenIncluded: false,
  providerCostPolicy: null,
  approved: true,
  policyVersion: 0,
  expectedUpdatedAt: null,
};

function context() {
  return { params: Promise.resolve({ key: PLAN_KEY }) };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireCapability.mockResolvedValue({ session: { padmin: "admin" }, error: null });
  mocks.recentAuth.mockReturnValue(null);
  mocks.transaction.mockImplementation((_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
    run({ query: mocks.query }),
  );
  mocks.audit.mockResolvedValue(undefined);
});

describe("plan benefits admin API", () => {
  it("requires billing.view for GET and returns rows plus policy-version coverage preview", async () => {
    mocks.requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    const forbidden = await GET(new NextRequest(URL), context());
    expect(forbidden.status).toBe(403);
    expect(mocks.query).not.toHaveBeenCalled();

    const rows = [
      row({ updated_at: "2026-12-31T12:00:00.000Z" }),
      row({ benefit_id: "meter:ai.credit/metered_usage@ai.chat", benefit_kind: "metered_usage", capability_key: "ai.chat", service_kind: null, service_key: null, meter_key: "ai.credit", inclusion: "discounted", discount_basis_points: 2000, policy_version: 2 }),
      row({ benefit_id: "capability:ai/access", benefit_kind: "access", capability_key: "ai", service_kind: null, service_key: null, meter_key: null, approved: false }),
    ];
    mocks.query
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows });

    const response = await GET(new NextRequest(`${URL}?policyVersion=1`), context());
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(mocks.requireCapability).toHaveBeenLastCalledWith("billing.view");
    expect(data.benefits).toHaveLength(3);
    expect(data.benefits[1]).toMatchObject({ discountBasisPoints: 2000, policyVersion: 2 });
    expect(data.preview.policyVersion).toBe(1);
    expect(data.preview.effective.map((b: { benefitId: string }) => b.benefitId)).toEqual([BENEFIT_ID]);
  });

  it("rejects an invalid preview policy version before querying", async () => {
    const response = await GET(new NextRequest(`${URL}?policyVersion=-1`), context());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_policy_version" });
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("allows standalone capability access but rejects targetless charge kinds", async () => {
    const saved = row({
      benefit_id: "capability:ai/access",
      benefit_kind: "access",
      capability_key: "ai",
      service_kind: null,
      service_key: null,
      meter_key: null,
    });
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [saved] });

    const response = await POST(
      postRequest({ ...validBody, benefitId: "capability:ai/access" }),
      context(),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).benefit).toMatchObject({
      benefitId: "capability:ai/access",
      benefitKind: "access",
      serviceKind: null,
      serviceKey: null,
      meterKey: null,
    });
  });

  it("requires billing.manage and recent auth before writes", async () => {
    mocks.requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    expect((await POST(postRequest(validBody), context())).status).toBe(403);
    mocks.requireCapability.mockResolvedValueOnce({ session: { padmin: "admin" }, error: null });
    mocks.recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await POST(postRequest(validBody), context())).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("validates identity and commercial combinations without opening a transaction", async () => {
    for (const body of [
      { ...validBody, benefitId: "not-a-benefit" },
      { ...validBody, benefitId: "capability:services.activation/setup_once" },
      { ...validBody, benefitId: "capability:ai.chat/enabled_time" },
      { ...validBody, benefitId: "capability:ai.chat/metered_usage" },
      { ...validBody, benefitId: "capability:ai.chat/allowance_overage" },
      { ...validBody, benefitId: "capability:ai.chat/provider_cost", providerCostPolicy: "absorbed" },
      { ...validBody, inclusion: "discounted", discountBasisPoints: 0 },
      { ...validBody, inclusion: "uncovered", discountBasisPoints: 100 },
      { ...validBody, inclusion: "uncovered", chargesTariffWhenIncluded: true },
      { ...validBody, providerCostPolicy: "pass_through" },
      { ...validBody, approved: "yes" },
      { ...validBody, policyVersion: -1 },
      { ...validBody, expectedUpdatedAt: "not-a-date" },
    ]) {
      const response = await POST(postRequest(body), context());
      expect(response.status).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("refuses a stale edit with 409 and does not insert or audit", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [row({ updated_at: "2026-12-31T12:05:00.000Z" })] });

    const response = await POST(
      postRequest({ ...validBody, expectedUpdatedAt: "2026-12-31T12:00:00.000Z" }),
      context(),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "benefit_version_conflict",
      currentUpdatedAt: "2026-12-31T12:05:00.000Z",
    });
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls.some((call) => String(call[0]).includes("INSERT INTO billing_plan_benefits"))).toBe(false);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("normalizes identity fields, checks policy version, upserts and audits before/after", async () => {
    const current = row({ inclusion: "uncovered", approved: false, updated_at: "2026-12-31T12:00:00.000Z" });
    const saved = row({
      inclusion: "discounted",
      discount_basis_points: 2500,
      policy_version: 2,
      updated_at: "2026-12-31T12:10:00.000Z",
    });
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [{ version: 2 }] })
      .mockResolvedValueOnce({ rows: [current] })
      .mockResolvedValueOnce({ rows: [saved] });

    const response = await POST(
      postRequest({
        ...validBody,
        inclusion: "discounted",
        discountBasisPoints: 2500,
        approved: true,
        policyVersion: 2,
        expectedUpdatedAt: "2026-12-31T12:00:00.000Z",
      }),
      context(),
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.benefit).toMatchObject({
      benefitId: BENEFIT_ID,
      benefitKind: "setup_once",
      capabilityKey: "services.activation",
      serviceKind: "app",
      serviceKey: "accounting",
      meterKey: null,
      inclusion: "discounted",
      discountBasisPoints: 2500,
      approved: true,
      policyVersion: 2,
    });
    expect(mocks.query).toHaveBeenNthCalledWith(3, expect.stringContaining("billing_policy_versions"), [2]);
    const insertCall = mocks.query.mock.calls[4];
    expect(String(insertCall[0])).toContain("INSERT INTO billing_plan_benefits");
    expect(insertCall[1]).toEqual([
      PLAN_KEY,
      BENEFIT_ID,
      "setup_once",
      "services.activation",
      "app",
      "accounting",
      null,
      "discounted",
      2500,
      false,
      null,
      true,
      2,
      "admin",
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "plan.benefit.changed",
        entity: "billing_plan_benefits",
        entityId: `${PLAN_KEY}:${BENEFIT_ID}`,
        payload: expect.objectContaining({
          before: expect.objectContaining({ inclusion: "uncovered", approved: false }),
          after: expect.objectContaining({ inclusion: "discounted", discountBasisPoints: 2500 }),
        }),
      }),
      { query: mocks.query },
    );
  });

  it("accepts provider_cost policy only for provider_cost identities and refuses retired plans", async () => {
    const providerId = "meter:openai.tokens/provider_cost@ai.chat";
    const saved = row({
      benefit_id: providerId,
      benefit_kind: "provider_cost",
      capability_key: "ai.chat",
      service_kind: null,
      service_key: null,
      meter_key: "openai.tokens",
      provider_cost_policy: "absorbed",
    });
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ status: "active" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [saved] });

    const ok = await POST(
      postRequest({
        ...validBody,
        benefitId: providerId,
        providerCostPolicy: "absorbed",
      }),
      context(),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).benefit).toMatchObject({
      benefitKind: "provider_cost",
      meterKey: "openai.tokens",
      providerCostPolicy: "absorbed",
    });

    mocks.query.mockReset();
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ status: "retired" }] });
    const retired = await POST(postRequest(validBody), context());
    expect(retired.status).toBe(409);
    expect(await retired.json()).toEqual({ error: "plan_retired" });
  });
});
