/**
 * Reconciliation progress for Data Transfer jobs.
 *
 * A populated tenant's file never takes the fast path: every overlapping party
 * or product is staged for review. Before this worker, that meant the job sat
 * in `ready` until a person happened to open the reconciliation screen, pressed
 * "approve safe" and then "apply" — and if they did not, the history showed a
 * queued migration that never moved. The worker drains the *safe* half and
 * resumes an apply in bounded batches, leaving only genuine conflicts for a
 * person. It never decides a conflict.
 *
 * One job per tick, like the import queue itself: a 10,000-row reconciliation
 * must not hold the worker while every other business waits behind it.
 */
import { query, withTenant, withoutTenantScope } from "../db";
import { applyReconciliationRunWithDomainHandlers } from "../import-reconciliation/apply-runner";
import {
  approveSafeBatch,
  getRunSummary,
  ReconciliationError,
} from "../import-reconciliation/service";
import { requireEntity } from "./registry";
import {
  assertImportServiceOperational,
  getImportJob,
  queueImportJob,
} from "./import-service";

export const RECONCILIATION_TICK_INTERVAL_MS = 10_000;

interface Claim extends Record<string, unknown> {
  job_id: string;
  business_id: string;
  location_id: string | null;
  created_by: string | null;
  created_by_name: string;
  run_id: string;
  run_status: string;
}

/**
 * Advance one job whose reconciliation run is open. Returns 1 when a job was
 * touched, 0 when there was nothing safe to do.
 */
export async function runImportReconciliationTick(): Promise<number> {
  const claim = await withoutTenantScope("platform", async () => {
    const { rows } = await query<Claim>(
      `SELECT j.id AS job_id, j.business_id, j.location_id::text AS location_id,
              j.created_by, j.created_by_name, r.id AS run_id, r.status AS run_status
         FROM data_import_jobs j
         JOIN import_reconciliation_runs r
           ON r.id = j.reconciliation_run_id AND r.business_id = j.business_id
        WHERE j.status = 'ready'
          AND r.status IN ('staged', 'in_review', 'applying', 'partially_applied')
          AND (
            j.error IS DISTINCT FROM 'reconciliation_review_required'
            OR EXISTS (
              SELECT 1 FROM import_reconciliation_items i
               WHERE i.business_id = j.business_id AND i.run_id = r.id AND i.status = 'approved'
            )
            OR NOT EXISTS (
              SELECT 1 FROM import_reconciliation_items i
               WHERE i.business_id = j.business_id AND i.run_id = r.id
                 AND i.status IN ('proposed', 'held', 'approved')
            )
          )
        ORDER BY j.created_at, j.id
        LIMIT 1`,
    );
    return rows[0] ?? null;
  });
  if (!claim) return 0;

  try {
    await withTenant(claim.business_id, async () => {
      const job = await getImportJob(claim.business_id, claim.job_id);
      if (!job) return;
      const entity = requireEntity(job.entityKey);
      // A disabled or unselected service may stage but must not write tenant
      // data; the same gate the queue uses, asked before the apply.
      await assertImportServiceOperational(claim.business_id, entity);

      const actor = { userId: claim.created_by, name: claim.created_by_name };
      // `approve_safe` is the one batch decision the engine already trusts: a
      // safe match or a create with no overlap. Every conflict stays proposed.
      if (claim.run_status === "staged" || claim.run_status === "in_review") {
        await approveSafeBatch(claim.business_id, claim.run_id, actor);
      }
      const applied = await applyReconciliationRunWithDomainHandlers({
        businessId: claim.business_id,
        runId: claim.run_id,
        locationId: claim.location_id,
        actor,
      }).catch(async (error) => {
        // The run can be fully applied while the follow-up job finalizer
        // failed. Never leave that job in `ready`: the decisions are committed,
        // so queueing it is safe and is the resume path.
        const summary = await getRunSummary(claim.business_id, claim.run_id).catch(() => null);
        if (summary?.run.status === "applied") {
          const current = await getImportJob(claim.business_id, claim.job_id);
          if (current?.status === "ready") await queueImportJob(claim.business_id, claim.job_id);
          return null;
        }
        throw error;
      });
      if (applied === null) return;

      if (applied.summary.run.status === "applied") {
        const current = await getImportJob(claim.business_id, claim.job_id);
        if (current?.status === "ready") {
          await queueImportJob(claim.business_id, claim.job_id);
        }
        return;
      }

      // The run still has items a person must decide. Say so on the job so the
      // history does not present an unfinished migration as merely "ready".
      const summary = await getRunSummary(claim.business_id, claim.run_id);
      if (summary.counts.pending > 0 && summary.counts.conflicts > 0) {
        await query(
          `UPDATE data_import_jobs
              SET error = $3, updated_at = now()
            WHERE business_id = $1 AND id = $2`,
          [claim.business_id, claim.job_id, "reconciliation_review_required"],
        );
      }
    });
  } catch (error) {
    // A stale preview or a concurrent apply is a normal race; the next tick
    // retries. A poisoned run must not stop every other business's queue.
    if (!(error instanceof ReconciliationError)) {
      console.error(
        `reconciliation tick failed for job ${claim.job_id}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }
  return 1;
}
