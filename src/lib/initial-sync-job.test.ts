import { describe, expect, it } from "vitest";
import {
  advanceStage,
  acceptReceivedChunk,
  assembleSnapshotChunks,
  canonicalJson,
  chunkPlansEqual,
  createInitialSyncStages,
  finalizeInitialSync,
  initialSyncProgress,
  missingChunkIndices,
  planSnapshotChunks,
  readSnapshotChunk,
  receivedChunkIndices,
  requiredVerificationClassIds,
  snapshotRowCount,
  validateInitialSyncManifest,
  type InitialSyncManifest,
} from "./initial-sync-job";
import type { CoverageEvidence } from "./replication-coverage";
import type { PairingSnapshot } from "./pairing-snapshot";

const CLEAN_EVIDENCE: CoverageEvidence = {
  verified: {},
  identityBlocked: false,
  credentialsMissing: 0,
  pendingOutbox: 0,
  deferredEvents: 0,
  deadLetters: 0,
  masterConflicts: 0,
  checksumMismatch: false,
  cloudAcknowledged: true,
};

function allRequiredVerifiersVerified(): CoverageEvidence["verified"] {
  return Object.fromEntries(requiredVerificationClassIds().map((id) => [id, true]));
}

describe("chunkPlansEqual", () => {
  it("ignores JSON object key order from PostgreSQL jsonb on crash resume", () => {
    const manifest = manifestFor(Buffer.from("abcdefgh"), 4);
    // Postgres jsonb emits object keys canonically sorted by length/name rather
    // than the planner's {index,offset,length,sha256} insertion order.
    const jsonbShaped = manifest.chunks.map((chunk) => ({
      index: chunk.index,
      length: chunk.length,
      offset: chunk.offset,
      sha256: chunk.sha256,
    }));
    expect(JSON.stringify(jsonbShaped)).not.toBe(JSON.stringify(manifest.chunks));
    expect(chunkPlansEqual(jsonbShaped, manifest.chunks)).toBe(true);
  });

  it("still detects a changed chunk plan field, order or length", () => {
    const manifest = manifestFor(Buffer.from("abcdefgh"), 4);
    const changedHash = manifest.chunks.map((chunk, index) =>
      index === 1 ? { ...chunk, sha256: "0".repeat(64) } : chunk,
    );
    expect(chunkPlansEqual(changedHash, manifest.chunks)).toBe(false);
    expect(chunkPlansEqual([...manifest.chunks].reverse(), manifest.chunks)).toBe(false);
    expect(chunkPlansEqual(manifest.chunks.slice(0, 1), manifest.chunks)).toBe(false);
    expect(chunkPlansEqual(null, manifest.chunks)).toBe(false);
  });
});

function manifestFor(bytes: Buffer, chunkSize = 4): InitialSyncManifest {
  return planSnapshotChunks(bytes, chunkSize);
}

describe("initial sync chunk manifest", () => {
  it("serializes canonically regardless of object key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 2 }, b: 1 })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it("plans deterministic chunks with offsets, lengths, hashes and whole-snapshot hash", () => {
    const bytes = Buffer.from("abcdefghij", "utf8");
    const manifest = manifestFor(bytes, 4);
    expect(manifest.snapshotBytes).toBe(10);
    expect(manifest.chunkCount).toBe(3);
    expect(manifest.chunks.map((chunk) => [chunk.index, chunk.offset, chunk.length])).toEqual([
      [0, 0, 4],
      [1, 4, 4],
      [2, 8, 2],
    ]);
    expect(manifestFor(bytes, 4)).toEqual(manifest);
    expect(readSnapshotChunk(bytes, manifest, 1)).toMatchObject({ ok: true });
    const chunk = readSnapshotChunk(bytes, manifest, 1);
    expect(chunk.ok && chunk.chunk.toString("utf8")).toBe("efgh");
    expect(readSnapshotChunk(bytes, manifest, 3)).toEqual({ ok: false, error: "chunk_out_of_range" });
    const tampered = Buffer.from(bytes);
    tampered[5] = 0;
    expect(readSnapshotChunk(tampered, manifest, 1)).toEqual({
      ok: false,
      error: "chunk_checksum_mismatch",
    });
  });

  it("rejects absurd chunk counts instead of allocating them", () => {
    expect(() => planSnapshotChunks(Buffer.alloc(4097), 1)).toThrow("snapshot_chunk_limit_exceeded");
  });

  it("validates a remote manifest before trusting its chunk count or offsets", () => {
    const valid = manifestFor(Buffer.from("abcdefghij"), 4);
    expect(validateInitialSyncManifest(valid)).toEqual({ ok: true, manifest: valid });
    const tooMany = { ...valid, chunkCount: 999999 };
    expect(validateInitialSyncManifest(tooMany)).toEqual({ ok: false, error: "invalid_manifest" });
    const badOffset = {
      ...valid,
      chunks: valid.chunks.map((chunk, index) => (index === 1 ? { ...chunk, offset: 99 } : chunk)),
    };
    expect(validateInitialSyncManifest(badOffset)).toEqual({ ok: false, error: "invalid_manifest" });
    const badLength = {
      ...valid,
      chunks: valid.chunks.map((chunk, index) => (index === 0 ? { ...chunk, length: 5 } : chunk)),
    };
    expect(validateInitialSyncManifest(badLength)).toEqual({ ok: false, error: "invalid_manifest" });
    const badHash = {
      ...valid,
      chunks: valid.chunks.map((chunk, index) => (index === 0 ? { ...chunk, sha256: "nope" } : chunk)),
    };
    expect(validateInitialSyncManifest(badHash)).toEqual({ ok: false, error: "invalid_manifest" });
  });

  it("computes resume gaps from received indices only", () => {
    const manifest = manifestFor(Buffer.from("abcdefghij"), 4);
    expect(receivedChunkIndices(manifest, [2, 0, 2, 99])).toEqual([0, 2]);
    expect(missingChunkIndices(manifest, [0, 2])).toEqual([1]);
    expect(missingChunkIndices(manifest, [0, 1, 2])).toEqual([]);
  });

  it("accepts a chunk idempotently, refuses a conflicting payload and bad checksums", () => {
    const bytes = Buffer.from("abcdefgh", "utf8");
    const manifest = manifestFor(bytes, 4);
    const first = bytes.subarray(0, 4);
    const accepted = acceptReceivedChunk(manifest, null, 0, first);
    expect(accepted).toMatchObject({ ok: true, duplicate: false });
    expect(
      acceptReceivedChunk(
        manifest,
        { index: 0, sha256: manifest.chunks[0].sha256, byteLength: 4 },
        0,
        first,
      ),
    ).toMatchObject({ ok: true, duplicate: true });
    expect(
      acceptReceivedChunk(
        manifest,
        { index: 0, sha256: manifest.chunks[0].sha256, byteLength: 4 },
        0,
        Buffer.from("wxyz"),
      ),
    ).toEqual({ ok: false, error: "chunk_checksum_mismatch" });
    expect(acceptReceivedChunk(manifest, null, 0, Buffer.from("abc"))).toEqual({
      ok: false,
      error: "chunk_length_mismatch",
    });
    expect(acceptReceivedChunk(manifest, null, 0, bytes.subarray(4, 8))).toEqual({
      ok: false,
      error: "chunk_checksum_mismatch",
    });
    expect(
      acceptReceivedChunk(
        manifest,
        { index: 0, sha256: "f".repeat(64), byteLength: 4 },
        0,
        first,
      ),
    ).toEqual({ ok: false, error: "chunk_conflict" });
    expect(acceptReceivedChunk(manifest, null, 9, first)).toEqual({
      ok: false,
      error: "chunk_out_of_range",
    });
  });

  it("assembles only complete, contiguous, checksum-valid chunks", () => {
    const bytes = Buffer.from("abcdefghij", "utf8");
    const manifest = manifestFor(bytes, 4);
    const rows = manifest.chunks.map((meta) => ({
      index: meta.index,
      sha256: meta.sha256,
      byteLength: meta.length,
      data: bytes.subarray(meta.offset, meta.offset + meta.length),
    }));
    expect(assembleSnapshotChunks(manifest, rows.slice(0, 2))).toEqual({
      ok: false,
      error: "chunks_incomplete",
    });
    const bad = [...rows];
    bad[1] = { ...bad[1], data: Buffer.from("xxxx") };
    expect(assembleSnapshotChunks(manifest, bad)).toEqual({
      ok: false,
      error: "chunk_checksum_mismatch",
    });
    const assembled = assembleSnapshotChunks(manifest, rows);
    expect(assembled.ok && assembled.bytes.equals(bytes)).toBe(true);
  });
});

describe("initial sync honest progress", () => {
  it("keeps indeterminate stages indeterminate and never invents a percentage for them", () => {
    let stages = createInitialSyncStages({ snapshotBytes: 200, snapshotRows: 10 });
    expect(stages.find((stage) => stage.id === "identity_credentials")).toMatchObject({
      measured: false,
      total: null,
      done: 0,
      state: "pending",
    });
    stages = advanceStage(stages, "snapshot_download", { done: 100, state: "running" });
    const view = initialSyncProgress({
      state: "downloading",
      stages,
      blockers: [],
      receivedChunks: 1,
      receivedBytes: 100,
      snapshotBytes: 200,
      chunkCount: 2,
    });
    expect(view.indeterminate).toBe(true);
    expect(view.indeterminateStages).toEqual([
      "validate_bind",
      "manifest",
      "identity_credentials",
      "incremental_catchup",
    ]);
    expect(view.percent).toBeLessThan(50);
    expect(view.percent).toBeLessThanOrEqual(99);
    expect(view.fullySynced).toBe(false);
  });

  it("does not let downloaded bytes masquerade as near-complete progress before apply/verify", () => {
    let stages = createInitialSyncStages({ snapshotBytes: 500_000, snapshotRows: 4 });
    stages = advanceStage(stages, "validate_bind", { state: "done" });
    stages = advanceStage(stages, "manifest", { state: "done" });
    stages = advanceStage(stages, "snapshot_download", { done: 500_000, state: "done" });
    const view = initialSyncProgress({
      state: "downloading",
      stages,
      blockers: [],
      receivedChunks: 4,
      receivedBytes: 500_000,
      snapshotBytes: 500_000,
      chunkCount: 4,
    });
    // Download is 1 of 3 measured stages; apply and verify are still 0.
    expect(view.percent).toBe(33);
    expect(view.percent).toBeLessThan(99);
  });

  it("caps total progress at 99% until every stage is complete and verified with zero blockers", () => {
    const measuredOnly = createInitialSyncStages({ snapshotBytes: 100, snapshotRows: 5 })
      .filter((stage) => stage.measured)
      .map((stage) =>
        stage.total === null
          ? stage
          : { ...stage, done: stage.total, state: "done" as const },
      );
    const blocked = initialSyncProgress({
      state: "blocked",
      stages: measuredOnly,
      blockers: ["class_unverifiable:menu_catalogue"],
      receivedChunks: 1,
      receivedBytes: 100,
      snapshotBytes: 100,
      chunkCount: 1,
    });
    expect(blocked.percent).toBe(99);
    expect(blocked.fullySynced).toBe(false);

    const verifiedButIndeterminate = initialSyncProgress({
      state: "verified",
      stages: createInitialSyncStages({ snapshotBytes: 100, snapshotRows: 5 }).map((stage) =>
        stage.measured && stage.total !== null
          ? { ...stage, done: stage.total, state: "done" as const }
          : stage,
      ),
      blockers: [],
      receivedChunks: 1,
      receivedBytes: 100,
      snapshotBytes: 100,
      chunkCount: 1,
    });
    expect(verifiedButIndeterminate.indeterminate).toBe(true);
    expect(verifiedButIndeterminate.percent).toBe(99);
    expect(verifiedButIndeterminate.fullySynced).toBe(false);

    const complete = createInitialSyncStages({ snapshotBytes: 100, snapshotRows: 5 }).map((stage) => ({
      ...stage,
      done: stage.total ?? 0,
      state: "done" as const,
    }));
    const verified = initialSyncProgress({
      state: "verified",
      stages: complete,
      blockers: [],
      receivedChunks: 1,
      receivedBytes: 100,
      snapshotBytes: 100,
      chunkCount: 1,
    });
    expect(verified.percent).toBe(100);
    expect(verified.indeterminate).toBe(false);
    expect(verified.fullySynced).toBe(true);
  });

  it("stays blocked at <=99% while the real coverage manifest still has unverifiable required classes", () => {
    const base = createInitialSyncStages({ snapshotBytes: 10, snapshotRows: 1 });
    let stages = advanceStage(base, "snapshot_download", { done: 10, state: "done" });
    stages = advanceStage(stages, "snapshot_apply", { done: 1, state: "done" });
    const finalized = finalizeInitialSync({
      stages,
      receivedChunks: 1,
      chunkCount: 1,
      snapshotBytes: 10,
      receivedBytes: 10,
      checksumValid: true,
      applyComplete: true,
      applyRowsExpected: 1,
      applyRowsDone: 1,
      identityComplete: true,
      incrementalComplete: true,
      evidence: {
        ...CLEAN_EVIDENCE,
        verified: allRequiredVerifiersVerified(),
      },
    });
    expect(finalized.state).toBe("blocked");
    expect(finalized.view.percent).toBeLessThanOrEqual(99);
    expect(finalized.view.fullySynced).toBe(false);
    expect(finalized.blockers).toEqual(
      expect.arrayContaining([
        "class_unverifiable:tenant_branch",
        "class_unverifiable:settings_entitlements",
        "class_unverifiable:customers_crm",
        "class_unverifiable:menu_catalogue",
      ]),
    );
  });

  it("surfaces measured blockers for checksum, chunks, apply counts, identity, outbox, dead letters and cloud ack", () => {
    const base = createInitialSyncStages({ snapshotBytes: 10, snapshotRows: 1 });
    const finalized = finalizeInitialSync({
      stages: base,
      receivedChunks: 0,
      chunkCount: 2,
      snapshotBytes: 10,
      receivedBytes: 0,
      checksumValid: false,
      applyComplete: true,
      applyRowsExpected: 2,
      applyRowsDone: 1,
      identityComplete: false,
      incrementalComplete: false,
      evidence: {
        ...CLEAN_EVIDENCE,
        verified: {},
        pendingOutbox: 2,
        deferredEvents: 1,
        deadLetters: 1,
        masterConflicts: 1,
        checksumMismatch: true,
        cloudAcknowledged: false,
      },
    });
    expect(finalized.state).toBe("blocked");
    expect(finalized.view.percent).toBeLessThanOrEqual(99);
    expect(finalized.view.fullySynced).toBe(false);
    expect(finalized.blockers).toEqual(
      expect.arrayContaining([
        "snapshot_checksum_mismatch",
        "snapshot_chunks_incomplete",
        "snapshot_apply_count_mismatch",
        "identity_credentials_incomplete",
        "incremental_catchup_incomplete",
        "pending_outbox",
        "deferred_events",
        "dead_letters",
        "master_conflicts",
        "checksum_mismatch",
        "cloud_not_acknowledged",
      ]),
    );
    expect(finalized.stages.find((stage) => stage.id === "identity_credentials")?.state).toBe("blocked");
    expect(finalized.stages.find((stage) => stage.id === "verify")?.state).toBe("pending");
  });

  it("counts real snapshot rows from the snapshot arrays, not a constant", () => {
    const snapshot = {
      users: [{}, {}],
      tenantRoles: [{}],
      accounts: [{}],
      menu: {
        categories: [{}],
        items: [],
        mediaAssets: [],
        modifierGroups: [],
        modifiers: [],
        itemModifierGroups: [],
      },
      diningTables: [],
      inventory: { items: [], menuIngredients: [], modifierIngredients: [] },
      paymentMethods: [],
      settings: [{}],
      features: {},
    } as unknown as PairingSnapshot;
    expect(snapshotRowCount(snapshot)).toBe(6);
  });
});
