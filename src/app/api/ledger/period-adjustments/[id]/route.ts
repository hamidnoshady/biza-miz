import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import {
  amendPeriodAdjustment,
  getPeriodAdjustment,
  setPeriodAdjustmentStatus,
  updatePeriodAdjustment,
  PeriodAdjustmentError,
  type AdjustmentScheduleInput,
  type AdjustmentScheduleStatus,
} from "@/lib/period-adjustments-service";

/**
 * One period-end adjustment schedule.
 *
 *  - `GET` — the schedule, its full plan, and the occurrence register.
 *  - `PATCH` — one verb for every mutation, discriminated by `action`:
 *      - `edit` — prospective edit of a draft or paused schedule;
 *      - `amend` — prospective amendment of an active schedule (re-allocates
 *        the remainder over the future periods);
 *      - `activate` / `pause` / `resume` / `complete` / `cancel` — lifecycle.
 *
 *  Editing is `ledger.propose`; the recognitions an active schedule produces
 * are posted through the existing `postJournalEntry()` path, which is
 * `ledger.post`.
 */
export const GET = withTenantScope(
  async (_request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
    if (error) return error;
    const { id } = await context.params;
    const detail = await getPeriodAdjustment({ businessId: session.businessId, id });
    if (!detail) return NextResponse.json({ error: "schedule_not_found" }, { status: 404 });
    return NextResponse.json(detail);
  },
);

const STATUS_ACTIONS: Record<string, AdjustmentScheduleStatus> = {
  activate: "active",
  pause: "paused",
  resume: "active",
  complete: "completed",
  cancel: "cancelled",
};

export const PATCH = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.ledgerPropose);
    if (error) return error;
    const { id } = await context.params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }

    const action = (body as Record<string, unknown>).action;

    try {
      // Lifecycle transitions.
      if (typeof action === "string" && action in STATUS_ACTIONS) {
        const target = STATUS_ACTIONS[action];
        const schedule = await setPeriodAdjustmentStatus({
          businessId: session.businessId,
          id,
          target,
          actorUserId: session.sub,
        });
        return NextResponse.json({ schedule });
      }

      // Prospective edit (draft / paused) or amendment (active).
      const input = (body as Record<string, unknown>).input as AdjustmentScheduleInput;
      if (!input || typeof input !== "object") {
        return NextResponse.json({ error: "input_required" }, { status: 400 });
      }

      if (action === "amend") {
        const schedule = await amendPeriodAdjustment({
          businessId: session.businessId,
          id,
          input,
          actorUserId: session.sub,
        });
        return NextResponse.json({ schedule });
      }

      const schedule = await updatePeriodAdjustment({
        businessId: session.businessId,
        id,
        input,
        actorUserId: session.sub,
      });
      return NextResponse.json({ schedule });
    } catch (err) {
      if (err instanceof PeriodAdjustmentError) {
        return NextResponse.json({ error: err.code }, { status: err.status });
      }
      throw err;
    }
  },
);
