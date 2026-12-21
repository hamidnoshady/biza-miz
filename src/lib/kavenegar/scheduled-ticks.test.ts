import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedChildPolicy } from "./policy";

const queryMock = vi.fn();
const withoutTenantScopeMock = vi.fn(async (_reason: string, fn: () => Promise<unknown>) => fn());
const getManagedChildPolicyMock = vi.fn<() => Promise<ManagedChildPolicy>>();
const getKavenegarMasterKeyMock = vi.fn<() => Promise<{ apiKey: string | null; fromEnvironment: boolean; updatedAt: string | null }>>();
const recordMasterBalanceObservationMock = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);

vi.mock("../db", () => ({
  query: (...args: unknown[]) => queryMock(...args),
  withTenant: vi.fn(),
  withoutTenantScope: (...args: [string, () => Promise<unknown>]) => withoutTenantScopeMock(...args),
  withoutTenantScopeTransaction: vi.fn(),
}));

vi.mock("./policy", () => ({
  getManagedChildPolicy: () => getManagedChildPolicyMock(),
}));

vi.mock("../sms-config", () => ({
  getKavenegarMasterKey: () => getKavenegarMasterKeyMock(),
}));

vi.mock("./master-balance", () => ({
  readMasterBalanceMirror: vi.fn(),
  recordMasterBalanceObservation: (...args: unknown[]) => recordMasterBalanceObservationMock(...args),
}));

import {
  createKavenegarManagementClient,
  createKavenegarManagementClientIfConfigured,
} from "./provisioning-service";
import { runManagedFundingTick } from "./pricing-service";
import { runManagedReconciliationSweep } from "./reconciliation-service";
import { KavenegarManagementClient } from "./rest";

const ENABLED_POLICY: ManagedChildPolicy = {
  enabled: true,
  planId: 1,
  minAllowedCreditRial: 1_000,
  senderLines: [],
  note: null,
  fundingBufferMessages: 50,
  fundingChildCapRial: null,
  fundingDailyCapRial: null,
  fundingMasterFloorRial: 0,
  fundingStrategy: "jit",
  fundingLowWatermarkMessages: 0,
  fundingWindowStartHour: 0,
  fundingWindowEndHour: 0,
  fundingGlobalDailyCapRial: null,
  fundingTransactionalReserveRial: 0,
  fundingPurpose: "marketing",
  updatedAt: null,
};

const DISABLED_POLICY: ManagedChildPolicy = {
  ...ENABLED_POLICY,
  enabled: false,
};

describe("Kavenegar scheduled funding & reconciliation tick guards", () => {
  beforeEach(() => {
    queryMock.mockReset();
    withoutTenantScopeMock.mockClear();
    getManagedChildPolicyMock.mockReset();
    getKavenegarMasterKeyMock.mockReset();
    recordMasterBalanceObservationMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps createKavenegarManagementClient throwing kavenegar_master_key_missing for on-demand actions", async () => {
    getKavenegarMasterKeyMock.mockResolvedValue({ apiKey: null, fromEnvironment: false, updatedAt: null });

    await expect(createKavenegarManagementClient()).rejects.toThrow("kavenegar_master_key_missing");
  });

  it("returns null from createKavenegarManagementClientIfConfigured when policy is disabled or key is missing", async () => {
    getManagedChildPolicyMock.mockResolvedValueOnce(DISABLED_POLICY);
    await expect(createKavenegarManagementClientIfConfigured()).resolves.toBeNull();
    expect(getKavenegarMasterKeyMock).not.toHaveBeenCalled();

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: null, fromEnvironment: false, updatedAt: null });
    await expect(createKavenegarManagementClientIfConfigured()).resolves.toBeNull();

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: "test-master-key", fromEnvironment: true, updatedAt: null });
    const client = await createKavenegarManagementClientIfConfigured();
    expect(client).toBeInstanceOf(KavenegarManagementClient);
  });

  it("skips runManagedFundingTick quietly when policy is disabled or master key is missing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    getManagedChildPolicyMock.mockResolvedValueOnce(DISABLED_POLICY);
    await expect(runManagedFundingTick()).resolves.toEqual({
      planned: 0,
      funded: 0,
      failed: 0,
      deferred: 0,
      alerts: 0,
    });
    expect(getKavenegarMasterKeyMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: null, fromEnvironment: false, updatedAt: null });
    await expect(runManagedFundingTick()).resolves.toEqual({
      planned: 0,
      funded: 0,
      failed: 0,
      deferred: 0,
      alerts: 0,
    });
    expect(queryMock).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("skips runManagedReconciliationSweep quietly when policy is disabled or master key is missing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    getManagedChildPolicyMock.mockResolvedValueOnce(DISABLED_POLICY);
    await expect(runManagedReconciliationSweep()).resolves.toEqual({
      checked: 0,
      drifted: 0,
      incomplete: 0,
    });
    expect(getKavenegarMasterKeyMock).not.toHaveBeenCalled();
    expect(queryMock).not.toHaveBeenCalled();

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: null, fromEnvironment: false, updatedAt: null });
    await expect(runManagedReconciliationSweep()).resolves.toEqual({
      checked: 0,
      drifted: 0,
      incomplete: 0,
    });
    expect(queryMock).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still surfaces real DB/credential errors when Kavenegar is configured", async () => {
    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockRejectedValueOnce(new Error("db_connection_lost"));
    await expect(runManagedFundingTick()).rejects.toThrow("db_connection_lost");

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: "configured-key", fromEnvironment: true, updatedAt: null });
    queryMock.mockRejectedValueOnce(new Error("funding_db_timeout"));
    await expect(runManagedFundingTick({ masterBalanceRial: 500_000 })).rejects.toThrow("funding_db_timeout");

    getManagedChildPolicyMock.mockResolvedValueOnce(ENABLED_POLICY);
    getKavenegarMasterKeyMock.mockResolvedValueOnce({ apiKey: "configured-key", fromEnvironment: true, updatedAt: null });
    queryMock.mockRejectedValueOnce(new Error("reconciliation_db_timeout"));
    await expect(runManagedReconciliationSweep()).rejects.toThrow("reconciliation_db_timeout");
  });

  it("wires server.ts funding and reconciliation ticks without unconditional createKavenegarManagementClient()", () => {
    const server = readFileSync("server.ts", "utf8");
    const block = server.slice(
      server.indexOf("const kavenegarFundingTick"),
      server.indexOf('if (runtimeRole !== "site")'),
    );
    expect(block).toContain("runManagedFundingTick()");
    expect(block).toContain("runManagedReconciliationSweep()");
    expect(block).not.toContain("createKavenegarManagementClient()");
    expect(block).toContain('console.error("kavenegar funding tick failed:", err)');
    expect(block).toContain('console.error("kavenegar reconciliation tick failed:", err)');
  });
});
