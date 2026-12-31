/**
 * Synthetic no-blocker path: proves 100% / verified is reachable only when
 * every job integrity check AND every required class verifier passes. The
 * production coverage module still blocks unverifiable classes today; this
 * file mocks only `fullySyncedBlockers` to exercise the future-ready branch
 * without weakening production behavior.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("./replication-coverage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./replication-coverage")>();
  return { ...actual, fullySyncedBlockers: () => [] };
});

const { advanceStage, createInitialSyncStages, finalizeInitialSync, requiredVerificationClassIds } =
  await import("./initial-sync-job");

function stagesReady() {
  let stages = createInitialSyncStages({ snapshotBytes: 10, snapshotRows: 1 });
  stages = advanceStage(stages, "validate_bind", { state: "done" });
  stages = advanceStage(stages, "manifest", { state: "done" });
  stages = advanceStage(stages, "snapshot_download", { done: 10, state: "done" });
  stages = advanceStage(stages, "snapshot_apply", { done: 1, state: "done" });
  return stages;
}

const evidenceBase = {
  identityBlocked: false,
  credentialsMissing: 0,
  pendingOutbox: 0,
  deferredEvents: 0,
  deadLetters: 0,
  masterConflicts: 0,
  checksumMismatch: false,
  cloudAcknowledged: true,
};

describe("initial sync verified path", () => {
  it("reaches 100% / fullySynced only when all job checks and all required verifiers are true", () => {
    const finalized = finalizeInitialSync({
      stages: stagesReady(),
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
        ...evidenceBase,
        verified: Object.fromEntries(requiredVerificationClassIds().map((id) => [id, true])),
      },
    });
    expect(finalized.state).toBe("verified");
    expect(finalized.blockers).toEqual([]);
    expect(finalized.view.percent).toBe(100);
    expect(finalized.view.indeterminate).toBe(false);
    expect(finalized.view.fullySynced).toBe(true);
    expect(finalized.stages.find((stage) => stage.id === "verify")?.state).toBe("done");
  });

  it("does not reach 100% if a required verifier is missing even with no blocker strings", () => {
    const verified = Object.fromEntries(requiredVerificationClassIds().map((id) => [id, true]));
    verified.pos_operations = false;
    const finalized = finalizeInitialSync({
      stages: stagesReady(),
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
      evidence: { ...evidenceBase, verified },
    });
    expect(finalized.state).toBe("blocked");
    expect(finalized.view.percent).toBeLessThan(100);
    expect(finalized.view.fullySynced).toBe(false);
  });

  it("does not reach 100% if snapshot integrity or identity evidence is incomplete", () => {
    const finalized = finalizeInitialSync({
      stages: stagesReady(),
      receivedChunks: 0,
      chunkCount: 1,
      snapshotBytes: 10,
      receivedBytes: 0,
      checksumValid: false,
      applyComplete: false,
      applyRowsExpected: 1,
      applyRowsDone: 0,
      identityComplete: false,
      incrementalComplete: false,
      evidence: {
        ...evidenceBase,
        cloudAcknowledged: false,
        verified: Object.fromEntries(requiredVerificationClassIds().map((id) => [id, true])),
      },
    });
    expect(finalized.state).toBe("blocked");
    expect(finalized.view.percent).toBeLessThan(100);
    expect(finalized.view.fullySynced).toBe(false);
    expect(finalized.blockers).toEqual(
      expect.arrayContaining([
        "snapshot_checksum_mismatch",
        "snapshot_chunks_incomplete",
        "snapshot_apply_incomplete",
        "identity_credentials_incomplete",
        "incremental_catchup_incomplete",
      ]),
    );
  });
});
