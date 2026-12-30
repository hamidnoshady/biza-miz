/**
 * Desktop pairing orchestration for the durable initial-sync protocol.
 * DB services and the cloud are mocked here; the pure chunk/checksum/progress
 * rules have their own tests and the pairing SQL is exercised by integration
 * tests. These regressions pin the crash-resume request order, conflict
 * reporting and backward-compatible fallback to the legacy whole-snapshot flow.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const hasAnyUser = vi.hoisted(() => vi.fn());
const beginLocalInitialSyncJob = vi.hoisted(() => vi.fn());
const stageLocalInitialSyncChunk = vi.hoisted(() => vi.fn());
const applyLocalInitialSyncJob = vi.hoisted(() => vi.fn());
const finalizeLocalInitialSyncJob = vi.hoisted(() => vi.fn());
const measureLocalInitialSyncCoverage = vi.hoisted(() => vi.fn());
const applyPairingSnapshot = vi.hoisted(() => vi.fn());
const localInstallationId = vi.hoisted(() => vi.fn(() => "install-12345678"));
const publishDesktopBusinessIdentity = vi.hoisted(() => vi.fn());
const acknowledgePendingPairing = vi.hoisted(() => vi.fn());
const syncHybridLoginCredentials = vi.hoisted(() => vi.fn());
const createSession = vi.hoisted(() => vi.fn());
const signSession = vi.hoisted(() => vi.fn(async () => "signed-session"));
const validateSnapshot = vi.hoisted(() => vi.fn());

vi.mock("@/lib/setup-state", () => ({ hasAnyUser }));
vi.mock("@/lib/initial-sync-local", () => ({
  beginLocalInitialSyncJob,
  stageLocalInitialSyncChunk,
  applyLocalInitialSyncJob,
  finalizeLocalInitialSyncJob,
  measureLocalInitialSyncCoverage,
}));
vi.mock("@/lib/pairing-apply", () => ({ applyPairingSnapshot, localInstallationId }));
vi.mock("@/lib/desktop-identity-file", () => ({ publishDesktopBusinessIdentity }));
vi.mock("@/lib/server-sync", () => ({ acknowledgePendingPairing }));
vi.mock("@/lib/iam/login-credential-sync", () => ({ syncHybridLoginCredentials }));
vi.mock("@/lib/employee-service", () => ({ createSession }));
vi.mock("@/lib/auth", () => ({
  SESSION_COOKIE: "session",
  sessionCookieOptions: () => ({}),
  signSession,
}));
vi.mock("@/lib/db", () => ({ withTenant: (_id: string, fn: () => Promise<unknown>) => fn() }));
vi.mock("@/lib/connection-code", () => ({
  classifyConnectionCode: () => "pairing_code",
  normalizeServerAddress: () => ({ ok: true, url: "https://cloud.example.test" }),
}));
vi.mock("@/lib/pairing-snapshot", () => ({
  answersCapability: () => true,
  DESKTOP_REDEEM_CAPABILITY: { maxSnapshotVersion: 7 },
  validateSnapshot: (value: unknown) => validateSnapshot(value),
}));

const { POST } = await import("./route");

const MANIFEST = {
  snapshotVersion: 7,
  snapshotSha256: "a".repeat(64),
  snapshotBytes: 300,
  snapshotRows: 10,
  chunkSize: 100,
  chunkCount: 3,
  chunks: [0, 1, 2].map((index) => ({
    index,
    offset: index * 100,
    length: 100,
    sha256: String(index + 1).repeat(64),
  })),
};

const APPLIED = {
  businessId: "11111111-1111-4111-8111-111111111111",
  businessSlug: "biz",
  businessSubdomain: "biz",
  locationId: "22222222-2222-4222-8222-222222222222",
  ownerUserId: "33333333-3333-4333-8333-333333333333",
  ownerName: "Owner",
  ownerPlatformUserId: null,
};

const CLEAN_EVIDENCE = {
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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function request(): NextRequest {
  return new NextRequest("http://localhost:3000/api/setup/pair", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      remoteUrl: "https://cloud.example.test",
      code: "AAAA-BBBB-CCCC",
    }),
  });
}

function primeCommonSuccess() {
  hasAnyUser.mockResolvedValue(false);
  acknowledgePendingPairing.mockResolvedValue({ status: "ok" });
  syncHybridLoginCredentials.mockResolvedValue({
    status: "healthy",
    pinMembersExpected: 2,
    pinMembersUsable: 2,
    pinMembersMissing: 0,
    missingIdentityBindings: 0,
    error: null,
  });
  measureLocalInitialSyncCoverage.mockResolvedValue({
    evidence: { ...CLEAN_EVIDENCE, cloudAcknowledged: true },
    identityComplete: true,
    incrementalComplete: true,
  });
  finalizeLocalInitialSyncJob.mockResolvedValue({
    ok: true,
    state: "blocked",
    blockers: ["class_unverifiable:menu_catalogue"],
    progress: { state: "blocked", percent: 99, indeterminate: false, fullySynced: false },
  });
  createSession.mockResolvedValue({ session: { id: "employee-session-1" } });
}

describe("POST /api/setup/pair — durable initial sync", () => {
  beforeEach(() => {
    for (const fn of [
      hasAnyUser,
      beginLocalInitialSyncJob,
      stageLocalInitialSyncChunk,
      applyLocalInitialSyncJob,
      finalizeLocalInitialSyncJob,
      measureLocalInitialSyncCoverage,
      applyPairingSnapshot,
      publishDesktopBusinessIdentity,
      acknowledgePendingPairing,
      syncHybridLoginCredentials,
      createSession,
      validateSnapshot,
      signSession,
    ]) {
      fn.mockReset();
    }
    localInstallationId.mockReturnValue("install-12345678");
    signSession.mockResolvedValue("signed-session");
    global.fetch = vi.fn();
  });

  it("resumes a crashed download by requesting only the missing chunk indices and finalizes measured progress", async () => {
    primeCommonSuccess();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, {
          jobId: "job-1",
          pairingSessionId: "session-1",
          manifest: MANIFEST,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { index: 1, dataBase64: "Yh==", sha256: "2".repeat(64) }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { index: 2, dataBase64: "Yw==", sha256: "3".repeat(64) }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, { ok: true, progress: { state: "applied", percent: 60 } }),
      );
    // Chunk 0 is already durable from before the crash.
    beginLocalInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      jobId: "local-job-2",
      resumed: true,
      manifest: MANIFEST,
      missing: [1, 2],
      progress: { percent: 20, state: "downloading" },
    });
    stageLocalInitialSyncChunk
      .mockResolvedValueOnce({
        ok: true,
        duplicate: false,
        missing: [2],
        progress: { percent: 40, state: "downloading" },
      })
      .mockResolvedValueOnce({
        ok: true,
        duplicate: false,
        missing: [],
        progress: { percent: 60, state: "downloading" },
      });
    applyLocalInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      alreadyApplied: false,
      applied: APPLIED,
      progress: { percent: 80, state: "applied" },
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: true,
      signedIn: true,
      initialSyncJobId: "job-1",
      initialSync: { state: "blocked", percent: 99, fullySynced: false },
    });

    // Exactly start, chunk 1, chunk 2, ack — never chunk 0 again and no legacy redeem.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const requestBodies = fetchMock.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(requestBodies.map((body) => [body.action, body.index])).toEqual([
      ["start", undefined],
      ["chunk", 1],
      ["chunk", 2],
      ["ack", undefined],
    ]);
    expect(requestBodies[3]).toMatchObject({
      action: "ack",
      code: "AAAA-BBBB-CCCC",
      pairingSessionId: "session-1",
      jobId: "job-1",
      installationId: "install-12345678",
    });
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).toBe("https://cloud.example.test/api/pairing/initial-sync");
    }
    expect(stageLocalInitialSyncChunk.mock.calls.map((call) => [call[0].jobId, call[0].index])).toEqual([
      ["local-job-2", 1],
      ["local-job-2", 2],
    ]);
    expect(applyLocalInitialSyncJob).toHaveBeenCalledWith({
      jobId: "local-job-2",
      pairingSessionId: "session-1",
      installationId: "install-12345678",
      remoteUrl: "https://cloud.example.test",
      cloudInstallationId: "install-12345678",
    });
    expect(measureLocalInitialSyncCoverage).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: APPLIED.businessId, cloudAcknowledged: true }),
    );
    expect(finalizeLocalInitialSyncJob).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: "local-job-2",
        pairingSessionId: "session-1",
        installationId: "install-12345678",
      }),
    );
  });

  it("stops on a conflicting chunk and never applies the snapshot", async () => {
    primeCommonSuccess();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, { jobId: "job-1", pairingSessionId: "session-1", manifest: MANIFEST }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { index: 0, dataBase64: "YQ==" }));
    beginLocalInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      jobId: "job-1",
      resumed: true,
      manifest: MANIFEST,
      missing: [0],
    });
    stageLocalInitialSyncChunk.mockResolvedValueOnce({ ok: false, error: "chunk_conflict" });

    const response = await POST(request());
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "chunk_conflict" });
    expect(applyLocalInitialSyncJob).not.toHaveBeenCalled();
    expect(applyPairingSnapshot).not.toHaveBeenCalled();
  });

  it("falls back to the legacy whole-snapshot redeem against an older cloud", async () => {
    primeCommonSuccess();
    validateSnapshot.mockReturnValue({ ok: true, snapshot: { version: 7 } });
    applyPairingSnapshot.mockResolvedValueOnce(APPLIED);
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(jsonResponse(404, {}))
      .mockResolvedValueOnce(
        jsonResponse(200, { snapshot: { version: 7 }, pairingSessionId: "legacy-session" }),
      );

    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.initialSyncJobId).toBeUndefined();
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://cloud.example.test/api/pairing/initial-sync",
    );
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      "https://cloud.example.test/api/pairing/redeem",
    );
    expect(applyPairingSnapshot).toHaveBeenCalledWith(
      { version: 7 },
      "https://cloud.example.test",
      { pairingSessionId: "legacy-session", installationId: "install-12345678" },
    );
    expect(finalizeLocalInitialSyncJob).not.toHaveBeenCalled();
  });

  it("falls back to legacy redeem when an older cloud middleware answers 401 unauthorized", async () => {
    primeCommonSuccess();
    validateSnapshot.mockReturnValue({ ok: true, snapshot: { version: 7 } });
    applyPairingSnapshot.mockResolvedValueOnce(APPLIED);
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { error: "unauthorized" }))
      .mockResolvedValueOnce(
        jsonResponse(200, { snapshot: { version: 7 }, pairingSessionId: "legacy-session" }),
      );

    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.initialSyncJobId).toBeUndefined();
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://cloud.example.test/api/pairing/initial-sync",
    );
    expect(String(fetchMock.mock.calls[1][0])).toBe(
      "https://cloud.example.test/api/pairing/redeem",
    );
    expect(applyPairingSnapshot).toHaveBeenCalledWith(
      { version: 7 },
      "https://cloud.example.test",
      { pairingSessionId: "legacy-session", installationId: "install-12345678" },
    );
  });

  it("reports a real pairing refusal on 401 instead of falling back", async () => {
    primeCommonSuccess();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: "pairing_session_mismatch" }));
    const response = await POST(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "pairing_session_mismatch" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not claim cloud acknowledgement when the terminal ack fails after local apply", async () => {
    primeCommonSuccess();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(200, { jobId: "job-1", pairingSessionId: "session-1", manifest: MANIFEST }),
      )
      .mockResolvedValueOnce(jsonResponse(503, { error: "unavailable" }));
    beginLocalInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      jobId: "job-1",
      resumed: false,
      manifest: MANIFEST,
      missing: [],
      progress: { percent: 20, state: "downloading" },
    });
    applyLocalInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      alreadyApplied: false,
      applied: APPLIED,
      progress: { percent: 80, state: "applied" },
    });

    const response = await POST(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(measureLocalInitialSyncCoverage).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: APPLIED.businessId, cloudAcknowledged: false }),
    );
    expect(finalizeLocalInitialSyncJob).toHaveBeenCalledWith(
      expect.objectContaining({ jobId: "job-1" }),
    );
  });

  it("reports a start-time code refusal instead of falling back", async () => {
    primeCommonSuccess();
    const fetchMock = global.fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: "code_not_found" }));
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "code_not_found" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
