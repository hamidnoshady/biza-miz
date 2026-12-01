/**
 * Issue #903 §7 — the storage meter's fleet jobs must run each business inside
 * its own tenant scope.
 *
 * `tenant_backup_artifacts`, `tenant_backup_storage_samples` and the usage
 * ledger are FORCE ROW LEVEL SECURITY tables. `runBackupStorageSampleJob` and
 * `runBackupStorageBillingJob` are central ticks with no request session, so
 * without `withTenant()` there is no `app_current_business()`: the byte sum
 * comes back empty and the sample INSERT is rejected
 * (`new row violates row-level security policy for table
 * "tenant_backup_storage_samples"`). That is exactly how the meter stayed at
 * zero in production — the sample table was empty and the hourly job logged the
 * failure for every tick.
 *
 * These cases pin the scope rather than the numbers: the tabular assertion is
 * `withTenant(businessId)` around the call, because that is the thing that was
 * missing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  /** The business scopes entered, innermost last. */
  scope: [] as string[],
  entered: vi.fn(),
  recordStorageSample: vi.fn(),
  listStoredArtifactRows: vi.fn(),
  storageByteDays: vi.fn(),
  storageIncludedBytes: vi.fn(),
  emitBackupStorageUsage: vi.fn(),
}));

vi.mock("./db", () => ({
  query: mocks.query,
  getPool: vi.fn(),
  withTenant: async (businessId: string, fn: () => unknown) => {
    mocks.entered(businessId);
    mocks.scope.push(businessId);
    try {
      return await fn();
    } finally {
      mocks.scope.pop();
    }
  },
  withoutTenantScope: async (_reason: string, fn: () => unknown) => fn(),
}));

vi.mock("./db-locks", () => ({
  LOCK_KEYS: { backupBillingStorage: (window: string) => `backup-billing:${window}` },
  withDistributedLock: async (_key: string, fn: () => unknown) => ({ ok: true, value: await fn() }),
}));

vi.mock("./wallet-service", () => ({ postWalletEntryTx: vi.fn() }));
vi.mock("./billing/runtime", () => ({ appendUsageEvent: vi.fn() }));

vi.mock("./tenant-backup-artifacts-service", () => ({
  recordStorageSample: (businessId: string, at?: Date) => {
    // The INSERT inside it is RLS-checked: it can only run in the scope.
    expect(mocks.scope).toEqual([businessId]);
    return mocks.recordStorageSample(businessId, at);
  },
  listStoredArtifactRows: (businessId: string) => {
    expect(mocks.scope).toEqual([businessId]);
    return mocks.listStoredArtifactRows(businessId);
  },
  storageByteDays: (businessId: string, window: { from: Date; to: Date }) => {
    expect(mocks.scope).toEqual([businessId]);
    return mocks.storageByteDays(businessId, window);
  },
  storageIncludedBytes: (businessId: string) => {
    expect(mocks.scope).toEqual([businessId]);
    return mocks.storageIncludedBytes(businessId);
  },
  emitBackupStorageUsage: (businessId: string, window: { from: Date; to: Date }) =>
    mocks.emitBackupStorageUsage(businessId, window),
}));

import { runBackupStorageBillingJob, runBackupStorageSampleJob } from "./tenant-backup-billing-jobs";

const BUSINESS = "becf6333-035b-4b2c-9f58-98f645833ea8";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.scope.length = 0;
  // `listBillableBusinessIds` runs under the bypass, so it sees every tenant.
  mocks.query.mockResolvedValue({ rows: [{ business_id: BUSINESS }], rowCount: 1 });
  mocks.recordStorageSample.mockResolvedValue({ cloudBytes: 41_032_881, artifactCount: 8 });
  mocks.listStoredArtifactRows.mockResolvedValue([]);
  mocks.storageByteDays.mockResolvedValue(0);
  mocks.storageIncludedBytes.mockResolvedValue(0);
  mocks.emitBackupStorageUsage.mockResolvedValue({ status: "skipped", byteDays: 0 });
});

describe("runBackupStorageSampleJob", () => {
  const now = new Date("2026-12-01T00:05:00.000Z");

  it("samples inside the business's own scope", async () => {
    const result = await runBackupStorageSampleJob(now);

    expect(result).toEqual({ sampled: 1 });
    expect(mocks.entered).toHaveBeenCalledWith(BUSINESS);
    expect(mocks.recordStorageSample).toHaveBeenCalledWith(BUSINESS, now);
    // Balanced: the scope is not left open for the next business.
    expect(mocks.scope).toEqual([]);
  });

  it("reports one failure without losing the next business", async () => {
    mocks.query.mockResolvedValue({ rows: [{ business_id: "first" }, { business_id: "second" }] });
    mocks.recordStorageSample.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ cloudBytes: 0, artifactCount: 0 });

    const result = await runBackupStorageSampleJob(now);

    expect(result).toEqual({ sampled: 1 });
    expect(mocks.entered).toHaveBeenNthCalledWith(1, "first");
    expect(mocks.entered).toHaveBeenNthCalledWith(2, "second");
  });
});

describe("runBackupStorageBillingJob", () => {
  it("settles inside the business's own scope", async () => {
    const now = new Date("2026-12-01T00:05:00.000Z");
    const result = await runBackupStorageBillingJob(now);

    expect(result.ran).toBe(true);
    expect(result.settled).toHaveLength(1);
    expect(mocks.entered).toHaveBeenCalledWith(BUSINESS);
    expect(mocks.recordStorageSample).toHaveBeenCalledWith(BUSINESS, now);
    expect(mocks.listStoredArtifactRows).toHaveBeenCalledWith(BUSINESS);
    expect(mocks.storageByteDays).toHaveBeenCalledWith(BUSINESS, {
      from: new Date("2026-11-30T00:00:00.000Z"),
      to: new Date("2026-12-01T00:00:00.000Z"),
    });
    expect(mocks.scope).toEqual([]);
  });
});
