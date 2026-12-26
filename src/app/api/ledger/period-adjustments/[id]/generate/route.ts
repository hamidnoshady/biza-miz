import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import {
  generateForSchedule,
  PeriodAdjustmentError,
} from "@/lib/period-adjustments-service";
import { isValidIsoDate } from "@/lib/jalali";

/**
 * «ثبت اکنون» — post every recognition this schedule owes up to `asOf`.
 *
 * This is the same function the background tick calls, exposed so an
 * accountant can resolve a catch-up immediately instead of waiting for the
 * next pass. Every recognition ends at `postJournalEntry()`, which means the
 * fiscal-period trigger, the voucher numbering and the idempotency-key
 * constraint are the existing ones. Retries are idempotent: the
 * deterministic entry key makes a replayed recognition return the existing
 * entry rather than posting a second one.
 */
export const POST = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.ledgerPost);
    if (error) return error;
    const { id } = await context.params;

    let asOfDate: string | undefined;
    try {
      const body = await request.json();
      if (body && typeof body.asOfDate === "string" && body.asOfDate) {
        if (!isValidIsoDate(body.asOfDate)) {
          return NextResponse.json({ error: "invalid_as_of_date" }, { status: 400 });
        }
        asOfDate = body.asOfDate;
      }
    } catch {
      /* An empty body means "the business's today", the documented default. */
    }

    try {
      const result = await generateForSchedule({
        businessId: session.businessId,
        scheduleId: id,
        actorUserId: session.sub,
        asOfDate,
      });
      return NextResponse.json(result);
    } catch (err) {
      if (err instanceof PeriodAdjustmentError) {
        return NextResponse.json({ error: err.code }, { status: err.status });
      }
      throw err;
    }
  },
);
