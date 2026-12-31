import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import {
  settleOccurrence,
  PeriodAdjustmentError,
} from "@/lib/period-adjustments-service";

/**
 * Mark a recognized occurrence as settled by a real document (invoice,
 * payment, etc.).
 *
 * This is the second half of the no-double-count contract: an accrued expense
 * is recognized once (Dr expense / Cr accrued liability); when the real
 * invoice arrives it settles the liability *without* posting the expense
 * again. The settlement reference records which real document cleared it, so
 * the reconciliation view can distinguish "recognized, un-settled" (still
 * owed) from "recognized, settled" (cleared).
 */
export const POST = withTenantScope(
  async (
    request: NextRequest,
    context: { params: Promise<{ id: string; occurrenceId: string }> },
  ) => {
    const { session, error } = await requirePermission(PERMISSIONS.ledgerPropose);
    if (error) return error;
    const { id, occurrenceId } = await context.params;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }
    const settlementReference = (body as Record<string, unknown>)?.settlementReference;
    if (typeof settlementReference !== "string" || settlementReference.length === 0) {
      return NextResponse.json(
        { error: "settlement_reference_required" },
        { status: 400 },
      );
    }

    try {
      const occurrence = await settleOccurrence({
        businessId: session.businessId,
        scheduleId: id,
        occurrenceId,
        settlementReference,
        actorUserId: session.sub,
      });
      return NextResponse.json({ occurrence });
    } catch (err) {
      if (err instanceof PeriodAdjustmentError) {
        return NextResponse.json({ error: err.code }, { status: err.status });
      }
      throw err;
    }
  },
);
