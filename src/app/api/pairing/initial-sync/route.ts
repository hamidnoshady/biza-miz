import { NextRequest, NextResponse } from "next/server";
import {
  acknowledgePairingInitialSyncJob,
  cancelPairingInitialSyncJob,
  getPairingInitialSyncChunk,
  getPairingInitialSyncJob,
  startPairingInitialSyncJob,
  type InitialSyncError,
} from "@/lib/pairing-initial-sync";
import {
  checkRateLimit,
  clientIpFrom,
  type RateLimitEntry,
} from "@/lib/rate-limit";

/**
 * Issue #1115 P0 — cloud protocol for the durable measured initial sync job.
 *
 * Public on the same terms as `/api/pairing/redeem`: the unpaired desktop has
 * no session and the one-time pairing code plus installation id is the
 * credential. Responses carry snapshot bytes only one verified chunk at a
 * time and are never cacheable.
 */
/**
 * The middleware path bucket is sized for chunk downloads (one request per
 * chunk). Every other action still presents the one-time pairing code without
 * a session, so it keeps the strict 20/min per-IP credential budget — with
 * its own durable key so it cannot collide with the middleware's `ip:` bucket.
 */
const INITIAL_SYNC_AUTH_IP_LIMIT = 20;
const INITIAL_SYNC_AUTH_IP_WINDOW_MS = 60_000;
const initialSyncAuthLimits = new Map<string, RateLimitEntry>();

function rateLimited(retryAfterMs: number): NextResponse {
  const response = NextResponse.json({ error: "rate_limited" }, { status: 429 });
  response.headers.set("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const STATUS_BY_ERROR: Record<InitialSyncError, number> = {
  bad_request: 400,
  code_not_found: 404,
  code_expired: 410,
  code_already_redeemed: 409,
  code_revoked: 410,
  pairing_payment_routing_unsupported: 409,
  pairing_session_unavailable: 409,
  pairing_requires_newer_client: 409,
  pairing_session_mismatch: 403,
  initial_sync_job_not_found: 404,
  initial_sync_job_conflict: 409,
  initial_sync_job_closed: 409,
  initial_sync_job_incomplete: 409,
  snapshot_checksum_mismatch: 502,
  chunk_out_of_range: 400,
  chunk_checksum_mismatch: 502,
  chunk_conflict: 409,
};

function clientIp(request: NextRequest): string | null {
  const ip = clientIpFrom(request.headers, 0);
  if (ip !== "unknown") return ip;
  return (request as unknown as { ip?: string }).ip ?? null;
}

function errorResponse(error: InitialSyncError) {
  return NextResponse.json({ error }, { status: STATUS_BY_ERROR[error] ?? 400 });
}

function noStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(request: NextRequest) {
  let body: {
    action?: unknown;
    code?: unknown;
    deviceName?: unknown;
    installationId?: unknown;
    pairingSessionId?: unknown;
    jobId?: unknown;
    index?: unknown;
    maxSnapshotVersion?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return errorResponse("bad_request");
  }
  const action = typeof body.action === "string" ? body.action : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!["start", "status", "chunk", "cancel", "ack"].includes(action) || !code) {
    return errorResponse("bad_request");
  }
  if (action !== "chunk") {
    const limited = await checkRateLimit(
      initialSyncAuthLimits,
      `initial-sync-auth-ip:${clientIp(request) ?? "unknown"}`,
      INITIAL_SYNC_AUTH_IP_LIMIT,
      INITIAL_SYNC_AUTH_IP_WINDOW_MS,
      Date.now(),
    );
    if (!limited.allowed) return rateLimited(limited.retryAfterMs);
  }
  const deviceName =
    typeof body.deviceName === "string" && body.deviceName.trim()
      ? body.deviceName
      : "Windows Bizamiz";
  const installationId =
    typeof body.installationId === "string" ? body.installationId : null;
  const maxSnapshotVersion =
    typeof body.maxSnapshotVersion === "number" &&
    Number.isInteger(body.maxSnapshotVersion)
      ? body.maxSnapshotVersion
      : undefined;

  if (action === "start") {
    const result = await startPairingInitialSyncJob({
      code,
      clientIp: clientIp(request),
      deviceName,
      installationId,
      maxSnapshotVersion,
    });
    if (!result.ok) return errorResponse(result.error);
    return noStore(NextResponse.json(result));
  }

  const pairingSessionId =
    typeof body.pairingSessionId === "string" ? body.pairingSessionId : "";
  const jobId = typeof body.jobId === "string" ? body.jobId : "";
  if (!pairingSessionId || !jobId) return errorResponse("bad_request");

  if (action === "status") {
    const result = await getPairingInitialSyncJob({
      code,
      clientIp: clientIp(request),
      deviceName,
      installationId,
      pairingSessionId,
      jobId,
    });
    if (!result.ok) return errorResponse(result.error);
    return noStore(NextResponse.json(result));
  }

  if (action === "ack") {
    const result = await acknowledgePairingInitialSyncJob({
      code,
      clientIp: clientIp(request),
      deviceName,
      installationId,
      pairingSessionId,
      jobId,
    });
    if (!result.ok) return errorResponse(result.error);
    return noStore(NextResponse.json(result));
  }

  if (action === "cancel") {
    const result = await cancelPairingInitialSyncJob({
      code,
      clientIp: clientIp(request),
      deviceName,
      installationId,
      pairingSessionId,
      jobId,
    });
    if (!result.ok) return errorResponse(result.error);
    return noStore(NextResponse.json(result));
  }

  if (typeof body.index !== "number" || !Number.isInteger(body.index) || body.index < 0) {
    return errorResponse("bad_request");
  }
  const result = await getPairingInitialSyncChunk({
    code,
    clientIp: clientIp(request),
    deviceName,
    installationId,
    pairingSessionId,
    jobId,
    index: body.index,
  });
  if (!result.ok) return errorResponse(result.error);
  return noStore(NextResponse.json(result));
}
