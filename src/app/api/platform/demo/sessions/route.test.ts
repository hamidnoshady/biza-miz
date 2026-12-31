import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

/**
 * Issue #1343 — the Demo session management route.
 *
 * Pins the boundaries the UI must never be trusted for:
 *  - `demo.read` on GET, `demo.manage` + recent auth on POST.
 *  - The route refuses any non-Demo deployment and verifies the Demo database
 *    marker/role on the same transaction client before reading or writing.
 *  - List responses never leak token hashes, credential secrets or internal
 *    user/location/platform-user ids.
 *  - Termination locks the row, refuses already-ended sessions, updates only
 *    `revoked_at` and writes the audit row in the same transaction.
 */
const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  query: vi.fn(),
  requireCapability: vi.fn(),
  recentAuth: vi.fn(),
  audit: vi.fn(),
  isDemoDeployment: vi.fn(),
  requireDemoDeployment: vi.fn(),
  assertDemoDatabase: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  withoutTenantScopeTransaction: (
    reason: string,
    run: (client: { query: typeof mocks.query }) => unknown,
  ) => mocks.transaction(reason, run),
}));
vi.mock("@/lib/platform-auth", () => ({
  withPlatformScope: (handler: unknown) => handler,
  requirePlatformCapability: mocks.requireCapability,
  platformAudit: mocks.audit,
}));
vi.mock("@/lib/recent-auth", () => ({ requireRecentAuth: mocks.recentAuth }));
vi.mock("@/lib/demo-session-credentials", () => ({
  isDemoDeployment: mocks.isDemoDeployment,
  requireDemoDeployment: mocks.requireDemoDeployment,
}));
vi.mock("@/lib/demo-database", () => ({ assertDemoDatabase: mocks.assertDemoDatabase }));

import { GET, POST } from "./route";

const BASE_URL = "https://demo.example.test/api/platform/demo/sessions";
const ADMIN = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "22222222-2222-4222-8222-222222222222";
const BUSINESS_ID = "33333333-3333-4333-8333-333333333333";
const CONFIG = { databaseId: "44444444-4444-4444-8444-444444444444", sessionSecret: Buffer.alloc(32) };

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    business_id: BUSINESS_ID,
    business_name: "فروشگاه نمونه",
    business_subdomain: "demo-abc123",
    industry: "jewelry",
    template_version: "jewelry-v2",
    created_at: "2026-12-31T10:00:00.000Z",
    expires_at: "2026-12-31T11:00:00.000Z",
    revoked_at: null,
    provisioning_state: "ready",
    cleanup_state: "pending",
    status: "active",
    ...overrides,
  };
}

function healthRow(overrides: Record<string, unknown> = {}) {
  return {
    total: 2,
    active: 1,
    provisioning: 1,
    cleanup: 0,
    expired: 0,
    revoked: 0,
    cleanup_failed: 0,
    cleanup_outstanding: 0,
    ...overrides,
  };
}

function industryRow(overrides: Record<string, unknown> = {}) {
  return {
    industry: "jewelry",
    total: 2,
    active: 1,
    provisioning: 1,
    template_versions: ["jewelry-v1", "jewelry-v2"],
    latest_created_at: "2026-12-31T10:00:00.000Z",
    latest_expires_at: "2026-12-31T11:00:00.000Z",
    ...overrides,
  };
}

function postRequest(body: unknown) {
  return new Request(BASE_URL, { method: "POST", body: JSON.stringify(body) });
}

function validBody(overrides: Record<string, unknown> = {}) {
  return { action: "terminate", id: SESSION_ID, reason: "operator cleanup", ...overrides };
}

function mockListQueries(rows = [sessionRow()]) {
  mocks.query
    .mockResolvedValueOnce({ rows: [{ total: 2 }] })
    .mockResolvedValueOnce({ rows })
    .mockResolvedValueOnce({ rows: [healthRow()] })
    .mockResolvedValueOnce({ rows: [industryRow()] });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireCapability.mockResolvedValue({ session: { padmin: ADMIN }, error: null });
  mocks.recentAuth.mockReturnValue(null);
  mocks.audit.mockResolvedValue(undefined);
  mocks.isDemoDeployment.mockReturnValue(true);
  mocks.requireDemoDeployment.mockReturnValue(CONFIG);
  mocks.assertDemoDatabase.mockResolvedValue(undefined);
  mocks.query.mockResolvedValue({ rows: [] });
  mocks.transaction.mockImplementation(
    async (_reason: string, run: (client: { query: typeof mocks.query }) => unknown) =>
      run({ query: mocks.query }),
  );
});

describe("GET /api/platform/demo/sessions", () => {
  it("requires demo.read before touching the database", async () => {
    mocks.requireCapability.mockResolvedValueOnce({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    });
    const response = await GET(new Request(BASE_URL));
    expect(response.status).toBe(403);
    expect(mocks.requireCapability).toHaveBeenCalledWith("demo.read");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("refuses a non-demo deployment and a misconfigured demo deployment safely", async () => {
    mocks.isDemoDeployment.mockReturnValueOnce(false);
    const nonDemo = await GET(new Request(BASE_URL));
    expect(nonDemo.status).toBe(404);
    await expect(nonDemo.json()).resolves.toEqual({ error: "demo_deployment_required" });
    expect(mocks.transaction).not.toHaveBeenCalled();

    mocks.requireDemoDeployment.mockImplementationOnce(() => {
      throw new Error("demo_deployment_misconfigured");
    });
    const misconfigured = await GET(new Request(BASE_URL));
    expect(misconfigured.status).toBe(503);
    await expect(misconfigured.json()).resolves.toEqual({ error: "demo_deployment_misconfigured" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects malformed query parameters before opening a transaction", async () => {
    for (const query of [
      "status=deleted",
      "industry=unknown",
      "limit=0",
      "limit=101",
      "offset=-1",
      `q=${"a".repeat(101)}`,
    ]) {
      const response = await GET(new Request(`${BASE_URL}?${query}`));
      expect(response.status, query).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("lists sessions and health without exposing credentials or internal ids", async () => {
    mockListQueries();

    const response = await GET(
      new Request(`${BASE_URL}?status=active&industry=jewelry&q=demo&limit=25&offset=0`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.requireCapability).toHaveBeenCalledWith("demo.read");
    expect(mocks.transaction).toHaveBeenCalledWith("platform", expect.any(Function));
    expect(mocks.assertDemoDatabase).toHaveBeenCalledWith({ query: mocks.query }, CONFIG);

    const data = (await response.json()) as {
      sessions: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
      query: string;
      status: string;
      industry: string;
      health: Record<string, number>;
      industries: Array<Record<string, unknown>>;
      deployment: Record<string, unknown>;
      generatedAt: string;
    };
    expect(data.total).toBe(2);
    expect(data.limit).toBe(25);
    expect(data.offset).toBe(0);
    expect(data.query).toBe("demo");
    expect(data.status).toBe("active");
    expect(data.industry).toBe("jewelry");
    expect(data.sessions).toEqual([
      {
        id: SESSION_ID,
        businessId: BUSINESS_ID,
        businessName: "فروشگاه نمونه",
        businessSubdomain: "demo-abc123",
        industry: "jewelry",
        templateVersion: "jewelry-v2",
        createdAt: "2026-12-31T10:00:00.000Z",
        expiresAt: "2026-12-31T11:00:00.000Z",
        revokedAt: null,
        provisioningState: "ready",
        cleanupState: "pending",
        status: "active",
      },
    ]);
    expect(data.health).toEqual({
      total: 2,
      active: 1,
      provisioning: 1,
      cleanup: 0,
      expired: 0,
      revoked: 0,
      cleanupFailed: 0,
      cleanupOutstanding: 0,
    });
    expect(data.industries[0]).toEqual({
      industry: "jewelry",
      total: 2,
      active: 1,
      provisioning: 1,
      templateVersions: ["jewelry-v1", "jewelry-v2"],
      latestCreatedAt: "2026-12-31T10:00:00.000Z",
      latestExpiresAt: "2026-12-31T11:00:00.000Z",
    });
    expect(data.deployment).toEqual({ profile: "demo", databaseVerified: true });
    expect(typeof data.generatedAt).toBe("string");

    const serialized = JSON.stringify(data);
    expect(serialized).not.toMatch(/token_hash|tokenHash|secret|user_id|location_id|platform_user_id/i);
    // The status filter is passed to SQL as a parameter, never interpolated.
    const firstQuery = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(firstQuery[0]).toContain("ownership_kind = 'demo'");
    expect(firstQuery[1]).toEqual(["active", "jewelry", "%demo%"]);
    const sessionsQuery = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(sessionsQuery[0]).not.toContain("FOR UPDATE");
    expect(sessionsQuery[1]).toEqual(["active", "jewelry", "%demo%", 25, 0]);
  });

  it("escapes LIKE wildcards in the search parameter", async () => {
    mockListQueries();
    await GET(new Request(`${BASE_URL}?q=${encodeURIComponent("50%_\\")}`));
    const firstQuery = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(firstQuery[1]).toEqual([null, null, "%50\\%\\_\\\\%"]);
  });

  it("refuses to read when the database marker or runtime role is not Demo", async () => {
    for (const code of ["demo_database_identity_mismatch", "demo_database_required"]) {
      mocks.assertDemoDatabase.mockRejectedValueOnce(new Error(code));
      const response = await GET(new Request(BASE_URL));
      expect(response.status, code).toBe(503);
      await expect(response.json()).resolves.toEqual({ error: "demo_database_unverified" });
    }
    expect(mocks.query).not.toHaveBeenCalled();
  });
});

describe("POST /api/platform/demo/sessions", () => {
  it("requires demo.manage and refuses without it", async () => {
    mocks.requireCapability.mockResolvedValueOnce({
      session: null,
      error: NextResponse.json({ error: "forbidden" }, { status: 403 }),
    });
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(403);
    expect(mocks.requireCapability).toHaveBeenCalledWith("demo.manage");
    expect(mocks.recentAuth).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("requires a recent login for termination", async () => {
    mocks.recentAuth.mockReturnValueOnce(
      NextResponse.json({ error: "recent_auth_required" }, { status: 403 }),
    );
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ error: "recent_auth_required" });
    expect(mocks.recentAuth).toHaveBeenCalledWith({ padmin: ADMIN });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses a non-demo deployment before parsing or writing", async () => {
    mocks.isDemoDeployment.mockReturnValueOnce(false);
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "demo_deployment_required" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("rejects malformed bodies and invalid terminate input before opening a transaction", async () => {
    const badJson = await POST(new Request(BASE_URL, { method: "POST", body: "{" }));
    expect(badJson.status).toBe(400);

    for (const body of [
      null,
      {},
      { action: "delete", id: SESSION_ID },
      { action: "terminate", id: "not-a-uuid" },
      { action: "terminate", id: SESSION_ID, reason: "x".repeat(301) },
    ]) {
      const response = await POST(postRequest(body));
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns 404 when the session is not in the demo database", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [] });
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "demo_session_not_found" });
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["expired", { status: "expired" }],
    ["revoked", { status: "revoked", revoked_at: "2026-12-31T10:30:00.000Z" }],
    ["cleanup", { status: "cleanup", cleanup_state: "running" }],
  ])("refuses an already-%s session with 409 and no audit", async (_label, overrides) => {
    mocks.query.mockResolvedValueOnce({ rows: [sessionRow(overrides)] });
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; session: Record<string, unknown> };
    expect(body.error).toBe("demo_session_not_active");
    expect(body.session.id).toBe(SESSION_ID);
    expect(mocks.query).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("terminates an active session, locks the row, updates only revoked_at and audits in-transaction", async () => {
    const revokedAt = "2026-12-31T10:42:00.000Z";
    mocks.query
      .mockResolvedValueOnce({ rows: [sessionRow()] })
      .mockResolvedValueOnce({ rows: [{ id: SESSION_ID, revoked_at: revokedAt }] });

    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = (await response.json()) as { session: Record<string, unknown> };
    expect(body.session).toMatchObject({
      id: SESSION_ID,
      status: "revoked",
      revokedAt,
      businessId: BUSINESS_ID,
    });
    expect(JSON.stringify(body)).not.toMatch(/token_hash|tokenHash|secret|user_id|location_id|platform_user_id/i);

    expect(mocks.assertDemoDatabase).toHaveBeenCalledWith({ query: mocks.query }, CONFIG);
    const select = mocks.query.mock.calls[0] as [string, unknown[]];
    expect(select[0]).toContain("FOR UPDATE OF s");
    expect(select[0]).toContain("ownership_kind = 'demo'");
    expect(select[1]).toEqual([SESSION_ID]);

    const update = mocks.query.mock.calls[1] as [string, unknown[]];
    expect(update[0]).toContain("SET revoked_at = clock_timestamp()");
    expect(update[0]).toContain("revoked_at IS NULL");
    expect(update[0]).not.toMatch(/token_hash|user_id|location_id|platform_user_id|provisioning_state|cleanup_state/);
    expect(update[1]).toEqual([SESSION_ID]);

    expect(mocks.audit).toHaveBeenCalledTimes(1);
    const [entry, client] = mocks.audit.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(client).toEqual({ query: mocks.query });
    expect(entry).toMatchObject({
      adminId: ADMIN,
      businessId: BUSINESS_ID,
      action: "demo.session.terminated",
      entity: "platform_demo_sessions",
      entityId: SESSION_ID,
    });
    expect(entry.payload).toMatchObject({
      reason: "operator cleanup",
      before: { id: SESSION_ID, status: "active", revokedAt: null },
      after: { id: SESSION_ID, status: "revoked", revokedAt },
    });
    expect(JSON.stringify(entry.payload)).not.toMatch(/token_hash|tokenHash|secret|user_id|location_id|platform_user_id/i);
  });

  it("accepts a provisioning session and a null reason", async () => {
    mocks.query
      .mockResolvedValueOnce({
        rows: [sessionRow({ provisioning_state: "provisioning", status: "provisioning" })],
      })
      .mockResolvedValueOnce({ rows: [{ id: SESSION_ID, revoked_at: "2026-12-31T10:43:00.000Z" }] });

    const response = await POST(postRequest({ action: "terminate", id: SESSION_ID }));
    expect(response.status).toBe(200);
    const [entry] = mocks.audit.mock.calls[0] as [Record<string, unknown>];
    expect((entry.payload as Record<string, unknown>).reason).toBeNull();
  });

  it("returns 409 if the conditional update loses the race", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [sessionRow()] })
      .mockResolvedValueOnce({ rows: [] });
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: "demo_session_not_active" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("propagates an audit write failure instead of committing silently", async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [sessionRow()] })
      .mockResolvedValueOnce({ rows: [{ id: SESSION_ID, revoked_at: "2026-12-31T10:42:00.000Z" }] });
    mocks.audit.mockRejectedValueOnce(new Error("audit_write_failed"));

    await expect(POST(postRequest(validBody()))).rejects.toThrow("audit_write_failed");
  });

  it("refuses to write when the database marker is not Demo", async () => {
    mocks.assertDemoDatabase.mockRejectedValueOnce(new Error("demo_database_identity_mismatch"));
    const response = await POST(postRequest(validBody()));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ error: "demo_database_unverified" });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
