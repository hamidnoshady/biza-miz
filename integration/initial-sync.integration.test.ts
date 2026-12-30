/**
 * Issue #1115 P0 — durable measured initial sync job and resumable chunk
 * transport, end to end against two real databases (cloud + desktop).
 *
 * Covers: manifest/checksum chunk delivery, duplicate delivery idempotence,
 * cloud job restart, local chunk crash/resume, local apply idempotence and the
 * honest blocker/99% cap when required coverage classes cannot be verified.
 */
import { randomUUID } from "node:crypto";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { query, withoutTenantScope } from "../src/lib/db";
import { provisionBusiness } from "../src/lib/business-provisioning";
import { issuePairingCode } from "../src/lib/pairing-service";
import {
  acknowledgePairingInitialSyncJob,
  cancelPairingInitialSyncJob,
  getPairingInitialSyncChunk,
  getPairingInitialSyncJob,
  startPairingInitialSyncJob,
} from "../src/lib/pairing-initial-sync";
import {
  applyLocalInitialSyncJob,
  beginLocalInitialSyncJob,
  finalizeLocalInitialSyncJob,
  getLocalInitialSyncResume,
  stageLocalInitialSyncChunk,
} from "../src/lib/initial-sync-local";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let serverDb: string;
let localDb: string;

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

const globalForPg = globalThis as unknown as { pgPool?: Pool };

async function switchDatabase(name: string): Promise<void> {
  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = urlFor(name);
}

async function createDatabase(name: string): Promise<void> {
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${name}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(name), quiet: true });
}

async function dropDatabase(name: string): Promise<void> {
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
}

beforeAll(async () => {
  serverDb = `pos_init_srv_${randomUUID().replaceAll("-", "")}`;
  localDb = `pos_init_loc_${randomUUID().replaceAll("-", "")}`;
  await createDatabase(serverDb);
  await createDatabase(localDb);
}, 180_000);

afterAll(async () => {
  await globalForPg.pgPool?.end().catch(() => {});
  delete globalForPg.pgPool;
  process.env.DATABASE_URL = rootDatabaseUrl;
  await dropDatabase(serverDb);
  await dropDatabase(localDb);
});

async function createPlatformAdmin(): Promise<string> {
  return withoutTenantScope("platform", async () => {
    const { rows } = await query<{ id: string }>(
      `INSERT INTO platform_users (email, password_hash, full_name)
       VALUES ($1, 'x', 'operator') RETURNING id`,
      [`admin-${randomUUID()}@example.com`],
    );
    return rows[0].id;
  });
}

describe("durable initial sync job", () => {
  it("delivers verified chunks idempotently and resumes local staging/apply after a crash", async () => {
    await switchDatabase(serverDb);
    const created = await provisionBusiness({
      businessName: "Initial Sync Cafe",
      ownerName: "Owner",
      email: `owner-${randomUUID()}@example.com`,
      password: "correct-horse",
      seedChartOfAccounts: true,
    });
    const adminId = await createPlatformAdmin();
    const issued = await withoutTenantScope("platform", () =>
      issuePairingCode(created.businessId, adminId, created.locationId),
    );
    expect("code" in issued).toBe(true);
    if (!("code" in issued)) return;

    const installationId = `desktop-initial-sync-${randomUUID()}`;
    const deviceName = "Integration Till";
    const started = await startPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      maxSnapshotVersion: 7,
      chunkSize: 1024,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.manifest.chunkCount).toBeGreaterThan(1);
    expect(started.progress.state).toBe("downloading");
    expect(started.progress.percent).toBeLessThanOrEqual(99);
    expect(started.progress.indeterminate).toBe(true);

    // Cloud: deliver chunk 0, repeat it idempotently, then simulate restart.
    const firstChunk = await getPairingInitialSyncChunk({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
      index: 0,
    });
    expect(firstChunk.ok).toBe(true);
    if (!firstChunk.ok) return;
    expect(firstChunk.duplicate).toBe(false);
    expect(firstChunk.progress.receivedChunks).toBe(1);
    expect(firstChunk.progress.receivedBytes).toBe(firstChunk.byteLength);

    const duplicate = await getPairingInitialSyncChunk({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
      index: 0,
    });
    expect(duplicate.ok).toBe(true);
    if (!duplicate.ok) return;
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.progress.receivedChunks).toBe(1);

    const restarted = await startPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      maxSnapshotVersion: 7,
      chunkSize: 1024,
    });
    expect(restarted).toMatchObject({
      ok: true,
      jobId: started.jobId,
      pairingSessionId: started.pairingSessionId,
      resumed: true,
    });
    if (!restarted.ok) return;
    expect(restarted.manifest).toEqual(started.manifest);

    const status = await getPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(status.ok && status.progress.receivedChunks).toBe(1);

    // The cloud job cannot be acknowledged before every distinct chunk arrived.
    const earlyAck = await acknowledgePairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(earlyAck).toEqual({ ok: false, error: "initial_sync_job_incomplete" });

    // Local: durable staging across a crash; duplicate chunk is not counted twice.
    await switchDatabase(localDb);
    const begun = await beginLocalInitialSyncJob({
      pairingSessionId: started.pairingSessionId,
      installationId,
      manifest: started.manifest,
    });
    expect(begun.ok).toBe(true);
    if (!begun.ok) return;
    expect(begun.resumed).toBe(false);
    expect(begun.missing).toEqual(started.manifest.chunks.map((c) => c.index));

    const stagedFirst = await stageLocalInitialSyncChunk({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
      index: 0,
      dataBase64: firstChunk.dataBase64,
    });
    expect(stagedFirst).toMatchObject({ ok: true, duplicate: false });
    if (!stagedFirst.ok) return;
    expect(stagedFirst.progress.receivedChunks).toBe(1);

    // Process crashed and restarted: same job, chunk 0 still durable.
    const resumed = await beginLocalInitialSyncJob({
      pairingSessionId: started.pairingSessionId,
      installationId,
      manifest: started.manifest,
    });
    expect(resumed).toMatchObject({ ok: true, jobId: begun.jobId, resumed: true });
    if (!resumed.ok) return;
    expect(resumed.missing).not.toContain(0);
    expect(resumed.missing.length).toBe(started.manifest.chunkCount - 1);

    const stagedDuplicate = await stageLocalInitialSyncChunk({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
      index: 0,
      dataBase64: firstChunk.dataBase64,
    });
    expect(stagedDuplicate).toMatchObject({ ok: true, duplicate: true });
    if (!stagedDuplicate.ok) return;
    expect(stagedDuplicate.progress.receivedChunks).toBe(1);

    for (const index of [...resumed.missing]) {
      // Fetch the next missing chunk from the cloud database, then come back
      // to the desktop database to persist it.
      await switchDatabase(serverDb);
      const chunk = await getPairingInitialSyncChunk({
        code: issued.code,
        clientIp: "127.0.0.1",
        deviceName,
        installationId,
        pairingSessionId: started.pairingSessionId,
        jobId: started.jobId,
        index,
      });
      expect(chunk.ok).toBe(true);
      if (!chunk.ok) return;
      await switchDatabase(localDb);
      const staged = await stageLocalInitialSyncChunk({
        jobId: begun.jobId,
        pairingSessionId: started.pairingSessionId,
        installationId,
        index,
        dataBase64: chunk.dataBase64,
      });
      expect(staged.ok).toBe(true);
    }
    const ready = await getLocalInitialSyncResume({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
    });
    expect(ready.ok && ready.missing).toEqual([]);
    expect(ready.ok && ready.progress.receivedChunks).toBe(started.manifest.chunkCount);

    // Apply is one existing transaction and is idempotent on retry.
    const applied = await applyLocalInitialSyncJob({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
      remoteUrl: "https://cloud.example.test",
      cloudInstallationId: installationId,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.alreadyApplied).toBe(false);
    expect(applied.applied.businessId).toBe(created.businessId);
    const retried = await applyLocalInitialSyncJob({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
      remoteUrl: "https://cloud.example.test",
      cloudInstallationId: installationId,
    });
    expect(retried).toMatchObject({ ok: true, alreadyApplied: true });

    // Cloud terminal acknowledgement after local apply: applied, idempotent,
    // uncancellable, non-resumable, and still bound to the installation/session.
    await switchDatabase(serverDb);
    const acked = await acknowledgePairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(acked.ok).toBe(true);
    if (!acked.ok) return;
    expect(acked.progress.state).toBe("applied");
    const ackedAgain = await acknowledgePairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(ackedAgain.ok).toBe(true);
    if (ackedAgain.ok) expect(ackedAgain.progress.state).toBe("applied");
    const statusAfterAck = await getPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(statusAfterAck.ok && statusAfterAck.progress.state).toBe("applied");
    const cancelAfterAck = await cancelPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(cancelAfterAck).toEqual({ ok: false, error: "initial_sync_job_closed" });
    const resumeAfterAck = await startPairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId,
      maxSnapshotVersion: 7,
      chunkSize: 1024,
    });
    expect(resumeAfterAck).toEqual({ ok: false, error: "initial_sync_job_closed" });
    const wrongInstallationAck = await acknowledgePairingInitialSyncJob({
      code: issued.code,
      clientIp: "127.0.0.1",
      deviceName,
      installationId: `${installationId}-other`,
      pairingSessionId: started.pairingSessionId,
      jobId: started.jobId,
    });
    expect(wrongInstallationAck).toEqual({ ok: false, error: "pairing_session_mismatch" });
    await switchDatabase(localDb);

    const finalized = await finalizeLocalInitialSyncJob({
      jobId: begun.jobId,
      pairingSessionId: started.pairingSessionId,
      installationId,
      identityComplete: true,
      incrementalComplete: true,
      evidence: {
        verified: {},
        identityBlocked: false,
        credentialsMissing: 0,
        pendingOutbox: 0,
        deferredEvents: 0,
        deadLetters: 0,
        masterConflicts: 0,
        checksumMismatch: false,
        cloudAcknowledged: true,
      },
    });
    expect(finalized.ok).toBe(true);
    if (!finalized.ok) return;
    expect(finalized.state).toBe("blocked");
    expect(finalized.progress.percent).toBeLessThanOrEqual(99);
    expect(finalized.progress.fullySynced).toBe(false);
    expect(finalized.blockers).toEqual(
      expect.arrayContaining([
        "class_unverifiable:tenant_branch",
        "class_unverifiable:customers_crm",
        "class_unverifiable:menu_catalogue",
      ]),
    );
  });
});
