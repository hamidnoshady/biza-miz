import { NextRequest, NextResponse } from "next/server";
import { requireMember, withTenantScope } from "@/lib/auth";
import { resolveActiveLocation } from "@/lib/setup-state";
import { applySyncEvent, type SyncEventInput } from "@/lib/sync-events";
import { isOfflineQueueEligible } from "@/lib/sync-event-registry";
import { ownsAction, type QueueOwner } from "@/lib/native/queue-owner";
import { matchesQueueInstallation } from "@/lib/native-device-service";

/**
 * Offline-queue flush endpoint (Phase 5, extended by the Section 5 audit): a
 * client that queued actions in its local IndexedDB (src/lib/offline-db.ts)
 * while it couldn't reach the server POSTs them here, in the order it
 * queued them, once reconnected. Every role that can take an order/kitchen
 * action while connected can also replay one here — sync-events.ts enforces
 * the same per-event-type permissions the synchronous routes do.
 *
 * `isOfflineQueueEligible` (not merely "is this a known event type") is the
 * gate: the offline queue is a deliberately narrow surface (originally the
 * three legacy order actions), and a transactional definition existing in
 * the registry for the *server-to-server* sync engine does not by itself
 * mean the client's local Dexie queue is allowed to post it here — only
 * types explicitly flagged `offlineQueueEligible` (alongside real client
 * wiring) may.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireMember();
  if (error) return error;

  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

  type QueuedEvent = Partial<SyncEventInput> & { androidOwner?: QueueOwner };
  let body: { events?: QueuedEvent[]; androidOwner?: QueueOwner } | null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  // Registration resolves the installation to a per-tenant device ID. Compare
  // that ID and its live generation (validated by requireMember), not a header.
  const owner = body?.androidOwner;
  if ((owner !== undefined || session.nativeDeviceId) && (!owner || !session.nativeDeviceId ||
    owner.businessId !== session.businessId || owner.userId !== session.sub ||
    !session.employeeSessionId || owner.sessionId !== session.employeeSessionId || owner.locationId !== location.id ||
    owner.deviceId !== session.nativeDeviceId || !Number.isSafeInteger(owner.generation) ||
    owner.generation !== session.nativeDeviceGeneration || typeof owner.installationId !== "string" ||
    !owner.installationId.trim() || !(await matchesQueueInstallation(owner)))) {
    return NextResponse.json({ error: "android_queue_owner_mismatch" }, { status: 403 });
  }
  const events = body?.events ?? [];
  if (!Array.isArray(events) || events.length === 0) {
    return NextResponse.json({ error: "no_events" }, { status: 400 });
  }
  if (events.length > 100) {
    return NextResponse.json({ error: "too_many_events" }, { status: 400 });
  }

  for (const e of events) {
    // Reject the whole batch before the first write, including mixed or legacy rows.
    if (!e || !ownsAction(owner, e)) {
      return NextResponse.json({ error: "android_queue_owner_mismatch" }, { status: 403 });
    }
    if (
      typeof e.clientEventId !== "string" ||
      !e.clientEventId ||
      typeof e.occurredAt !== "string" ||
      !e.type ||
      !isOfflineQueueEligible(e.type, 1) ||
      typeof e.payload !== "object" ||
      e.payload === null
    ) {
      return NextResponse.json({ error: "invalid_event" }, { status: 400 });
    }
  }

  // Applied sequentially (not Promise.all): later events in the batch may
  // depend on earlier ones (e.g. "add items" to an order created earlier in
  // the same flush), and replay order is how conflicts get resolved
  // deterministically (offline-sync.ts).
  const results = [];
  for (const e of events as SyncEventInput[]) {
    results.push(await applySyncEvent(location.id, { userId: session.sub, role: session.role }, {
      clientEventId: e.clientEventId, type: e.type, occurredAt: e.occurredAt, payload: e.payload,
    }));
  }

  return NextResponse.json({ results });
});
