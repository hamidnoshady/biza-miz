import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const startPairingInitialSyncJob = vi.hoisted(() => vi.fn());
const getPairingInitialSyncJob = vi.hoisted(() => vi.fn());
const getPairingInitialSyncChunk = vi.hoisted(() => vi.fn());
const cancelPairingInitialSyncJob = vi.hoisted(() => vi.fn());
const acknowledgePairingInitialSyncJob = vi.hoisted(() => vi.fn());
const checkRateLimit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/pairing-initial-sync", () => ({
  startPairingInitialSyncJob,
  getPairingInitialSyncJob,
  getPairingInitialSyncChunk,
  cancelPairingInitialSyncJob,
  acknowledgePairingInitialSyncJob,
}));
vi.mock("@/lib/rate-limit", () => ({
  clientIpFrom: () => "203.0.113.9",
  checkRateLimit,
}));

const { POST } = await import("./route");

function request(body: unknown): NextRequest {
  return new NextRequest("https://biz.example.test/api/pairing/initial-sync", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("POST /api/pairing/initial-sync", () => {
  beforeEach(() => {
    startPairingInitialSyncJob.mockReset();
    getPairingInitialSyncJob.mockReset();
    getPairingInitialSyncChunk.mockReset();
    cancelPairingInitialSyncJob.mockReset();
    acknowledgePairingInitialSyncJob.mockReset();
    checkRateLimit.mockReset();
    checkRateLimit.mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  });

  it("rejects malformed bodies, unknown actions and missing credentials without calling the service", async () => {
    expect((await POST(request("not json"))).status).toBe(400);
    expect((await POST(request({ action: "start" }))).status).toBe(400);
    expect((await POST(request({ action: "nope", code: "AAAA-BBBB-CCCC" }))).status).toBe(400);
    expect(startPairingInitialSyncJob).not.toHaveBeenCalled();
  });

  it("starts a job with the parsed capability and answers no-store", async () => {
    startPairingInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      jobId: "job-1",
      traceId: "trace-1",
      pairingSessionId: "session-1",
      resumed: false,
      manifest: { chunkCount: 1, chunks: [] },
      progress: { percent: 10, indeterminate: true },
    });
    const response = await POST(
      request({
        action: "start",
        code: "AAAA-BBBB-CCCC",
        deviceName: "Till 1",
        installationId: "install-12345678",
        maxSnapshotVersion: 7,
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(startPairingInitialSyncJob).toHaveBeenCalledWith({
      code: "AAAA-BBBB-CCCC",
      clientIp: "203.0.113.9",
      deviceName: "Till 1",
      installationId: "install-12345678",
      maxSnapshotVersion: 7,
    });
  });

  it("requires a session and job id for status and passes a validated chunk index", async () => {
    expect(
      (await POST(request({ action: "status", code: "AAAA-BBBB-CCCC", jobId: "job-1" }))).status,
    ).toBe(400);
    getPairingInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      manifest: { chunkCount: 1 },
      progress: { percent: 10 },
    });
    const status = await POST(
      request({
        action: "status",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(status.status).toBe(200);
    expect(status.headers.get("cache-control")).toBe("no-store");

    expect(
      (
        await POST(
          request({
            action: "chunk",
            code: "AAAA-BBBB-CCCC",
            pairingSessionId: "session-1",
            jobId: "job-1",
            index: -1,
          }),
        )
      ).status,
    ).toBe(400);
    getPairingInitialSyncChunk.mockResolvedValueOnce({
      ok: true,
      index: 1,
      sha256: "a".repeat(64),
      byteLength: 4,
      dataBase64: "YWJjZA==",
      duplicate: false,
      progress: { percent: 50 },
    });
    const chunk = await POST(
      request({
        action: "chunk",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
        index: 1,
      }),
    );
    expect(chunk.status).toBe(200);
    expect(chunk.headers.get("cache-control")).toBe("no-store");
    expect(getPairingInitialSyncChunk).toHaveBeenCalledWith({
      code: "AAAA-BBBB-CCCC",
      clientIp: "203.0.113.9",
      deviceName: "Windows Bizamiz",
      installationId: null,
      pairingSessionId: "session-1",
      jobId: "job-1",
      index: 1,
    });
  });

  it("cancels by session/job id and maps a closed job to 409", async () => {
    cancelPairingInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      progress: { state: "cancelled", percent: 20, indeterminate: true },
    });
    const cancelled = await POST(
      request({
        action: "cancel",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.headers.get("cache-control")).toBe("no-store");
    expect(await cancelled.json()).toMatchObject({
      ok: true,
      progress: { state: "cancelled" },
    });
    cancelPairingInitialSyncJob.mockResolvedValueOnce({
      ok: false,
      error: "initial_sync_job_closed",
    });
    const closed = await POST(
      request({
        action: "cancel",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(closed.status).toBe(409);
  });

  it("acknowledges a job by session/job id and maps incomplete or closed jobs to 409", async () => {
    acknowledgePairingInitialSyncJob.mockResolvedValueOnce({
      ok: true,
      progress: { state: "applied", percent: 60, indeterminate: true },
    });
    const acked = await POST(
      request({
        action: "ack",
        code: "AAAA-BBBB-CCCC",
        deviceName: "Till 1",
        installationId: "install-12345678",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(acked.status).toBe(200);
    expect(acked.headers.get("cache-control")).toBe("no-store");
    expect(await acked.json()).toMatchObject({ ok: true, progress: { state: "applied" } });
    expect(acknowledgePairingInitialSyncJob).toHaveBeenCalledWith({
      code: "AAAA-BBBB-CCCC",
      clientIp: "203.0.113.9",
      deviceName: "Till 1",
      installationId: "install-12345678",
      pairingSessionId: "session-1",
      jobId: "job-1",
    });

    acknowledgePairingInitialSyncJob.mockResolvedValueOnce({
      ok: false,
      error: "initial_sync_job_incomplete",
    });
    const incomplete = await POST(
      request({
        action: "ack",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(incomplete.status).toBe(409);
    expect(await incomplete.json()).toEqual({ error: "initial_sync_job_incomplete" });

    acknowledgePairingInitialSyncJob.mockResolvedValueOnce({
      ok: false,
      error: "initial_sync_job_closed",
    });
    const closed = await POST(
      request({
        action: "ack",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(closed.status).toBe(409);
  });

  it("keeps the strict 20/min credential budget on non-chunk actions and answers 429 with Retry-After", async () => {
    startPairingInitialSyncJob.mockResolvedValue({
      ok: true,
      jobId: "job-1",
      pairingSessionId: "session-1",
      manifest: { chunkCount: 30, chunks: [] },
      progress: { percent: 10 },
    });
    const started = await POST(request({ action: "start", code: "AAAA-BBBB-CCCC" }));
    expect(started.status).toBe(200);
    expect(checkRateLimit).toHaveBeenLastCalledWith(
      expect.any(Map),
      "initial-sync-auth-ip:203.0.113.9",
      20,
      60_000,
      expect.any(Number),
    );

    checkRateLimit.mockResolvedValueOnce({ allowed: false, retryAfterMs: 15_400 });
    const limited = await POST(request({ action: "start", code: "AAAA-BBBB-CCCC" }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("16");
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect(await limited.json()).toEqual({ error: "rate_limited" });
    expect(startPairingInitialSyncJob).toHaveBeenCalledTimes(1);

    getPairingInitialSyncJob.mockResolvedValue({
      ok: true,
      manifest: { chunkCount: 30, chunks: [] },
      progress: { percent: 10 },
    });
    const status = await POST(
      request({
        action: "status",
        code: "AAAA-BBBB-CCCC",
        pairingSessionId: "session-1",
        jobId: "job-1",
      }),
    );
    expect(status.status).toBe(200);
    expect(checkRateLimit).toHaveBeenLastCalledWith(
      expect.any(Map),
      "initial-sync-auth-ip:203.0.113.9",
      20,
      60_000,
      expect.any(Number),
    );
  });

  it("lets more than 20 chunk requests through without spending the credential budget", async () => {
    getPairingInitialSyncChunk.mockResolvedValue({
      ok: true,
      index: 0,
      sha256: "a".repeat(64),
      byteLength: 4,
      dataBase64: "YWJjZA==",
      duplicate: false,
      progress: { percent: 50 },
    });
    for (let index = 0; index < 25; index += 1) {
      const response = await POST(
        request({
          action: "chunk",
          code: "AAAA-BBBB-CCCC",
          pairingSessionId: "session-1",
          jobId: "job-1",
          index,
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect(getPairingInitialSyncChunk).toHaveBeenCalledTimes(25);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });

  it.each([
    ["code_not_found", 404],
    ["pairing_session_mismatch", 403],
    ["chunk_conflict", 409],
    ["chunk_out_of_range", 400],
    ["snapshot_checksum_mismatch", 502],
  ])("maps %s to HTTP %i", async (error, status) => {
    startPairingInitialSyncJob.mockResolvedValueOnce({ ok: false, error });
    const response = await POST(request({ action: "start", code: "AAAA-BBBB-CCCC" }));
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  });
});
