/**
 * Bidirectional server-to-server sync (Phase 11).
 *
 * Architecture:
 *   LOCAL server (café laptop) ←→ REMOTE server (VPS / pos.eshobe.com)
 *
 * Push: local sends its unsynced sync_events rows to the remote's
 *   POST /api/server-sync/push endpoint, which replays them via the
 *   existing applySyncEvent() engine — same idempotency guarantees as
 *   the client offline-queue flush.
 *
 * Pull: local calls GET /api/server-sync/pull?after=<last_pulled_id>
 *   on the remote, receives events the remote accepted from *other*
 *   sources (e.g. owner making a menu change remotely), and replays
 *   them locally.
 *
 * Conflict resolution: identical to the client queue — the
 *   UNIQUE(location_id, client_event_id) constraint on sync_events
 *   deduplicates replays; classifyStatusReplay() handles status
 *   machine conflicts. No extra logic needed.
 *
 * Config is stored in the settings table under SETTING_KEYS.serverSyncConfig.
 * State (high-water marks) is stored under SETTING_KEYS.serverSyncState.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { getPool, query, withTenant, withoutTenantScope } from "./db";
import { getSetting, setSetting, SETTING_KEYS } from "./settings";
import {
  applySyncEvent,
  reconcileDeferredSyncEvents,
  type SyncEventInput,
  type SyncEventResult,
  type SyncEventType,
} from "./sync-events";
import { configuredLegacySyncToken, type ServerSyncConfig } from "./server-sync-config";
import {
  eventAllowedForSiteBranch,
  resolveSiteBranch,
  type SiteBranchResolution,
} from "./site-branch";
import { runIamSyncAttempt } from "./iam/sync";
import {
  clearOperationalSyncBlock,
  recordOperationalSyncBlocked,
} from "./iam/operational-sync-block";
import { refreshAppUpdateStatus } from "./app-update";
import { expireStalePairingSessions } from "./pairing-service";
import { runMasterSync } from "./master-sync-transport";
import { runSiteProfileSync } from "./site-profile-service";
import { ensureOrderNumberLease } from "./order-number-service";
import { runAutomotiveStockSync } from "./automotive-stock-service";
import { runDriftCheck } from "./sync-health-service";
import { attemptDue, nextAttemptAt } from "./sync-backoff";
import { LOCK_KEYS, withDistributedLock } from "./db-locks";

export type { ServerSyncConfig } from "./server-sync-config";

// ---------------------------------------------------------------------------
// Config & state types
// ---------------------------------------------------------------------------

export interface ServerSyncState {
  /** sync_events.id of the last row we successfully pushed to remote */
  lastPushedEventId: number | null;
  /** sync_events.id of the last row we successfully pulled from remote */
  lastPulledEventId: number | null;
  lastPushAttemptAt: string | null;
  lastPullAttemptAt: string | null;
  lastPushSuccessAt: string | null;
  lastPullSuccessAt: string | null;
  lastPushError: string | null;
  lastPullError: string | null;
  /**
   * Last time this business's incoming push/pull authenticated via the
   * shared REMOTE_SYNC_TOKEN fallback instead of its own per-business token —
   * see recordLegacyTokenUsage(). Null if it has never happened.
   */
  legacyTokenLastUsedAt: string | null;
  /**
   * The pull cursor's transaction half (migration 0190). The central server
   * orders its feed by (txid, id) so a row committed late is never passed
   * over; null until the first pull from a central server that reports it.
   */
  lastPulledTxid: string | null;
  /** Consecutive transport failures and when the next attempt is allowed (sync-backoff.ts). */
  pushFailures: number;
  pushNextAttemptAt: string | null;
  pullFailures: number;
  pullNextAttemptAt: string | null;
}

const EMPTY_STATE: ServerSyncState = {
  lastPushedEventId: null,
  lastPulledEventId: null,
  lastPushAttemptAt: null,
  lastPullAttemptAt: null,
  lastPushSuccessAt: null,
  lastPullSuccessAt: null,
  lastPushError: null,
  lastPullError: null,
  legacyTokenLastUsedAt: null,
  lastPulledTxid: null,
  pushFailures: 0,
  pushNextAttemptAt: null,
  pullFailures: 0,
  pullNextAttemptAt: null,
};

export function legacySyncTokenAllowed(): boolean {
  return process.env.ALLOW_LEGACY_SYNC_TOKEN === "1";
}

export function legacySyncToken(): string | null {
  return configuredLegacySyncToken();
}

export async function getServerSyncConfig(
  businessId: string,
): Promise<ServerSyncConfig | null> {
  return getSetting<ServerSyncConfig>(
    businessId,
    SETTING_KEYS.serverSyncConfig,
  );
}

function hashSyncToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Payloads stay private; diagnostics and canonical dead letters use this digest only. */
function payloadDigest(payload: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

/**
 * Alongside the existing settings-stored config, keeps `server_sync_tokens`
 * (migration 0033) in lockstep — an indexed hash the *receiving* side's
 * push/pull routes look up to resolve which business an incoming request is
 * for, rather than trusting one shared REMOTE_SYNC_TOKEN for the whole
 * server. Called from within a normal tenant-scoped request (the owner's
 * own config PUT), so this insert needs no bypass — RLS's own WITH CHECK
 * already confines it to the caller's business.
 */
export async function setServerSyncConfig(
  businessId: string,
  config: ServerSyncConfig,
): Promise<void> {
  await setSetting(businessId, SETTING_KEYS.serverSyncConfig, config);
  if (config.siteDeviceId) {
    if (config.token) {
      const updated = await query(
        `UPDATE site_sync_credentials SET token_hash=$3, rotated_at=now()
          WHERE site_device_id=$1 AND business_id=$2 AND state='active' AND revoked_at IS NULL`,
        [config.siteDeviceId, businessId, hashSyncToken(config.token)],
      );
      if ((updated.rowCount ?? 0) === 0)
        await query(
          `INSERT INTO site_sync_credentials (site_device_id,business_id,token_hash,state)
         VALUES ($1,$2,$3,'active')`,
          [config.siteDeviceId, businessId, hashSyncToken(config.token)],
        );
    } else {
      await query(
        `DELETE FROM site_sync_credentials WHERE site_device_id = $1 AND business_id = $2`,
        [config.siteDeviceId, businessId],
      );
    }
    return;
  }
  // Compatibility for pre-site-device installations and manually configured
  // non-desktop peers. New desktop pairings never enter this singular table.
  if (config.token) {
    await query(
      `INSERT INTO server_sync_tokens (business_id, token_hash, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (business_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, updated_at = now()`,
      [businessId, hashSyncToken(config.token)],
    );
  } else {
    await query(`DELETE FROM server_sync_tokens WHERE business_id = $1`, [
      businessId,
    ]);
  }
}

/**
 * Resolves an incoming server-sync bearer token to the business it belongs
 * to, or null if it matches no configured token. Runs before any tenant is
 * chosen — the token *is* how a business gets identified here — the same
 * bypass category as resolving a login email across businesses.
 */
export interface SyncCredentialIdentity {
  businessId: string;
  siteDeviceId: string | null;
  locationId: string | null;
  credentialId?: string | null;
  credentialState?: "active" | "staged" | null;
}

export async function resolveSyncCredential(
  token: string,
): Promise<SyncCredentialIdentity | null> {
  return withoutTenantScope("server-sync-auth", async () => {
    const site = await query<{
      business_id: string;
      site_device_id: string;
      location_id: string;
      credential_id: string;
      credential_state: "active" | "staged";
    }>(
      `SELECT c.business_id,c.site_device_id,d.location_id,c.id AS credential_id,c.state AS credential_state
         FROM site_sync_credentials c
         JOIN site_devices d ON d.id = c.site_device_id AND d.business_id = c.business_id
        WHERE c.token_hash = $1 AND d.status='active' AND d.revoked_at IS NULL
          AND c.state IN ('active','staged') AND c.revoked_at IS NULL
          AND (c.valid_until IS NULL OR c.valid_until > now())`,
      [hashSyncToken(token)],
    );
    if (site.rows[0]) {
      await query(
        `UPDATE site_devices SET last_seen_at = now() WHERE id = $1`,
        [site.rows[0].site_device_id],
      );
      return {
        businessId: site.rows[0].business_id,
        siteDeviceId: site.rows[0].site_device_id,
        locationId: site.rows[0].location_id,
        credentialId: site.rows[0].credential_id,
        credentialState: site.rows[0].credential_state,
      };
    }
    const legacy = await query<{ business_id: string }>(
      `SELECT business_id FROM server_sync_tokens WHERE token_hash = $1`,
      [hashSyncToken(token)],
    );
    return legacy.rows[0]
      ? {
          businessId: legacy.rows[0].business_id,
          siteDeviceId: null,
          locationId: null,
        }
      : null;
  });
}

/**
 * Constant-time comparison for the legacy single-secret REMOTE_SYNC_TOKEN
 * path (kept for deployments that haven't configured a per-business token
 * yet — see the two receiving routes). Hashing both sides first means the
 * comparison is always between two fixed-length digests, so a length
 * mismatch can't itself leak anything and `timingSafeEqual` never throws.
 */
export function tokensMatch(a: string, b: string): boolean {
  return timingSafeEqual(
    Buffer.from(hashSyncToken(a)),
    Buffer.from(hashSyncToken(b)),
  );
}

export async function getServerSyncState(
  businessId: string,
): Promise<ServerSyncState> {
  const s = await getSetting<ServerSyncState>(
    businessId,
    SETTING_KEYS.serverSyncState,
  );
  return s ? { ...EMPTY_STATE, ...s } : { ...EMPTY_STATE };
}

export interface SyncRunRecord {
  businessId: string;
  siteDeviceId?: string | null;
  locationId?: string | null;
  direction: "push" | "pull" | "activation";
  status: "ok" | "error" | "skipped";
  startCursor?: number | null;
  endCursor?: number | null;
  eventsAttempted?: number;
  eventsApplied?: number;
  eventsDeferred?: number;
  eventsConflicted?: number;
  eventsDeadLettered?: number;
  httpStatus?: number | null;
  errorCode?: string | null;
  errorDetail?: string | null;
}
export async function recordSyncRun(run: SyncRunRecord): Promise<void> {
  await query(
    `INSERT INTO sync_runs (business_id,site_device_id,location_id,direction,status,start_cursor,end_cursor,events_attempted,events_applied,events_deferred,events_conflicted,events_dead_lettered,http_status,error_code,error_detail,completed_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now())`,
    [
      run.businessId,
      run.siteDeviceId ?? null,
      run.locationId ?? null,
      run.direction,
      run.status,
      run.startCursor ?? null,
      run.endCursor ?? null,
      run.eventsAttempted ?? 0,
      run.eventsApplied ?? 0,
      run.eventsDeferred ?? 0,
      run.eventsConflicted ?? 0,
      run.eventsDeadLettered ?? 0,
      run.httpStatus ?? null,
      run.errorCode ?? null,
      run.errorDetail?.slice(0, 500) ?? null,
    ],
  );
}

/**
 * Called by the push/pull routes whenever an incoming request authenticates
 * via the shared REMOTE_SYNC_TOKEN fallback rather than this business's own
 * per-business token — the weaker of the two paths (see tokensMatch's doc
 * comment). Otherwise a deployment can stay on it indefinitely with no way
 * for the owner to notice, since the fallback works identically from the
 * caller's point of view. Runs within the caller's own withTenant() scope.
 */
export async function recordLegacyTokenUsage(
  businessId: string,
): Promise<void> {
  console.warn(
    `server-sync: business ${businessId} authenticated via the legacy REMOTE_SYNC_TOKEN fallback`,
  );
  const state = await getServerSyncState(businessId);
  await setSetting(businessId, SETTING_KEYS.serverSyncState, {
    ...state,
    legacyTokenLastUsedAt: new Date().toISOString(),
  } satisfies ServerSyncState);
}

export interface SyncDomainDiagnostic {
  clientEventId: string;
  eventType: string;
  schemaVersion: number;
  status: "deferred" | "applied" | "dead_lettered";
  effectType: string | null;
  effectId: string | null;
  errorCode: string | null;
  attempts: number;
  updatedAt: string;
}

export interface SyncDomainDeadLetterDiagnostic {
  id: number;
  /** `server_pull` means a transport envelope was preserved for replay. */
  source: "domain" | "server_pull";
  remoteEventId: number | null;
  clientEventId: string;
  eventType: string;
  schemaVersion: number | null;
  payloadSha256: string;
  errorCode: string;
  status: "open" | "resolved" | "discarded";
  retryCount: number;
  lastSeenAt: string;
}

/** Owner diagnostics deliberately omit event payloads, results and credentials. */
export async function getSyncDomainDiagnostics(
  businessId: string,
  limit = 50,
): Promise<{
  counts: {
    deferred: number;
    applied: number;
    deadLettered: number;
    openDeadLetters: number;
  };
  recent: SyncDomainDiagnostic[];
  deadLetters: SyncDomainDeadLetterDiagnostic[];
}> {
  const safeLimit = Math.min(Math.max(1, limit), 200);
  const [counts, effects, dead] = await Promise.all([
    query<{
      deferred: string;
      applied: string;
      dead_lettered: string;
      open_dead_letters: string;
    }>(
      `SELECT
         (SELECT count(*) FROM sync_domain_effects WHERE business_id=$1 AND status='deferred')::text deferred,
         (SELECT count(*) FROM sync_domain_effects WHERE business_id=$1 AND status='applied')::text applied,
         (SELECT count(*) FROM sync_domain_effects WHERE business_id=$1 AND status='dead_lettered')::text dead_lettered,
         (SELECT count(*) FROM sync_event_dead_letters WHERE business_id=$1 AND status='open')::text open_dead_letters`,
      [businessId],
    ),
    query<{
      client_event_id: string;
      event_type: string;
      schema_version: number;
      status: SyncDomainDiagnostic["status"];
      effect_type: string | null;
      effect_id: string | null;
      error_code: string | null;
      attempts: number;
      updated_at: string;
    }>(
      `SELECT client_event_id::text,event_type,schema_version,status,effect_type,effect_id,error_code,attempts,updated_at::text
         FROM sync_domain_effects WHERE business_id=$1 ORDER BY updated_at DESC LIMIT $2`,
      [businessId, safeLimit],
    ),
    query<{
      id: number;
      source: SyncDomainDeadLetterDiagnostic["source"];
      remote_event_id: number | null;
      client_event_id: string;
      event_type: string;
      schema_version: number | null;
      payload_sha256: string;
      error_code: string;
      status: SyncDomainDeadLetterDiagnostic["status"];
      retry_count: number;
      last_seen_at: string;
    }>(
      `SELECT id,source,remote_event_id,client_event_id,event_type,schema_version,payload_sha256,error_code,status,retry_count,last_seen_at::text
         FROM sync_event_dead_letters WHERE business_id=$1 ORDER BY last_seen_at DESC LIMIT $2`,
      [businessId, safeLimit],
    ),
  ]);
  const count = counts.rows[0];
  return {
    counts: {
      deferred: Number(count?.deferred ?? 0),
      applied: Number(count?.applied ?? 0),
      deadLettered: Number(count?.dead_lettered ?? 0),
      openDeadLetters: Number(count?.open_dead_letters ?? 0),
    },
    recent: effects.rows.map((row) => ({
      clientEventId: row.client_event_id,
      eventType: row.event_type,
      schemaVersion: row.schema_version,
      status: row.status,
      effectType: row.effect_type,
      effectId: row.effect_id,
      errorCode: row.error_code,
      attempts: row.attempts,
      updatedAt: row.updated_at,
    })),
    deadLetters: dead.rows.map((row) => ({
      id: Number(row.id),
      source: row.source,
      remoteEventId:
        row.remote_event_id === null ? null : Number(row.remote_event_id),
      clientEventId: row.client_event_id,
      eventType: row.event_type,
      schemaVersion: row.schema_version,
      payloadSha256: row.payload_sha256,
      errorCode: row.error_code,
      status: row.status,
      retryCount: row.retry_count,
      lastSeenAt: row.last_seen_at,
    })),
  };
}

interface StoredPullDeadLetter {
  id: number;
  source: "domain" | "server_pull";
  remote_event_id: number | null;
  location_id: string | null;
  client_event_id: string;
  event_type: string;
  schema_version: number | null;
  payload: Record<string, unknown> | null;
  occurred_at: string | null;
  actor_user_id: string | null;
  actor_role: string | null;
}

/**
 * Record a pull failure in the canonical reconciliation model. It stores the
 * envelope privately for replay; GET diagnostics intentionally return only a
 * hash and other safe metadata.
 */
async function recordServerPullDeadLetter(
  businessId: string,
  remote: RemoteEvent,
  error: string,
): Promise<void> {
  const remoteEventId =
    Number.isSafeInteger(remote.id) && remote.id > 0 ? remote.id : null;
  const payload =
    remote.payload &&
    typeof remote.payload === "object" &&
    !Array.isArray(remote.payload)
      ? remote.payload
      : {};
  const clientEventId =
    typeof remote.clientEventId === "string" && remote.clientEventId.trim()
      ? remote.clientEventId.trim()
      : `invalid-pull:${remoteEventId ?? "unknown"}:${createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 24)}`;
  const eventType =
    typeof remote.type === "string" && remote.type.trim()
      ? remote.type.trim().slice(0, 120)
      : "invalid_event_type";
  const schemaVersion =
    Number.isSafeInteger(remote.schemaVersion) &&
    Number(remote.schemaVersion) > 0
      ? Number(remote.schemaVersion)
      : 1;
  const locationId =
    typeof remote.locationId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      remote.locationId,
    )
      ? remote.locationId
      : null;
  const occurredAt =
    typeof remote.occurredAt === "string" &&
    Number.isFinite(Date.parse(remote.occurredAt))
      ? remote.occurredAt
      : null;
  await query(
    `INSERT INTO sync_event_dead_letters
       (business_id,location_id,client_event_id,event_type,schema_version,payload_sha256,error_code,
        source,remote_event_id,payload,occurred_at,actor_user_id,actor_role)
     VALUES($1,$2,$3,$4,$5,$6,$7,'server_pull',$8,$9,$10,$11,$12)
     ON CONFLICT (business_id,client_event_id,event_type,schema_version,source) DO UPDATE
       SET location_id=EXCLUDED.location_id,remote_event_id=EXCLUDED.remote_event_id,payload=EXCLUDED.payload,
           occurred_at=EXCLUDED.occurred_at,actor_user_id=EXCLUDED.actor_user_id,actor_role=EXCLUDED.actor_role,
           payload_sha256=EXCLUDED.payload_sha256,error_code=EXCLUDED.error_code,status='open',
           retry_count=sync_event_dead_letters.retry_count+1,last_seen_at=now(),
           resolved_at=NULL,resolved_by=NULL,resolution_note=NULL`,
    [
      businessId,
      locationId,
      clientEventId,
      eventType,
      schemaVersion,
      payloadDigest(payload),
      error.slice(0, 240),
      remoteEventId,
      JSON.stringify(payload),
      occurredAt,
      typeof remote.actorUserId === "string" ? remote.actorUserId : null,
      typeof remote.actorRole === "string" ? remote.actorRole : null,
    ],
  );
}

async function updateDeadLetterResolution(
  businessId: string,
  deadLetterId: number,
  status: "resolved" | "discarded",
  actorId: string,
  note: string | null,
): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE sync_event_dead_letters
        SET status=$3,resolved_at=now(),resolved_by=$4,resolution_note=$5,last_seen_at=now()
      WHERE id=$1 AND business_id=$2 AND status='open'`,
    [deadLetterId, businessId, status, actorId, note?.slice(0, 500) || null],
  );
  return (rowCount ?? 0) === 1;
}

/**
 * Retry or explicitly discard one canonical dead letter. `server_pull` rows
 * hold their original transport envelope, so a moved cursor cannot make them
 * unrecoverable; domain rows re-enter the existing deferred reconciler.
 */
export async function updateSyncDeadLetter(
  businessId: string,
  deadLetterId: number,
  action: "retry" | "discard",
  actorId: string,
  note: string | null,
): Promise<boolean> {
  const client = await getPool().connect();
  let row: StoredPullDeadLetter | null = null;
  try {
    await client.query("BEGIN");
    const selected = await client.query<StoredPullDeadLetter>(
      `SELECT id,source,remote_event_id,location_id::text,client_event_id,event_type,schema_version,
              payload,occurred_at::text,actor_user_id,actor_role
         FROM sync_event_dead_letters
        WHERE id=$1 AND business_id=$2 AND status='open' FOR UPDATE`,
      [deadLetterId, businessId],
    );
    row = selected.rows[0] ?? null;
    if (!row) {
      await client.query("ROLLBACK");
      return false;
    }
    if (action === "discard") {
      await client.query(
        `UPDATE sync_event_dead_letters
            SET status='discarded',resolved_at=now(),resolved_by=$3,resolution_note=$4,last_seen_at=now()
          WHERE id=$1 AND business_id=$2`,
        [deadLetterId, businessId, actorId, note?.slice(0, 500) || null],
      );
      await client.query("COMMIT");
      return true;
    }

    if (row.source === "server_pull") {
      /*
       * A pulled event that was dead-lettered has a terminal
       * `sync_domain_effects` row (and usually a `sync_events` row with the
       * same error). `applySyncEvent` treats a dead-lettered effect as a
       * duplicate and never re-applies it, so the retry must reopen both rows
       * first — the same reset the `domain` branch already does. Without this,
       * the operator's retry answered `ok` but did nothing.
       */
      await client.query(
        `UPDATE sync_domain_effects SET status='deferred',error_code=NULL,updated_at=now()
          WHERE business_id=$1 AND client_event_id=$2::uuid`,
        [businessId, row.client_event_id],
      );
      if (row.location_id) {
        await client.query(
          `UPDATE sync_events SET error=NULL,dead_lettered_at=NULL,deferred_until=now()
            WHERE location_id=$1 AND client_event_id=$2::uuid`,
          [row.location_id, row.client_event_id],
        );
      }
      await client.query(
        `UPDATE sync_event_dead_letters SET retry_count=retry_count+1,last_seen_at=now()
          WHERE id=$1 AND business_id=$2`,
        [deadLetterId, businessId],
      );
    }
    if (row.source === "domain") {
      await client.query(
        `UPDATE sync_domain_effects SET status='deferred',error_code=NULL,updated_at=now()
          WHERE business_id=$1 AND client_event_id=$2::uuid`,
        [businessId, row.client_event_id],
      );
      if (row.location_id) {
        await client.query(
          `UPDATE sync_events SET error=NULL,dead_lettered_at=NULL,deferred_until=now()
            WHERE location_id=$1 AND client_event_id=$2::uuid`,
          [row.location_id, row.client_event_id],
        );
        // Issue #1446: a site's own refused outbox row was never delivered.
        // Clear the terminal marker and its backoff so the next tick offers the
        // identical event again. Only a locally applied, not-yet-delivered row
        // qualifies — an applied remote effect or a delivered row is untouched.
        await client.query(
          `UPDATE sync_events
              SET push_attempts=0, next_push_at=now()
            WHERE location_id=$1 AND client_event_id=$2::uuid
              AND applied_at IS NOT NULL AND pushed_at IS NULL`,
          [row.location_id, row.client_event_id],
        );
      }
      await client.query(
        `UPDATE sync_event_dead_letters
            SET status='resolved',resolved_at=now(),resolved_by=$3,resolution_note=$4
          WHERE id=$1 AND business_id=$2`,
        [deadLetterId, businessId, actorId, note?.slice(0, 500) || null],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }

  if (!row || action !== "retry") return true;

  // A central server may hold a cached error for the same client_event_id (the
  // legacy apply path stores the last refusal on its own inbox row). Ask it,
  // with this site's credential, to allow one re-application; it can only
  // select an event that never applied. Best effort: a failure here leaves the
  // local retry queued and is visible through the normal sync error surfaces.
  await requestRemoteEventRetry(businessId, [row.client_event_id]).catch(() => {});

  if (row.source !== "server_pull") return true;
  /*
   * A pulled event with no recorded actor (a CMS/website origin event, or a
   * legacy row written before the actor column was carried) cannot be replayed
   * as `userId: ""`: the inbox insert binds a uuid column and fails with
   * 22P02. The owner pressing retry is the actor of this replay.
   */
  let result: SyncEventResult;
  try {
    result = await applySyncEvent(
      row.location_id ?? "",
      {
        userId: row.actor_user_id || actorId,
        role: (row.actor_role ?? "cashier") as import("./auth").Role,
      },
      {
        clientEventId: row.client_event_id,
        type: row.event_type,
        occurredAt: row.occurred_at ?? new Date().toISOString(),
        payload: row.payload ?? {},
      },
      "remote",
      {
        schemaVersion: row.schema_version ?? 1,
        deadLetterSource: "server_pull",
      },
    );
  } catch (error) {
    result = {
      clientEventId: row.client_event_id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  if (result.ok || result.deferred) {
    await updateDeadLetterResolution(
      businessId,
      deadLetterId,
      "resolved",
      actorId,
      note,
    );
  } else if (!result.deadLettered) {
    await query(
      `UPDATE sync_event_dead_letters
          SET error_code=$3,status='open',last_seen_at=now(),resolved_at=NULL,resolved_by=NULL,resolution_note=NULL
        WHERE id=$1 AND business_id=$2`,
      [
        deadLetterId,
        businessId,
        (result.error ?? "apply_failed").slice(0, 240),
      ],
    );
  }
  return true;
}

export interface PairedSite {
  /** Most recent credential issue/rotation among active site devices. */
  tokenSetAt: string;
  /** Most recent authenticated request among active site devices. */
  lastSeenAt: string | null;
  lastSeenStatus: "ok" | "error" | "skipped" | null;
  deviceCount: number;
  locationCount: number;
}

/** Aggregate status for a central server's independently managed site devices. */
export async function getPairedSite(
  businessId: string,
): Promise<PairedSite | null> {
  const [siteRes, logRes] = await Promise.all([
    query<{
      token_set_at: string;
      last_seen_at: string | null;
      device_count: string;
      location_count: string;
    }>(
      `SELECT max(c.rotated_at)::text AS token_set_at,
              max(d.last_seen_at)::text AS last_seen_at,
              count(*)::text AS device_count,
              count(DISTINCT d.location_id)::text AS location_count
         FROM site_devices d
         JOIN site_sync_credentials c
           ON c.site_device_id = d.id AND c.business_id = d.business_id
        WHERE d.business_id = $1 AND d.status = 'active' AND d.revoked_at IS NULL
       HAVING count(*) > 0`,
      [businessId],
    ),
    // sync_runs is what *this* (central) side records for each incoming push
    // or pull. server_sync_log is only ever written by a site's own outgoing
    // tick, so on the central it was always empty and the status read null.
    query<{ status: "ok" | "error" | "skipped" }>(
      `SELECT status FROM sync_runs
        WHERE business_id = $1 AND status <> 'running'
        ORDER BY started_at DESC
        LIMIT 1`,
      [businessId],
    ),
  ]);

  const site = siteRes.rows[0];
  if (!site) return null;
  return {
    tokenSetAt: site.token_set_at,
    lastSeenAt: site.last_seen_at,
    lastSeenStatus: logRes.rows[0]?.status ?? null,
    deviceCount: Number(site.device_count),
    locationCount: Number(site.location_count),
  };
}

// ---------------------------------------------------------------------------
// Row type returned by sync_events queries
// ---------------------------------------------------------------------------

type SyncEventRow = {
  id: number;
  location_id: string;
  client_event_id: string;
  event_type: SyncEventType;
  payload: Record<string, unknown>;
  occurred_at: string;
  actor_user_id: string;
  actor_role: string;
  site_device_id: string | null;
  schema_version: number;
};

// ---------------------------------------------------------------------------
// Push: local → remote
// ---------------------------------------------------------------------------

/**
 * How many times one operational event may be refused by the central server
 * before it is dead-lettered (30 s doubling to a 15-minute ceiling, so this is
 * roughly a day of retries). Past this point retrying is no longer a transport
 * question: the remote keeps answering with the same refusal, and leaving the
 * row in the queue forever hides it behind a "refused" counter with no
 * terminal state (issue #1446).
 */
export const MAX_PUSH_ATTEMPTS = 20;

/**
 * A refusal that means "one of the master rows this event names has not reached
 * the central server yet" is not poison — it is an ordering problem between two
 * feeds that run in the same tick. Master data is pushed before operational
 * events, so the missing row is normally one change away; waiting the ordinary
 * 30 s → 15 min exponential backoff turns that into a sale that arrives an hour
 * late, and the poison counter would dead-letter a perfectly good sale after ten
 * minutes of retries.
 *
 * These codes are treated as a dependency wait: retry on the next master-feed
 * tick (30 s), leave `push_attempts` alone, and never quarantine on them.
 */
const DEPENDENCY_REFUSAL = /(?:^|[:\s])(?:customer_not_found|supplier_required|menu_item_not_found|item_not_found|table_not_found|dependency_missing)(?:$|[:\s])/i;

export function isDependencyRefusal(message: string | null | undefined): boolean {
  if (!message) return false;
  return DEPENDENCY_REFUSAL.test(message);
}

export interface ServerSyncRunOptions {
  /** Operator-requested run: ignore the pending failure backoff. */
  force?: boolean;
}

export interface SyncStepIssues {
  deferred?: number;
  deadLettered?: number;
  conflict?: number;
}

export type SyncOutcomeKind =
  | "settled"
  | "deferred"
  | "deadLettered"
  | "conflict"
  | "refused";

/**
 * A transport "ok" only means every row got an answer. This classifies what
 * that answer was so a manual round does not call deferred/dead-lettered or
 * conflicted work "verified".
 */
export function classifySyncOutcome(result: {
  ok?: boolean;
  conflict?: boolean;
  deferred?: boolean;
  deadLettered?: boolean;
}): SyncOutcomeKind {
  if (result.deadLettered) return "deadLettered";
  if (result.conflict) return "conflict";
  if (result.deferred) return "deferred";
  return result.ok ? "settled" : "refused";
}

export type PushResult =
  | { status: "disabled" }
  | { status: "backoff"; until: string }
  | ({ status: "ok"; pushed: number } & SyncStepIssues)
  | { status: "error"; error: string };

/**
 * Fetch not-yet-delivered rows from local sync_events and POST them to the
 * remote. Idempotent: the remote deduplicates on (location_id, client_event_id).
 *
 * Delivery is tracked per row (`sync_events.pushed_at`, migration 0189), not
 * by one high-water mark. A mark skipped rows forever whenever a lower id
 * committed after a higher one, or a locally deferred row was applied late.
 *
 * A row is marked delivered once the remote durably holds it: applied, a
 * recorded conflict, a dead letter, or *deferred*. The remote keeps a deferred
 * event in its own inbox and retries it (see runCentralSyncMaintenanceTick),
 * so the site must not keep re-sending it. That retry loop used to block every
 * later event behind one missing prerequisite. Any other failure leaves the
 * row unmarked and it goes out again on the next tick, while the rows around
 * it are still delivered.
 */
export async function runServerPush(
  businessId: string,
  options: ServerSyncRunOptions = {},
): Promise<PushResult> {
  const config = await getServerSyncConfig(businessId);
  if (!config?.enabled || !config.remoteUrl?.trim() || !config.token?.trim()) {
    return { status: "disabled" };
  }

  const state = await getServerSyncState(businessId);
  const batchSize = config.batchSize ?? 100;
  const afterId = state.lastPushedEventId ?? 0;
  const now = new Date();
  // The central server was unreachable or refusing us: wait out the backoff
  // rather than hammering it every tick (sync-backoff.ts).
  if (!options.force && !attemptDue(state.pushNextAttemptAt, now)) {
    return { status: "backoff", until: state.pushNextAttemptAt! };
  }

  await setSetting(businessId, SETTING_KEYS.serverSyncState, {
    ...state,
    lastPushAttemptAt: now.toISOString(),
  } satisfies ServerSyncState);

  /**
   * `transport` failures (unreachable, HTTP error, malformed answer) back the
   * whole push off. A single refused row does not: it waits on its own
   * per-row backoff while the rest of the queue keeps moving.
   */
  const fail = async (error: string, transport = true): Promise<PushResult> => {
    const s = await getServerSyncState(businessId);
    const failures = transport ? s.pushFailures + 1 : s.pushFailures;
    await setSetting(businessId, SETTING_KEYS.serverSyncState, {
      ...s,
      lastPushError: error,
      pushFailures: failures,
      pushNextAttemptAt: transport
        ? nextAttemptAt(failures, now)
        : s.pushNextAttemptAt,
    } satisfies ServerSyncState);
    await query(
      `INSERT INTO server_sync_log (business_id, direction, status, events_count, error, last_event_id)
       VALUES ($1, 'push', 'error', 0, $2, $3)`,
      [businessId, error, afterId],
    );
    return { status: "error", error };
  };

  // #1573 — a paired site is one branch, and may only push that branch's
  // events. The query below filters on `config.locationId`, but a paired
  // install whose id went missing would then read as "every branch", and the
  // cloud refuses the whole batch (`site_location_mismatch`) — stalling the
  // correctly paired branch along with it. Fail closed here instead, before
  // anything leaves the machine. An install with a legacy business-wide token
  // has no single-branch pairing to enforce and is untouched.
  let branch: SiteBranchResolution = { paired: false };
  if (config.siteDeviceId) {
    const { rows: localLocations } = await query<{ id: string }>(
      `SELECT id FROM locations WHERE business_id = $1`,
      [businessId],
    );
    branch = resolveSiteBranch(
      config,
      localLocations.map((row) => row.id),
    );
    if (branch.paired && !branch.ok) {
      return fail(`site_branch_${branch.reason}`);
    }
  }

  // Claim the next batch of undelivered local sync_events rows, and record the
  // attempt in the same statement (0225).
  //
  // Two things happen at once, and they have to:
  //
  //  * `retracted_at IS NULL` — a queued command the counter withdrew *before*
  //    anything left the machine is not deliverable. Its row is kept as the record
  //    of what was queued and withdrawn, and skipped here rather than deleted.
  //  * `dispatch_attempted_at` is stamped before the fetch below, never cleared.
  //    Everything that decides a cancellation (`planOfflineRequestCancel`) reads
  //    it, so the stamp and the read must be one statement: a cancellation racing
  //    this push either retracts the row first (and it is not selected) or loses
  //    the race and is answered by the cloud instead. A stamp written in a
  //    separate query would leave a window in which both sides believe they won.
  let rows: SyncEventRow[];
  try {
    const { rows: r } = await query<SyncEventRow>(
      `WITH claimed AS (
         UPDATE sync_events
            SET dispatch_attempted_at = coalesce(dispatch_attempted_at, now())
          WHERE id IN (
            SELECT se.id
              FROM sync_events se
              JOIN locations l ON l.id = se.location_id
             WHERE l.business_id = $1
               AND se.scope = 'location'
               AND se.pushed_at IS NULL
               AND se.applied_at IS NOT NULL
               AND se.error IS NULL
               AND se.origin = 'local'
               AND se.retracted_at IS NULL
               AND ($4::boolean OR se.next_push_at IS NULL OR se.next_push_at <= now())
               AND ($3::uuid IS NULL OR se.location_id = $3::uuid)
             ORDER BY se.id
             LIMIT $2
          )
          RETURNING id
       )
       SELECT se.id, se.location_id, se.client_event_id, se.event_type,
              se.payload, se.occurred_at, se.actor_user_id, se.actor_role,
              se.site_device_id, se.schema_version
         FROM sync_events se
         JOIN claimed c ON c.id = se.id
        ORDER BY se.id`,
      [businessId, batchSize, config.locationId ?? null, options.force === true],
    );
    // The query's own `$3` filter already limits a paired site to its branch;
    // this is the same rule stated where the events are shaped, so no future
    // edit to that clause can send a second branch's queue under this site's
    // credential.
    rows = branch.paired ? r.filter((row) => eventAllowedForSiteBranch(branch, row.location_id)) : r;
  } catch (err) {
    return fail(
      `query_failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Nothing to send is the normal idle state. It is not logged: one row per
  // 30-second tick filled server_sync_log with thousands of rows a day that
  // said nothing, and nothing read them.
  if (rows.length === 0) return { status: "ok", pushed: 0 };

  const events = rows.map((r) => ({
    clientEventId: r.client_event_id,
    type: r.event_type,
    occurredAt:
      typeof r.occurred_at === "string"
        ? r.occurred_at
        : new Date(r.occurred_at).toISOString(),
    payload: r.payload,
    locationId: r.location_id,
    actorUserId: r.actor_user_id,
    actorRole: r.actor_role,
    businessId,
    siteDeviceId: config.siteDeviceId ?? r.site_device_id,
    schemaVersion: r.schema_version,
    origin: "site",
  }));

  const url = `${config.remoteUrl.trim().replace(/\/+$/, "")}/api/server-sync/push`;
  const delivered: string[] = [];
  const refused: string[] = [];
  const refusedErrors = new Map<string, string>();
  let firstFailure: string | null = null;
  let deferred = 0;
  let deadLettered = 0;
  let conflict = 0;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.token.trim()}`,
      },
      body: JSON.stringify({ events }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      return fail(`remote_rejected: HTTP ${res.status}`);
    }
    const body = (await res.json()) as {
      results?: Array<{
        clientEventId?: string;
        ok?: boolean;
        conflict?: boolean;
        deferred?: boolean;
        deadLettered?: boolean;
        error?: string;
      }>;
    };
    if (!Array.isArray(body.results) || body.results.length !== rows.length) {
      return fail("remote_rejected: invalid result set");
    }
    for (let index = 0; index < rows.length; index += 1) {
      const result = body.results[index];
      if (result.clientEventId !== rows[index].client_event_id) {
        return fail("remote_rejected: mismatched result order");
      }
      const kind = classifySyncOutcome(result);
      if (kind !== "refused") {
        delivered.push(String(rows[index].id));
        if (kind === "deferred") deferred += 1;
        else if (kind === "deadLettered") deadLettered += 1;
        else if (kind === "conflict") conflict += 1;
      } else {
        refused.push(String(rows[index].id));
        refusedErrors.set(
          String(rows[index].id),
          `remote_apply_failed: ${result.error || "unknown"}`.slice(0, 240),
        );
        firstFailure ??= `remote_apply_failed: ${result.error || "unknown"}`;
      }
    }
  } catch (err) {
    return fail(
      `unreachable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (delivered.length > 0) {
    await query(
      `UPDATE sync_events SET pushed_at = now(), next_push_at = NULL WHERE id = ANY($1::bigint[])`,
      [delivered],
    );
  }
  // Each refused row waits longer before it is offered again (30 s doubling
  // to a 15-minute ceiling), so one poison event is not re-sent every tick.
  if (refused.length > 0) {
    const refusedIds = refused.map(Number);
    const refusedMessages = refused.map((id) => refusedErrors.get(id) ?? "remote_apply_failed");
    /*
     * A dependency wait is not a refusal in the poison sense (see
     * isDependencyRefusal): it is offered again after the 30 s the master feed
     * runs on, its attempt counter is untouched, and it can never be
     * quarantined by this path. Every other refusal keeps the bounded
     * exponential backoff and the MAX_PUSH_ATTEMPTS quarantine described below.
     */
    const refusedDependencies = refusedMessages.map((message) => isDependencyRefusal(message));
    /*
     * Issue #1446 — a permanent remote refusal used to be retried forever: the
     * row never reached `sync_event_dead_letters`, `pushed_at` stayed NULL and
     * the health screen could only count it as "refused" with no terminal
     * state. After MAX_PUSH_ATTEMPTS the row is quarantined: `error` is set so
     * it is no longer selected, `next_push_at` is cleared, and an open dead
     * letter carries the last refusal for the owner's existing
     * retry/archive controls. `pushed_at` is deliberately NOT set — nothing was
     * delivered, and the health surface must not say it was. The payload stays
     * on `sync_events`, so a retry re-sends the identical event.
     */
    const { rows: refusedRows } = await query<{
      id: string;
      location_id: string;
      client_event_id: string;
      event_type: string;
      schema_version: number;
      payload: Record<string, unknown>;
      error: string | null;
      permanently_refused: boolean;
    }>(
      `UPDATE sync_events se
          SET push_attempts = CASE
                WHEN refused.dependency THEN se.push_attempts
                ELSE se.push_attempts + 1
              END,
              next_push_at = CASE
                WHEN refused.dependency THEN now() + interval '30 seconds'
                WHEN se.push_attempts + 1 >= $3 THEN NULL
                ELSE now() + make_interval(secs => least(900, 30 * power(2, least(se.push_attempts, 10))))
              END,
              error = CASE
                WHEN NOT refused.dependency AND se.push_attempts + 1 >= $3 THEN refused.error
                ELSE se.error
              END,
              dead_lettered_at = CASE
                WHEN NOT refused.dependency AND se.push_attempts + 1 >= $3 THEN now()
                ELSE se.dead_lettered_at
              END
         FROM unnest($1::bigint[], $2::text[], $4::boolean[]) AS refused(id, error, dependency)
        WHERE se.id = refused.id
      RETURNING se.id, se.location_id, se.client_event_id::text, se.event_type,
                se.schema_version, se.payload, se.error,
                (se.push_attempts >= $3 AND NOT refused.dependency) AS permanently_refused`,
      [refusedIds, refusedMessages, MAX_PUSH_ATTEMPTS, refusedDependencies],
    );
    for (const row of refusedRows.filter((entry) => entry.permanently_refused)) {
      await query(
        `INSERT INTO sync_event_dead_letters
           (business_id, location_id, client_event_id, event_type, schema_version,
            payload_sha256, error_code, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'domain')
         ON CONFLICT (business_id, client_event_id, event_type, schema_version, source)
         DO UPDATE SET error_code = EXCLUDED.error_code, status = 'open',
                       last_seen_at = now(), resolved_at = NULL,
                       resolved_by = NULL, resolution_note = NULL`,
        [
          businessId,
          row.location_id,
          row.client_event_id,
          row.event_type,
          row.schema_version,
          createHash("sha256").update(JSON.stringify(row.payload)).digest("hex"),
          row.error ?? "remote_apply_failed",
        ],
      );
    }
  }
  // PostgreSQL bigint values arrive from node-postgres as strings even though
  // the persisted settings contract uses JSON numbers. The mark is kept for
  // the status screen only; it no longer decides what is sent.
  const lastId = Math.max(afterId, ...delivered.map(Number));
  if (firstFailure) {
    if (delivered.length > 0) {
      /*
       * The queue moved: most rows were accepted and one is being retried (a
       * missing master row, a business refusal). That is a row-level fact, not
       * a transport failure, so it must not write `lastPushError` — that field
       * is what the connection banner reads, and one refused sale used to turn
       * every screen into «همگام‌سازی متوقف است» while data kept flowing.
       * The refused count stays visible in the health card (sync-health-service
       * counts `push_attempts > 0` rows) and the log keeps the refusal text.
       */
      await setSetting(businessId, SETTING_KEYS.serverSyncState, {
        ...(await getServerSyncState(businessId)),
        lastPushedEventId: lastId,
        lastPushSuccessAt: new Date().toISOString(),
        lastPushError: null,
        pushFailures: 0,
        pushNextAttemptAt: null,
      } satisfies ServerSyncState);
      await query(
        `INSERT INTO server_sync_log (business_id, direction, status, events_count, error, last_event_id)
         VALUES ($1, 'push', 'error', $2, $3, $4)`,
        [businessId, delivered.length, firstFailure, lastId],
      );
      return { status: "error", error: firstFailure };
    }
    return fail(firstFailure, false);
  }
  const s = await getServerSyncState(businessId);
  await setSetting(businessId, SETTING_KEYS.serverSyncState, {
    ...s,
    lastPushedEventId: lastId,
    lastPushSuccessAt: new Date().toISOString(),
    lastPushError: null,
    pushFailures: 0,
    pushNextAttemptAt: null,
  } satisfies ServerSyncState);
  await query(
    `INSERT INTO server_sync_log (business_id, direction, status, events_count, last_event_id)
     VALUES ($1, 'push', 'ok', $2, $3)`,
    [businessId, rows.length, lastId],
  );
  return {
    status: "ok",
    pushed: rows.length,
    ...(deferred > 0 ? { deferred } : {}),
    ...(deadLettered > 0 ? { deadLettered } : {}),
    ...(conflict > 0 ? { conflict } : {}),
  };
}

// ---------------------------------------------------------------------------
// Pull: remote → local
// ---------------------------------------------------------------------------

export type PullResult =
  | { status: "disabled" }
  | { status: "backoff"; until: string }
  | ({ status: "ok"; pulled: number } & SyncStepIssues)
  | { status: "error"; error: string };

interface RemoteEvent {
  id: number;
  /** The central row's writing transaction (migration 0190); absent from an older central server. */
  txid?: string;
  clientEventId: string;
  type: string;
  occurredAt: string;
  payload: Record<string, unknown>;
  /** null for a business-scope event (#869): it belongs to no location. */
  locationId: string | null;
  actorUserId: string;
  actorRole: string;
  businessId?: string;
  siteDeviceId?: string | null;
  schemaVersion?: number;
  origin?: string;
}

/**
 * Whether a pulled event lies strictly after the cursor. With transaction ids
 * (a central server on migration 0190) the order is (txid, id); without them
 * it is the id alone, as before. A position that does not advance is a
 * protocol error, never silently skipped.
 */
export function pullPositionAdvances(
  cursorTxid: string | null,
  cursorId: number,
  txid: string | null,
  id: number,
): boolean {
  if (txid !== null) {
    const a = BigInt(txid);
    const b = BigInt(cursorTxid ?? "0");
    return a > b || (a === b && id > cursorId);
  }
  // An older central server reports no txid and orders by id alone.
  return id > cursorId;
}

/**
 * The location a pulled business-scope event (#869) is recorded under on this
 * desktop. Such an event names no location, and a desktop only acknowledges it
 * (siteSkipsPulledEvent), so any location of the business will do: the desktop's
 * own when it has one, else the business's first.
 */
async function locationForBusinessEvent(
  businessId: string,
  configured: string | undefined,
): Promise<string | null> {
  if (configured) return configured;
  const { rows } = await query<{ id: string }>(
    "SELECT id FROM locations WHERE business_id = $1 ORDER BY created_at, id LIMIT 1",
    [businessId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Fetch events from the remote that we haven't seen yet and replay them
 * locally via applySyncEvent() — same engine as the client offline queue.
 */
export async function runServerPull(
  businessId: string,
  options: ServerSyncRunOptions = {},
): Promise<PullResult> {
  const config = await getServerSyncConfig(businessId);
  if (!config?.enabled || !config.remoteUrl?.trim() || !config.token?.trim()) {
    return { status: "disabled" };
  }

  const state = await getServerSyncState(businessId);
  const batchSize = config.batchSize ?? 100;
  const afterId = state.lastPulledEventId ?? 0;
  const afterTxid = state.lastPulledTxid;
  const now = new Date();
  if (!options.force && !attemptDue(state.pullNextAttemptAt, now)) {
    return { status: "backoff", until: state.pullNextAttemptAt! };
  }

  await setSetting(businessId, SETTING_KEYS.serverSyncState, {
    ...state,
    lastPullAttemptAt: now.toISOString(),
  } satisfies ServerSyncState);

  const fail = async (error: string): Promise<PullResult> => {
    const s = await getServerSyncState(businessId);
    const failures = s.pullFailures + 1;
    await setSetting(businessId, SETTING_KEYS.serverSyncState, {
      ...s,
      lastPullError: error,
      pullFailures: failures,
      pullNextAttemptAt: nextAttemptAt(failures, now),
    } satisfies ServerSyncState);
    await query(
      `INSERT INTO server_sync_log (business_id, direction, status, events_count, error, last_event_id)
       VALUES ($1, 'pull', 'error', 0, $2, $3)`,
      [businessId, error, afterId],
    );
    return { status: "error", error };
  };

  // Fetch from remote. `afterTx` asks for the commit-safe (txid, id) order. A
  // site switching over from the id-only cursor sends 0 and re-reads from the
  // start once — every replay is idempotent, and an id cursor cannot be
  // translated into a transaction position without risking a gap. An older
  // central server ignores afterTx and answers by id, as before.
  const url =
    `${config.remoteUrl.trim().replace(/\/+$/, "")}/api/server-sync/pull?after=${afterId}&limit=${batchSize}` +
    `&afterTx=${encodeURIComponent(afterTxid ?? "0")}`;
  let remoteEvents: RemoteEvent[];
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${config.token.trim()}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return fail(`remote_rejected: HTTP ${res.status}`);
    const body = (await res.json()) as { events: RemoteEvent[] };
    remoteEvents = body.events ?? [];
  } catch (err) {
    return fail(
      `unreachable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Idle is not logged — see the same note in runServerPush.
  // An empty answer is still a successful contact: record it, or «آخرین
  // همگرایی» froze at the last time something happened to arrive.
  if (remoteEvents.length === 0) {
    await setSetting(businessId, SETTING_KEYS.serverSyncState, {
      ...(await getServerSyncState(businessId)),
      lastPullSuccessAt: now.toISOString(),
      pullFailures: 0,
      pullNextAttemptAt: null,
      lastPullError: null,
    } satisfies ServerSyncState);
    return { status: "ok", pulled: 0 };
  }

  // Replay each event locally in order. A failed event may advance the
  // transport cursor only after its complete replay envelope is durable in the
  // canonical dead-letter table. If we cannot persist that envelope we stop:
  // replays are idempotent, silent loss is not.
  let lastAppliedRemoteId = afterId;
  let lastAppliedTxid = afterTxid;
  let deferred = 0;
  let deadLettered = 0;
  let conflict = 0;
  for (const e of remoteEvents) {
    // A central running an older build sends the bigint id as a numeric
    // string; accept that exact shape rather than dead-lettering every event.
    const rawId: unknown = e.id;
    if (typeof rawId === "string" && /^[1-9][0-9]{0,15}$/.test(rawId)) {
      e.id = Number(rawId);
    }
    const txid =
      typeof e.txid === "string" && /^[0-9]{1,20}$/.test(e.txid)
        ? e.txid
        : null;
    if (
      !Number.isSafeInteger(e.id) ||
      !pullPositionAdvances(lastAppliedTxid, lastAppliedRemoteId, txid, e.id)
    ) {
      try {
        await recordServerPullDeadLetter(
          businessId,
          e,
          "remote_protocol_invalid_event_id",
        );
      } catch (recordError) {
        return fail(
          `dead_letter_persist_failed: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
        );
      }
      return fail("remote_protocol_invalid_event_id");
    }
    try {
      const input: SyncEventInput = {
        clientEventId: e.clientEventId,
        type: e.type,
        occurredAt: e.occurredAt,
        payload: e.payload,
      };
      const eventLocationId =
        e.locationId ??
        (await locationForBusinessEvent(businessId, config.locationId));
      if (!eventLocationId) return fail("business_event_without_location");
      const applied = await applySyncEvent(
        eventLocationId,
        { userId: e.actorUserId, role: e.actorRole as import("./auth").Role },
        input,
        "remote",
        {
          siteDeviceId: e.siteDeviceId ?? null,
          schemaVersion: e.schemaVersion ?? 1,
          pulledFromCloud: true,
        },
      );
      // Deferred and already-canonical terminal events are recoverable through
      // their own effect/dead-letter rows. Every other failure, including a
      // legacy order conflict, gets a replayable server_pull dead letter.
      const kind = classifySyncOutcome(applied);
      if (!applied.ok && kind !== "deferred" && kind !== "deadLettered") {
        throw new Error(applied.error ?? "apply_failed");
      }
      if (kind === "deferred") deferred += 1;
      else if (kind === "deadLettered") deadLettered += 1;
      else if (kind === "conflict") conflict += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `server-sync pull: failed to apply event ${String(e.clientEventId)}: ${message}`,
      );
      try {
        await recordServerPullDeadLetter(businessId, e, message);
      } catch (recordError) {
        return fail(
          `dead_letter_persist_failed: ${recordError instanceof Error ? recordError.message : String(recordError)}`,
        );
      }
      deadLettered += 1;
    }
    lastAppliedRemoteId = e.id;
    if (txid) lastAppliedTxid = txid;
  }

  const s = await getServerSyncState(businessId);
  await setSetting(businessId, SETTING_KEYS.serverSyncState, {
    ...s,
    lastPulledEventId: lastAppliedRemoteId,
    lastPulledTxid: lastAppliedTxid,
    lastPullSuccessAt: new Date().toISOString(),
    lastPullError: null,
    pullFailures: 0,
    pullNextAttemptAt: null,
  } satisfies ServerSyncState);
  await query(
    `INSERT INTO server_sync_log (business_id, direction, status, events_count, last_event_id)
     VALUES ($1, 'pull', 'ok', $2, $3)`,
    [businessId, remoteEvents.length, lastAppliedRemoteId],
  );
  return {
    status: "ok",
    pulled: remoteEvents.length,
    ...(deferred > 0 ? { deferred } : {}),
    ...(deadLettered > 0 ? { deadLettered } : {}),
    ...(conflict > 0 ? { conflict } : {}),
  };
}

export interface StagedCredentialOutcome {
  /** False means this tick must not move business data — same rule as before. */
  ready: boolean;
  /**
   * Why it is not ready, as the raw detail the sync tick hands to the durable
   * blocked record (issue #988). A boolean could not tell "the cloud is
   * unreachable" from "a rotation is mid-flight", and from the outside those
   * two look identical while demanding opposite fixes.
   */
  error: string | null;
  /**
   * True when the probe never got an answer: DNS, TCP, TLS, a timeout or a 5xx.
   * The credential was not refused, so the gate must not treat "we could not ask"
   * as "the cloud revoked us" — the still-valid credential is proven on the next
   * push/pull, where a real revocation answers 401/403.
   */
  transient?: boolean;
}

/**
 * Receive and promote a staged replacement without exposing it to an owner
 * browser, with the reason attached.
 */
export async function refreshStagedSiteCredentialAttempt(
  businessId: string,
): Promise<StagedCredentialOutcome> {
  const config = await getServerSyncConfig(businessId);
  if (!config?.remoteUrl || !config.token || !config.siteDeviceId) {
    return { ready: true, error: null };
  }
  const base = config.remoteUrl.trim().replace(/\/+$/, "");
  try {
    const response = await fetch(
      `${base}/api/server-sync/credential-rotation`,
      {
        headers: { Authorization: `Bearer ${config.token}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) {
      // A refused credential is a revocation (401/403); a 5xx is the cloud
      // having a bad moment and must not be read as one.
      return {
        ready: false,
        error: `credential_rotation_http_${response.status}`,
        transient: response.status >= 500,
      };
    }
    const handoff = (await response.json()) as {
      pending?: boolean;
      token?: string;
    };
    let token = config.token;
    if (handoff.token) {
      token = handoff.token;
      await setServerSyncConfig(businessId, { ...config, token });
    }
    if (!handoff.pending) return { ready: true, error: null };
    const ack = await fetch(`${base}/api/server-sync/credential-rotation/ack`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    return ack.ok
      ? { ready: true, error: null }
      : { ready: false, error: `credential_rotation_ack_http_${ack.status}` };
  } catch (error) {
    return {
      ready: false,
      // The probe never reached the cloud. Not evidence of a revocation (see
      // `transient` on StagedCredentialOutcome): the tick keeps moving data with
      // the credential it already holds, and a genuinely revoked one is refused
      // by push/pull with 401/403.
      transient: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Ask the paired central server to permit one re-application of these events
 * (issue #1446). Machine-to-machine with the site credential; the central
 * endpoint only ever marks an event *it has not applied* as retryable.
 */
export async function requestRemoteEventRetry(
  businessId: string,
  clientEventIds: string[],
): Promise<{ status: "skipped" | "ok" | "error"; requested?: number; error?: string }> {
  const config = await getServerSyncConfig(businessId);
  if (!config?.enabled || !config.remoteUrl?.trim() || !config.token?.trim()) {
    return { status: "skipped" };
  }
  const base = config.remoteUrl.trim().replace(/\/+$/, "");
  try {
    const response = await fetch(`${base}/api/server-sync/retry-events`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.token.trim()}`,
      },
      body: JSON.stringify({ clientEventIds }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      return { status: "error", error: `retry_rejected: HTTP ${response.status}` };
    }
    const body = (await response.json()) as { requested?: unknown };
    return {
      status: "ok",
      requested: Number.isSafeInteger(body.requested) ? Number(body.requested) : 0,
    };
  } catch (error) {
    return {
      status: "error",
      error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
    };
  }
}

/** Boolean contract the rotation step has always offered its callers. */
export async function refreshStagedSiteCredential(
  businessId: string,
): Promise<boolean> {
  return (await refreshStagedSiteCredentialAttempt(businessId)).ready;
}

/**
 * A pairing snapshot can commit locally while the acknowledgement response is
 * lost. The durable session fields in the site config let the normal sync tick
 * finish activation later without reusing the one-time code or minting a new
 * credential.
 *
 * When the pairing completed without durable session ids (pairingSessionId /
 * installationId were not supplied), there is nothing to acknowledge on the
 * cloud — the snapshot is already the truth.  The function tolerates their
 * absence and simply clears the pending flag.
 */
export async function acknowledgePendingPairing(
  businessId: string,
): Promise<
  { status: "skipped" } | { status: "ok" } | { status: "error"; error: string }
> {
  const config = await getServerSyncConfig(businessId);
  if (!config?.pairingPending) {
    return { status: "skipped" };
  }
  if (!config.remoteUrl?.trim() || !config.token?.trim()) {
    return { status: "skipped" };
  }

  // When the pairing supplied durable session ids, confirm the committed
  // snapshot with the cloud before promoting.  Without them the snapshot
  // already committed and there is no session to acknowledge.
  if (config.pairingSessionId && config.installationId) {
    try {
      const response = await fetch(
        `${config.remoteUrl.trim().replace(/\/+$/, "")}/api/pairing/acknowledge`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.token.trim()}`,
          },
          body: JSON.stringify({
            pairingSessionId: config.pairingSessionId,
            installationId: config.installationId,
          }),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!response.ok)
        return {
          status: "error",
          error: `pairing_acknowledgement_failed: HTTP ${response.status}`,
        };
    } catch (error) {
      return {
        status: "error",
        error: `pairing_acknowledgement_unreachable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  // Pairing is the owner's explicit consent to connect this install.
  // Atomically promote this configuration to an active Hybrid sync target
  // by clearing the transient pairing fields; a lost acknowledgement
  // response retries this same step on the next tick.
  const activated = { ...config, enabled: true };
  delete activated.pairingPending;
  delete activated.pairingSessionId;
  delete activated.installationId;
  await setServerSyncConfig(businessId, activated);
  /*
   * Migration 0318 — the first block of order numbers, before the first sale.
   * Pairing is the one moment the cloud is certainly reachable, and without a
   * block the till would have to refuse its first bill until the next tick
   * happened to renew one. `ensureOrderNumberLease` is a no-op for a business
   * that is not hybrid and never throws for a cloud-side failure.
   */
  await ensureOrderNumberLease(businessId);
  return { status: "ok" };
}

// ---------------------------------------------------------------------------
// Combined tick (push then pull)
// ---------------------------------------------------------------------------

/**
 * Which step of the security control plane is holding this tick's business
 * data back, and what it said.
 *
 * Three things stand between a Hybrid install and a push: a pairing
 * acknowledgement still owed to the cloud, a staged site credential the cloud
 * has not released yet, and the IAM reconciliation itself. The first two used
 * to skip the tick in silence and only the third logged anything — which is how
 * issue #988's install went nine days with an unreachable cloud, a gate closed
 * on the *credential* step, and no surface that could say so.
 */
export type OperationalGateReason =
  | "reconciled"
  | "not_configured"
  /**
   * Issue #987 — the cloud has not taken this install's committed pairing
   * snapshot yet, so it does not authenticate the device and operational
   * traffic would only collect 401s. The gate is closed for the same reason
   * the tick used to `continue` on it; recording it is what #988 asked for.
   */
  | "pairing_pending"
  | "credential_unsettled"
  | "iam_failed";

export interface OperationalGate {
  /** False means this business's master data, push and pull are skipped. */
  ready: boolean;
  reason: OperationalGateReason;
  /** The paired site to record against; null before pairing has one. */
  siteDeviceId: string | null;
  /** Raw detail for the durable record and for support; never rendered as-is. */
  error: string | null;
}

/**
 * Decide the gate, in one place, so obeying it and recording it cannot drift.
 *
 * Total by construction: one business's unreadable settings row must not stop
 * the loop reaching the next one, and a gate this module cannot evaluate is a
 * gate that is closed — never one that is silently open.
 */
export async function runOperationalSyncGate(businessId: string): Promise<OperationalGate> {
  let siteDeviceId: string | null = null;
  try {
    const config = await getServerSyncConfig(businessId);
    siteDeviceId = config?.siteDeviceId ?? null;
    // Only a paired install can be *blocked*. An install that has not been
    // activated yet has no cloud to be gated by, and calling its waiting state
    // a failure would make every pairing in flight look broken.
    const paired = Boolean(
      config?.enabled && config.remoteUrl?.trim() && config.token?.trim() && siteDeviceId,
    );
    try {
      const ack = await acknowledgePendingPairing(businessId);
      if (ack.status === "error") {
        // Retried by the next tick, exactly as before — but a pairing that has
        // been failing for nine days is now a blocked install rather than a
        // line in a console nobody opens. An install that has not been activated
        // yet is still `not_configured`: nothing is being held back from it.
        return paired
          ? { ready: false, reason: "pairing_pending", siteDeviceId, error: ack.error }
          : { ready: false, reason: "not_configured", siteDeviceId, error: ack.error };
      }
      const credential = await refreshStagedSiteCredentialAttempt(businessId);
      /*
       * A probe that never got an answer does not close the gate. The security
       * plane exists to apply a revocation or a rotation *before* business data,
       * and neither is known here: the cloud was unreachable, not refusing. The
       * credential in hand is still what push/pull authenticate with, and a
       * genuine revocation answers 401/403 there — which is the block that
       * actually means something. Treating "we could not ask" as "we are not
       * trusted" is what held this install's whole queue back for days while
       * every other endpoint on the same host answered.
       */
      if (!credential.ready && !credential.transient) {
        return paired
          ? {
              ready: false,
              reason: "credential_unsettled",
              siteDeviceId,
              // Whatever the rotation step actually hit — a refused answer, a
              // hand-off still waiting to be closed — is what the block record
              // shows, because that is what the owner has to act on.
              error: credential.error ?? "site_credential_rotation_pending",
            }
          : { ready: false, reason: "not_configured", siteDeviceId, error: null };
      }
      if (!credential.ready && credential.transient) {
        console.error(
          `site credential probe unreachable for business ${businessId}; ` +
            `continuing with the current credential: ${credential.error ?? "unknown"}`,
        );
      }
    } catch (err) {
      // Preserved from the step this replaced: a throw here is not proof the
      // gate is closed, so the IAM reconciliation below still gets to answer.
      console.error(`pairing acknowledgement failed for business ${businessId}:`, err);
    }
    if (!paired) return { ready: false, reason: "not_configured", siteDeviceId, error: null };
    const iam = await runIamSyncAttempt(businessId);
    return {
      ready: iam.ready,
      reason: iam.ready
        ? "reconciled"
        : iam.reason === "not_configured"
          ? "not_configured"
          : "iam_failed",
      siteDeviceId: iam.siteDeviceId ?? siteDeviceId,
      error: iam.error,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`operational sync gate could not be evaluated for business ${businessId}:`, message);
    return { ready: false, reason: "iam_failed", siteDeviceId, error: message };
  }
}

export async function runServerSyncTick(): Promise<void> {
  // Discovery spans tenants; each business's sync then runs scoped to it.
  const rows = await withoutTenantScope("platform", async () => {
    const result = await query<{ business_id: string }>(
      `SELECT c.business_id FROM settings c
         JOIN settings p ON p.business_id=c.business_id AND p.location_id IS NULL
                        AND p.key=$2 AND p.value->>'profile'='hybrid'
        WHERE c.key=$1 AND c.location_id IS NULL`,
      [SETTING_KEYS.serverSyncConfig, SETTING_KEYS.deploymentProfile],
    );
    return result.rows;
  });

  for (const row of rows) {
    // Issue #987's acknowledgement retry and the staged-credential hand-off are
    // not separate `continue`s any more: `runOperationalSyncGate()` below runs
    // them in order and *says why* it closed, so every step that can hold a
    // tick back is recorded (issue #988) instead of being a log line.
    // Security control-plane reconciliation always gates operational traffic.
    // A suspension or permission revocation must land before queued orders.
    const gate = await withTenant(row.business_id, () =>
      runOperationalSyncGate(row.business_id),
    );
    const iamReady = gate.reason === "reconciled";
    /*
     * Issue #988 — the gate stays; the silence does not. Until now a gated tick
     * produced one `console.error` line on the machine and nothing else, so an
     * install could keep taking sales that never reached the cloud for nine days
     * (1 092 ticks) while every health surface read "healthy". The outcome now
     * lands in `iam_operational_sync_block_state`, which the connection badge,
     * Settings → اتصال و همگام‌سازی and the device fleet read, and which raises
     * one alert per episode once the block runs past
     * OPERATIONAL_SYNC_ALERT_AFTER_TICKS.
     *
     * `not_configured` is the one answer that is not a blocked tick — but it
     * does mean the gate is no longer holding anything, so an earlier episode is
     * closed out rather than left accusing a cloud this install no longer talks
     * to. Both recorders swallow their own errors on purpose: failing to write
     * *visibility* must never change what the security gate decides.
     */
    if (gate.siteDeviceId) {
      const siteDeviceId = gate.siteDeviceId;
      await withTenant(row.business_id, async () => {
        if (gate.reason === "reconciled" || gate.reason === "not_configured") {
          await clearOperationalSyncBlock(row.business_id, siteDeviceId);
        } else {
          await recordOperationalSyncBlocked(row.business_id, siteDeviceId, {
            error: gate.error ?? gate.reason,
          });
        }
      });
    }
    if (!iamReady) {
      // The line the outage used to be reduced to, now carrying which step
      // closed the gate — the durable record is the surface, this is the trace.
      console.error(
        `IAM sync blocked operational sync for business ${row.business_id}: ${gate.reason}`
          + (gate.error ? ` (${gate.error})` : ""),
      );
      continue;
    }
    const locked = await withDistributedLock(
      LOCK_KEYS.serverSyncRound(row.business_id),
      async () => {
        // Master data before operational events, in both directions: an order the
        // desktop pushes names menu items and customers the central server must
        // already hold, and an order it pulls names ones this desktop must hold.
        try {
          await withTenant(row.business_id, () => runMasterSync(row.business_id));
        } catch (err) {
          console.error(
            `master-data sync failed for business ${row.business_id}:`,
            err,
          );
        }
        /*
         * Migration 0318 — keep the till's block of order numbers ahead of its
         * sales. The allocator itself runs locally and needs no cloud; only this
         * renewal does, and it is a no-op until the current block reaches its low
         * watermark. Before push/pull on purpose: a lease granted now is already
         * on disk when the bills below arrive.
         */
        try {
          await withTenant(row.business_id, () => ensureOrderNumberLease(row.business_id));
        } catch (err) {
          console.error(
            `order-number lease renewal failed for business ${row.business_id}:`,
            err,
          );
        }
        try {
          // Phase 45: the branch settings and switches the cloud owns, before this
          // tick's events, so the bills pulled below land on the cloud's business day.
          await withTenant(row.business_id, () =>
            runSiteProfileSync(row.business_id),
          );
          // Issue #839 §19: the same tick carries the branch's read-only vehicle
          // mirror to a paired dealership desktop (and back the cloud's answers to
          // its queued holds). It is a no-op for any business that is not the
          // automotive trade, and it never touches the ledger.
          await withTenant(row.business_id, () =>
            runAutomotiveStockSync(row.business_id),
          );
        } catch (err) {
          console.error(
            `site profile sync failed for business ${row.business_id}:`,
            err,
          );
        }
        try {
          await withTenant(row.business_id, () => runServerPush(row.business_id));
        } catch (err) {
          console.error(
            `server-sync push failed for business ${row.business_id}:`,
            err,
          );
        }
        try {
          await withTenant(row.business_id, async () => {
            await runServerPull(row.business_id);
            await reconcileDeferredSyncEvents(row.business_id);
            // Hourly: do this desktop and the central server agree on each day's
            // settled sales? (sync-health-service.ts; skipped while work is queued.)
            await runDriftCheck(row.business_id);
          });
        } catch (err) {
          console.error(
            `server-sync pull/reconciliation failed for business ${row.business_id}:`,
            err,
          );
        }
        try {
          // Dashboard visibility only — no credential involved. See app-update.ts.
          await withTenant(row.business_id, async () => {
            const config = await getServerSyncConfig(row.business_id);
            await refreshAppUpdateStatus(row.business_id, config);
          });
        } catch (err) {
          console.error(
            `app-update check failed for business ${row.business_id}:`,
            err,
          );
        }
      },
    );
    if (!locked.ok) {
      console.error(
        `server-sync round lock unavailable for business ${row.business_id} (${locked.reason}); skipping this tick`
          + (locked.error ? `: ${locked.error}` : ""),
      );
    }
  }
}

export const SERVER_SYNC_INTERVAL_MS = 30_000; // 30 s

// ---------------------------------------------------------------------------
// Central side: the half of the link nothing used to run
// ---------------------------------------------------------------------------

/**
 * The receiving (central) half of Hybrid sync. runServerSyncTick only runs on
 * a site, so before this existed the central never retried a deferred event
 * on its own, and never expired a pairing session. A site event that arrived
 * before its prerequisite waited for that same site to re-send it, and the
 * site's push stalled behind it until then.
 *
 * Expires stale pairing sessions (cloud-side state), then retries each
 * business's dependency-deferred inbox rows. Discovery spans tenants; each
 * business's reconciliation runs scoped to it, and one failing business never
 * stops the next.
 */
export async function runCentralSyncMaintenanceTick(): Promise<void> {
  await expireStalePairingSessions().catch((error) => {
    console.error("pairing-session cleanup failed:", error);
  });

  const rows = await withoutTenantScope("platform", async () => {
    const result = await query<{ business_id: string }>(
      `SELECT DISTINCT business_id FROM sync_domain_effects WHERE status = 'deferred'`,
    );
    return result.rows;
  });
  for (const row of rows) {
    try {
      await withTenant(row.business_id, () =>
        reconcileDeferredSyncEvents(row.business_id),
      );
    } catch (err) {
      console.error(
        `central sync reconciliation failed for business ${row.business_id}:`,
        err,
      );
    }
  }
}

export const CENTRAL_SYNC_MAINTENANCE_INTERVAL_MS = 60_000; // 1 min
