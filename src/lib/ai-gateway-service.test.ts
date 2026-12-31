import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PUT } from "@/app/api/platform/ai/gateway/route";
import {
  autoProvisionBusinessVirtualKey,
  BusinessLocationMismatchError,
  clearVirtualKey,
  defaultGatewayConfig,
  ensureTenantVirtualKey,
  getBusinessGateway,
  listBranchGateways,
  listBusinessGateways,
  listBusinessGatewaysForConsole,
  locationBelongsToBusiness,
  provisionVirtualKey,
  refreshKeySpend,
  revokeVirtualKey,
  rotateVirtualKey,
  saveBusinessGateway,
  verifyVirtualKey,
} from "./ai-gateway-service";

// Keep the real transaction pin, service SQL and platformAudit. An unpinned
// query must not look like a statement issued by the transaction's client.
const db = vi.hoisted(() => {
  const client = { query: vi.fn(), release: vi.fn() };
  return { client, connect: vi.fn(async () => client), poolQuery: vi.fn() };
});
vi.mock("pg", () => ({
  Pool: class {
    connect = db.connect;
    query = db.poolQuery;
    on() { return this; }
  },
}));
vi.mock("@/lib/platform-auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/platform-auth")>(),
  withPlatformScope: (handler: typeof PUT) => handler,
  requirePlatformCapability: async () => ({ session: { padmin: "admin-1", role: "owner" } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "postgres://gateway.invalid/test");
  db.client.query.mockResolvedValue({ rows: [{ enabled: false, base_url: "https://gateway.invalid/v1" }] });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("gateway config transaction", () => {
  function save() {
    return PUT(new NextRequest("http://localhost/api/platform/ai/gateway", {
      method: "PUT",
      body: JSON.stringify({ action: "config", gateway: { baseUrl: "https://gateway.invalid/v1", enabled: false } }),
    }));
  }

  function statements() {
    return db.client.query.mock.calls.map(([sql]) => String(sql).trim().split(/\s+/, 3).join(" "));
  }

  const writes = [
    "BEGIN",
    "SELECT enabled, base_url,",
    "SELECT enabled, base_url,",
    "INSERT INTO platform_ai_gateway",
    "SELECT enabled, base_url,",
    "INSERT INTO platform_audit_log",
  ];

  it("pins validation, credential lookup, write, readback and audit until commit", async () => {
    const response = await save();
    expect(response.status).toBe(200);
    expect(db.connect).toHaveBeenCalledTimes(1);
    expect(db.poolQuery).not.toHaveBeenCalled();
    expect(statements().slice(1)).toEqual([...writes, "COMMIT"]); // skip the pool scope stamp
    expect(db.client.release).toHaveBeenCalledTimes(1);
  });

  it("rolls back the config write and surfaces an audit insert failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    db.client.query.mockImplementation(async (sql: string) => {
      if (sql.includes("INSERT INTO platform_audit_log")) throw new Error("audit unavailable");
      return { rows: [{ enabled: false, base_url: "https://gateway.invalid/v1" }] };
    });
    await expect(save()).rejects.toThrow("audit unavailable");
    expect(db.connect).toHaveBeenCalledTimes(1);
    expect(db.poolQuery).not.toHaveBeenCalled();
    expect(statements().slice(1)).toEqual([...writes, "ROLLBACK"]);
    expect(db.client.release).toHaveBeenCalledTimes(1);
  });
});

describe("gateway service UUID guards", () => {
  const valid = "12345678-9abc-4def-8123-456789abcdef";

  it("keeps a valid business with no stored gateway distinct from a malformed scope", async () => {
    db.poolQuery.mockResolvedValueOnce({ rows: [] });
    const result = await verifyVirtualKey(defaultGatewayConfig(), valid, null);
    expect(result.gateway).toBeNull();
    expect(result.probe.ok).toBe(false);
    expect(db.poolQuery).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("FROM ai_business_gateway"), [valid, null]);
  });

  it.each([
    { businessId: "bad-id", locationId: null },
    { businessId: valid, locationId: "bad-id" },
    { businessId: valid, locationId: " " },
  ])("fails closed before SQL for $businessId / $locationId", async ({ businessId, locationId }) => {
    const config = defaultGatewayConfig();
    await expect(getBusinessGateway(businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    expect(await locationBelongsToBusiness(businessId, locationId)).toBe(false);
    expect(await ensureTenantVirtualKey(businessId, locationId)).toBeNull();
    expect(await listBusinessGateways(businessId, locationId)).toEqual([]);
    await expect(saveBusinessGateway(businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    await expect(clearVirtualKey(businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    await expect(provisionVirtualKey(config, { businessId, locationId })).rejects.toThrow(BusinessLocationMismatchError);
    await expect(verifyVirtualKey(config, businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    await expect(rotateVirtualKey(config, businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    await expect(revokeVirtualKey(config, businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    await expect(refreshKeySpend(config, businessId, locationId)).rejects.toThrow(BusinessLocationMismatchError);
    expect(db.connect).not.toHaveBeenCalled();
    expect(db.poolQuery).not.toHaveBeenCalled();
  });

  it("does not bind invalid business IDs in automatic provisioning or batch queries", async () => {
    expect(await autoProvisionBusinessVirtualKey("invalid")).toBeNull();
    expect(await listBranchGateways("invalid")).toEqual([]);
    expect(await listBusinessGatewaysForConsole([valid, "invalid"])).toEqual([]);
    expect(db.connect).not.toHaveBeenCalled();
    expect(db.poolQuery).not.toHaveBeenCalled();
  });
});
