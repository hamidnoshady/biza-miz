import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE, sessionCookieOptions, signSession } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { createSession } from "@/lib/employee-service";
import {
  classifyConnectionCode,
  normalizeServerAddress,
} from "@/lib/connection-code";
import { syncHybridLoginCredentials } from "@/lib/iam/login-credential-sync";
import { applyPairingSnapshot, localInstallationId, type AppliedSnapshot } from "@/lib/pairing-apply";
import {
  answersCapability,
  DESKTOP_REDEEM_CAPABILITY,
  validateSnapshot,
} from "@/lib/pairing-snapshot";
import { hasAnyUser } from "@/lib/setup-state";
import { acknowledgePendingPairing } from "@/lib/server-sync";
import { publishDesktopBusinessIdentity } from "@/lib/desktop-identity-file";
import {
  applyLocalInitialSyncJob,
  beginLocalInitialSyncJob,
  finalizeLocalInitialSyncJob,
  measureLocalInitialSyncCoverage,
  stageLocalInitialSyncChunk,
  type LocalInitialSyncError,
} from "@/lib/initial-sync-local";
import {
  validateInitialSyncManifest,
  type InitialSyncManifest,
} from "@/lib/initial-sync-job";

/** How long to wait on the online server before calling it unreachable. */
const REDEEM_TIMEOUT_MS = 30_000;

/**
 * Where to redeem, in order.
 *
 * The host-neutral path first, because that is the one that answers on the
 * business origin an owner copies out of their address bar; the original
 * /api/platform path second, so this desktop build still pairs against a cloud
 * server that predates it. See src/lib/pairing-redeem.ts.
 */
const REDEEM_PATHS = ["/api/pairing/redeem", "/api/platform/pairing/redeem"];

const PASSTHROUGH_ERRORS = new Set([
  "code_not_found",
  "code_expired",
  "code_already_redeemed",
  "code_revoked",
  "pairing_payment_routing_unsupported",
  "pairing_session_unavailable",
  "pairing_session_mismatch",
  "pairing_requires_newer_client",
  "bad_request",
  "initial_sync_job_conflict",
  "initial_sync_job_not_found",
  "initial_sync_job_closed",
  "initial_sync_job_incomplete",
  "chunk_conflict",
  "snapshot_checksum_mismatch",
  "chunk_checksum_mismatch",
  "chunk_out_of_range",
]);

const LOCAL_INITIAL_SYNC_PATHS = "/api/pairing/initial-sync";

type ChunkedAttempt =
  | { kind: "fallback" }
  | { kind: "error"; status: number; body: { error: string } }
  | {
      kind: "applied";
      applied: AppliedSnapshot;
      pairingSessionId: string;
      jobId: string;
      localJobId: string;
      cloudAcknowledged: boolean;
    };

function localSyncFailure(error: LocalInitialSyncError): ChunkedAttempt {
  const status =
    error === "initial_sync_job_conflict" ||
    error === "chunk_conflict" ||
    error === "initial_sync_job_closed"
      ? 409
      : error === "chunk_out_of_range" || error === "bad_request"
        ? 400
        : 502;
  return { kind: "error", status, body: { error } };
}

async function postInitialSync(
  remoteUrl: string,
  body: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${remoteUrl}${LOCAL_INITIAL_SYNC_PATHS}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
  });
}

/**
 * Chunked/resumable pairing against a cloud that serves the initial-sync job
 * protocol. Returns `fallback` only for an old cloud — a missing route
 * (404/405) or the old middleware's unauthenticated 401 — without a pairing
 * refusal, keeping the legacy whole-snapshot redeem path intact.
 */
async function tryChunkedInitialSync(
  remoteUrl: string,
  code: string,
  installationId: string,
  deviceName: string,
): Promise<ChunkedAttempt> {
  const base = { code, deviceName, installationId };
  let startResponse: Response;
  try {
    startResponse = await postInitialSync(remoteUrl, {
      action: "start",
      ...base,
      ...DESKTOP_REDEEM_CAPABILITY,
    });
  } catch {
    return { kind: "error", status: 502, body: { error: "remote_unreachable" } };
  }
  const startPayload = (await startResponse.json().catch(() => ({}))) as {
    error?: unknown;
    jobId?: unknown;
    pairingSessionId?: unknown;
    manifest?: unknown;
  };
  if (typeof startPayload.error === "string" && PASSTHROUGH_ERRORS.has(startPayload.error)) {
    return { kind: "error", status: startResponse.status, body: { error: startPayload.error } };
  }
  // Older clouds predate this route: either 404/405 or, because middleware did
  // not know the path was public, 401 {"error":"unauthorized"}. Both must fall
  // back to the legacy whole-snapshot redeem path.
  if (
    startResponse.status === 404 ||
    startResponse.status === 405 ||
    startResponse.status === 401
  ) {
    return { kind: "fallback" };
  }
  if (!startResponse.ok) {
    return { kind: "error", status: 502, body: { error: "remote_unreachable" } };
  }
  if (
    typeof startPayload.jobId !== "string" ||
    typeof startPayload.pairingSessionId !== "string" ||
    !startPayload.manifest ||
    typeof startPayload.manifest !== "object"
  ) {
    return { kind: "error", status: 502, body: { error: "remote_unreachable" } };
  }
  const pairingSessionId = startPayload.pairingSessionId;
  const jobId = startPayload.jobId;
  const checkedManifest = validateInitialSyncManifest(startPayload.manifest);
  if (!checkedManifest.ok) {
    return { kind: "error", status: 502, body: { error: "snapshot_invalid" } };
  }
  let manifest: InitialSyncManifest = checkedManifest.manifest;
  const begun = await beginLocalInitialSyncJob({
    pairingSessionId,
    installationId,
    manifest,
  });
  if (!begun.ok) return localSyncFailure(begun.error);
  // Cloud and desktop job rows have independent IDs: remote chunk/ack calls
  // use `jobId`, while local staging/apply/finalization use `localJobId`.
  const localJobId = begun.jobId;
  manifest = begun.manifest;

  let missing = begun.missing;
  const maxRequests = manifest.chunkCount + 2;
  for (let requests = 0; missing.length > 0 && requests < maxRequests; requests += 1) {
    const index = missing[0];
    let chunkResponse: Response;
    try {
      chunkResponse = await postInitialSync(remoteUrl, {
        action: "chunk",
        ...base,
        pairingSessionId,
        jobId,
        index,
      });
    } catch {
      return { kind: "error", status: 502, body: { error: "remote_unreachable" } };
    }
    const chunkPayload = (await chunkResponse.json().catch(() => ({}))) as {
      error?: unknown;
      dataBase64?: unknown;
    };
    if (!chunkResponse.ok) {
      if (typeof chunkPayload.error === "string" && PASSTHROUGH_ERRORS.has(chunkPayload.error)) {
        return { kind: "error", status: chunkResponse.status, body: { error: chunkPayload.error } };
      }
      return { kind: "error", status: 502, body: { error: "remote_unreachable" } };
    }
    if (typeof chunkPayload.dataBase64 !== "string") {
      return { kind: "error", status: 502, body: { error: "snapshot_checksum_mismatch" } };
    }
    const staged = await stageLocalInitialSyncChunk({
      jobId: localJobId,
      pairingSessionId,
      installationId,
      index,
      dataBase64: chunkPayload.dataBase64,
    });
    if (!staged.ok) return localSyncFailure(staged.error);
    missing = staged.missing;
  }
  if (missing.length > 0) return localSyncFailure("chunks_incomplete");
  if (await hasAnyUser()) {
    return { kind: "error", status: 409, body: { error: "already_initialized" } };
  }
  const applied = await applyLocalInitialSyncJob({
    jobId: localJobId,
    pairingSessionId,
    installationId,
    remoteUrl,
    cloudInstallationId: installationId,
  });
  if (!applied.ok) return localSyncFailure(applied.error);
  // The local snapshot transaction committed; acknowledge the cloud job so it
  // leaves downloading and becomes terminal/uncancellable. A failed ack is not
  // allowed to report false cloud acknowledgement to local finalization.
  let cloudAcknowledged = false;
  try {
    const ackResponse = await postInitialSync(remoteUrl, {
      action: "ack",
      ...base,
      pairingSessionId,
      jobId,
    });
    await ackResponse.json().catch(() => ({}));
    cloudAcknowledged = ackResponse.ok;
  } catch {
    cloudAcknowledged = false;
  }
  return {
    kind: "applied",
    applied: applied.applied,
    pairingSessionId,
    jobId,
    localJobId,
    cloudAcknowledged,
  };
}

/**
 * First-run pairing: claim an existing online business on this install.
 *
 * Public for the same reason /api/setup/bootstrap is — the database is empty,
 * so there is no session to require and no tenant to scope to. It refuses the
 * moment any user exists, which is what stops it being a way to overwrite a
 * working install.
 *
 * Everything happens server-side rather than in the browser: the snapshot
 * carries credential hashes, and routing it through the browser would put them
 * in a place they have no business being.
 */
export async function POST(request: NextRequest) {
  if (await hasAnyUser()) {
    return NextResponse.json({ error: "already_initialized" }, { status: 409 });
  }

  let body: { remoteUrl?: string; code?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const code = body.code?.trim() ?? "";
  // The address is accepted in whatever form it was copied — a bare hostname,
  // a full dashboard URL with a path, Persian digits from a Persian keyboard —
  // because the natural gesture is to copy the address bar of the cloud
  // account the owner is signed into. See connection-code.ts.
  const address = normalizeServerAddress(body.remoteUrl ?? "");
  if (!address.ok) {
    return NextResponse.json(
      {
        error:
          address.error === "missing_address"
            ? "missing_fields"
            : "invalid_url",
      },
      { status: 400 },
    );
  }
  const remoteUrl = address.url;
  if (!code)
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });

  // Name the credential mix-up before spending a round trip on it: the owner
  // who pastes a `POS1-…` server-sync token here has been told, until now,
  // only that their "code is not valid".
  const kind = classifyConnectionCode(code);
  if (kind !== "pairing_code") {
    return NextResponse.json({ error: `code_${kind}` }, { status: 400 });
  }

  // Try the host-neutral URL, then the legacy one. A 404/405 means *this
  // server* does not serve that path (an older cloud build), which is the only
  // condition worth falling back on — a real redemption failure comes back as
  // one of the PASSTHROUGH_ERRORS and is reported as itself.
  const installationId = localInstallationId();
  const deviceName = process.env.DESKTOP_DEVICE_NAME || "Windows Bizamiz";
  let applied: AppliedSnapshot | null = null;
  let pairingSessionId: string | undefined;
  let initialSyncJobId: string | undefined;
  let localInitialSyncJobId: string | undefined;
  let initialSyncCloudAcknowledged: boolean | undefined;

  // Measured, resumable chunked protocol first. It supersedes the whole
  // snapshot transfer when the cloud serves it; old clouds fall back below.
  const chunked = await tryChunkedInitialSync(
    remoteUrl,
    code,
    installationId,
    deviceName,
  );
  if (chunked.kind === "error") {
    return NextResponse.json(chunked.body, { status: chunked.status });
  }
  if (chunked.kind === "applied") {
    applied = chunked.applied;
    pairingSessionId = chunked.pairingSessionId;
    initialSyncJobId = chunked.jobId;
    localInitialSyncJobId = chunked.localJobId;
    initialSyncCloudAcknowledged = chunked.cloudAcknowledged;
  }

  if (!applied) {
    let remoteResponse: Response | null = null;
    let payload: {
      snapshot?: unknown;
      pairingSessionId?: unknown;
      error?: string;
    } = {};
    for (const path of REDEEM_PATHS) {
      try {
        remoteResponse = await fetch(`${remoteUrl}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code,
            deviceName,
            installationId,
            ...DESKTOP_REDEEM_CAPABILITY,
          }),
          signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
        });
      } catch {
        return NextResponse.json(
          { error: "remote_unreachable" },
          { status: 502 },
        );
      }
      payload = (await remoteResponse.json().catch(() => ({}))) as {
        snapshot?: unknown;
        pairingSessionId?: unknown;
        error?: string;
      };
      if (remoteResponse.status !== 404 && remoteResponse.status !== 405) break;
      // A 404 carrying a redemption error is the *code* not being found, not the
      // route — stop and report it rather than retrying against the legacy path.
      if (payload.error && PASSTHROUGH_ERRORS.has(payload.error)) break;
    }

    if (!remoteResponse)
      return NextResponse.json({ error: "remote_unreachable" }, { status: 502 });

    if (!remoteResponse.ok) {
      if (payload.error && PASSTHROUGH_ERRORS.has(payload.error)) {
        return NextResponse.json(
          { error: payload.error },
          { status: remoteResponse.status },
        );
      }
      return NextResponse.json({ error: "remote_unreachable" }, { status: 502 });
    }

    const validation = validateSnapshot(payload.snapshot);
    if (!validation.ok) {
      return NextResponse.json({ error: "snapshot_invalid" }, { status: 502 });
    }
    // Checked before anything is written: an older cloud would restore archived
    // and contra accounts as if they were ordinary active ones.
    if (!answersCapability(validation.snapshot.version)) {
      return NextResponse.json({ error: "server_predates_account_state" }, { status: 502 });
    }

    // Re-checked immediately before the write: the hasAnyUser() at the top is a
    // fast rejection, but the redeem round trip above takes seconds, and
    // applying into a non-empty database would violate the primary keys the
    // snapshot carries.
    if (await hasAnyUser()) {
      return NextResponse.json({ error: "already_initialized" }, { status: 409 });
    }

    pairingSessionId =
      typeof payload.pairingSessionId === "string"
        ? payload.pairingSessionId
        : undefined;
    applied = await applyPairingSnapshot(validation.snapshot, remoteUrl, {
      pairingSessionId,
      installationId,
    });
  }
  // #1572 — this backend now holds the business, so it is the authority on the
  // saved profile's identity. It publishes a non-secret file beside its own
  // config, and the desktop shell reads it on the next launch. The renderer is
  // not told the tenant id and cannot report one; a browser has no identity
  // path and this is a no-op.
  publishDesktopBusinessIdentity({
    businessId: applied.businessId,
    businessSubdomain: applied.businessSubdomain,
    cloudOrigin: new URL(remoteUrl).origin,
  });

  // The cloud credential intentionally remains pending until this point.
  // `acknowledgePendingPairing` also promotes the stored local config to
  // enabled only after the cloud confirms the committed snapshot. If the
  // response is lost it leaves the durable recovery metadata intact for the
  // normal sync tick to retry; it never strands this newly-created business.
  const acknowledgement = pairingSessionId
    ? await acknowledgePendingPairing(applied.businessId)
    : { status: "skipped" as const };
  const activationPending =
    pairingSessionId !== undefined && acknowledgement.status !== "ok";

  // First-run credential convergence, before pairing is considered complete.
  //
  // The pairing snapshot carries membership metadata only; staff PINs and the
  // replicated password/MFA identities travel on `/api/iam/login-credentials`.
  // Without this call the first login after pairing could show only the owner
  // created during setup while cloud PIN staff sit credential-less locally,
  // waiting for a background tick. So the credential stage runs here, inside
  // the pairing request, and its outcome is returned to the wizard and stored
  // durably. If the cloud is momentarily unavailable the owner stays usable
  // and the state is `degraded`/`pending` with a retry (manual sync), never a
  // silent claim that pairing fully converged.
  const credentialSync = await syncHybridLoginCredentials(applied.businessId).catch(
    (error: unknown) => ({
      status: "degraded" as const,
      pinMembersExpected: 0,
      pinMembersUsable: 0,
      pinMembersMissing: 0,
      missingIdentityBindings: 0,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  const identitySyncPending = credentialSync.status !== "healthy";

  // Durable initial-sync job verification: finalize only from measured local
  // evidence, never from the fact that pairing applied. Percent stays capped
  // at 99 with blockers listed until every required class can be verified.
  let initialSync: unknown = undefined;
  if (localInitialSyncJobId && pairingSessionId) {
    const measured = await measureLocalInitialSyncCoverage({
      businessId: applied.businessId,
      cloudAcknowledged:
        acknowledgement.status === "ok" && initialSyncCloudAcknowledged !== false,
      credentialSync,
    }).catch((error: unknown) => {
      console.error(
        "initial sync evidence collection failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      return null;
    });
    if (measured) {
      const finalized = await finalizeLocalInitialSyncJob({
        jobId: localInitialSyncJobId,
        pairingSessionId,
        installationId,
        evidence: measured.evidence,
        identityComplete: measured.identityComplete,
        incrementalComplete: measured.incrementalComplete,
      });
      initialSync = finalized.ok
        ? finalized.progress
        : { error: finalized.error };
    }
  }

  // The Owner's first session on this install is revocable like every other
  // (#854 follow-up, third pass): a local `employee_sessions` row with
  // `login_method = 'setup'` (the table is never synced), named by the cookie.
  // The snapshot is already applied, so a failure here answers `ok` with
  // `signedIn: false` and no cookie — the wizard sends the Owner to the
  // sign-in page — instead of a 500 that would read as a failed pairing.
  const userAgent = request.headers.get("user-agent");
  const opened = await withTenant(applied.businessId, () =>
    createSession(applied.ownerUserId, applied.businessId, {
      locationId: null,
      loginMethod: "setup",
      deviceLabel: userAgent?.slice(0, 120) ?? null,
      userAgent,
    }),
  ).catch((err: unknown) => {
    console.error(
      "pairing could not open the Owner's session:",
      err instanceof Error ? err.message : "unknown error",
    );
    return null;
  });
  const token = opened
    ? await signSession({
        sub: applied.ownerUserId,
        role: "owner",
        businessId: applied.businessId,
        businessSlug: applied.businessSlug,
        businessSubdomain: applied.businessSubdomain,
        locationId: null,
        fullName: applied.ownerName,
        platformUserId: applied.ownerPlatformUserId,
        employeeSessionId: opened.session.id,
      })
    : null;
  const response = NextResponse.json({
    ok: true,
    /** False only when the business is paired but its Owner could not be signed in: go to /login. */
    signedIn: token !== null,
    slug: applied.businessSlug,
    ownerUserId: applied.ownerUserId,
    activationPending,
    // Hybrid replicates supported cloud login material on purpose
    // (`/api/iam/login-credentials`: password hashes, TOTP/recovery codes and
    // staff PIN hashes), so the wizard must not tell the owner Cloud
    // credentials stay in the cloud. What it must still ask for is a
    // *device-local* owner PIN: the guaranteed offline door for this install,
    // which a later credential sync never overwrites. See
    // src/lib/iam/login-credentials.ts for the ownership rules.
    requiresOfflineCredential: true,
    // The first-run convergence outcome, so the wizard can distinguish
    // "paired and ready" from "paired, identity sync still pending".
    identitySyncPending,
    ...(initialSyncJobId ? { initialSyncJobId, initialSync } : {}),
    credentialSync: {
      status: credentialSync.status,
      pinMembersExpected: credentialSync.pinMembersExpected,
      pinMembersUsable: credentialSync.pinMembersUsable,
      pinMembersMissing: credentialSync.pinMembersMissing,
      missingIdentityBindings: credentialSync.missingIdentityBindings,
      error: credentialSync.error ?? null,
    },
  });
  if (token) response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return response;
}
