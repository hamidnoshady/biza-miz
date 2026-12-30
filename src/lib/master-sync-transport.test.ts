import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  readFeed: vi.fn(),
  applyChanges: vi.fn(),
  resolveConflicts: vi.fn(),
  localNode: vi.fn(),
}));

vi.mock("./settings", () => ({
  SETTING_KEYS: {
    serverSyncConfig: "server_sync.config",
    masterSyncState: "server_sync.master_state",
  },
  getSetting: async (_businessId: string, key: string) => mocks.store.get(key) ?? null,
  setSetting: async (_businessId: string, key: string, value: unknown) => {
    mocks.store.set(key, value);
  },
}));

vi.mock("./master-sync-service", () => ({
  MASTER_CURSOR_START: { txid: "0", table: "", rowId: "" },
  encodeMasterCursor: (cursor: { txid: string; table: string; rowId: string }) =>
    `${cursor.txid}:${cursor.table}:${cursor.rowId}`,
  decodeMasterCursor: (value: unknown) => {
    if (typeof value !== "string" || value === "") return null;
    const [txid, table, rowId] = value.split(":");
    return { txid, table, rowId };
  },
  cursorAfterApply: (_cursor: unknown, end: unknown) => end,
  localSyncNode: mocks.localNode,
  readMasterFeed: mocks.readFeed,
  applyMasterChanges: mocks.applyChanges,
  resolveAppliedMasterConflicts: mocks.resolveConflicts,
}));

import { runMasterSync } from "./master-sync-transport";

const NOW = new Date("2026-12-30T12:00:00.000Z");

function seed(nextAttemptAt: string | null = null) {
  mocks.store.set("server_sync.config", {
    enabled: true,
    remoteUrl: "https://cloud.test",
    token: "site-token",
    siteDeviceId: "site-1",
    locationId: "loc-1",
  });
  mocks.store.set("server_sync.master_state", {
    pushCursor: null,
    pullCursor: null,
    centralNode: null,
    lastSuccessAt: null,
    lastError: null,
    failures: 0,
    nextAttemptAt,
    lastPushed: 5,
    lastPulled: 7,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.store.clear();
  seed();
  mocks.localNode.mockResolvedValue("site-node");
  mocks.readFeed.mockResolvedValue({
    changes: [{ table: "parties", rowId: "party-1" }],
    cursor: { txid: "2", table: "parties", rowId: "party-1" },
    hasMore: false,
  });
  mocks.applyChanges.mockResolvedValue({ outcomes: [{ ok: true }], firstDeferred: -1 });
  mocks.resolveConflicts.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runMasterSync direction controls", () => {
  it("sends only when asked for send and preserves the pull cursor count", async () => {
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      return Response.json({ outcomes: ["applied"], firstDeferred: -1 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runMasterSync("biz-1", NOW, { direction: "send" });
    expect(result).toEqual({ status: "ok", pushed: 1, pulled: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://cloud.test/api/server-sync/master");
    expect(mocks.applyChanges).not.toHaveBeenCalled();
    const state = mocks.store.get("server_sync.master_state") as Record<string, unknown>;
    expect(state.lastPushed).toBe(1);
    expect(state.lastPulled).toBe(7);
  });

  it("receives only when asked for receive and preserves the push count", async () => {
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(init?.method).toBeUndefined();
      expect(String(url)).toContain("cursor=0%3A%3A");
      expect(String(url)).toContain("node=site-node");
      return Response.json({
        changes: [],
        cursor: "2:parties:party-1",
        hasMore: false,
        node: "central-node",
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runMasterSync("biz-1", NOW, { direction: "receive" });
    expect(result).toEqual({ status: "ok", pushed: 0, pulled: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(mocks.readFeed).not.toHaveBeenCalled();
    const state = mocks.store.get("server_sync.master_state") as Record<string, unknown>;
    expect(state.lastPushed).toBe(5);
    expect(state.lastPulled).toBe(0);
    expect(state.centralNode).toBe("central-node");
  });

  it("reports deferred master push changes instead of a clean send", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ outcomes: ["deferred"], firstDeferred: 0 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await runMasterSync("biz-1", NOW, { direction: "send" });
    expect(result).toEqual({ status: "ok", pushed: 1, pulled: 0, deferred: 1 });
  });

  it("reports conflicted master push changes even when the cursor advances", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ outcomes: ["conflict"], firstDeferred: -1 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await runMasterSync("biz-1", NOW, { direction: "send" });
    expect(result).toEqual({ status: "ok", pushed: 1, pulled: 0, conflict: 1 });
  });

  it("reports deferred and conflicted changes applied from a master pull", async () => {
    mocks.applyChanges.mockResolvedValueOnce({
      outcomes: ["deferred"],
      firstDeferred: 0,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          changes: [{ table: "parties", rowId: "party-1" }],
          cursor: "2:parties:party-1",
          hasMore: false,
          node: "central-node",
        }),
      ),
    );

    const deferred = await runMasterSync("biz-1", NOW, { direction: "receive" });
    expect(deferred).toEqual({ status: "ok", pushed: 0, pulled: 1, deferred: 1 });

    mocks.applyChanges.mockResolvedValueOnce({
      outcomes: ["conflict"],
      firstDeferred: -1,
    });
    const conflicted = await runMasterSync("biz-1", NOW, {
      direction: "receive",
      force: true,
    });
    expect(conflicted).toEqual({ status: "ok", pushed: 0, pulled: 1, conflict: 1 });
  });

  it("keeps the failure backoff for scheduled rounds but lets an operator force through it", async () => {
    seed("2026-12-30T12:05:00.000Z");
    const fetchMock = vi.fn(async () => Response.json({
      changes: [],
      cursor: "2:parties:party-1",
      hasMore: false,
      node: "central-node",
    }));
    vi.stubGlobal("fetch", fetchMock);

    const scheduled = await runMasterSync("biz-1", NOW, { direction: "receive" });
    expect(scheduled).toEqual({ status: "backoff", until: "2026-12-30T12:05:00.000Z" });
    expect(fetchMock).not.toHaveBeenCalled();

    const forced = await runMasterSync("biz-1", NOW, { direction: "receive", force: true });
    expect(forced).toEqual({ status: "ok", pushed: 0, pulled: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
