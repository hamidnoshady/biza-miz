/**
 * The period-end adjustment background tick.
 *
 * The same shape every other tick in `server.ts` uses: enumerate the tenants
 * under the documented platform bypass, then wrap each one's work in
 * `withTenant`. The business's own date — not the database server's UTC date —
 * decides what is due (`businessToday`), so a Tehran evening cannot advance a
 * schedule into tomorrow.
 *
 * There is deliberately no "is another tick running" flag. Two servers (or a
 * restarted one) may run this at the same time; the per-schedule lock and the
 * occurrence/entry unique indexes make the second run a no-op. A best-effort
 * single-flight would only hide exactly the race the design is meant to
 * survive.
 */
import { query, withTenant, withoutTenantScope } from "./db";
import { generateDueAdjustments } from "./period-adjustments-service";

/** Every ten minutes. A monthly/quarterly schedule does not need a minute tick, and a catch-up queue drains in a few passes. */
export const PERIOD_ADJUSTMENT_TICK_INTERVAL_MS = 10 * 60 * 1000;

export interface PeriodAdjustmentTickResult {
  businesses: number;
  recognized: number;
  failed: number;
}

export async function runPeriodAdjustmentTick(): Promise<PeriodAdjustmentTickResult> {
  const { rows } = await withoutTenantScope(
    "period-end adjustment tick — enumerating businesses with an active schedule",
    () =>
      query<{ business_id: string }>(
        `SELECT DISTINCT business_id FROM period_adjustment_schedules
          WHERE status = 'active' ORDER BY business_id`,
      ),
  );

  const total: PeriodAdjustmentTickResult = {
    businesses: rows.length,
    recognized: 0,
    failed: 0,
  };
  for (const row of rows) {
    try {
      const result = await withTenant(row.business_id, () =>
        generateDueAdjustments({ businessId: row.business_id }),
      );
      total.recognized += result.recognized;
      total.failed += result.failed;
    } catch (err) {
      /* One business's broken schedule must not stop the next business's run. */
      console.error(`period adjustment tick failed for business ${row.business_id}:`, err);
    }
  }
  return total;
}
