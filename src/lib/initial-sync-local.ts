/**
 * Issue #1115 P0 — desktop half of the durable initial sync job.
 *
 * Snapshot chunks are persisted one row at a time in the local PostgreSQL
 * database before anything is applied. A crash, closed window or lost network
 * leaves the job and its accepted chunks intact; the next attempt resumes from
 * the missing indices, accepts a re-sent chunk idempotently, refuses a
 * conflicting payload, and applies the snapshot only after the assembled bytes
 * match the manifest checksum. Applying still uses the existing single
 * transactional `applyPairingSnapshot`; if the process dies just after that
 * commit, the recorded snapshot business id is detected instead of applying
 * twice.
 */
import { getPool, query, withoutTenantScope } from "./db";
import { applyPairingSnapshot, type AppliedSnapshot } from "./pairing-apply";
import { validateSnapshot, type PairingSnapshot } from "./pairing-snapshot";
import {
  acceptReceivedChunk,
  advanceStage,
  assembleSnapshotChunks,
  createInitialSyncStages,
  finalizeInitialSync,
  initialSyncProgress,
  missingChunkIndices,
  receivedChunkIndices,
  snapshotRowCount,
  validateInitialSyncManifest,
  type FinalizeInitialSyncInput,
  type InitialSyncJobState,
  type InitialSyncJobView,
  type InitialSyncManifest,
  type InitialSyncStage,
} from "./initial-sync-job";
import type { CoverageEvidence } from "./replication-coverage";
import { getSyncHealth } from "./sync-health-service";

type LocalJobRow = {
  id: string;
  business_id: string | null;
  pairing_session_id: string;
  installation_id: string;
  snapshot_version: number;
  snapshot_sha256: string;
  snapshot_bytes: string | number;
  chunk_size: number;
  chunk_count: number;
  chunk_hashes: InitialSyncManifest["chunks"];
  state: InitialSyncJobState;
  stages: InitialSyncStage[];
  received_chunks: number;
  received_bytes: string | number;
  blockers: string[];
  checksum_valid: boolean;
  cloud_acknowledged: boolean;
  trace_id: string;
  last_error_code: string | null;
  applied_at: string | null;
};

const JOB_COLUMNS = `id,business_id,pairing_session_id,installation_id,snapshot_version,
  snapshot_sha256,snapshot_bytes,chunk_size,chunk_count,chunk_hashes,state,stages,
  received_chunks,received_bytes,blockers,checksum_valid,cloud_acknowledged,trace_id,last_error_code,applied_at`;

export type LocalInitialSyncError =
  | "initial_sync_job_not_found"
  | "initial_sync_job_conflict"
  | "initial_sync_job_closed"
  | "bad_request"
  | "chunk_out_of_range"
  | "chunk_checksum_mismatch"
  | "chunk_length_mismatch"
  | "chunk_conflict"
  | "chunks_incomplete"
  | "snapshot_checksum_mismatch"
  | "snapshot_length_mismatch"
  | "snapshot_invalid";

function manifestFromRow(row: LocalJobRow): InitialSyncManifest {
  return {
    snapshotVersion: row.snapshot_version,
    snapshotSha256: row.snapshot_sha256,
    snapshotBytes: Number(row.snapshot_bytes),
    snapshotRows: row.stages.find((stage) => stage.id === "snapshot_apply")?.total ?? 0,
    chunkSize: row.chunk_size,
    chunkCount: row.chunk_count,
    chunks: row.chunk_hashes,
  };
}

function viewFromRow(row: LocalJobRow): InitialSyncJobView {
  return initialSyncProgress({
    state: row.state,
    stages: row.stages,
    blockers: row.blockers,
    receivedChunks: row.received_chunks,
    receivedBytes: Number(row.received_bytes),
    snapshotBytes: Number(row.snapshot_bytes),
    chunkCount: row.chunk_count,
    jobId: row.id,
    pairingSessionId: row.pairing_session_id,
    traceId: row.trace_id,
    lastErrorCode: row.last_error_code,
  });
}

export async function beginLocalInitialSyncJob(input: {
  pairingSessionId: string;
  installationId: string;
  manifest: InitialSyncManifest;
  snapshotRows?: number;
}): Promise<
  | { ok: true; jobId: string; resumed: boolean; progress: InitialSyncJobView; missing: number[]; manifest: InitialSyncManifest }
  | { ok: false; error: LocalInitialSyncError }
> {
  const checked = validateInitialSyncManifest(input.manifest);
  if (!checked.ok) return { ok: false, error: "bad_request" };
  const manifest = checked.manifest;
  const now = new Date().toISOString();
  let stages = createInitialSyncStages({
    snapshotBytes: manifest.snapshotBytes,
    snapshotRows: manifest.snapshotRows,
    startedAt: now,
  });
  stages = advanceStage(stages, "validate_bind", { state: "done", completedAt: now });
  stages = advanceStage(stages, "manifest", { state: "done", completedAt: now });
  return withoutTenantScope("platform", async () => {
    const inserted = await query<LocalJobRow>(
      `INSERT INTO initial_sync_jobs
         (business_id,pairing_session_id,installation_id,snapshot_version,snapshot_sha256,
          snapshot_bytes,chunk_size,chunk_count,chunk_hashes,state,stages)
       VALUES (NULL,$1,$2,$3,$4,$5,$6,$7,$8::jsonb,'downloading',$9::jsonb)
       ON CONFLICT (pairing_session_id) DO NOTHING
       RETURNING ${JOB_COLUMNS}`,
      [
        input.pairingSessionId,
        input.installationId,
        manifest.snapshotVersion,
        manifest.snapshotSha256,
        manifest.snapshotBytes,
        manifest.chunkSize,
        manifest.chunkCount,
        JSON.stringify(manifest.chunks),
        JSON.stringify(stages),
      ],
    );
    let row = inserted.rows[0];
    const resumed = !row;
    if (!row) {
      const existing = await query<LocalJobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs WHERE pairing_session_id=$1`,
        [input.pairingSessionId],
      );
      row = existing.rows[0];
      if (!row) return { ok: false as const, error: "initial_sync_job_not_found" as const };
      if (
        row.installation_id !== input.installationId ||
        row.snapshot_sha256 !== manifest.snapshotSha256 ||
        Number(row.snapshot_bytes) !== manifest.snapshotBytes ||
        row.chunk_size !== manifest.chunkSize ||
        row.chunk_count !== manifest.chunkCount ||
        row.snapshot_version !== manifest.snapshotVersion ||
        JSON.stringify(row.chunk_hashes) !== JSON.stringify(manifest.chunks)
      ) {
        return { ok: false as const, error: "initial_sync_job_conflict" as const };
      }
      if (row.state === "cancelled") {
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      // Retry a failed download/checksum job from a clean staging set; applied
      // and verified jobs stay durable and are never rolled back here. The
      // chunk delete is gated on the same row state so a concurrent state
      // change cannot clear staging without resetting the job.
      if (row.state === "failed") {
        // One statement: chunks are cleared only if the state transition
        // actually won; a concurrent cancel leaves both row and chunks alone.
        const reset = await query<LocalJobRow>(
          `WITH reset AS (
             UPDATE initial_sync_jobs
                SET state='downloading',stages=$2::jsonb,received_chunks=0,received_bytes=0,
                    blockers='[]'::jsonb,checksum_valid=false,cloud_acknowledged=false,
                    last_error_code=NULL,updated_at=now()
              WHERE id=$1 AND state='failed'
              RETURNING ${JOB_COLUMNS}
           ), cleared AS (
             DELETE FROM initial_sync_job_chunks
              WHERE job_id IN (SELECT id FROM reset)
           )
           SELECT ${JOB_COLUMNS} FROM reset`,
          [row.id, JSON.stringify(stages)],
        );
        if (reset.rows[0]) {
          row = reset.rows[0];
        } else {
          const latest = await query<LocalJobRow>(
            `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs WHERE id=$1`,
            [row.id],
          );
          const current = latest.rows[0];
          if (!current) return { ok: false as const, error: "initial_sync_job_not_found" as const };
          if (current.state === "cancelled" || current.state === "failed") {
            return { ok: false as const, error: "initial_sync_job_closed" as const };
          }
          row = current;
        }
      }
    }
    const chunks = await query<{ chunk_index: number }>(
      `SELECT chunk_index FROM initial_sync_job_chunks WHERE job_id=$1 ORDER BY chunk_index`,
      [row.id],
    );
    const storedManifest = manifestFromRow(row);
    const received = chunks.rows.map((chunk) => chunk.chunk_index);
    return {
      ok: true as const,
      jobId: row.id,
      resumed,
      progress: viewFromRow(row),
      missing: missingChunkIndices(storedManifest, received),
      manifest: storedManifest,
    };
  });
}

function decodeBase64Strict(value: string): Buffer | null {
  if (!value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const data = Buffer.from(value, "base64");
  if (data.toString("base64") !== value) return null;
  return data;
}

export async function stageLocalInitialSyncChunk(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
  index: number;
  dataBase64: string;
}): Promise<
  | { ok: true; duplicate: boolean; progress: InitialSyncJobView; missing: number[] }
  | { ok: false; error: LocalInitialSyncError }
> {
  const data = decodeBase64Strict(input.dataBase64);
  if (!data) return { ok: false, error: "bad_request" };
  return withoutTenantScope("platform", async () => {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const jobResult = await client.query<LocalJobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
          WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3 FOR UPDATE`,
        [input.jobId, input.pairingSessionId, input.installationId],
      );
      const job = jobResult.rows[0];
      if (!job) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_not_found" as const };
      }
      if (job.state !== "downloading" && job.state !== "applying") {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      const manifest = manifestFromRow(job);
      const existingResult = await client.query<{ sha256: string; byte_length: number }>(
        `SELECT sha256,byte_length FROM initial_sync_job_chunks WHERE job_id=$1 AND chunk_index=$2`,
        [job.id, input.index],
      );
      const existing = existingResult.rows[0]
        ? {
            index: input.index,
            sha256: existingResult.rows[0].sha256,
            byteLength: existingResult.rows[0].byte_length,
          }
        : null;
      const accepted = acceptReceivedChunk(manifest, existing, input.index, data);
      if (!accepted.ok) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: accepted.error };
      }
      if (accepted.duplicate) {
        const indices = await client.query<{ chunk_index: number }>(
          `SELECT chunk_index FROM initial_sync_job_chunks WHERE job_id=$1`,
          [job.id],
        );
        const missing = missingChunkIndices(manifest, receivedChunkIndices(manifest, indices.rows.map((row) => row.chunk_index)));
        await client.query("COMMIT");
        return { ok: true as const, duplicate: true, progress: viewFromRow(job), missing };
      }
      await client.query(
        `INSERT INTO initial_sync_job_chunks (job_id,chunk_index,sha256,byte_length,data)
         VALUES ($1,$2,$3,$4,$5)`,
        [job.id, input.index, accepted.sha256, accepted.byteLength, accepted.data],
      );
      const totals = await client.query<{ received_chunks: number; received_bytes: string | number; indices: number[] }>(
        `SELECT count(*)::int AS received_chunks,
                COALESCE(sum(byte_length),0)::bigint AS received_bytes,
                COALESCE(array_agg(chunk_index ORDER BY chunk_index), '{}'::int[]) AS indices
           FROM initial_sync_job_chunks WHERE job_id=$1`,
        [job.id],
      );
      const receivedChunks = Number(totals.rows[0]?.received_chunks ?? 0);
      const receivedBytes = Number(totals.rows[0]?.received_bytes ?? 0);
      const now = new Date().toISOString();
      let stages = job.stages.map((stage) =>
        stage.id === "snapshot_download" && stage.state === "pending"
          ? { ...stage, state: "running" as const, startedAt: stage.startedAt ?? now }
          : stage,
      );
      const complete = receivedChunks >= job.chunk_count;
      stages = advanceStage(stages, "snapshot_download", {
        done: receivedBytes,
        state: complete ? "done" : "running",
        completedAt: complete ? now : undefined,
      });
      const updated = await client.query<LocalJobRow>(
        `UPDATE initial_sync_jobs
            SET received_chunks=$2,received_bytes=$3,stages=$4::jsonb,updated_at=now(),last_error_code=NULL
          WHERE id=$1
          RETURNING ${JOB_COLUMNS}`,
        [job.id, receivedChunks, receivedBytes, JSON.stringify(stages)],
      );
      await client.query("COMMIT");
      const row = updated.rows[0] ?? job;
      return {
        ok: true as const,
        duplicate: false,
        progress: viewFromRow(row),
        missing: missingChunkIndices(manifest, receivedChunkIndices(manifest, totals.rows[0]?.indices ?? [])),
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}

export async function getLocalInitialSyncResume(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
}): Promise<
  | { ok: true; manifest: InitialSyncManifest; progress: InitialSyncJobView; missing: number[] }
  | { ok: false; error: LocalInitialSyncError }
> {
  return withoutTenantScope("platform", async () => {
    const jobs = await query<LocalJobRow>(
      `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
        WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3`,
      [input.jobId, input.pairingSessionId, input.installationId],
    );
    const job = jobs.rows[0];
    if (!job) return { ok: false as const, error: "initial_sync_job_not_found" as const };
    const chunks = await query<{ chunk_index: number }>(
      `SELECT chunk_index FROM initial_sync_job_chunks WHERE job_id=$1`,
      [job.id],
    );
    const manifest = manifestFromRow(job);
    return {
      ok: true as const,
      manifest,
      progress: viewFromRow(job),
      missing: missingChunkIndices(manifest, receivedChunkIndices(manifest, chunks.rows.map((chunk) => chunk.chunk_index))),
    };
  });
}

export async function assembleLocalInitialSyncSnapshot(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
}): Promise<
  | { ok: true; snapshot: PairingSnapshot; manifest: InitialSyncManifest; progress: InitialSyncJobView }
  | { ok: false; error: LocalInitialSyncError }
> {
  return withoutTenantScope("platform", async () => {
    const jobs = await query<LocalJobRow>(
      `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
        WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3`,
      [input.jobId, input.pairingSessionId, input.installationId],
    );
    const job = jobs.rows[0];
    if (!job) return { ok: false as const, error: "initial_sync_job_not_found" as const };
    if (job.state === "cancelled" || job.state === "failed") {
      return { ok: false as const, error: "initial_sync_job_closed" as const };
    }
    const manifest = manifestFromRow(job);
    const chunkRows = await query<{ chunk_index: number; sha256: string; byte_length: number; data: Buffer | null }>(
      `SELECT chunk_index,sha256,byte_length,data FROM initial_sync_job_chunks WHERE job_id=$1 ORDER BY chunk_index`,
      [job.id],
    );
    const assembled = assembleSnapshotChunks(
      manifest,
      chunkRows.rows.map((chunk) => ({
        index: chunk.chunk_index,
        sha256: chunk.sha256,
        byteLength: chunk.byte_length,
        data: chunk.data,
      })),
    );
    if (!assembled.ok) {
      if (assembled.error !== "chunks_incomplete") {
        await query(
          `UPDATE initial_sync_jobs
              SET state='failed',checksum_valid=false,last_error_code=$2,updated_at=now()
            WHERE id=$1 AND state NOT IN ('cancelled','failed')`,
          [job.id, assembled.error],
        );
      }
      return { ok: false as const, error: assembled.error };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(assembled.bytes.toString("utf8"));
    } catch {
      await query(
        `UPDATE initial_sync_jobs SET state='failed',checksum_valid=false,last_error_code='snapshot_invalid',updated_at=now()
          WHERE id=$1 AND state NOT IN ('cancelled','failed')`,
        [job.id],
      );
      return { ok: false as const, error: "snapshot_invalid" as const };
    }
    const validation = validateSnapshot(parsed);
    if (!validation.ok) {
      await query(
        `UPDATE initial_sync_jobs SET state='failed',checksum_valid=false,last_error_code='snapshot_invalid',updated_at=now()
          WHERE id=$1 AND state NOT IN ('cancelled','failed')`,
        [job.id],
      );
      return { ok: false as const, error: "snapshot_invalid" as const };
    }
    // Guard the write so a cancel that landed during assembly is never
    // overwritten with checksum_valid=true on a closed job.
    const marked = await query<LocalJobRow>(
      `UPDATE initial_sync_jobs
          SET checksum_valid=true,last_error_code=NULL,updated_at=now()
        WHERE id=$1 AND state NOT IN ('cancelled','failed')
        RETURNING ${JOB_COLUMNS}`,
      [job.id],
    );
    if (!marked.rows[0]) {
      return { ok: false as const, error: "initial_sync_job_closed" as const };
    }
    return {
      ok: true as const,
      snapshot: validation.snapshot,
      manifest,
      progress: viewFromRow(marked.rows[0]),
    };
  });
}

export async function applyLocalInitialSyncJob(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
  remoteUrl: string;
  cloudInstallationId?: string;
}): Promise<
  | { ok: true; applied: AppliedSnapshot; alreadyApplied: boolean; progress: InitialSyncJobView }
  | { ok: false; error: LocalInitialSyncError }
> {
  const assembled = await assembleLocalInitialSyncSnapshot(input);
  if (!assembled.ok) return assembled;
  const snapshot = assembled.snapshot;

  const expectedRows = snapshotRowCount(snapshot);
  const appliedAt = new Date().toISOString();
  const owner = snapshot.users.find((user) => user.role === "owner") ?? snapshot.users[0];
  const appliedIdentity: AppliedSnapshot = {
    businessId: snapshot.business.id,
    businessSlug: snapshot.business.slug,
    businessSubdomain: snapshot.business.subdomain ?? snapshot.business.slug,
    locationId: snapshot.location.id,
    ownerUserId: owner?.id ?? "",
    ownerName: owner?.fullName ?? "",
    ownerPlatformUserId: null,
  };

  const before = await withoutTenantScope("platform", () =>
    loadLocalJob(input.jobId).catch(() => null),
  );
  if (!before) return { ok: false, error: "initial_sync_job_not_found" };
  if (
    before.pairing_session_id !== input.pairingSessionId ||
    before.installation_id !== input.installationId
  ) {
    return { ok: false, error: "initial_sync_job_conflict" };
  }
  if (before.state === "cancelled" || before.state === "failed") {
    return { ok: false, error: "initial_sync_job_closed" };
  }
  if (
    before.applied_at !== null &&
    (before.state === "applied" || before.state === "blocked" || before.state === "verified")
  ) {
    const progress = await withoutTenantScope("platform", async () =>
      viewFromRow({ ...(await loadLocalJob(input.jobId)), checksum_valid: true }),
    );
    return {
      ok: true,
      alreadyApplied: true,
      applied: appliedIdentity,
      progress,
    };
  }

  // Crash window: the snapshot transaction committed but the process died
  // before the job row was updated. The snapshot business id is deterministic,
  // so its presence proves the apply already landed.
  const committed = await withoutTenantScope("platform", () =>
    query<{ id: string }>(`SELECT id FROM businesses WHERE id=$1`, [snapshot.business.id]),
  );
  let applied: AppliedSnapshot;
  let alreadyApplied = false;
  if (committed.rows[0]) {
    alreadyApplied = true;
    applied = appliedIdentity;
  } else {
    // Claim the job atomically before applying. Whoever holds the row lock
    // first wins: a concurrent cancel commits `cancelled`, this conditional
    // update then matches zero rows and apply refuses; if apply wins, cancel
    // sees `applying` and refuses. A crashed `applying` row stays retryable.
    const now = new Date().toISOString();
    const claimed = await withoutTenantScope("platform", async () => {
      const job = await loadLocalJob(input.jobId);
      let stages = job.stages.map((stage) =>
        stage.id === "snapshot_apply" && stage.state === "pending"
          ? { ...stage, state: "running" as const, startedAt: stage.startedAt ?? now }
          : stage,
      );
      stages = advanceStage(stages, "snapshot_apply", { state: "running", done: 0 });
      const updated = await query<LocalJobRow>(
        `UPDATE initial_sync_jobs
            SET state='applying',stages=$2::jsonb,updated_at=now()
          WHERE id=$1 AND pairing_session_id=$3 AND installation_id=$4
            AND state IN ('downloading','applying') AND applied_at IS NULL
          RETURNING ${JOB_COLUMNS}`,
        [
          input.jobId,
          JSON.stringify(stages),
          input.pairingSessionId,
          input.installationId,
        ],
      );
      return updated.rows[0] ?? null;
    });
    if (!claimed) {
      const latest = await withoutTenantScope("platform", () =>
        loadLocalJob(input.jobId).catch(() => null),
      );
      if (!latest) return { ok: false, error: "initial_sync_job_not_found" };
      if (latest.state === "cancelled" || latest.state === "failed") {
        return { ok: false, error: "initial_sync_job_closed" };
      }
      if (
        latest.applied_at !== null &&
        (latest.state === "applied" ||
          latest.state === "blocked" ||
          latest.state === "verified")
      ) {
        return { ok: true, alreadyApplied: true, applied: appliedIdentity, progress: viewFromRow(latest) };
      }
      return { ok: false, error: "initial_sync_job_closed" };
    }
    applied = await applyPairingSnapshot(snapshot, input.remoteUrl, {
      pairingSessionId: input.pairingSessionId,
      installationId: input.cloudInstallationId ?? input.installationId,
    });
  }

  const progress = await withoutTenantScope("platform", async () => {
    const job = await loadLocalJob(input.jobId);
    // The assembled snapshot is now parsed: its real row count is the measured
    // truth for the apply stage, not the remote manifest's declaration.
    const stages = advanceStage(job.stages, "snapshot_apply", {
      done: expectedRows,
      total: expectedRows,
      state: "done",
      completedAt: appliedAt,
    });
    const updated = await query<LocalJobRow>(
      `UPDATE initial_sync_jobs
          SET business_id=COALESCE(business_id,$2),state='applied',stages=$3::jsonb,
              checksum_valid=true,applied_at=COALESCE(applied_at,now()),updated_at=now(),last_error_code=NULL
        WHERE id=$1 AND pairing_session_id=$4 AND installation_id=$5
          AND state NOT IN ('cancelled','failed','blocked','verified')
        RETURNING ${JOB_COLUMNS}`,
      [
        input.jobId,
        snapshot.business.id,
        JSON.stringify(stages),
        input.pairingSessionId,
        input.installationId,
      ],
    );
    if (!updated.rows[0]) throw new Error("initial_sync_job_closed");
    return viewFromRow(updated.rows[0]);
  }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "initial_sync_job_closed") return null;
    throw error;
  });
  if (!progress) return { ok: false, error: "initial_sync_job_closed" };
  return { ok: true, applied, alreadyApplied, progress };
}

async function loadLocalJob(jobId: string): Promise<LocalJobRow> {
  const jobs = await query<LocalJobRow>(`SELECT ${JOB_COLUMNS} FROM initial_sync_jobs WHERE id=$1`, [jobId]);
  if (!jobs.rows[0]) throw new Error("initial_sync_job_not_found");
  return jobs.rows[0];
}

export async function finalizeLocalInitialSyncJob(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
  evidence: CoverageEvidence;
  identityComplete: boolean;
  incrementalComplete: boolean;
}): Promise<
  | { ok: true; state: InitialSyncJobState; blockers: string[]; progress: InitialSyncJobView }
  | { ok: false; error: LocalInitialSyncError }
> {
  return withoutTenantScope("platform", async () => {
    const jobs = await query<LocalJobRow>(
      `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
        WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3`,
      [input.jobId, input.pairingSessionId, input.installationId],
    );
    const job = jobs.rows[0];
    if (!job) return { ok: false as const, error: "initial_sync_job_not_found" as const };
    if (
      job.state === "cancelled" ||
      job.state === "failed" ||
      !["applied", "blocked", "verified"].includes(job.state)
    ) {
      return { ok: false as const, error: "initial_sync_job_closed" as const };
    }
    const applyStage = job.stages.find((stage) => stage.id === "snapshot_apply");
    const finalizeInput: FinalizeInitialSyncInput = {
      stages: job.stages,
      receivedChunks: job.received_chunks,
      chunkCount: job.chunk_count,
      snapshotBytes: Number(job.snapshot_bytes),
      receivedBytes: Number(job.received_bytes),
      checksumValid: job.checksum_valid,
      applyComplete: applyStage?.state === "done",
      applyRowsExpected: applyStage?.total ?? 0,
      applyRowsDone: applyStage?.done ?? 0,
      identityComplete: input.identityComplete,
      incrementalComplete: input.incrementalComplete,
      evidence: input.evidence,
      lastErrorCode: input.evidence.identityBlocked ? "identity_credentials_incomplete" : null,
    };
    const finalized = finalizeInitialSync(finalizeInput);
    const updated = await query<LocalJobRow>(
      `UPDATE initial_sync_jobs
          SET state=$2,stages=$3::jsonb,blockers=$4::jsonb,cloud_acknowledged=$5,
              verified_at=CASE WHEN $2='verified' THEN COALESCE(verified_at,now()) ELSE verified_at END,
              last_error_code=$6,updated_at=now()
        WHERE id=$1 AND state IN ('applied','blocked','verified')
        RETURNING ${JOB_COLUMNS}`,
      [
        input.jobId,
        finalized.state,
        JSON.stringify(finalized.stages),
        JSON.stringify(finalized.blockers),
        input.evidence.cloudAcknowledged,
        finalizeInput.lastErrorCode ?? null,
      ],
    );
    if (!updated.rows[0]) {
      return { ok: false as const, error: "initial_sync_job_closed" as const };
    }
    const row = updated.rows[0];
    return {
      ok: true as const,
      state: finalized.state,
      blockers: finalized.blockers,
      progress: {
        ...finalized.view,
        jobId: row.id,
        pairingSessionId: row.pairing_session_id,
        traceId: row.trace_id,
      },
    };
  });
}


/**
 * Measure real post-apply verification evidence from the local database. No
 * class is marked verified just because the apply finished: identity requires
 * healthy credential convergence, event classes require a completed push and
 * pull with nothing left queued/deferred/dead, and day digest requires a clean
 * drift comparison. Classes with no verifier stay blocked in
 * `fullySyncedBlockers()` regardless of this evidence.
 */
export async function measureLocalInitialSyncCoverage(input: {
  businessId: string;
  cloudAcknowledged: boolean;
  credentialSync: {
    status: string;
    pinMembersMissing: number;
    missingIdentityBindings: number;
  };
}): Promise<{
  evidence: CoverageEvidence;
  identityComplete: boolean;
  incrementalComplete: boolean;
}> {
  return withoutTenantScope("initial-sync-verify", async () => {
    const health = await getSyncHealth(input.businessId);
    const identityHealthy =
      input.credentialSync.status === "healthy" &&
      input.credentialSync.pinMembersMissing === 0 &&
      input.credentialSync.missingIdentityBindings === 0;
    const syncRoundHealthy = Boolean(health.lastPushSuccessAt && health.lastPullSuccessAt);
    const eventsSettled =
      syncRoundHealthy &&
      health.unsent === 0 &&
      health.refused === 0 &&
      health.deferred === 0 &&
      health.openDeadLetters === 0;
    return {
      identityComplete: identityHealthy,
      incrementalComplete: syncRoundHealthy,
      evidence: {
        verified: {
          identity_iam: identityHealthy,
          stock_inventory: eventsSettled,
          ledger_accounting: eventsSettled,
          pos_operations: eventsSettled && health.drift.status === "ok",
        },
        identityBlocked: !identityHealthy,
        credentialsMissing:
          Math.max(0, input.credentialSync.pinMembersMissing) +
          Math.max(0, input.credentialSync.missingIdentityBindings),
        pendingOutbox: health.unsent + health.refused,
        deferredEvents: health.deferred,
        deadLetters: health.openDeadLetters,
        masterConflicts: health.masterConflicts,
        checksumMismatch: health.drift.status === "drift",
        cloudAcknowledged: input.cloudAcknowledged,
      },
    };
  });
}


/** Cancel an in-flight local download; applied/verified/blocked jobs are closed. */
export async function cancelLocalInitialSyncJob(input: {
  jobId: string;
  pairingSessionId: string;
  installationId: string;
}): Promise<
  | { ok: true; progress: InitialSyncJobView }
  | { ok: false; error: LocalInitialSyncError }
> {
  return withoutTenantScope("platform", async () => {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const jobs = await client.query<LocalJobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
          WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3 FOR UPDATE`,
        [input.jobId, input.pairingSessionId, input.installationId],
      );
      const job = jobs.rows[0];
      if (!job) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_not_found" as const };
      }
      if (job.state === "cancelled") {
        await client.query("COMMIT");
        return { ok: true as const, progress: viewFromRow(job) };
      }
      if (job.state !== "downloading" && job.state !== "failed") {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      const updated = await client.query<LocalJobRow>(
        `UPDATE initial_sync_jobs
            SET state='cancelled',last_error_code='cancelled',updated_at=now()
          WHERE id=$1
          RETURNING ${JOB_COLUMNS}`,
        [job.id],
      );
      await client.query("COMMIT");
      return { ok: true as const, progress: viewFromRow(updated.rows[0] ?? job) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}
