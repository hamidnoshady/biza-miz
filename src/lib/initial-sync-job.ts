/**
 * Issue #1115 P0 — pure model for one durable, measured initial sync job.
 *
 * This module owns the honest-progress rules and the resumable snapshot chunk
 * protocol; it has no database or Next import so both the cloud and the local
 * desktop service (and their tests) use the same rules:
 *
 *  - the snapshot is serialized deterministically, split into fixed-size byte
 *    chunks and pinned by a SHA-256 manifest; a chunk is accepted only when its
 *    index, length and checksum match that manifest;
 *  - receiving the same chunk twice is an idempotent duplicate, a different
 *    payload for the same index is a conflict and never advances progress;
 *  - progress is derived from measured units only. Stages without a measured
 *    total stay indeterminate instead of receiving a fabricated percentage;
 *  - the total is capped at 99% until verification has no blockers, and 100% /
 *    `verified` is impossible while `fullySyncedBlockers()` reports any IAM,
 *    outbox, dead-letter, conflict, checksum, acknowledgement or required
 *    domain gap.
 */
import { createHash } from "node:crypto";
import { COVERAGE_CLASSES, fullySyncedBlockers, type CoverageClassId, type CoverageEvidence } from "./replication-coverage";
import { PAIRING_SNAPSHOT_VERSION, type PairingSnapshot } from "./pairing-snapshot";

export const INITIAL_SYNC_CHUNK_BYTES = 128 * 1024;
/** Bounds a corrupt/absurd manifest rather than allocating millions of chunks. */
export const INITIAL_SYNC_MAX_CHUNKS = 4096;

export type InitialSyncJobState =
  | "downloading"
  | "applying"
  | "applied"
  | "blocked"
  | "verified"
  | "failed"
  | "cancelled";

export const INITIAL_SYNC_STAGE_IDS = [
  "validate_bind",
  "manifest",
  "snapshot_download",
  "snapshot_apply",
  "identity_credentials",
  "incremental_catchup",
  "verify",
] as const;
export type InitialSyncStageId = (typeof INITIAL_SYNC_STAGE_IDS)[number];

export type InitialSyncStageState =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "blocked"
  | "skipped";

export interface InitialSyncStage {
  id: InitialSyncStageId;
  /** Whether this stage exposes real measured units (vs. indeterminate). */
  measured: boolean;
  /** Unit label when measured. */
  unit: "bytes" | "rows" | "checks" | null;
  /** Measured total work units; null when the stage is indeterminate. */
  total: number | null;
  /** Measured completed work units, clamped to [0, total]. */
  done: number;
  state: InitialSyncStageState;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
}

export interface InitialSyncChunkMeta {
  index: number;
  offset: number;
  length: number;
  sha256: string;
}

export interface InitialSyncManifest {
  snapshotVersion: number;
  snapshotSha256: string;
  snapshotBytes: number;
  /** Measured rows the snapshot apply inserts (for the apply stage total). */
  snapshotRows: number;
  chunkSize: number;
  chunkCount: number;
  chunks: InitialSyncChunkMeta[];
}

export interface InitialSyncJobView {
  jobId?: string;
  pairingSessionId?: string;
  traceId?: string;
  state: InitialSyncJobState;
  /** 0..99 while any blocker or incomplete stage remains; 100 only verified. */
  percent: number;
  /** True while any incomplete stage has no measured units. */
  indeterminate: boolean;
  indeterminateStages: InitialSyncStageId[];
  stages: InitialSyncStage[];
  receivedChunks: number;
  receivedBytes: number;
  snapshotBytes: number;
  chunkCount: number;
  blockers: string[];
  fullySynced: boolean;
  lastErrorCode: string | null;
}

/** Deterministic JSON: object keys sorted, arrays in their existing order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

/**
 * Compare two chunk plans by their fields, never by JSON key order.
 *
 * PostgreSQL `jsonb` canonicalises object keys (for example `{index,offset,
 * length,sha256}` comes back as `{index,length,offset,sha256}`), so raw
 * `JSON.stringify` comparison against a freshly planned manifest would report
 * a false conflict on crash resume. Compare the chunk array positionally and
 * each field explicitly instead.
 */
export function chunkPlansEqual(
  left: readonly InitialSyncChunkMeta[] | null | undefined,
  right: readonly InitialSyncChunkMeta[] | null | undefined,
): boolean {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  return left.every((chunk, index) => {
    const other = right[index];
    return (
      !!chunk &&
      !!other &&
      chunk.index === other.index &&
      chunk.offset === other.offset &&
      chunk.length === other.length &&
      chunk.sha256 === other.sha256
    );
  });
}

export function snapshotBytes(snapshot: PairingSnapshot): Buffer {
  return Buffer.from(canonicalJson(snapshot), "utf8");
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function planSnapshotChunks(
  bytes: Buffer,
  chunkSize: number = INITIAL_SYNC_CHUNK_BYTES,
): InitialSyncManifest {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) throw new Error("invalid_chunk_size");
  const chunks: InitialSyncChunkMeta[] = [];
  if (bytes.length === 0) {
    return {
      snapshotVersion: PAIRING_SNAPSHOT_VERSION,
      snapshotSha256: sha256Hex(bytes),
      snapshotBytes: 0,
      snapshotRows: 0,
      chunkSize,
      chunkCount: 0,
      chunks,
    };
  }
  const chunkCount = Math.ceil(bytes.length / chunkSize);
  if (chunkCount > INITIAL_SYNC_MAX_CHUNKS) throw new Error("snapshot_chunk_limit_exceeded");
  for (let index = 0; index < chunkCount; index += 1) {
    const offset = index * chunkSize;
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    chunks.push({ index, offset, length: slice.length, sha256: sha256Hex(slice) });
  }
  return {
    snapshotVersion: PAIRING_SNAPSHOT_VERSION,
    snapshotSha256: sha256Hex(bytes),
    snapshotBytes: bytes.length,
    snapshotRows: 0,
    chunkSize,
    chunkCount,
    chunks,
  };
}

const SHA256_RE = /^[0-9a-f]{64}$/;

/** Bounds and shape-check a manifest received from a remote cloud before use. */
export function validateInitialSyncManifest(
  value: unknown,
): { ok: true; manifest: InitialSyncManifest } | { ok: false; error: "invalid_manifest" } {
  if (!value || typeof value !== "object") return { ok: false, error: "invalid_manifest" };
  const m = value as Partial<InitialSyncManifest>;
  const int = (v: unknown, min: number) => typeof v === "number" && Number.isInteger(v) && v >= min;
  if (
    !int(m.snapshotVersion, 1) ||
    typeof m.snapshotSha256 !== "string" ||
    !SHA256_RE.test(m.snapshotSha256) ||
    !int(m.snapshotBytes, 0) ||
    !int(m.snapshotRows, 0) ||
    !int(m.chunkSize, 1) ||
    !int(m.chunkCount, 0) ||
    (m.chunkCount as number) > INITIAL_SYNC_MAX_CHUNKS ||
    !Array.isArray(m.chunks) ||
    m.chunks.length !== m.chunkCount
  ) {
    return { ok: false, error: "invalid_manifest" };
  }
  let offset = 0;
  for (let index = 0; index < (m.chunkCount as number); index += 1) {
    const chunk = m.chunks[index] as Partial<InitialSyncChunkMeta> | undefined;
    if (
      !chunk ||
      chunk.index !== index ||
      chunk.offset !== offset ||
      !int(chunk.length, 1) ||
      (chunk.length as number) > (m.chunkSize as number) ||
      typeof chunk.sha256 !== "string" ||
      !SHA256_RE.test(chunk.sha256)
    ) {
      return { ok: false, error: "invalid_manifest" };
    }
    offset += chunk.length as number;
  }
  if (offset !== m.snapshotBytes) return { ok: false, error: "invalid_manifest" };
  if ((m.chunkCount as number) === 0 && (m.snapshotBytes as number) !== 0) {
    return { ok: false, error: "invalid_manifest" };
  }
  return { ok: true, manifest: m as InitialSyncManifest };
}

export function planForSnapshot(
  snapshot: PairingSnapshot,
  chunkSize: number = INITIAL_SYNC_CHUNK_BYTES,
): { bytes: Buffer; manifest: InitialSyncManifest } {
  const bytes = snapshotBytes(snapshot);
  const manifest = planSnapshotChunks(bytes, chunkSize);
  manifest.snapshotVersion = snapshot.version ?? PAIRING_SNAPSHOT_VERSION;
  manifest.snapshotRows = snapshotRowCount(snapshot);
  return { bytes, manifest };
}

/** Extract and integrity-check one chunk from the canonical snapshot bytes. */
export function readSnapshotChunk(
  bytes: Buffer,
  manifest: InitialSyncManifest,
  index: number,
): { ok: true; chunk: Buffer; meta: InitialSyncChunkMeta } | { ok: false; error: "chunk_out_of_range" | "chunk_checksum_mismatch" } {
  if (!Number.isInteger(index) || index < 0 || index >= manifest.chunkCount) {
    return { ok: false, error: "chunk_out_of_range" };
  }
  const meta = manifest.chunks[index];
  if (!meta || meta.index !== index) return { ok: false, error: "chunk_out_of_range" };
  const chunk = bytes.subarray(meta.offset, meta.offset + meta.length);
  if (chunk.length !== meta.length || sha256Hex(chunk) !== meta.sha256) {
    return { ok: false, error: "chunk_checksum_mismatch" };
  }
  return { ok: true, chunk, meta };
}

export function receivedChunkIndices(manifest: InitialSyncManifest, received: readonly number[]): number[] {
  return [...new Set(received)].filter((index) => index >= 0 && index < manifest.chunkCount).sort((a, b) => a - b);
}

/** Which chunks a restarted install still needs; empty means the plan is complete. */
export function missingChunkIndices(manifest: InitialSyncManifest, received: readonly number[]): number[] {
  const have = new Set(received);
  const missing: number[] = [];
  for (let index = 0; index < manifest.chunkCount; index += 1) if (!have.has(index)) missing.push(index);
  return missing;
}

export interface ExistingChunkReceipt {
  index: number;
  sha256: string;
  byteLength: number;
}

export type ChunkReceiptResult =
  | { ok: true; duplicate: boolean; sha256: string; byteLength: number; data: Buffer }
  | {
      ok: false;
      error:
        | "chunk_out_of_range"
        | "chunk_checksum_mismatch"
        | "chunk_length_mismatch"
        | "chunk_conflict";
    };

/**
 * Validate a received chunk against the manifest and any already durable row.
 * Same bytes at the same index are a duplicate (never double-counted); different
 * bytes for an index already accepted are refused as a conflict.
 */
export function acceptReceivedChunk(
  manifest: InitialSyncManifest,
  existing: ExistingChunkReceipt | null,
  index: number,
  data: Buffer,
): ChunkReceiptResult {
  if (!Number.isInteger(index) || index < 0 || index >= manifest.chunkCount) {
    return { ok: false, error: "chunk_out_of_range" };
  }
  const expected = manifest.chunks[index];
  if (!expected || expected.index !== index) return { ok: false, error: "chunk_out_of_range" };
  if (data.length !== expected.length) return { ok: false, error: "chunk_length_mismatch" };
  const sha256 = sha256Hex(data);
  if (sha256 !== expected.sha256) return { ok: false, error: "chunk_checksum_mismatch" };
  if (existing) {
    if (existing.sha256 === sha256 && existing.byteLength === data.length) {
      return { ok: true, duplicate: true, sha256, byteLength: data.length, data };
    }
    return { ok: false, error: "chunk_conflict" };
  }
  return { ok: true, duplicate: false, sha256, byteLength: data.length, data };
}

/** Reassemble contiguous chunks and verify total bytes + whole snapshot hash. */
export function assembleSnapshotChunks(
  manifest: InitialSyncManifest,
  chunks: readonly { index: number; sha256: string; byteLength: number; data: Buffer | null }[],
): { ok: true; bytes: Buffer } | { ok: false; error: "chunks_incomplete" | "chunk_checksum_mismatch" | "snapshot_checksum_mismatch" | "snapshot_length_mismatch" } {
  const byIndex = new Map<number, { index: number; sha256: string; byteLength: number; data: Buffer | null }>();
  for (const chunk of chunks) byIndex.set(chunk.index, chunk);
  const parts: Buffer[] = [];
  let total = 0;
  for (let index = 0; index < manifest.chunkCount; index += 1) {
    const meta = manifest.chunks[index];
    const chunk = byIndex.get(index);
    if (!chunk || !chunk.data) return { ok: false, error: "chunks_incomplete" };
    if (chunk.data.length !== meta.length || chunk.sha256 !== meta.sha256 || sha256Hex(chunk.data) !== meta.sha256) {
      return { ok: false, error: "chunk_checksum_mismatch" };
    }
    parts.push(chunk.data);
    total += chunk.data.length;
  }
  if (total !== manifest.snapshotBytes) return { ok: false, error: "snapshot_length_mismatch" };
  const bytes = Buffer.concat(parts, total);
  if (sha256Hex(bytes) !== manifest.snapshotSha256) return { ok: false, error: "snapshot_checksum_mismatch" };
  return { ok: true, bytes };
}

/** Measured row units the snapshot apply inserts, counted from real arrays. */
export function snapshotRowCount(snapshot: PairingSnapshot): number {
  return (
    snapshot.users.length +
    snapshot.tenantRoles.length +
    snapshot.accounts.length +
    snapshot.menu.categories.length +
    snapshot.menu.items.length +
    snapshot.menu.mediaAssets.length +
    snapshot.menu.modifierGroups.length +
    snapshot.menu.modifiers.length +
    snapshot.menu.itemModifierGroups.length +
    snapshot.diningTables.length +
    snapshot.inventory.items.length +
    snapshot.inventory.menuIngredients.length +
    snapshot.inventory.modifierIngredients.length +
    snapshot.paymentMethods.length +
    snapshot.settings.length +
    Object.keys(snapshot.features).length
  );
}

export function requiredVerificationClassIds(): CoverageClassId[] {
  return COVERAGE_CLASSES.filter((entry) => entry.requiredForReady).map((entry) => entry.id);
}

export function createInitialSyncStages(input: {
  snapshotBytes: number;
  snapshotRows: number;
  startedAt?: string;
}): InitialSyncStage[] {
  const startedAt = input.startedAt ?? null;
  const pending = (id: InitialSyncStageId, measured: boolean, unit: InitialSyncStage["unit"], total: number | null): InitialSyncStage => ({
    id,
    measured,
    unit,
    total,
    done: 0,
    state: "pending",
    startedAt,
    completedAt: null,
    errorCode: null,
  });
  return [
    { ...pending("validate_bind", false, null, null) },
    { ...pending("manifest", false, null, null) },
    pending("snapshot_download", true, "bytes", Math.max(0, Math.floor(input.snapshotBytes))),
    pending("snapshot_apply", true, "rows", Math.max(0, Math.floor(input.snapshotRows))),
    pending("identity_credentials", false, null, null),
    pending("incremental_catchup", false, null, null),
    pending("verify", true, "checks", requiredVerificationClassIds().length + 4),
  ];
}

export function advanceStage(
  stages: readonly InitialSyncStage[],
  id: InitialSyncStageId,
  patch: Partial<Pick<InitialSyncStage, "done" | "state" | "total" | "errorCode" | "completedAt" | "startedAt">>,
): InitialSyncStage[] {
  return stages.map((stage) => {
    if (stage.id !== id) return stage;
    const total = patch.total !== undefined ? patch.total : stage.total;
    const rawDone = patch.done !== undefined ? patch.done : stage.done;
    const done = total !== null && stage.measured ? Math.max(0, Math.min(total, Math.floor(rawDone))) : Math.max(0, Math.floor(rawDone));
    const state = patch.state ?? stage.state;
    const completedAt =
      patch.completedAt !== undefined
        ? patch.completedAt
        : state === "done" || state === "skipped"
          ? stage.completedAt ?? new Date().toISOString()
          : stage.completedAt;
    return {
      ...stage,
      total,
      done,
      state,
      startedAt: patch.startedAt !== undefined ? patch.startedAt : stage.startedAt,
      completedAt,
      errorCode: patch.errorCode !== undefined ? patch.errorCode : stage.errorCode,
    };
  });
}

function stageComplete(stage: InitialSyncStage): boolean {
  return stage.state === "done" || stage.state === "skipped";
}

/**
 * Stable progress view. Measured stages contribute their actual done/total
 * units; unmeasured pending stages are reported as indeterminate and never
 * assigned a fabricated weight. The cap is a hard wall: only a fully verified
 * job with no blockers may show 100% / fullySynced.
 */
export function initialSyncProgress(args: {
  state: InitialSyncJobState;
  stages: readonly InitialSyncStage[];
  blockers: readonly string[];
  receivedChunks: number;
  receivedBytes: number;
  snapshotBytes: number;
  chunkCount: number;
  jobId?: string;
  pairingSessionId?: string;
  traceId?: string;
  lastErrorCode?: string | null;
}): InitialSyncJobView {
  const measured = args.stages.filter((stage) => stage.measured && stage.total !== null);
  // Each measured stage contributes its own 0..1 completion fraction. Raw
  // units differ (bytes vs rows vs checks), so summing them would let a large
  // byte count drown out an unapplied snapshot and report a false 99%.
  const measuredFraction = measured.reduce((sum, stage) => {
    const total = stage.total ?? 0;
    if (total <= 0) return sum + (stageComplete(stage) ? 1 : 0);
    return sum + Math.max(0, Math.min(total, stage.done)) / total;
  }, 0);
  const indeterminateStages = args.stages
    .filter((stage) => !stage.measured && !stageComplete(stage))
    .map((stage) => stage.id);
  const indeterminate = indeterminateStages.length > 0;
  const allStagesComplete = args.stages.every(stageComplete);
  let percent =
    measured.length > 0
      ? Math.floor((measuredFraction / measured.length) * 100)
      : allStagesComplete
        ? 100
        : 0;
  if (percent > 99) percent = 99;
  if (args.state !== "verified" || args.blockers.length > 0 || !allStagesComplete || indeterminate) {
    if (percent >= 100) percent = 99;
  } else {
    percent = 100;
  }
  const fullySynced = args.state === "verified" && args.blockers.length === 0 && allStagesComplete && !indeterminate && percent === 100;
  return {
    ...(args.jobId ? { jobId: args.jobId } : {}),
    ...(args.pairingSessionId ? { pairingSessionId: args.pairingSessionId } : {}),
    ...(args.traceId ? { traceId: args.traceId } : {}),
    state: args.state,
    percent,
    indeterminate,
    indeterminateStages,
    stages: [...args.stages],
    receivedChunks: args.receivedChunks,
    receivedBytes: args.receivedBytes,
    snapshotBytes: args.snapshotBytes,
    chunkCount: args.chunkCount,
    blockers: [...args.blockers],
    fullySynced,
    lastErrorCode: args.lastErrorCode ?? null,
  };
}

export interface FinalizeInitialSyncInput {
  stages: readonly InitialSyncStage[];
  receivedChunks: number;
  chunkCount: number;
  snapshotBytes: number;
  receivedBytes: number;
  checksumValid: boolean;
  applyComplete: boolean;
  applyRowsExpected: number;
  applyRowsDone: number;
  identityComplete: boolean;
  incrementalComplete: boolean;
  evidence: CoverageEvidence;
  lastErrorCode?: string | null;
}

export interface FinalizedInitialSync {
  state: InitialSyncJobState;
  stages: InitialSyncStage[];
  blockers: string[];
  view: InitialSyncJobView;
}

/**
 * Recompute the verification stage and final job state from measured facts.
 * The sole path to `verified` is an empty blocker list (full `fullySyncedBlockers`
 * plus the job's own snapshot integrity checks).
 */
export function finalizeInitialSync(input: FinalizeInitialSyncInput): FinalizedInitialSync {
  const { evidence } = input;
  const requiredClasses = requiredVerificationClassIds();
  // Whether a required class is actually provable today is decided by
  // `fullySyncedBlockers()` (verifier "none" stays blocked there). Here we only
  // count the measured evidence passed in so a future verifier can reach
  // 100% without changing this state machine.
  const classChecksDone = requiredClasses.filter((id) => evidence.verified[id] === true).length;
  const jobChecks = [
    input.checksumValid,
    input.chunkCount === 0 ? input.snapshotBytes === 0 : input.receivedChunks === input.chunkCount,
    input.applyComplete && input.applyRowsDone === input.applyRowsExpected,
    evidence.cloudAcknowledged,
  ].filter(Boolean).length;
  const checksDone = Math.min(requiredClasses.length + 4, jobChecks + classChecksDone);

  let stages = [...input.stages];
  stages = advanceStage(stages, "identity_credentials", {
    state: input.identityComplete ? "done" : "blocked",
    errorCode: input.identityComplete ? null : "identity_credentials_incomplete",
  });
  stages = advanceStage(stages, "incremental_catchup", {
    state: input.incrementalComplete ? "done" : "pending",
  });

  const blockers = fullySyncedBlockers(evidence);
  if (!input.checksumValid) blockers.push("snapshot_checksum_mismatch");
  if (input.chunkCount > 0 ? input.receivedChunks !== input.chunkCount : input.snapshotBytes !== 0) {
    blockers.push("snapshot_chunks_incomplete");
  }
  if (!input.applyComplete) blockers.push("snapshot_apply_incomplete");
  else if (input.applyRowsDone !== input.applyRowsExpected) blockers.push("snapshot_apply_count_mismatch");
  if (!input.identityComplete) blockers.push("identity_credentials_incomplete");
  if (!input.incrementalComplete) blockers.push("incremental_catchup_incomplete");

  const allStagesComplete = stages.every((stage) => stage.id === "verify" || stageComplete(stage));
  const checksSatisfied = blockers.length === 0 && checksDone >= requiredClasses.length + 4;
  const verifyState: InitialSyncStageState = checksSatisfied && allStagesComplete
    ? "done"
    : allStagesComplete
      ? "blocked"
      : "pending";
  stages = advanceStage(stages, "verify", { done: checksDone, state: verifyState });
  const state: InitialSyncJobState = checksSatisfied && allStagesComplete ? "verified" : "blocked";
  const view = initialSyncProgress({
    state,
    stages,
    blockers,
    receivedChunks: input.receivedChunks,
    receivedBytes: input.receivedBytes,
    snapshotBytes: input.snapshotBytes,
    chunkCount: input.chunkCount,
    lastErrorCode: input.lastErrorCode ?? null,
  });
  return { state, stages, blockers, view };
}
