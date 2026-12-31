/**
 * POST /api/sync/events — the offline-queue flush endpoint. These tests pin
 * the eligibility gate this route now applies (Section 5 offline-queue
 * audit extension, `isOfflineQueueEligible`): the three legacy order actions
 * and `inventory.waste.recorded` may flush here; a transactional definition
 * that exists in the sync-event registry but was never opted into the
 * client's offline queue (e.g. a payment or a purchase) must still be
 * rejected as `invalid_event`, even though `syncEventDefinition` recognises
 * it. `applySyncEvent` itself is mocked; its behaviour is pinned in
 * sync-events.ts's own tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import * as auth from "@/lib/auth";
import * as setupState from "@/lib/setup-state";
import * as syncEvents from "@/lib/sync-events";
import { matchesQueueInstallation } from "@/lib/native-device-service";
import { POST } from "./route";

vi.mock("@/lib/native-device-service", () => ({ matchesQueueInstallation: vi.fn() }));

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    requireMember: vi.fn(),
    withTenantScope: (handler: (...args: unknown[]) => Promise<NextResponse>) => handler,
  };
});

vi.mock("@/lib/setup-state", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/setup-state")>();
  return { ...actual, resolveActiveLocation: vi.fn() };
});

vi.mock("@/lib/sync-events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync-events")>();
  return { ...actual, applySyncEvent: vi.fn() };
});

const SESSION = { businessId: "biz-1", sub: "user-1", role: "owner" };
const LOCATION_ID = "loc-1";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.requireMember).mockResolvedValue({ session: SESSION, error: null } as never);
  vi.mocked(setupState.resolveActiveLocation).mockResolvedValue({ id: LOCATION_ID } as never);
  vi.mocked(syncEvents.applySyncEvent).mockResolvedValue({ clientEventId: "evt-1", ok: true, data: {} });
});

function postRequest(body: unknown) {
  return { json: async () => body } as unknown as NextRequest;
}

describe("Android replay binding", () => {
  const owner = { businessId: SESSION.businessId, userId: SESSION.sub, sessionId: "login-a", locationId: LOCATION_ID, deviceId: "device-a", installationId: "install-a", generation: 3 };
  const events = [{ clientEventId: "evt-a", type: "order.create", occurredAt: "2026-12-30T00:00:00.000Z", payload: {}, androidOwner: owner }];

  beforeEach(() => {
    vi.mocked(auth.requireMember).mockResolvedValue({ session: {
      ...SESSION, employeeSessionId: owner.sessionId, nativeDeviceId: owner.deviceId, nativeDeviceGeneration: owner.generation,
    }, error: null } as never);
  });

  it.each([
    { businessId: "biz-2" }, { userId: "user-2" }, { deviceId: "device-b" }, { generation: 2 },
    { sessionId: "previous-login" }, { locationId: "other-store" }, { installationId: "" },
    { sessionId: undefined, locationId: undefined },
  ])(
    "refuses a stale or mismatched Android batch (%j)", async (change) => {
      expect((await POST(postRequest({ events, androidOwner: { ...owner, ...change } }))).status).toBe(403);
      expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, { ...owner, businessId: "biz-2" }, { ...owner, sessionId: "old-login" }])(
    "refuses an ambiguous or mixed batch before applying its first valid event (%j)", async (androidOwner) => {
      vi.mocked(matchesQueueInstallation).mockResolvedValueOnce(true);
      const mixed = [...events, { ...events[0], clientEventId: "evt-b", androidOwner }];
      expect((await POST(postRequest({ events: mixed, androidOwner: owner }))).status).toBe(403);
      expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
    },
  );

  it("rejects a stale installation even when the device ID and generation match", async () => {
    vi.mocked(matchesQueueInstallation).mockResolvedValueOnce(false);
    expect((await POST(postRequest({ events, androidOwner: { ...owner, installationId: "install-b" } }))).status).toBe(403);
    expect(matchesQueueInstallation).toHaveBeenCalledWith({ ...owner, installationId: "install-b" });
    expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
  });

  it("refuses an Android batch after logout into an unbound browser session", async () => {
    vi.mocked(auth.requireMember).mockResolvedValue({ session: SESSION, error: null } as never);
    expect((await POST(postRequest({ events, androidOwner: owner }))).status).toBe(403);
    expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
  });

  it("requires ownership on bound sessions and applies a matching batch", async () => {
    vi.mocked(matchesQueueInstallation).mockResolvedValueOnce(true);
    expect((await POST(postRequest({ events }))).status).toBe(403);
    expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
    expect((await POST(postRequest({ events, androidOwner: owner }))).status).toBe(200);
    expect(syncEvents.applySyncEvent).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/sync/events", () => {
  it("applies a legacy order action", async () => {
    const res = await POST(
      postRequest({
        events: [{ clientEventId: "evt-1", type: "order.create", occurredAt: new Date().toISOString(), payload: { type: "dine_in" } }],
      }),
    );
    expect(res.status).toBe(200);
    expect(syncEvents.applySyncEvent).toHaveBeenCalledWith(LOCATION_ID, { userId: SESSION.sub, role: SESSION.role }, expect.objectContaining({ type: "order.create" }));
  });

  it("applies inventory.waste.recorded — the one domain explicitly opened to the offline queue", async () => {
    const res = await POST(
      postRequest({
        events: [
          {
            clientEventId: "evt-2",
            type: "inventory.waste.recorded",
            occurredAt: new Date().toISOString(),
            payload: { inventoryItemId: "item-1", quantity: "1", reason: "spoilage", note: null },
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(syncEvents.applySyncEvent).toHaveBeenCalledTimes(1);
  });

  it("rejects a transactional event type that exists in the registry but was never opted into the offline queue", async () => {
    const res = await POST(
      postRequest({
        events: [
          {
            clientEventId: "evt-3",
            type: "order.payment.completed",
            occurredAt: new Date().toISOString(),
            payload: { orderId: "ord-1", method: "cash" },
          },
        ],
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_event");
    expect(syncEvents.applySyncEvent).not.toHaveBeenCalled();
  });

  it("rejects a completely unknown event type", async () => {
    const res = await POST(
      postRequest({
        events: [{ clientEventId: "evt-4", type: "not.a.real.type", occurredAt: new Date().toISOString(), payload: {} }],
      }),
    );
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_event");
  });
});
