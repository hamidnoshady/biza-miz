import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
  claimRows: [] as Array<Record<string, unknown>>,
  claimParams: [] as unknown[],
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
  LOCK_KEYS: { serverSyncRound: (businessId: string) => `sync:server-round:${businessId}` },
  withDistributedLock: vi.fn(),
}));
vi.mock("./sync-events", () => ({
  applySyncEvent: vi.fn(),
  reconcileDeferredSyncEvents: vi.fn(),
}));
vi.mock("./iam/sync", () => ({ runIamSyncAttempt: vi.fn() }));
vi.mock("./iam/operational-sync-block", () => ({
  clearOperationalSyncBlock: vi.fn(),
  recordOperationalSyncBlocked: vi.fn(),
}));
vi.mock("./master-sync-transport", () => ({ runMasterSync: vi.fn() }));
vi.mock("./site-profile-service", () => ({ runSiteProfileSync: vi.fn() }));
vi.mock("./order-number-service", () => ({ ensureOrderNumberLease: vi.fn() }));
vi.mock("./automotive-stock-service", () => ({ runAutomotiveStockSync: vi.fn() }));
vi.mock("./sync-health-service", () => ({ runDriftCheck: vi.fn() }));
vi.mock("./app-update", () => ({ refreshAppUpdateStatus: vi.fn() }));
vi.mock("./pairing-service", () => ({ expireStalePairingSessions: vi.fn() }));

import { runServerPush } from "./server-sync";

function backoffRow() {
  return {
    id: "41",
    location_id: "loc-1",
    client_event_id: "11111111-1111-4111-8111-111111111111",
    event_type: "order.created",
    payload: { orderId: "order-1" },
    occurred_at: "2026-12-30T10:00:00.000Z",
    actor_user_id: "user-1",
    actor_role: "owner",
    site_device_id: null,
    schema_version: 1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.claimRows = [];
  mocks.claimParams = [];
  mocks.getSetting.mockImplementation(async (_businessId: string, key: string) => {
    if (key === "server_sync.config") {
      return {
        enabled: true,
        remoteUrl: "https://cloud.test",
        token: "site-token",
        locationId: "loc-1",
      };
    }
    if (key === "server_sync.state") {
      return {
        lastPushedEventId: 0,
        pushFailures: 0,
        pushNextAttemptAt: null,
      };
    }
    return null;
  });
  mocks.setSetting.mockResolvedValue(undefined);
  mocks.query.mockImplementation(
    async (sql: string, params: unknown[] = []) => {
      if (sql.includes("WITH claimed AS")) {
        mocks.claimParams = params;
        // Emulate the SQL predicate: future next_push_at rows are only
        // claimable when the force flag passed to the query is true.
        const forced = params[3] === true;
        return { rows: forced ? [backoffRow()] : [], rowCount: forced ? 1 : 0 };
      }
      return { rows: [], rowCount: 1 };
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        results: [
          { clientEventId: "11111111-1111-4111-8111-111111111111", ok: true },
        ],
      }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runServerPush row backoff", () => {
  it("leaves rows in per-row backoff for the scheduled push", async () => {
    const result = await runServerPush("biz-1");
    expect(result).toEqual({ status: "ok", pushed: 0 });
    expect(mocks.claimParams[3]).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets an operator-forced Send claim rows whose next_push_at is in the future", async () => {
    const result = await runServerPush("biz-1", { force: true });
    expect(result).toEqual({ status: "ok", pushed: 1 });
    expect(mocks.claimParams[3]).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body),
    ) as { events: Array<{ clientEventId: string }> };
    expect(body.events[0].clientEventId).toBe(
      "11111111-1111-4111-8111-111111111111",
    );
  });
});
