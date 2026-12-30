// @vitest-environment jsdom

/**
 * Issue #909 item 5 behavioral test "offline" — `apiOrQueue` (the mutation
 * wrapper every section's offline-first submit path goes through) must tell
 * apart a genuine LAN drop (fetch() itself throws — nobody ever reached the
 * server) from a server-side rejection (fetch() resolves, just with
 * `ok:false` — the server *did* answer, with a real validation/conflict
 * error). Only the first is offline-queued; the second must surface to the
 * caller as a normal failure, never silently queued as if it might still
 * succeed once "reconnected".
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const pendingActionsAdd = vi.fn(async (_entry: Record<string, unknown>) => undefined);
const updateEntry = vi.fn();
const deleteEntry = vi.fn();
let storedAction: Record<string, unknown> | undefined;
vi.mock("@/lib/offline-db", () => ({
  getOfflineDb: () => ({
    pendingActions: {
      add: pendingActionsAdd,
      update: updateEntry,
      delete: deleteEntry,
      orderBy: () => ({ toArray: async () => [storedAction ?? {
        id: "queued-1", type: "inventory.waste.recorded", payload: {},
        status: "pending", retryCount: 0, occurredAt: "2026-12-30T00:00:00.000Z",
      }] }),
      bulkUpdate: async () => undefined,
      bulkDelete: async () => undefined,
      count: async () => 0,
    },
  }),
}));

import { apiOrQueue, discardQueueEntry, enqueueAction, flushQueue, retryQueueEntry, type QueueFlushedEvent } from "./offline-queue";
import { ownsAction, setQueueOwner } from "@/lib/native/queue-owner";

it("isolates registered Android writes from other sessions and unbound browser rows", async () => {
  const owner = { businessId: "tenant", userId: "member", sessionId: "login-a", locationId: "loc-a", deviceId: "device", installationId: "install", generation: 1 };
  const row = { androidOwner: owner };
  expect(ownsAction(owner, row)).toBe(true);
  for (const change of [{ businessId: "other" }, { userId: "other" }, { deviceId: "other" }, { installationId: "other" }, { generation: 2 }]) {
    expect(ownsAction({ ...owner, ...change }, row)).toBe(false);
  }
  expect(ownsAction({ ...owner, sessionId: "login-b" }, row)).toBe(false);
  expect(ownsAction({ ...owner, locationId: "loc-b" }, row)).toBe(false);
  expect(ownsAction(owner, { androidOwner: { ...owner, sessionId: "" } })).toBe(false);
  expect(ownsAction(undefined, row)).toBe(false);
  expect(ownsAction(null, {})).toBe(false);
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("fetch", vi.fn());
  setQueueOwner(owner);
  try {
    expect((await flushQueue()).attemptedCount).toBe(0);
    await enqueueAction({ type: "inventory.waste.recorded", payload: {}, occurredAt: "2026-12-30T00:00:00.000Z", description: "Waste" });
    storedAction = pendingActionsAdd.mock.calls[0]?.[0];
    expect(storedAction?.androidOwner).toEqual(owner);
    setQueueOwner({ ...owner, businessId: "other" });
    await retryQueueEntry(String(storedAction?.id));
    await discardQueueEntry(String(storedAction?.id));
    expect(updateEntry).not.toHaveBeenCalled();
    expect(deleteEntry).not.toHaveBeenCalled();
    expect((await flushQueue({ notifyNative: false })).attemptedCount).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    setQueueOwner(owner);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ results: [] }));
    await flushQueue({ notifyNative: false });
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body))).toMatchObject({
      androidOwner: owner, events: [{ androidOwner: owner }],
    });
  } finally {
    storedAction = undefined;
    setQueueOwner();
  }
});

it("refuses an A→B switch or logout while IndexedDB is being read", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("fetch", vi.fn());
  const owner = { businessId: "tenant-a", userId: "member", sessionId: "login-a", locationId: "loc-a", deviceId: "device", installationId: "install", generation: 1 };
  try {
    for (const next of [null, { ...owner, businessId: "tenant-b" }]) {
      setQueueOwner(owner);
      storedAction = { id: "queued-a", type: "order.create", status: "pending", retryCount: 0, androidOwner: owner };
      const attempt = flushQueue({ notifyNative: false });
      setQueueOwner(next);
      expect((await attempt).transientFailure).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    }
  } finally {
    storedAction = undefined;
    setQueueOwner();
  }
});

it("never reassigns an offline write to a new login after a network failure", async () => {
  const owner = { businessId: "tenant-a", userId: "member", sessionId: "login-a", locationId: "loc-a", deviceId: "device", installationId: "install", generation: 1 };
  setQueueOwner(owner);
  vi.stubGlobal("fetch", vi.fn(async () => {
    setQueueOwner({ ...owner, sessionId: "login-b" });
    throw new TypeError("offline");
  }));
  try {
    const result = await apiOrQueue("/api/orders", { method: "POST", body: {} }, {
      type: "order.create", payload: {}, description: "Synthetic order",
    });
    expect(result).toMatchObject({ ok: false, queued: false });
    expect(pendingActionsAdd).not.toHaveBeenCalled();
  } finally { setQueueOwner(); }
});

it("takes the flush lock before reading IndexedDB", async () => {
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ clientEventId: "queued-1", ok: true }] })));
  const [web, native] = await Promise.all([flushQueue(), flushQueue({ notifyNative: false })]);
  expect(web.flushedCount).toBe(1);
  expect(native.transientFailure).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

afterEach(() => {
  vi.unstubAllGlobals();
  pendingActionsAdd.mockClear();
});

describe("Android native reconciliation notification", () => {
  it("keeps native reconciliation out until the browser's acknowledgement finishes", async () => {
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ clientEventId: "queued-1", ok: true }] })));
    let release!: () => void;
    const acknowledgement = new Promise<void>((resolve) => { release = resolve; });
    const dispatched = new Promise<void>((resolve) => {
      window.addEventListener("biza:offline-queue-flushed", (event) => {
        (event as QueueFlushedEvent).detail.waitUntil(acknowledgement);
        resolve();
      }, { once: true });
    });
    const browser = flushQueue();
    try {
      await dispatched;
      expect((await flushQueue({ notifyNative: false })).transientFailure).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { release(); }
    expect((await browser).flushedCount).toBe(1);
  });
  it("reports browser flushes, but does not publish a second acknowledgement for a native-requested flush", async () => {
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ results: [{ clientEventId: "queued-1", ok: true }] })));
    const onFlushed = vi.fn();
    window.addEventListener("biza:offline-queue-flushed", onFlushed);
    try {
      await expect(flushQueue({ notifyNative: false })).resolves.toMatchObject({ flushedCount: 1 });
      expect(onFlushed).not.toHaveBeenCalled();
      await expect(flushQueue()).resolves.toMatchObject({ flushedCount: 1 });
      expect(onFlushed).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("biza:offline-queue-flushed", onFlushed);
    }
  });
});

describe("apiOrQueue — offline (issue #909 item 5)", () => {
  it("queues the action locally when fetch() itself throws — a dropped LAN, not a server rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const result = await apiOrQueue(
      "/api/inventory/waste",
      { method: "POST", body: { inventoryItemId: "item-1", quantity: "1" } },
      { type: "inventory.waste.recorded", payload: { inventoryItemId: "item-1" }, description: "ثبت ضایعات" },
    );
    expect(result.ok).toBe(true);
    expect(result.queued).toBe(true);
    expect(pendingActionsAdd).toHaveBeenCalledTimes(1);
    expect(pendingActionsAdd.mock.calls[0][0]).toMatchObject({ type: "inventory.waste.recorded", status: "pending" });
  });

  it("does not queue a server-side rejection — the server answered, so the caller's own error handling applies", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 422,
          json: async () => ({ error: "invalid_quantity" }),
        } as Response),
      ),
    );
    const result = await apiOrQueue<{ error?: string }>(
      "/api/inventory/waste",
      { method: "POST", body: { inventoryItemId: "item-1", quantity: "-1" } },
      { type: "inventory.waste.recorded", payload: { inventoryItemId: "item-1" }, description: "ثبت ضایعات" },
    );
    expect(result.ok).toBe(false);
    expect(result.queued).toBe(false);
    expect(result.data.error).toBe("invalid_quantity");
    expect(pendingActionsAdd).not.toHaveBeenCalled();
  });
});
