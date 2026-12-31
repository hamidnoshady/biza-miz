/**
 * Issue #1115 P0 — cloud half of the durable measured initial sync job.
 *
 * Layered on the existing pairing session/snapshot contract: `start` still
 * authenticates with the one-time code + installation id through
 * `redeemPairingCode`, so no second credential system is introduced. It then
 * returns only a manifest (checksum, byte size, chunk list) plus the durable
 * job view; snapshot bytes leave one verified chunk at a time. Chunk delivery
 * is idempotent and recorded per distinct index, so a client that crashes
 * mid-download resumes from the same job and only asks for missing chunks.
 */
import { getPool, query, withoutTenantScope } from "./db";
import {
  canonicalInstallationId,
  redeemPairingCode,
  type RedeemOptions,
} from "./pairing-service";
import { PAIRING_SNAPSHOT_VERSION, type PairingSnapshot } from "./pairing-snapshot";
import {
  advanceStage,
  canonicalJson,
  chunkPlansEqual,
  createInitialSyncStages,
  INITIAL_SYNC_CHUNK_BYTES,
  initialSyncProgress,
  planSnapshotChunks,
  readSnapshotChunk,
  snapshotBytes,
  snapshotRowCount,
  type InitialSyncJobState,
  type InitialSyncManifest,
  type InitialSyncStage,
} from "./initial-sync-job";
import { decryptSecret, resolveEncryptionKey } from "./integrations/secrets";
import { hashPairingCode } from "./pairing-codes";

type JobRow = {
  id: string;
  business_id: string | null;
  pairing_session_id: string;
  installation_id: string;
  snapshot_version: number;
  snapshot_sha256: string;
  snapshot_bytes: string | number;
  chunk_size: number;
  chunk_count: number;
  chunk_hashes: Array<{ index: number; offset: number; length: number; sha256: string }>;
  state: InitialSyncJobState;
  stages: InitialSyncStage[];
  received_chunks: number;
  received_bytes: string | number;
  blockers: string[];
  checksum_valid: boolean;
  cloud_acknowledged: boolean;
  trace_id: string;
  last_error_code: string | null;
};

export type InitialSyncError =
  | "code_not_found"
  | "code_expired"
  | "code_already_redeemed"
  | "code_revoked"
  | "pairing_payment_routing_unsupported"
  | "pairing_session_unavailable"
  | "pairing_requires_newer_client"
  | "pairing_session_mismatch"
  | "initial_sync_job_not_found"
  | "initial_sync_job_conflict"
  | "initial_sync_job_closed"
  | "initial_sync_job_incomplete"
  | "snapshot_checksum_mismatch"
  | "chunk_out_of_range"
  | "chunk_checksum_mismatch"
  | "chunk_conflict"
  | "bad_request";

function jobManifest(row: JobRow): InitialSyncManifest {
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

function jobView(row: JobRow) {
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

const JOB_COLUMNS = `id,business_id,pairing_session_id,installation_id,snapshot_version,
  snapshot_sha256,snapshot_bytes,chunk_size,chunk_count,chunk_hashes,state,stages,
  received_chunks,received_bytes,blockers,checksum_valid,cloud_acknowledged,trace_id,last_error_code`;

export type StartInitialSyncResult =
  | {
      ok: true;
      jobId: string;
      traceId: string;
      pairingSessionId: string;
      resumed: boolean;
      manifest: InitialSyncManifest;
      progress: ReturnType<typeof initialSyncProgress>;
    }
  | { ok: false; error: InitialSyncError };

export async function startPairingInitialSyncJob(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  maxSnapshotVersion?: number;
  chunkSize?: number;
}): Promise<StartInitialSyncResult> {
  const deviceName = input.deviceName ?? "Windows Bizamiz";
  const options: RedeemOptions = {
    maxSnapshotVersion: input.maxSnapshotVersion ?? PAIRING_SNAPSHOT_VERSION,
  };
  const redeemed = await redeemPairingCode(
    input.code,
    input.clientIp,
    deviceName,
    input.installationId,
    options,
  );
  if (!redeemed.ok) return { ok: false, error: redeemed.error };

  const snapshot = redeemed.snapshot;
  const bytes = snapshotBytes(snapshot);
  const manifest = planSnapshotChunks(bytes, input.chunkSize ?? INITIAL_SYNC_CHUNK_BYTES);
  manifest.snapshotVersion = snapshot.version;
  manifest.snapshotRows = snapshotRowCount(snapshot);
  const installationId = canonicalInstallationId(input.installationId, input.clientIp, deviceName);
  const now = new Date().toISOString();
  let stages = createInitialSyncStages({
    snapshotBytes: manifest.snapshotBytes,
    snapshotRows: snapshotRowCount(snapshot),
    startedAt: now,
  });
  stages = advanceStage(stages, "validate_bind", { state: "done", completedAt: now });
  stages = advanceStage(stages, "manifest", { state: "done", completedAt: now });

  return withoutTenantScope("pairing-redeem", async () => {
    const inserted = await query<JobRow>(
      `INSERT INTO initial_sync_jobs
         (business_id,pairing_session_id,installation_id,snapshot_version,snapshot_sha256,
          snapshot_bytes,chunk_size,chunk_count,chunk_hashes,state,stages)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'downloading',$10::jsonb)
       ON CONFLICT (pairing_session_id) DO NOTHING
       RETURNING ${JOB_COLUMNS}`,
      [
        snapshot.business.id,
        redeemed.pairingSessionId,
        installationId,
        manifest.snapshotVersion,
        manifest.snapshotSha256,
        manifest.snapshotBytes,
        manifest.chunkSize,
        manifest.chunkCount,
        JSON.stringify(manifest.chunks),
        JSON.stringify(stages),
      ],
    );
    if (inserted.rows[0]) {
      return {
        ok: true as const,
        jobId: inserted.rows[0].id,
        traceId: inserted.rows[0].trace_id,
        pairingSessionId: redeemed.pairingSessionId,
        resumed: false,
        manifest: jobManifest(inserted.rows[0]),
        progress: jobView(inserted.rows[0]),
      };
    }
    const existing = await query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs WHERE pairing_session_id=$1`,
      [redeemed.pairingSessionId],
    );
    const row = existing.rows[0];
    if (!row) return { ok: false as const, error: "initial_sync_job_not_found" as const };
    if (
      row.installation_id !== installationId ||
      row.snapshot_sha256 !== manifest.snapshotSha256 ||
      Number(row.snapshot_bytes) !== manifest.snapshotBytes ||
      row.chunk_size !== manifest.chunkSize ||
      row.chunk_count !== manifest.chunkCount ||
      !chunkPlansEqual(row.chunk_hashes, manifest.chunks)
    ) {
      return { ok: false as const, error: "initial_sync_job_conflict" as const };
    }
    if (row.state !== "downloading") {
      return { ok: false as const, error: "initial_sync_job_closed" as const };
    }
    return {
      ok: true as const,
      jobId: row.id,
      traceId: row.trace_id,
      pairingSessionId: redeemed.pairingSessionId,
      resumed: true,
      manifest: jobManifest(row),
      progress: jobView(row),
    };
  });
}

type AuthorizedSessionRow = {
  id: string;
  business_id: string;
  installation_id: string;
  state: string;
  expires_at: Date;
  snapshot_ciphertext: string | null;
};

async function authorizeSnapshotSession(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  pairingSessionId: string;
}): Promise<
  | { ok: true; session: AuthorizedSessionRow; installationId: string }
  | { ok: false; error: InitialSyncError }
> {
  const installationId = canonicalInstallationId(
    input.installationId,
    input.clientIp,
    input.deviceName ?? "Windows Bizamiz",
  );
  const { rows } = await query<AuthorizedSessionRow>(
    `SELECT s.id,s.business_id,s.installation_id,s.state,s.expires_at,s.snapshot_ciphertext
       FROM pairing_sessions s
       JOIN install_pairing_codes c ON c.id=s.install_pairing_code_id
      WHERE s.id=$1 AND c.code_hash=$2`,
    [input.pairingSessionId, hashPairingCode(input.code)],
  );
  const session = rows[0];
  if (!session) return { ok: false, error: "pairing_session_unavailable" };
  if (session.installation_id !== installationId) return { ok: false, error: "pairing_session_mismatch" };
  if (session.state === "expired" || session.expires_at.getTime() <= Date.now()) {
    return { ok: false, error: "pairing_session_unavailable" };
  }
  if (!["snapshot_ready", "downloaded", "local_commit_pending"].includes(session.state)) {
    return { ok: false, error: "pairing_session_unavailable" };
  }
  if (!session.snapshot_ciphertext) return { ok: false, error: "pairing_session_unavailable" };
  return { ok: true, session, installationId };
}

function decryptSnapshot(ciphertext: string): PairingSnapshot | null {
  try {
    const key = resolveEncryptionKey(process.env);
    return JSON.parse(decryptSecret(ciphertext, key)) as PairingSnapshot;
  } catch {
    return null;
  }
}

export async function getPairingInitialSyncJob(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  pairingSessionId: string;
  jobId: string;
}): Promise<
  | { ok: true; manifest: InitialSyncManifest; progress: ReturnType<typeof initialSyncProgress> }
  | { ok: false; error: InitialSyncError }
> {
  return withoutTenantScope("pairing-redeem", async () => {
    const auth = await authorizeSnapshotSession(input);
    if (!auth.ok) return auth;
    const { rows } = await query<JobRow>(
      `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
        WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3`,
      [input.jobId, input.pairingSessionId, auth.installationId],
    );
    const row = rows[0];
    if (!row) return { ok: false as const, error: "initial_sync_job_not_found" as const };
    return { ok: true as const, manifest: jobManifest(row), progress: jobView(row) };
  });
}

export async function getPairingInitialSyncChunk(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  pairingSessionId: string;
  jobId: string;
  index: number;
}): Promise<
  | {
      ok: true;
      index: number;
      sha256: string;
      byteLength: number;
      dataBase64: string;
      duplicate: boolean;
      progress: ReturnType<typeof initialSyncProgress>;
    }
  | { ok: false; error: InitialSyncError }
> {
  return withoutTenantScope("pairing-redeem", async () => {
    const auth = await authorizeSnapshotSession(input);
    if (!auth.ok) return auth;

    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
          WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3 FOR UPDATE`,
        [input.jobId, input.pairingSessionId, auth.installationId],
      );
      const job = rows[0];
      if (!job) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_not_found" as const };
      }
      if (job.state !== "downloading") {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      const snapshot = decryptSnapshot(auth.session.snapshot_ciphertext!);
      if (!snapshot) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "pairing_session_unavailable" as const };
      }
      const bytes = Buffer.from(canonicalJson(snapshot), "utf8");
      const plan = planSnapshotChunks(bytes, job.chunk_size);
      const manifestMatches =
        plan.snapshotSha256 === job.snapshot_sha256 &&
        plan.chunkCount === job.chunk_count &&
        chunkPlansEqual(job.chunk_hashes, plan.chunks);
      if (!manifestMatches) {
        await client.query(
          `UPDATE initial_sync_jobs
              SET state='failed',checksum_valid=false,last_error_code='snapshot_checksum_mismatch',updated_at=now()
            WHERE id=$1`,
          [job.id],
        );
        await client.query("COMMIT");
        return { ok: false as const, error: "snapshot_checksum_mismatch" as const };
      }
      const read = readSnapshotChunk(bytes, { ...jobManifest(job), chunks: plan.chunks }, input.index);
      if (!read.ok) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: read.error };
      }
      const existing = await client.query<{ sha256: string; byte_length: number }>(
        `SELECT sha256,byte_length FROM initial_sync_job_chunks WHERE job_id=$1 AND chunk_index=$2`,
        [job.id, input.index],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (row.sha256 !== read.meta.sha256 || row.byte_length !== read.meta.length) {
          await client.query("ROLLBACK");
          return { ok: false as const, error: "chunk_conflict" as const };
        }
      } else {
        await client.query(
          `INSERT INTO initial_sync_job_chunks (job_id,chunk_index,sha256,byte_length,data)
           VALUES ($1,$2,$3,$4,NULL)`,
          [job.id, input.index, read.meta.sha256, read.meta.length],
        );
      }
      const totals = await client.query<{ received_chunks: number; received_bytes: string | number }>(
        `SELECT count(*)::int AS received_chunks, COALESCE(sum(byte_length),0)::bigint AS received_bytes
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
      stages = advanceStage(stages, "snapshot_download", {
        done: receivedBytes,
        state: job.chunk_count > 0 && receivedChunks >= job.chunk_count ? "done" : "running",
        completedAt: job.chunk_count > 0 && receivedChunks >= job.chunk_count ? now : undefined,
      });
      const updated = await client.query<JobRow>(
        `UPDATE initial_sync_jobs
            SET received_chunks=$2,received_bytes=$3,stages=$4::jsonb,updated_at=now(),
                last_error_code=NULL
          WHERE id=$1
          RETURNING ${JOB_COLUMNS}`,
        [job.id, receivedChunks, receivedBytes, JSON.stringify(stages)],
      );
      await client.query("COMMIT");
      return {
        ok: true as const,
        index: input.index,
        sha256: read.meta.sha256,
        byteLength: read.meta.length,
        dataBase64: read.chunk.toString("base64"),
        duplicate: Boolean(existing.rows[0]),
        progress: jobView(updated.rows[0] ?? job),
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}


/**
 * Terminal desktop acknowledgement after the local snapshot apply committed.
 *
 * The cloud job owns only chunk delivery and its receipt: it stays
 * `downloading` (resumable/cancellable) until every chunk has been delivered
 * and the desktop confirms the local apply. Then it moves to the terminal
 * `applied` state, becomes uncancellable and can no longer be resumed. The
 * desktop row remains the authority for `blocked`/`verified` coverage.
 * Retrying an already-acknowledged job is idempotent.
 */
export async function acknowledgePairingInitialSyncJob(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  pairingSessionId: string;
  jobId: string;
}): Promise<
  | { ok: true; progress: ReturnType<typeof initialSyncProgress> }
  | { ok: false; error: InitialSyncError }
> {
  return withoutTenantScope("pairing-redeem", async () => {
    const auth = await authorizeSnapshotSession(input);
    if (!auth.ok) return auth;
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
          WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3 FOR UPDATE`,
        [input.jobId, input.pairingSessionId, auth.installationId],
      );
      const job = rows[0];
      if (!job) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_not_found" as const };
      }
      if (job.state === "applied") {
        await client.query("COMMIT");
        return { ok: true as const, progress: jobView(job) };
      }
      if (job.state !== "downloading") {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      const delivered = await client.query<{ received_chunks: number }>(
        `SELECT count(*)::int AS received_chunks
           FROM initial_sync_job_chunks WHERE job_id=$1`,
        [job.id],
      );
      const receivedChunks = Number(delivered.rows[0]?.received_chunks ?? 0);
      const complete =
        job.chunk_count > 0
          ? receivedChunks >= job.chunk_count
          : Number(job.snapshot_bytes) === 0;
      if (!complete) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_incomplete" as const };
      }
      const now = new Date().toISOString();
      const stages = job.stages.map((stage) =>
        stage.id === "snapshot_download"
          ? {
              ...stage,
              done: Number(job.snapshot_bytes),
              state: "done" as const,
              completedAt: stage.completedAt ?? now,
            }
          : stage,
      );
      const updated = await client.query<JobRow>(
        `UPDATE initial_sync_jobs
            SET state='applied',checksum_valid=true,stages=$2::jsonb,
                applied_at=COALESCE(applied_at,now()),last_error_code=NULL,updated_at=now()
          WHERE id=$1 AND state='downloading'
          RETURNING ${JOB_COLUMNS}`,
        [job.id, JSON.stringify(stages)],
      );
      await client.query("COMMIT");
      return { ok: true as const, progress: jobView(updated.rows[0] ?? job) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}

/**
 * Cancel an in-flight cloud job. Already-cancelled jobs answer idempotently;
 * applied/verified jobs are closed and cannot be cancelled after the fact.
 */
export async function cancelPairingInitialSyncJob(input: {
  code: string;
  clientIp: string | null;
  deviceName?: string;
  installationId?: string | null;
  pairingSessionId: string;
  jobId: string;
}): Promise<
  | { ok: true; progress: ReturnType<typeof initialSyncProgress> }
  | { ok: false; error: InitialSyncError }
> {
  return withoutTenantScope("pairing-redeem", async () => {
    const auth = await authorizeSnapshotSession(input);
    if (!auth.ok) return auth;
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS} FROM initial_sync_jobs
          WHERE id=$1 AND pairing_session_id=$2 AND installation_id=$3 FOR UPDATE`,
        [input.jobId, input.pairingSessionId, auth.installationId],
      );
      const job = rows[0];
      if (!job) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_not_found" as const };
      }
      if (job.state === "cancelled") {
        await client.query("COMMIT");
        return { ok: true as const, progress: jobView(job) };
      }
      if (!["downloading", "blocked", "failed"].includes(job.state)) {
        await client.query("ROLLBACK");
        return { ok: false as const, error: "initial_sync_job_closed" as const };
      }
      const updated = await client.query<JobRow>(
        `UPDATE initial_sync_jobs
            SET state='cancelled',last_error_code='cancelled',updated_at=now()
          WHERE id=$1
          RETURNING ${JOB_COLUMNS}`,
        [job.id],
      );
      await client.query("COMMIT");
      return { ok: true as const, progress: jobView(updated.rows[0] ?? job) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}
