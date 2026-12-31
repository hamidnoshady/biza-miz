import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  runMasterSync: vi.fn(),
  ensureOrderNumberLease: vi.fn(),
  runSiteProfileSync: vi.fn(),
  runAutomotiveStockSync: vi.fn(),
  runServerPush: vi.fn(),
  runServerPull: vi.fn(),
  reconcileDeferred: vi.fn(),
  runDriftCheck: vi.fn(),
  refreshAppUpdateStatus: vi.fn(),
  runIamSyncAttempt: vi.fn(),
  clearBlock: vi.fn(),
  recordBlocked: vi.fn(),
  lockKey: (businessId: string) => `sync:server-round:${businessId}`,
  held: new Set<string>(),
}));

vi.mock("./db", () => ({
  getPool: vi.fn(),
  query: mocks.query,
  withTenant: async (_businessId: string, fn: () => Promise<unknown>) => fn(),
  withoutTenantScope: async (_reason: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("./settings", () => ({
  SETTING_KEYS: {
    serverSyncConfig: "server_sync.config",
    serverSyncState: "server_sync.state",
    siteProfileState: "site_profile.state",
  },
  getSetting: mocks.getSetting,
  setSetting: mocks.setSetting,
}));
vi.mock("./db-locks", () => ({
  LOCK_KEYS: { serverSyncRound: mocks.lockKey },
  withDistributedLock: async (
    key: string,
    fn: () => Promise<unknown>,
  ) => {
    if (mocks.held.has(key)) return { ok: false, reason: "busy" };
    mocks.held.add(key);
    try {
      return { ok: true, value: await fn() };
    } finally {
      mocks.held.delete(key);
    }
  },
}));
vi.mock("./sync-events", () => ({
  applySyncEvent: vi.fn(),
  reconcileDeferredSyncEvents: mocks.reconcileDeferred,
}));
vi.mock("./iam/sync", () => ({ runIamSyncAttempt: mocks.runIamSyncAttempt }));
vi.mock("./iam/operational-sync-block", () => ({
  clearOperationalSyncBlock: mocks.clearBlock,
  recordOperationalSyncBlocked: mocks.recordBlocked,
}));
vi.mock("./master-sync-transport", () => ({ runMasterSync: mocks.runMasterSync }));
vi.mock("./site-profile-service", () => ({
  runSiteProfileSync: mocks.runSiteProfileSync,
}));
vi.mock("./order-number-service", () => ({
  ensureOrderNumberLease: mocks.ensureOrderNumberLease,
}));
vi.mock("./automotive-stock-service", () => ({
  runAutomotiveStockSync: mocks.runAutomotiveStockSync,
}));
vi.mock("./sync-health-service", () => ({ runDriftCheck: mocks.runDriftCheck }));
vi.mock("./app-update", () => ({
  refreshAppUpdateStatus: mocks.refreshAppUpdateStatus,
}));
vi.mock("./pairing-service", () => ({
  expireStalePairingSessions: vi.fn(),
}));

import { withDistributedLock } from "./db-locks";
import { runServerSyncTick } from "./server-sync";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.held.clear();
  mocks.query.mockResolvedValue({
    rows: [{ business_id: "biz-1" }],
    rowCount: 1,
  });
  mocks.getSetting.mockImplementation(async (_businessId: string, key: string) => {
    if (key === "server_sync.config") {
      return {
        enabled: true,
        remoteUrl: "https://cloud.test",
        token: "site-token",
        siteDeviceId: "site-1",
        locationId: "loc-1",
      };
    }
    return null;
  });
  mocks.runIamSyncAttempt.mockResolvedValue({
    ready: true,
    reason: "reconciled",
    siteDeviceId: "site-1",
    error: null,
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ pending: false })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runServerSyncTick distributed round lock", () => {
  it("skips the business round while a manual round holds the same lock", async () => {
    let release!: () => void;
    const manual = withDistributedLock(
      mocks.lockKey("biz-1"),
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await vi.waitFor(() => expect(mocks.held.has(mocks.lockKey("biz-1"))).toBe(true));

    await runServerSyncTick();
    expect(mocks.runMasterSync).not.toHaveBeenCalled();
    expect(mocks.runServerPush).not.toHaveBeenCalled();
    expect(mocks.runServerPull).not.toHaveBeenCalled();

    release();
    await manual;
    await runServerSyncTick();
    expect(mocks.runMasterSync).toHaveBeenCalledWith("biz-1");
    expect(mocks.ensureOrderNumberLease).toHaveBeenCalledWith("biz-1");
  });

  it("holds the round lock while a tick runs so a manual request gets busy", async () => {
    let release!: () => void;
    mocks.runMasterSync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const tick = runServerSyncTick();
    await vi.waitFor(() => expect(mocks.runMasterSync).toHaveBeenCalledTimes(1));

    let manualRan = false;
    const manual = await withDistributedLock(mocks.lockKey("biz-1"), async () => {
      manualRan = true;
    });
    expect(manual).toEqual({ ok: false, reason: "busy" });
    expect(manualRan).toBe(false);

    release();
    await tick;
    expect(mocks.runMasterSync).toHaveBeenCalledTimes(1);
    expect(mocks.ensureOrderNumberLease).toHaveBeenCalledTimes(1);
  });
});
