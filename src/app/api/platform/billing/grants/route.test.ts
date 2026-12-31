import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  audit: vi.fn(),
  transaction: vi.fn(),
  query: vi.fn(),
}));

vi.mock("@/lib/platform-auth", () => ({
  requirePlatformCapability: mocks.guard,
  platformAudit: mocks.audit,
  withPlatformScope: <A extends unknown[]>(handler: (...args: A) => unknown) => handler,
}));
vi.mock("@/lib/db", () => ({
  query: vi.fn(),
  withTenant: vi.fn(),
  withTenantTransaction: mocks.transaction,
  withoutTenantScope: vi.fn(),
  withoutTenantScopeTransaction: vi.fn(),
}));

import { POST } from "./route";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";
const GRANT = "60ef3504-26d7-47a2-9439-1bfb42f8b808";
const ADMIN = "725448f2-e2d8-468f-aa68-a3d2c12f462b";
const row = {
  id: GRANT, business_id: BUSINESS, service_kind: "app", service_key: "crm", runtime_instance_id: "",
  policy_id: null, policy_version: null, source: "manual", scope: "business", status: "active",
  starts_at: "2026-01-01T00:00:00.000Z", expires_at: "2099-01-01T00:00:00.000Z",
  waive_setup: true, waive_rental: true, activation_id: null, revoked_at: null,
};

function extend(expiresAt: unknown) {
  return POST(new NextRequest("http://localhost/api/platform/billing/grants", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ businessId: BUSINESS, grantId: GRANT, action: "extend", expiresAt, reason: "Synthetic check" }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue({ session: { padmin: ADMIN }, error: null });
  mocks.transaction.mockImplementation(async (_businessId: string, fn: (client: { query: typeof mocks.query }) => Promise<unknown>) =>
    fn({ query: mocks.query }));
  mocks.query.mockImplementation(async (sql: string, params?: unknown[]) => ({
    rows: sql.includes("UPDATE business_complimentary_grants") ? [{ ...row, expires_at: params?.[1] ?? null }] : [row],
  }));
});

describe("POST /api/platform/billing/grants extend", () => {
  it("rejects a malformed expiry before opening a transaction or auditing", async () => {
    const response = await extend("not-a-date");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_expiry" });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("rejects a past expiry without updating or auditing", async () => {
    const response = await extend("2000-01-01T00:00:00.000Z");
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "expiry_in_past" });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("normalizes a valid future expiry and audits the resulting grant", async () => {
    const response = await extend("2099-01-01T00:00:00Z");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ grant: { id: GRANT, expiresAt: "2099-01-01T00:00:00.000Z" } });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[1][1][1]).toBe("2099-01-01T00:00:00.000Z");
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      adminId: ADMIN, businessId: BUSINESS, action: "complimentary_grant.extend",
      entityId: GRANT, payload: { expiresAt: "2099-01-01T00:00:00.000Z", reason: "Synthetic check" },
    }));
  });

  it("preserves an explicit null as indefinite coverage", async () => {
    const response = await extend(null);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ grant: { id: GRANT, expiresAt: null } });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[1][1][1]).toBeNull();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "complimentary_grant.extend", entityId: GRANT,
      payload: { expiresAt: null, reason: "Synthetic check" },
    }));
  });
});
