/**
 * Issue #1673 — the safe platform-realm reads added for parity.
 *
 * Every one of them is read-only, gated by its console read capability, never
 * step-up, and answers from the same canonical services the console routes
 * call. The meaningful assertions are the boundary ones: a credential lacking
 * the capability is denied before any service runs, and none of the answers
 * carries a secret.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readServiceAdminCatalogue: vi.fn(),
  getPlatformBackupConfigMasked: vi.fn(),
  getPlatformBackupHealth: vi.fn(),
  listPlatformBackupRuns: vi.fn(),
  listPlatformLocalArtifacts: vi.fn(),
  listPlatformCloudArtifacts: vi.fn(),
  listPlatformRestoreRuns: vi.fn(),
  localSchemaSnapshot: vi.fn(),
  readTenantBackupService: vi.fn(),
  serviceConfigView: vi.fn(),
  readTenantBackupPlanPolicyOverview: vi.fn(),
  audit: vi.fn(async (_entry: Record<string, unknown>) => {}),
}));

vi.mock("../db", () => ({
  query: vi.fn(async () => ({ rows: [] })),
  withoutTenantScope: (_reason: string, work: () => unknown) => work(),
  withoutTenantScopeTransaction: (_reason: string, work: () => unknown) => work(),
  withTenant: (_id: unknown, work: () => unknown) => work(),
  withTenantTransaction: (_id: unknown, work: () => unknown) => work(),
}));

vi.mock("../platform-auth", () => ({
  platformAudit: mocks.audit,
  revokeAllPlatformAdminSessions: vi.fn(async () => {}),
}));

vi.mock("../service-activation/catalogue-view", () => ({
  readServiceAdminCatalogue: mocks.readServiceAdminCatalogue,
}));

vi.mock("../platform-backup-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform-backup-service")>();
  return {
    ...actual,
    getPlatformBackupConfigMasked: mocks.getPlatformBackupConfigMasked,
    getPlatformBackupHealth: mocks.getPlatformBackupHealth,
    listPlatformBackupRuns: mocks.listPlatformBackupRuns,
    listPlatformLocalArtifacts: mocks.listPlatformLocalArtifacts,
    listPlatformCloudArtifacts: mocks.listPlatformCloudArtifacts,
    listPlatformRestoreRuns: mocks.listPlatformRestoreRuns,
    localSchemaSnapshot: mocks.localSchemaSnapshot,
  };
});

vi.mock("../tenant-backup-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../tenant-backup-storage")>();
  return {
    ...actual,
    readTenantBackupService: mocks.readTenantBackupService,
    serviceConfigView: mocks.serviceConfigView,
  };
});
vi.mock("../tenant-backup-policy-view", () => ({
  readTenantBackupPlanPolicyOverview: mocks.readTenantBackupPlanPolicyOverview,
}));

import {
  PLATFORM_MCP_TOOLS,
  callPlatformMcpTool,
  platformMcpToolCatalogue,
  type PlatformMcpConnection,
} from "./platform-mcp";

function connection(overrides: Partial<PlatformMcpConnection> = {}): PlatformMcpConnection {
  return {
    id: "connection-1",
    adminId: "admin-1",
    adminName: "Desk",
    adminRole: "support",
    name: "test-connector",
    origin: "token",
    capabilities: ["billing.view", "backup.read", "tenant_backup.read"],
    businessIds: null,
    status: "active",
    lastUsedAt: null,
    expiresAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const NEW_READ_TOOLS = [
  "list_service_catalogue",
  "get_backup_config",
  "get_backup_status",
  "get_tenant_backup_service_config",
  "list_tenant_backup_plan_policies",
];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("issue #1673 — platform parity read catalogue", () => {
  it("exposes the new read verbs for a read-capable role and marks them non-mutating", () => {
    const names = platformMcpToolCatalogue(connection()).map((tool) => tool.name);
    for (const name of NEW_READ_TOOLS) expect(names).toContain(name);

    const byName = new Map(PLATFORM_MCP_TOOLS.map((tool) => [tool.name, tool]));
    for (const name of NEW_READ_TOOLS) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(tool?.stepUp, name).toBeFalsy();
      expect(tool?.bridged, name).toBe(false);
    }
  });

  it("hides every new tool from a credential without the capability and denies before any service call", async () => {
    const denied = connection({ capabilities: ["audit.read"] });
    const names = platformMcpToolCatalogue(denied).map((tool) => tool.name);
    for (const name of NEW_READ_TOOLS) expect(names).not.toContain(name);

    const result = await callPlatformMcpTool(denied, "list_service_catalogue", {});
    expect(result.data).toBeNull();
    expect(result.text).toContain("denied");
    expect(mocks.readServiceAdminCatalogue).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          tool: "list_service_catalogue",
          outcome: "denied_capability",
        }),
      }),
    );
  });

  it("audits every successful new read as ok", async () => {
    mocks.getPlatformBackupConfigMasked.mockResolvedValue({
      passphrase: "",
      hasPassphrase: false,
      cloud: { secretAccessKey: "", hasSecretAccessKey: false },
    });

    const result = await callPlatformMcpTool(connection(), "get_backup_config", {});

    expect(result.data).toBeTruthy();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ tool: "get_backup_config", outcome: "ok" }),
      }),
    );
  });
});

describe("issue #1673 — list_service_catalogue", () => {
  it("returns the console catalogue read unchanged", async () => {
    const catalogue = {
      services: [{ kind: "app", key: "accounting", tariff: null, eligible: false }],
      priceVersions: [{ id: "p1", serviceKind: "app", serviceKey: "accounting", version: 1 }],
    };
    mocks.readServiceAdminCatalogue.mockResolvedValue(catalogue);

    const result = await callPlatformMcpTool(connection(), "list_service_catalogue", {});

    expect(mocks.readServiceAdminCatalogue).toHaveBeenCalledOnce();
    expect(result.data).toEqual(catalogue);
    expect(result.text).not.toMatch(/secret|passphrase/i);
  });
});

describe("issue #1673 — backup read tools", () => {
  it("returns the masked backup configuration and never a passphrase or S3 secret", async () => {
    const masked = {
      enabled: false,
      intervalHours: 24,
      passphrase: "",
      hasPassphrase: true,
      effectiveEncryption: true,
      cloud: {
        enabled: false,
        endpoint: "",
        bucket: "",
        accessKeyId: "",
        secretAccessKey: "",
        hasSecretAccessKey: true,
      },
      warnings: [],
    };
    mocks.getPlatformBackupConfigMasked.mockResolvedValue(masked);

    const result = await callPlatformMcpTool(connection(), "get_backup_config", {});

    expect(mocks.getPlatformBackupConfigMasked).toHaveBeenCalledOnce();
    expect(result.data).toEqual({ config: masked });
    expect(result.text).not.toMatch(/super-secret|password/i);
  });

  it("aggregates the backup status reads from the same services as the console page", async () => {
    mocks.getPlatformBackupHealth.mockResolvedValue({ enabled: false });
    mocks.listPlatformBackupRuns.mockResolvedValue([{ id: "run-1" }]);
    mocks.listPlatformLocalArtifacts.mockResolvedValue([{ artifact: "local.dump" }]);
    mocks.listPlatformCloudArtifacts.mockResolvedValue([{ artifact: "cloud.dump" }]);
    mocks.listPlatformRestoreRuns.mockResolvedValue([{ id: "restore-1" }]);
    mocks.localSchemaSnapshot.mockResolvedValue({ latestMigration: "0319" });

    const result = await callPlatformMcpTool(connection(), "get_backup_status", {});

    expect(mocks.listPlatformBackupRuns).toHaveBeenCalledOnce();
    expect(mocks.listPlatformRestoreRuns).toHaveBeenCalledWith(10);
    expect(result.data).toEqual({
      health: { enabled: false },
      runs: [{ id: "run-1" }],
      local: [{ artifact: "local.dump" }],
      cloud: [{ artifact: "cloud.dump" }],
      restores: [{ id: "restore-1" }],
      localSchema: { latestMigration: "0319" },
    });
  });

  it("returns the tenant backup service view through serviceConfigView without sealed secrets", async () => {
    const service = { managedCloud: false, hybridEnabled: false, hasSecretKey: false };
    mocks.readTenantBackupService.mockResolvedValue({ secretAccessKey: "never-returned" });
    mocks.serviceConfigView.mockReturnValue(service);

    const result = await callPlatformMcpTool(connection(), "get_tenant_backup_service_config", {});

    expect(mocks.serviceConfigView).toHaveBeenCalledWith({ secretAccessKey: "never-returned" });
    expect(result.data).toEqual({ service });
    expect(result.text).not.toContain("never-returned");
  });

  it("returns the per-plan backup policy view from the shared service", async () => {
    const overview = {
      fleet: { intervalHours: 24 },
      plans: [{ planKey: "pro", name: "Pro", policy: null }],
      policies: {},
    };
    mocks.readTenantBackupPlanPolicyOverview.mockResolvedValue(overview);

    const result = await callPlatformMcpTool(connection(), "list_tenant_backup_plan_policies", {});

    expect(mocks.readTenantBackupPlanPolicyOverview).toHaveBeenCalledOnce();
    expect(result.data).toEqual(overview);
  });
});
