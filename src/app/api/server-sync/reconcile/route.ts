import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requireRole } from "@/lib/auth";
import { LOCK_KEYS, withDistributedLock } from "@/lib/db-locks";
import { reconcileDeferredSyncEvents } from "@/lib/sync-events";
import {
  runOperationalSyncGate,
  runServerPull,
  runServerPush,
  updateSyncDeadLetter,
} from "@/lib/server-sync";
import {
  runMasterSync,
  type MasterSyncDirection,
} from "@/lib/master-sync-transport";
import { resolveMasterConflict } from "@/lib/master-sync-service";
import { runSiteProfileSync } from "@/lib/site-profile-service";

type ManualSyncAction = "send" | "receive" | "sync-now";

function directionFor(action: ManualSyncAction): MasterSyncDirection {
  if (action === "send") return "send";
  if (action === "receive") return "receive";
  return "both";
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

function hasOutstanding(step: {
  deferred?: number;
  deadLettered?: number;
  conflict?: number;
}): boolean {
  return (
    (step.deferred ?? 0) > 0 ||
    (step.deadLettered ?? 0) > 0 ||
    (step.conflict ?? 0) > 0
  );
}

/** Owner-only operational controls; event payloads and credentials never leave the server. */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requireRole("owner");
  if (error) return error;
  let body: {
    action?:
      | "retry-deferred"
      | "retry-dead-letter"
      | "discard-dead-letter"
      | "resolve-master-conflict"
      | ManualSyncAction;
    id?: number;
    note?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  /*
   * Issue #1115 F1/F3 — the owner controls that actually move data:
   * send = Local → Cloud, receive = Cloud → Local, sync-now = both.
   * One distributed lock per business makes a double-click or a second tab
   * answer 409 instead of running the same round twice. The security gate runs
   * first, exactly as the 30 s tick does, so a click can never bypass a
   * revocation. Every step is forced past its pending failure backoff because
   * the operator asked now, and the response reports each step's real outcome
   * instead of a blanket «انجام شد».
   */
  if (body.action === "send" || body.action === "receive" || body.action === "sync-now") {
    const action = body.action;
    const direction = directionFor(action);
    const locked = await withDistributedLock(LOCK_KEYS.serverSyncRound(session.businessId), async () => {
      const gate = await runOperationalSyncGate(session.businessId);
      if (!gate.ready) {
        return NextResponse.json(
          { error: `sync_blocked: ${gate.reason}`, blocked: gate.reason },
          { status: 409 },
        );
      }
      const now = new Date();
      /*
       * The branch profile first, as the tick does: it carries the tax rate,
       * pricing policy, order controls and the print behavior the cloud owns,
       * and the bills pulled below land on the cloud's business day. It belongs
       * to the Cloud → Local half, so a send-only round leaves it untouched.
       */
      const profile = direction === "send"
        ? null
        : await runSiteProfileSync(session.businessId, now, { force: true }).catch((err) => ({
            hash: null,
            appliedAt: null,
            checkedAt: null,
            lastError: errorMessage(err),
            failures: 1,
            nextAttemptAt: null,
          }));
      const master = await runMasterSync(session.businessId, now, {
        direction,
        force: true,
      }).catch((err) => ({ status: "error" as const, error: errorMessage(err) }));
      const push = direction === "receive"
        ? null
        : await runServerPush(session.businessId, { force: true }).catch((err) => ({
            status: "error" as const,
            error: errorMessage(err),
          }));
      const pull = direction === "send"
        ? null
        : await runServerPull(session.businessId, { force: true }).catch((err) => ({
            status: "error" as const,
            error: errorMessage(err),
          }));
      const verified =
        master.status === "ok" &&
        !hasOutstanding(master) &&
        (profile === null || profile.lastError === null) &&
        (push === null || (push.status === "ok" && !hasOutstanding(push))) &&
        (pull === null || (pull.status === "ok" && !hasOutstanding(pull)));
      return NextResponse.json({
        ok: true,
        direction,
        state: verified ? "verified" : "partial",
        profile,
        master,
        push,
        pull,
      });
    });
    if (!locked.ok) {
      if (locked.reason === "busy") {
        return NextResponse.json({ error: "sync_in_progress" }, { status: 409 });
      }
      return NextResponse.json({ error: "sync_lock_unavailable" }, { status: 503 });
    }
    return locked.value;
  }
  if (body.action === "retry-deferred") {
    return NextResponse.json({ ok: true, reconciliation: await reconcileDeferredSyncEvents(session.businessId, 200) });
  }
  if (body.action === "resolve-master-conflict") {
    // Issue #1446: a master-data conflict that exhausted its bounded retries is
    // quarantined and visible, never silently skipped. This acknowledges it
    // after the operator has reconciled the data — it never merges parties or
    // rewrites either side's rows.
    if (!Number.isSafeInteger(body.id) || Number(body.id) < 1) {
      return NextResponse.json({ error: "invalid_conflict" }, { status: 400 });
    }
    const resolved = await resolveMasterConflict(
      session.businessId,
      Number(body.id),
      session.sub,
      typeof body.note === "string" ? body.note : null,
    );
    if (!resolved) return NextResponse.json({ error: "conflict_not_found" }, { status: 404 });
    return NextResponse.json({ ok: true });
  }
  if (body.action === "retry-dead-letter" || body.action === "discard-dead-letter") {
    if (!Number.isSafeInteger(body.id) || Number(body.id) < 1) {
      return NextResponse.json({ error: "invalid_dead_letter" }, { status: 400 });
    }
    const updated = await updateSyncDeadLetter(
      session.businessId,
      Number(body.id),
      body.action === "retry-dead-letter" ? "retry" : "discard",
      session.sub,
      typeof body.note === "string" ? body.note : null,
    );
    if (!updated) return NextResponse.json({ error: "dead_letter_not_found" }, { status: 404 });
    const reconciliation = body.action === "retry-dead-letter"
      ? await reconcileDeferredSyncEvents(session.businessId, 200)
      : null;
    return NextResponse.json({ ok: true, reconciliation });
  }
  return NextResponse.json({ error: "invalid_action" }, { status: 400 });
});
