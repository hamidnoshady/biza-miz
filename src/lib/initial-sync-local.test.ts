/**
 * Concurrency regressions for the local initial-sync job state transitions.
 * DB rows are faked here; the real SQL predicates and row locks are exercised
 * by integration/initial-sync.integration.test.ts against PostgreSQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
const getPool = vi.hoisted(() => vi.fn());
const withoutTenantScope = vi.hoisted(() => vi.fn(async (_scope: string, fn: () => Promise<unknown>) => fn()));
const applyPairingSnapshot = vi.hoisted(() => vi.fn());
const validateSnapshot = vi.hoisted(() => vi.fn());
const assembleSnapshotChunks = vi.hoisted(() => vi.fn(() => ({ ok: true, bytes: Buffer.from("{}") })));
const snapshotRowCount = vi.hoisted(() => vi.fn(() => 0));

vi.mock("./db", () => ({ query, getPool, withoutTenantScope }));
vi.mock("./pairing-apply", () => ({ applyPairingSnapshot }));
vi.mock("./pairing-snapshot", () => ({ validateSnapshot }));
vi.mock("./sync-health-service", () => ({ getSyncHealth: vi.fn() }));
vi.mock("./initial-sync-job", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./initial-sync-job")>();
  return { ...actual, assembleSnapshotChunks, snapshotRowCount };
});

const { applyLocalInitialSyncJob } = await import("./initial-sync-local");

const MANIFEST = {
  snapshotVersion: 7,
  snapshotSha256: "a".repeat(64),
  snapshotBytes: 10,
  snapshotRows: 0,
  chunkSize: 10,
  chunkCount: 1,
  chunks: [{ index: 0, offset: 0, length: 10, sha256: "b".repeat(64) }],
};

const JOB = {
  id: "11111111-1111-4111-8111-111111111111",
  business_id: null,
  pairing_session_id: "session-1",
  installation_id: "install-12345678",
  snapshot_version: MANIFEST.snapshotVersion,
  snapshot_sha256: MANIFEST.snapshotSha256,
  snapshot_bytes: MANIFEST.snapshotBytes,
  chunk_size: MANIFEST.chunkSize,
  chunk_count: MANIFEST.chunkCount,
  chunk_hashes: MANIFEST.chunks,
  state: "downloading",
  stages: [],
  received_chunks: 1,
  received_bytes: 10,
  blockers: [],
  checksum_valid: false,
  cloud_acknowledged: false,
  trace_id: "trace-1",
  last_error_code: null,
  applied_at: null,
};

const SNAPSHOT = {
  business: { id: "22222222-2222-4222-8222-222222222222", slug: "cafe", subdomain: "cafe" },
  location: { id: "33333333-3333-4333-8333-333333333333" },
  users: [],
};

const input = {
  jobId: JOB.id,
  pairingSessionId: JOB.pairing_session_id,
  installationId: JOB.installation_id,
  remoteUrl: "https://cloud.example.test",
};

describe("local initial sync apply/cancel concurrency guards", () => {
  beforeEach(() => {
    query.mockReset();
    getPool.mockReset();
    withoutTenantScope.mockClear();
    applyPairingSnapshot.mockReset();
    validateSnapshot.mockReset();
    validateSnapshot.mockReturnValue({ ok: true, snapshot: SNAPSHOT });
    assembleSnapshotChunks.mockReturnValue({ ok: true, bytes: Buffer.from("{}") });
    snapshotRowCount.mockReturnValue(0);
  });

  it("refuses apply when a concurrent cancel wins the atomic claim before the snapshot transaction", async () => {
    let plainJobReads = 0;
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("SELECT id FROM businesses")) return { rows: [] };
      if (sql.includes("UPDATE initial_sync_jobs") && sql.includes("SET checksum_valid=true")) {
        return { rows: [{ ...JOB, checksum_valid: true }] };
      }
      if (
        sql.includes("UPDATE initial_sync_jobs") &&
        sql.includes("SET state='applying'") &&
        sql.includes("state IN ('downloading','applying')")
      ) {
        // The cancel committed first and changed the state, so the guarded
        // claim matched zero rows.
        return { rows: [] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM initial_sync_jobs") && sql.includes("WHERE id=$1 AND pairing_session_id")) {
        return { rows: [JOB] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM initial_sync_job_chunks")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM initial_sync_jobs") && sql.includes("WHERE id=$1")) {
        plainJobReads += 1;
        if (plainJobReads <= 2) return { rows: [JOB] };
        return { rows: [{ ...JOB, state: "cancelled", last_error_code: "cancelled" }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    });

    const result = await applyLocalInitialSyncJob(input);
    expect(result).toEqual({ ok: false, error: "initial_sync_job_closed" });
    expect(applyPairingSnapshot).not.toHaveBeenCalled();
    const claimCall = query.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        call[0].includes("SET state='applying'") &&
        call[0].includes("state IN ('downloading','applying')"),
    );
    expect(claimCall).toBeTruthy();
  });

  it("does not mark checksum_valid on a job cancelled during assembly", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("UPDATE initial_sync_jobs") && sql.includes("SET checksum_valid=true")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM initial_sync_jobs") && sql.includes("WHERE id=$1 AND pairing_session_id")) {
        return { rows: [JOB] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM initial_sync_job_chunks")) {
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    });

    const result = await applyLocalInitialSyncJob(input);
    expect(result).toEqual({ ok: false, error: "initial_sync_job_closed" });
    expect(applyPairingSnapshot).not.toHaveBeenCalled();
    const checksumCall = query.mock.calls.find(
      (call) =>
        typeof call[0] === "string" &&
        call[0].includes("SET checksum_valid=true") &&
        call[0].includes("state NOT IN ('cancelled','failed')"),
    );
    expect(checksumCall).toBeTruthy();
  });
});
