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

const URL = "https://example.test/api/platform/billing/policy-versions";

function postRequest(body: unknown) {
  return new NextRequest(URL, { method: "POST", body: JSON.stringify(body) });
}

function versionRow(overrides: Record<string, unknown> = {}) {
  return {
    version: 2,
    status: "draft",
    effective_from: "2026-12-31T12:00:00.000Z",
    note: "سیاست زمستان",
    snapshot: { note: "test" },
    created_by: "admin-1",
    created_at: "2026-12-31T12:00:00.000Z",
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

describe("GET /api/platform/billing/policy-versions", () => {
  it("requires billing.view and returns versions plus paged businesses with legacy state", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [versionRow()] })
      .mockResolvedValueOnce({ rows: [{ total: 1 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "کسب‌وکار آزمایشی",
            plan: "business",
            policy_version: null,
            enrolled_at: null,
            enrollment_note: null,
            independent_apps: null,
          },
        ],
      });

    const response = await GET(new NextRequest(URL));
    expect(response.status).toBe(200);
    expect(mocks.requireCapability).toHaveBeenCalledWith("billing.view");
    const data = await response.json();
    expect(data.versions[0]).toMatchObject({ version: 2, status: "draft" });
    expect(data.businesses[0].enrollment).toBeNull();
    expect(data).toMatchObject({
      businessTotal: 1,
      businessLimit: 50,
      businessOffset: 0,
      businessQuery: "",
    });
  });

  it("supports explicit business search and page limits/offsets", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ total: 60 }] })
      .mockResolvedValueOnce({ rows: [] });

    const response = await GET(new NextRequest(`${URL}?q=نام&limit=25&offset=25`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      businessTotal: 60,
      businessLimit: 25,
      businessOffset: 25,
      businessQuery: "نام",
    });
    expect(mocks.query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining("count(*)::int"),
      [null, "%نام%", "نام"],
    );
    expect(mocks.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("LIMIT $4 OFFSET $5"),
      [null, "%نام%", "نام", 25, 25],
    );
  });

  it("rejects malformed business filter, query, limit and offset before querying", async () => {
    for (const [query, error] of [
      ["businessId=bad", "invalid_business_id"],
      [`q=${"x".repeat(101)}`, "invalid_business_query"],
      ["limit=0", "invalid_business_limit"],
      ["limit=101", "invalid_business_limit"],
      ["offset=-1", "invalid_business_offset"],
      ["offset=abc", "invalid_business_offset"],
    ]) {
      const response = await GET(new NextRequest(`${URL}?${query}`));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error });
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("POST /api/platform/billing/policy-versions", () => {
  it("requires billing.manage and recent auth before writes", async () => {
    mocks.requireCapability.mockResolvedValueOnce({ error: new Response(null, { status: 403 }) });
    expect((await POST(postRequest({ action: "create", version: 1 }))).status).toBe(403);

    mocks.requireCapability.mockResolvedValueOnce({ session: { padmin: "admin-1" }, error: null });
    mocks.recentAuth.mockReturnValueOnce(new Response(null, { status: 401 }));
    expect((await POST(postRequest({ action: "create", version: 1 }))).status).toBe(401);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("validates version, status, note and snapshot before opening a transaction", async () => {
    for (const body of [
      { action: "unknown", version: 1 },
      { action: "create", version: 0 },
      { action: "create", version: 1, status: "retired" },
      { action: "create", version: 1, note: 12 },
      { action: "create", version: 1, snapshot: [] },
      { action: "activate", version: 1, expectedStatus: "active" },
      { action: "retire", version: 1, expectedStatus: "draft" },
    ]) {
      const response = await POST(postRequest(body));
      expect(response.status).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("creates a version, audits before/after, and reports duplicates as 409", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [versionRow()] });

    const created = await POST(postRequest({ action: "create", version: 2, status: "draft", note: " سیاست زمستان ", snapshot: { note: "test" } }));
    expect(created.status).toBe(200);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "billing.policy_version.created",
        entityId: "2",
        payload: { before: null, after: expect.objectContaining({ version: 2, status: "draft" }) },
      }),
      { query: mocks.query },
    );

    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [versionRow()] });
    const conflict = await POST(postRequest({ action: "create", version: 2 }));
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error).toBe("policy_version_conflict");
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  it("transitions draft → active → retired with optimistic status checks", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [versionRow()] })
      .mockResolvedValueOnce({ rows: [versionRow({ status: "active" })] });

    const activated = await POST(
      postRequest({ action: "activate", version: 2, expectedStatus: "draft" }),
    );
    expect(activated.status).toBe(200);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "billing.policy_version.activated",
        payload: expect.objectContaining({ before: expect.objectContaining({ status: "draft" }), after: expect.objectContaining({ status: "active" }) }),
      }),
      { query: mocks.query },
    );

    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [versionRow({ status: "retired" })] });
    const stale = await POST(
      postRequest({ action: "retire", version: 2, expectedStatus: "active" }),
    );
    expect(stale.status).toBe(409);
    expect(mocks.audit).toHaveBeenCalledTimes(1);

    mocks.query.mockReset();
    mocks.query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] });
    const missing = await POST(
      postRequest({ action: "activate", version: 9, expectedStatus: "draft" }),
    );
    expect(missing.status).toBe(404);
  });
});
