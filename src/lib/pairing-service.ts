/**
 * The online server's half of desktop pairing: issuing codes from the
 * super-admin console, and trading a redeemed code for a snapshot of the
 * business configuration.
 *
 * DB-touching, so per repo convention it has no direct unit test — the pure
 * logic it leans on is covered by pairing-codes.test.ts and
 * pairing-snapshot.test.ts, and the transactional behaviour by
 * integration/pairing.integration.test.ts.
 */
import { createHash } from "node:crypto";
import { getPool, query, withoutTenantScope } from "./db";
import { orderAccountTree } from "./account-hierarchy";
import type { AccountType } from "./coa-template";
import { effectiveFeatures } from "./features";
import type { Industry } from "./industries";
import {
  generatePairingCode,
  hashPairingCode,
  pairingCodeState,
  PAIRING_CODE_TTL_HOURS,
  type PairingCodeState,
} from "./pairing-codes";
import {
  LEGACY_PAIRING_SNAPSHOT_VERSION,
  LegacySnapshotNotRepresentable,
  PAIRING_REQUIRES_NEWER_CLIENT,
  PAIRING_SNAPSHOT_VERSION,
  SNAPSHOT_BRANCH_SETTING_KEYS,
  accountNeedsNewerClient,
  type PairingSnapshot,
} from "./pairing-snapshot";
import { SETTING_KEYS } from "./settings";
import { generateSyncToken } from "./sync-token";
import {
  decryptSecret,
  encryptSecret,
  resolveEncryptionKey,
} from "./integrations/secrets";
import { REPLICATION_DOMAIN_CONTRACT } from "./data-ownership";
import { buildIamSnapshot } from "./iam/service";
import { ORDER_PAYMENT_ROUTING_SETTING } from "./order-payment-routing-service";

export interface PairingCodeSummary {
  id: string;
  businessId: string;
  locationId: string;
  expiresAt: string;
  redeemedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  state: PairingCodeState;
}

// A type alias rather than an interface: `query<T>` constrains T to
// Record<string, unknown>, which only object-literal aliases satisfy (see the
// row types in api-auth.ts and server-sync.ts for the same shape).
type CodeRow = {
  id: string;
  business_id: string;
  location_id: string;
  expires_at: Date;
  redeemed_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
};

function toSummary(row: CodeRow, now: Date): PairingCodeSummary {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    expiresAt: row.expires_at.toISOString(),
    redeemedAt: row.redeemed_at?.toISOString() ?? null,
    revokedAt: row.revoked_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    state: pairingCodeState(
      {
        expiresAt: row.expires_at,
        redeemedAt: row.redeemed_at,
        revokedAt: row.revoked_at,
      },
      now,
    ),
  };
}

/**
 * Issue a fresh code for a business, revoking whatever live code it already
 * had. The partial unique index enforces one-live-per-business, so revoking
 * first is not a nicety — it is what makes re-issuing possible at all.
 *
 * Runs under whichever scope the caller already established: the console wraps
 * it in `withPlatformScope`, and the owner's own «اتصال دستگاه» panel wraps it
 * in the ordinary tenant scope (`withTenantScope`), where RLS's `WITH CHECK`
 * confines the insert to the caller's business without needing a bypass.
 *
 * `issuedBy` is a `platform_users.id` and is nullable in the schema, so an
 * owner issuing their own code passes `session.platformUserId` — which is null
 * for a PIN-only staff login, and null is the honest value there rather than a
 * borrowed identity. (Only Owners reach this, and Owners are password logins,
 * so in practice it is set.)
 */
export async function listPairingLocations(
  businessId: string,
): Promise<Array<{ id: string; name: string }>> {
  const { rows } = await query<{ id: string; name: string }>(
    `SELECT id, name FROM locations WHERE business_id = $1 AND is_active ORDER BY name, created_at`,
    [businessId],
  );
  return rows;
}

export async function issuePairingCode(
  businessId: string,
  issuedBy: string | null,
  locationId: string,
): Promise<
  | { code: string; summary: PairingCodeSummary }
  | { error: "no_location" | "invalid_location" }
> {
  if (!locationId) return { error: "no_location" };
  const { rows: locationRows } = await query<{ id: string }>(
    `SELECT id FROM locations WHERE id = $1 AND business_id = $2 AND is_active`,
    [locationId, businessId],
  );
  if (!locationRows[0]) return { error: "invalid_location" };

  const code = generatePairingCode();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE install_pairing_codes SET revoked_at = now()
        WHERE business_id = $1 AND location_id = $2
          AND redeemed_at IS NULL AND revoked_at IS NULL`,
      [businessId, locationId],
    );
    const { rows } = await client.query<CodeRow>(
      `INSERT INTO install_pairing_codes
         (business_id, location_id, code_hash, expires_at, issued_by)
       VALUES ($1, $2, $3, now() + ($4 || ' hours')::interval, $5)
       RETURNING id, business_id, location_id, expires_at, redeemed_at, revoked_at, created_at`,
      [
        businessId,
        locationId,
        hashPairingCode(code),
        String(PAIRING_CODE_TTL_HOURS),
        issuedBy,
      ],
    );
    await client.query("COMMIT");
    return { code, summary: toSummary(rows[0], new Date()) };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function listPairingCodes(
  businessId: string,
): Promise<PairingCodeSummary[]> {
  const { rows } = await query<CodeRow>(
    `SELECT id, business_id, location_id, expires_at, redeemed_at, revoked_at, created_at
       FROM install_pairing_codes
      WHERE business_id = $1
      ORDER BY created_at DESC
      LIMIT 20`,
    [businessId],
  );
  const now = new Date();
  return rows.map((row) => toSummary(row, now));
}

/** Revoke a still-live code. Returns false if there was nothing live to revoke. */
export async function revokePairingCode(
  businessId: string,
  codeId: string,
): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE install_pairing_codes SET revoked_at = now()
      WHERE id = $1 AND business_id = $2 AND redeemed_at IS NULL AND revoked_at IS NULL`,
    [codeId, businessId],
  );
  return (rowCount ?? 0) > 0;
}

export type PairingSessionState =
  | "issued"
  | "redeeming"
  | "snapshot_ready"
  | "downloaded"
  | "local_commit_pending"
  | "completed"
  | "expired"
  | "abandoned"
  | "revoked";

type PairingSessionRow = {
  id: string;
  install_pairing_code_id: string;
  business_id: string;
  location_id: string;
  site_device_id: string;
  installation_id: string;
  device_name: string;
  state: PairingSessionState;
  sync_token_ciphertext: string;
  snapshot_ciphertext: string | null;
  expires_at: Date;
};

export type RedeemResult =
  | {
      ok: true;
      snapshot: PairingSnapshot;
      pairingSessionId: string;
      resumed: boolean;
    }
  | {
      ok: false;
      error:
        | "code_not_found"
        | "code_expired"
        | "code_already_redeemed"
        | "code_revoked"
        | "pairing_payment_routing_unsupported"
        | "pairing_session_unavailable"
        | typeof PAIRING_REQUIRES_NEWER_CLIENT;
    };

/**
 * What the desktop says it can read. Absent means a desktop built before the
 * version was declared, which is the released v1.0.28 reader: it is served
 * version 6, and only when the chart holds nothing v6 would lose.
 */
export interface RedeemOptions {
  maxSnapshotVersion?: number;
}

export type AcknowledgePairingResult =
  | { ok: true; state: "completed" }
  | {
      ok: false;
      error:
        | "pairing_session_not_found"
        | "pairing_session_expired"
        | "pairing_session_mismatch"
        | "pairing_session_unavailable";
    };

export function canonicalInstallationId(
  raw: string | null | undefined,
  clientIp: string | null,
  deviceName: string,
): string {
  const supplied = raw?.trim();
  if (supplied && supplied.length >= 8 && supplied.length <= 200)
    return supplied;
  // Old desktop builds did not send an instance id. Keep their one-code flow
  // working, but bind the compatibility session deterministically so retries
  // from the same caller resume instead of minting another device.
  return `legacy:${createHash("sha256")
    .update(`${clientIp ?? "unknown"}:${deviceName}`)
    .digest("hex")}`;
}

async function expireStalePairingSessionsInTransaction(
  client: import("pg").PoolClient,
): Promise<void> {
  const expired = await client.query<{ site_device_id: string }>(
    `UPDATE pairing_sessions
        SET state='expired', updated_at=now(), last_error_code='pairing_session_expired'
      WHERE state IN ('redeeming','snapshot_ready','downloaded','local_commit_pending')
        AND expires_at <= now()
      RETURNING site_device_id`,
  );
  if (expired.rowCount) {
    await client.query(
      `UPDATE site_devices
          SET status='revoked', revoked_at=COALESCE(revoked_at, now())
        WHERE id = ANY($1::uuid[]) AND status='pending'`,
      [expired.rows.map((row) => row.site_device_id)],
    );
    await client.query(
      `DELETE FROM site_sync_credentials WHERE site_device_id = ANY($1::uuid[])`,
      [expired.rows.map((row) => row.site_device_id)],
    );
  }
}

/**
 * Expire orphaned pairing sessions and revoke their pending credentials. This
 * runs from the server-sync tick as well as the redemption path, so an
 * abandoned install is cleaned up even when nobody opens the pairing UI.
 */
export async function expireStalePairingSessions(): Promise<void> {
  await withoutTenantScope("platform", async () => {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await expireStalePairingSessionsInTransaction(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}

/**
 * Whether the chart behind a code holds state a legacy reader would lose. Read
 * with the same predicate the producer uses, so the refusal and the build can
 * never disagree about it. A code that does not exist answers false, and the
 * normal path reports `code_not_found`.
 */
async function chartNeedsNewerClient(rawCode: string): Promise<boolean> {
  const { rows } = await query<{ is_active: boolean; is_contra: boolean }>(
    `SELECT a.is_active, a.is_contra
       FROM install_pairing_codes c
       JOIN accounts a ON a.business_id = c.business_id
      WHERE c.code_hash = $1`,
    [hashPairingCode(rawCode)],
  );
  return rows.some((r) => accountNeedsNewerClient({ isActive: r.is_active, isContra: r.is_contra }));
}

async function saveBuiltSnapshot(
  sessionId: string,
  snapshot: PairingSnapshot,
): Promise<boolean> {
  const ciphertext = encryptSecret(
    JSON.stringify(snapshot),
    resolveEncryptionKey(process.env),
  );
  const { rowCount } = await query(
    `UPDATE pairing_sessions
        SET snapshot_ciphertext=$2, state='snapshot_ready', updated_at=now(), last_error_code=NULL
      WHERE id=$1 AND state='redeeming' AND expires_at > now()`,
    [sessionId, ciphertext],
  );
  return (rowCount ?? 0) === 1;
}

/**
 * Trade a pairing code for a resumable snapshot. A newly-created session owns
 * a pending device and credential; it becomes active only after the local
 * install acknowledges its committed transaction.
 */
export async function redeemPairingCode(
  rawCode: string,
  clientIp: string | null,
  deviceName = "Windows Bizamiz",
  installationId?: string | null,
  options: RedeemOptions = {},
): Promise<RedeemResult> {
  return withoutTenantScope("pairing-redeem", async () => {
    const cleanDeviceName =
      deviceName.trim().slice(0, 120) || "Windows Bizamiz";
    const stableInstallationId = canonicalInstallationId(
      installationId,
      clientIp,
      cleanDeviceName,
    );
    const capable = (options.maxSnapshotVersion ?? 0) >= PAIRING_SNAPSHOT_VERSION;
    const version = capable ? PAIRING_SNAPSHOT_VERSION : LEGACY_PAIRING_SNAPSHOT_VERSION;
    // Checked before anything is written: a refusal spends no code and creates
    // no session, so the same code still works for an updated desktop.
    if (!capable && (await chartNeedsNewerClient(rawCode))) {
      return { ok: false, error: PAIRING_REQUIRES_NEWER_CLIENT };
    }
    const key = resolveEncryptionKey(process.env);
    const client = await getPool().connect();
    let session: PairingSessionRow | null = null;
    let shouldBuildSnapshot = false;
    let resumed = false;
    try {
      await client.query("BEGIN");
      await expireStalePairingSessionsInTransaction(client);
      const { rows } = await client.query<CodeRow>(
        `SELECT id, business_id, location_id, expires_at, redeemed_at, revoked_at, created_at
           FROM install_pairing_codes WHERE code_hash = $1 FOR UPDATE`,
        [hashPairingCode(rawCode)],
      );
      const code = rows[0];
      if (!code) {
        await client.query("ROLLBACK");
        return { ok: false, error: "code_not_found" };
      }

      const existing = await client.query<PairingSessionRow>(
        `SELECT id,install_pairing_code_id,business_id,location_id,site_device_id,installation_id,
                device_name,state,sync_token_ciphertext,snapshot_ciphertext,expires_at
           FROM pairing_sessions WHERE install_pairing_code_id=$1 FOR UPDATE`,
        [code.id],
      );
      session = existing.rows[0] ?? null;
      if (session) {
        if (session.installation_id !== stableInstallationId) {
          await client.query("ROLLBACK");
          return { ok: false, error: "code_already_redeemed" };
        }
        if (
          session.state === "expired" ||
          session.expires_at.getTime() <= Date.now()
        ) {
          await client.query("ROLLBACK");
          return { ok: false, error: "code_expired" };
        }
        if (session.state === "completed") {
          // Recovery ends at the atomic local-commit acknowledgement. Returning
          // the snapshot/token after that would turn an old one-time code into
          // a reusable credential download.
          await client.query("ROLLBACK");
          return { ok: false, error: "code_already_redeemed" };
        }
        if (session.state === "revoked" || session.state === "abandoned") {
          await client.query("ROLLBACK");
          return { ok: false, error: "pairing_session_unavailable" };
        }
        resumed = true;
        shouldBuildSnapshot = !session.snapshot_ciphertext;
        await client.query("COMMIT");
      } else {
        const state = pairingCodeState(
          {
            expiresAt: code.expires_at,
            redeemedAt: code.redeemed_at,
            revokedAt: code.revoked_at,
          },
          new Date(),
        );
        if (state !== "valid") {
          await client.query("ROLLBACK");
          return { ok: false, error: state === "code_pending_activation" ? "pairing_session_unavailable" : state };
        }

        // Cutover takes the same branch lock and checks for pending devices
        // after acquiring it. Read the flag in a separate statement so its
        // snapshot cannot predate a cutover that held the lock first.
        await client.query("SELECT id FROM locations WHERE business_id = $1 AND id = $2 FOR UPDATE",
          [code.business_id, code.location_id]);
        const { rows: [routing] } = await client.query<{ enabled: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM settings WHERE business_id = $1 AND location_id = $2
             AND key = $3 AND value->'enabled' = 'true'::jsonb) AS enabled`,
          [code.business_id, code.location_id, ORDER_PAYMENT_ROUTING_SETTING],
        );
        if (routing.enabled) {
          await client.query("ROLLBACK");
          return { ok: false, error: "pairing_payment_routing_unsupported" };
        }

        const syncToken = generateSyncToken();
        const deviceRows = await client.query<{
          id: string;
          public_id: string;
          display_name: string;
        }>(
          `INSERT INTO site_devices (business_id, location_id, display_name, status)
           VALUES ($1, $2, $3, 'pending')
           RETURNING id, public_id, display_name`,
          [code.business_id, code.location_id, cleanDeviceName],
        );
        const device = deviceRows.rows[0];
        await client.query(
          `INSERT INTO site_sync_credentials (site_device_id, business_id, token_hash)
           VALUES ($1, $2, $3)`,
          [
            device.id,
            code.business_id,
            createHash("sha256").update(syncToken).digest("hex"),
          ],
        );
        const sessionRows = await client.query<PairingSessionRow>(
          `INSERT INTO pairing_sessions
             (install_pairing_code_id,business_id,location_id,site_device_id,installation_id,device_name,
              state,sync_token_ciphertext,expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,'redeeming',$7,$8)
           RETURNING id,install_pairing_code_id,business_id,location_id,site_device_id,installation_id,
                     device_name,state,sync_token_ciphertext,snapshot_ciphertext,expires_at`,
          [
            code.id,
            code.business_id,
            code.location_id,
            device.id,
            stableInstallationId,
            cleanDeviceName,
            encryptSecret(syncToken, key),
            code.expires_at,
          ],
        );
        session = sessionRows.rows[0];
        await client.query(
          `UPDATE install_pairing_codes SET redeemed_at=now(), redeemed_ip=$2 WHERE id=$1`,
          [code.id, clientIp],
        );
        await client.query("COMMIT");
        shouldBuildSnapshot = true;
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }

    if (!session) return { ok: false, error: "pairing_session_unavailable" };
    let snapshot: PairingSnapshot;
    if (shouldBuildSnapshot) {
      try {
        const syncToken = decryptSecret(session.sync_token_ciphertext, key);
        const device = await query<{
          id: string;
          public_id: string;
          display_name: string;
        }>(
          `SELECT id,public_id,display_name FROM site_devices
            WHERE id=$1 AND business_id=$2 AND status='pending'`,
          [session.site_device_id, session.business_id],
        );
        if (!device.rows[0])
          return { ok: false, error: "pairing_session_unavailable" };
        snapshot = await buildPairingSnapshot(
          session.business_id,
          session.location_id,
          {
            id: device.rows[0].id,
            publicId: device.rows[0].public_id,
            displayName: device.rows[0].display_name,
          },
          syncToken,
          version,
        );
        if (!(await saveBuiltSnapshot(session.id, snapshot)))
          return { ok: false, error: "pairing_session_unavailable" };
      } catch (error) {
        if (error instanceof LegacySnapshotNotRepresentable) {
          // The session stays in `redeeming`, unbuilt: a capable retry on the
          // same installation builds version 7 from it.
          await query(
            `UPDATE pairing_sessions SET last_error_code=$2,updated_at=now()
              WHERE id=$1 AND state='redeeming'`,
            [session.id, PAIRING_REQUIRES_NEWER_CLIENT],
          ).catch(() => {});
          return { ok: false, error: PAIRING_REQUIRES_NEWER_CLIENT };
        }
        await query(
          `UPDATE pairing_sessions SET last_error_code='snapshot_build_failed',updated_at=now()
            WHERE id=$1 AND state='redeeming'`,
          [session.id],
        ).catch(() => {});
        console.error("pairing snapshot build failed", error);
        return { ok: false, error: "pairing_session_unavailable" };
      }
    } else {
      try {
        snapshot = JSON.parse(
          decryptSecret(session.snapshot_ciphertext!, key),
        ) as PairingSnapshot;
      } catch {
        return { ok: false, error: "pairing_session_unavailable" };
      }
      // A session built for a capable desktop is never handed to a legacy one:
      // the legacy reader cannot hold what the v7 snapshot carries.
      if (!capable && snapshot.version !== LEGACY_PAIRING_SNAPSHOT_VERSION) {
        return { ok: false, error: PAIRING_REQUIRES_NEWER_CLIENT };
      }
      // The reverse: a session built as v6 (before this desktop was updated) is
      // not upgraded in place. Handing it to a capable desktop would be refused
      // there as a pre-#824 cloud. The honest answer is to issue a new code.
      if (capable && snapshot.version !== PAIRING_SNAPSHOT_VERSION) {
        return { ok: false, error: "pairing_session_unavailable" };
      }
    }

    await query(
      `UPDATE pairing_sessions
          SET state=CASE WHEN state IN ('snapshot_ready','redeeming') THEN 'downloaded' ELSE state END,
              downloaded_at=COALESCE(downloaded_at,now()),updated_at=now()
        WHERE id=$1`,
      [session.id],
    );
    return { ok: true, snapshot, pairingSessionId: session.id, resumed };
  });
}

/** Activate a pending credential only after the local pairing transaction committed. */
export async function acknowledgePairingSession(
  pairingSessionId: string,
  installationId: string,
  token: string,
): Promise<AcknowledgePairingResult> {
  return withoutTenantScope("pairing-redeem", async () => {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await expireStalePairingSessionsInTransaction(client);
      const { rows } = await client.query<
        PairingSessionRow & { token_hash: string }
      >(
        `SELECT s.id,s.install_pairing_code_id,s.business_id,s.location_id,s.site_device_id,s.installation_id,
                s.device_name,s.state,s.sync_token_ciphertext,s.snapshot_ciphertext,s.expires_at,c.token_hash
           FROM pairing_sessions s
           JOIN site_sync_credentials c ON c.site_device_id=s.site_device_id AND c.business_id=s.business_id
          WHERE s.id=$1 FOR UPDATE`,
        [pairingSessionId],
      );
      const session = rows[0];
      if (!session) {
        await client.query("ROLLBACK");
        return { ok: false, error: "pairing_session_not_found" };
      }
      if (
        session.installation_id !== installationId ||
        session.token_hash !== createHash("sha256").update(token).digest("hex")
      ) {
        await client.query("ROLLBACK");
        return { ok: false, error: "pairing_session_mismatch" };
      }
      if (session.state === "completed") {
        await client.query("COMMIT");
        return { ok: true, state: "completed" };
      }
      if (
        session.expires_at.getTime() <= Date.now() ||
        session.state === "expired"
      ) {
        await client.query("ROLLBACK");
        return { ok: false, error: "pairing_session_expired" };
      }
      if (
        !["snapshot_ready", "downloaded", "local_commit_pending"].includes(
          session.state,
        )
      ) {
        await client.query("ROLLBACK");
        return { ok: false, error: "pairing_session_unavailable" };
      }
      await client.query(
        `UPDATE pairing_sessions SET state='local_commit_pending',updated_at=now() WHERE id=$1`,
        [session.id],
      );
      await client.query(
        `UPDATE site_devices SET status='active' WHERE id=$1 AND business_id=$2 AND status='pending'`,
        [session.site_device_id, session.business_id],
      );
      await client.query(
        `UPDATE pairing_sessions SET state='completed',completed_at=now(),updated_at=now(),last_error_code=NULL WHERE id=$1`,
        [session.id],
      );
      await client.query("COMMIT");
      return { ok: true, state: "completed" };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  });
}

/**
 * Read the business's configuration into a transportable snapshot.
 *
 * Deliberately excludes everything transactional (orders, ledger entries,
 * stock movements) and everything machine-specific (backup destinations,
 * rollup config, sync state). What is left is the configuration a till needs
 * to start selling.
 *
 * Must be called from inside a bypassed scope — `redeemPairingCode` provides
 * one; it is exported only so the integration test can exercise it directly.
 */
export async function buildPairingSnapshot(
  businessId: string,
  locationId: string,
  siteDevice: PairingSnapshot["siteDevice"],
  syncToken: string,
  version: number = PAIRING_SNAPSHOT_VERSION,
): Promise<PairingSnapshot> {
  const iamSnapshot = await buildIamSnapshot(businessId, siteDevice.id);
  const [
    bizRes,
    locRes,
    locationIdentityRes,
    accountRes,
    catRes,
    itemRes,
    mediaAssetRes,
    modifierGroupRes,
    modifierRes,
    itemModifierRes,
    floorSectionRes,
    diningRes,
    inventoryRes,
    menuIngredientRes,
    modifierIngredientRes,
    paymentMethodRes,
    settingRes,
    features,
  ] = await Promise.all([
    query<{
      id: string;
      name: string;
      slug: string;
      timezone: string;
      industry: Industry;
    }>(
      `SELECT id, name, slug::text AS slug, subdomain::text AS subdomain, timezone, industry
           FROM businesses WHERE id = $1`,
      [businessId],
    ),
    query<{
      id: string;
      name: string;
      address: string | null;
      phone: string | null;
      timezone: string;
    }>(
      `SELECT id, name, address, phone, timezone FROM locations WHERE id = $1`,
      [locationId],
    ),
    query<{ id: string; name: string; timezone: string }>(
      `SELECT id,name,timezone FROM locations WHERE business_id=$1 AND is_active ORDER BY created_at`,
      [businessId],
    ),
    query<{
      id: string;
      parent_code: string | null;
      code: string;
      name: string;
      type: string;
      is_active: boolean;
      is_contra: boolean;
    }>(
      // The whole chart, archived rows included, each with its `is_active` and
      // `is_contra`.
      // Exporting only active rows left an active child of an archived parent
      // with a parentCode that no longer travelled, so the restore could only
      // flatten it (issue #824 finding 2). Archived accounts keep their history
      // on this side, so they belong in the snapshot too.
      `SELECT a.id, p.code AS parent_code, a.code, a.name, a.type::text AS type, a.is_active, a.is_contra
           FROM accounts a
           LEFT JOIN accounts p ON p.id = a.parent_id
          WHERE a.business_id = $1
          ORDER BY a.code`,
      [businessId],
    ),
    query<{ id: string; name: string; sort_order: number; is_active: boolean }>(
      `SELECT id, name, sort_order, is_active FROM menu_categories
          WHERE location_id = $1 ORDER BY sort_order, name`,
      [locationId],
    ),
    query<{
      id: string;
      category_id: string | null;
      name: string;
      description: string | null;
      sku: string | null;
      price: string;
      image_url: string | null;
      image_media_id: string | null;
      is_active: boolean;
      sort_order: number;
    }>(
      `SELECT id, category_id, name, description, sku, price, image_url, image_media_id,
                is_active, sort_order
           FROM menu_items WHERE location_id = $1 ORDER BY sort_order, name`,
      [locationId],
    ),
    // v4: the media rows this branch's menu actually points at. Minimal
    // replication — metadata only; the bytes are fetched from this server
    // on demand, so pairing never stalls on image payloads.
    query<{
      id: string;
      kind: string;
      file_name: string;
      mime_type: string;
      byte_size: string;
      storage_key: string;
      sha256: string;
    }>(
      `SELECT DISTINCT ma.id, ma.kind, ma.file_name, ma.mime_type,
                ma.byte_size::text AS byte_size, ma.storage_key, ma.sha256
           FROM media_assets ma
          WHERE ma.deleted_at IS NULL
            AND (
              EXISTS (
                SELECT 1 FROM menu_items mi
                 WHERE mi.image_media_id = ma.id AND mi.location_id = $1
              )
              OR EXISTS (
                SELECT 1 FROM items it
                 WHERE it.image_media_id = ma.id AND it.location_id = $1
              )
              OR EXISTS (
                SELECT 1 FROM item_media im
                  JOIN items it ON it.id = im.item_id
                 WHERE im.media_asset_id = ma.id AND it.location_id = $1
              )
            )`,
      [locationId],
    ),
    query<{
      id: string;
      name: string;
      min_select: number;
      max_select: number;
      is_active: boolean;
      sort_order: number;
    }>(
      `SELECT id, name, min_select, max_select, is_active, sort_order
           FROM modifier_groups WHERE location_id = $1 ORDER BY sort_order, name, id`,
      [locationId],
    ),
    query<{
      id: string;
      group_id: string;
      name: string;
      price_delta: string;
      is_active: boolean;
      sort_order: number;
    }>(
      `SELECT id, group_id, name, price_delta, is_active, sort_order
           FROM modifiers WHERE location_id = $1 ORDER BY group_id, sort_order, name`,
      [locationId],
    ),
    query<{
      menu_item_id: string;
      modifier_group_id: string;
      min_select_override: number | null;
      max_select_override: number | null;
      sort_order: number;
      is_active: boolean;
    }>(
      `SELECT mm.menu_item_id, mm.modifier_group_id, mm.min_select_override,
                mm.max_select_override, mm.sort_order, mm.is_active
           FROM menu_item_modifier_groups mm
           JOIN menu_items mi ON mi.id = mm.menu_item_id
          WHERE mi.location_id = $1`,
      [locationId],
    ),
    query<{
      id: string;
      name: string;
      color: string;
      assigned_waiter_id: string | null;
      sort_order: number;
    }>(
      `SELECT id, name, COALESCE(color, '#0f766e') AS color, assigned_waiter_id, sort_order
           FROM floor_sections WHERE location_id = $1 ORDER BY sort_order, name`,
      [locationId],
    ),
    query<{
      id: string;
      name: string;
      zone: string | null;
      section_id: string | null;
      capacity: number;
      status: string;
      pos_x: number;
      pos_y: number;
      width: number;
      height: number;
      shape: string;
      note: string | null;
      sort_order: number;
      is_active: boolean;
    }>(
      `SELECT id, name, zone, section_id, capacity, status::text AS status,
              pos_x, pos_y, width, height, shape, note, sort_order, is_active
           FROM dining_tables WHERE location_id = $1 ORDER BY sort_order, name`,
      [locationId],
    ),
    query<{
      id: string;
      name: string;
      sku: string | null;
      unit: string;
      reorder_level: string | null;
      avg_cost: string;
      purchase_unit: string | null;
      purchase_unit_factor: string;
      carrying_value_rial: string | null;
      is_produced: boolean;
      is_active: boolean;
    }>(
      `SELECT id, name, sku, unit, reorder_level, avg_cost, purchase_unit,
                purchase_unit_factor, carrying_value_rial, is_produced, is_active
           FROM inventory_items WHERE location_id = $1 ORDER BY name, id`,
      [locationId],
    ),
    query<{
      menu_item_id: string;
      inventory_item_id: string;
      quantity: string;
    }>(
      `SELECT m.menu_item_id, m.inventory_item_id, m.quantity
           FROM menu_item_ingredients m
           JOIN menu_items mi ON mi.id = m.menu_item_id
          WHERE mi.location_id = $1`,
      [locationId],
    ),
    query<{
      modifier_id: string;
      inventory_item_id: string;
      quantity_delta: string;
    }>(
      `SELECT m.modifier_id, m.inventory_item_id, m.quantity_delta
           FROM modifier_ingredients m
           JOIN modifiers md ON md.id = m.modifier_id
          WHERE md.location_id = $1`,
      [locationId],
    ),
    query<{
      id: string;
      code: string;
      name: string;
      settlement: string;
      sort_order: number;
      is_active: boolean;
      is_builtin: boolean;
      opens_drawer: boolean;
      requires_reference: boolean;
    }>(
      `SELECT id, code, name, settlement::text AS settlement, sort_order,
                is_active, is_builtin, opens_drawer, requires_reference
           FROM payment_methods WHERE business_id = $1 ORDER BY sort_order, name`,
      [businessId],
    ),
    query<{ key: string; value: unknown; location_id: string | null }>(
      `SELECT key, value, location_id FROM settings
          WHERE business_id = $1
            AND ((location_id IS NULL AND key = ANY($2::text[]))
              OR (location_id = $3 AND key = ANY($4::text[])))`,
      [businessId, SNAPSHOT_SETTING_KEYS, locationId, SNAPSHOT_BRANCH_QUERY_KEYS],
    ),
    effectiveFeatures(businessId),
  ]);



  const accounts = accountRes.rows.map((a) => ({
    id: a.id,
    parentCode: a.parent_code,
    code: a.code,
    name: a.name,
    type: a.type as AccountType,
    isActive: a.is_active,
    isContra: a.is_contra,
  }));
  // The producer refuses a tree the restore would refuse, so a bad chart fails
  // here, at the source, rather than as an opaque snapshot_invalid on the desktop.
  orderAccountTree(accounts);
  if (version === LEGACY_PAIRING_SNAPSHOT_VERSION) {
    // v6 readers treat every account as active and non-contra. Issuing one that
    // is not would hand them the wrong chart, so this build refuses instead.
    if (accounts.some(accountNeedsNewerClient)) throw new LegacySnapshotNotRepresentable();
  }
  // v6 has no account-state fields at all: writing them there would be a contract
  // the released reader does not read, and omitting them from v7 would drop state.
  const accountWire: PairingSnapshot["accounts"] = accounts.map((a) =>
    version === PAIRING_SNAPSHOT_VERSION
      ? a
      : { id: a.id, parentCode: a.parentCode, code: a.code, name: a.name, type: a.type },
  );

  const businessSettingRows = settingRes.rows.filter((s) => s.location_id == null);
  const branchSettingRows = settingRes.rows.filter((s) => s.location_id === locationId);
  // One effective `orders.controls` for the till: the branch override wins, the
  // business row is the fallback. It travels as a business setting so the
  // snapshot's branch allowlist — and an older desktop validating it — is
  // unchanged. An absent policy is simply not sent.
  const resolvedOrderControls =
    branchSettingRows.find((s) => s.key === SETTING_KEYS.orderControls) ??
    businessSettingRows.find((s) => s.key === SETTING_KEYS.orderControls);
  const snapshotSettings = (rows: typeof settingRes.rows) =>
    rows.filter((s) => s.key !== SETTING_KEYS.orderControls).map((s) => ({ key: s.key, value: s.value }));

  return {
    version,
    business: bizRes.rows[0],
    location: locRes.rows[0],
    locationIdentities: locationIdentityRes.rows.map((location) => ({ id: location.id, name: location.name, timezone: location.timezone })),
    siteDevice,
    users: iamSnapshot.memberships.map((member) => ({
      id: member.id,
      role: member.role,
      customRoleId: member.customRoleId,
      fullName: member.fullName,
      email: member.email,
      permissions: member.overrides as Record<string, unknown>,
      isActive: member.isActive,
      membershipStatus: member.status,
      locationScope: member.locationScope,
      defaultLocationId: member.defaultLocationId,
      locationIds: member.locationIds,
      membershipRevision: member.revision,
      cloudIdentityRef: member.cloudIdentityRef,
      credentialMetadata: iamSnapshot.credentials.filter((credential) => credential.userId === member.id).map((credential) => ({ type: credential.type, status: credential.status })),
    })),
    tenantRoles: iamSnapshot.tenantRoles.map((role) => ({ id: role.id, name: role.name, description: role.description,
      permissions: role.permissions, defaultLocationScope: role.defaultLocationScope, isActive: role.isActive, roleRevision: role.revision })),
    iam: { schemaVersion: iamSnapshot.schemaVersion, lastSequence: iamSnapshot.lastSequence, stateHash: iamSnapshot.stateHash },
    accounts: accountWire,
    menu: {
      categories: catRes.rows.map((c) => ({
        id: c.id,
        name: c.name,
        sortOrder: c.sort_order,
        isActive: c.is_active,
      })),
      items: itemRes.rows.map((i) => ({
        id: i.id,
        categoryId: i.category_id,
        name: i.name,
        description: i.description,
        sku: i.sku,
        // Keep PostgreSQL bigint as text through JSON; converting to Number
        // would silently round sufficiently large Rial values.
        price: i.price,
        imageUrl: i.image_url,
        imageMediaId: i.image_media_id,
        isActive: i.is_active,
        sortOrder: i.sort_order,
      })),
      mediaAssets: mediaAssetRes.rows.map((asset) => ({
        id: asset.id,
        kind: asset.kind,
        fileName: asset.file_name,
        mimeType: asset.mime_type,
        byteSize: asset.byte_size,
        storageKey: asset.storage_key,
        sha256: asset.sha256,
      })),
      modifierGroups: modifierGroupRes.rows.map((group) => ({
        id: group.id,
        name: group.name,
        minSelect: group.min_select,
        maxSelect: group.max_select,
        isActive: group.is_active,
        sortOrder: group.sort_order,
      })),
      modifiers: modifierRes.rows.map((modifier) => ({
        id: modifier.id,
        groupId: modifier.group_id,
        name: modifier.name,
        priceDelta: modifier.price_delta,
        isActive: modifier.is_active,
        sortOrder: modifier.sort_order,
      })),
      itemModifierGroups: itemModifierRes.rows.map((link) => ({
        menuItemId: link.menu_item_id,
        modifierGroupId: link.modifier_group_id,
        minSelectOverride: link.min_select_override,
        maxSelectOverride: link.max_select_override,
        sortOrder: link.sort_order,
        isActive: link.is_active,
      })),
    },
    floorSections: floorSectionRes.rows.map((section) => ({
      id: section.id,
      name: section.name,
      color: section.color,
      assignedWaiterId: section.assigned_waiter_id,
      sortOrder: section.sort_order,
    })),
    diningTables: diningRes.rows.map((table) => ({
      id: table.id,
      name: table.name,
      zone: table.zone,
      sectionId: table.section_id ?? null,
      capacity: table.capacity,
      status: table.status ?? "free",
      posX: table.pos_x ?? 20,
      posY: table.pos_y ?? 20,
      width: table.width ?? 80,
      height: table.height ?? 80,
      shape: table.shape ?? "rect",
      note: table.note ?? null,
      sortOrder: table.sort_order,
      isActive: table.is_active,
    })),
    inventory: {
      items: inventoryRes.rows.map((item) => ({
        id: item.id,
        name: item.name,
        sku: item.sku,
        unit: item.unit,
        reorderLevel: item.reorder_level,
        averageCost: item.avg_cost,
        purchaseUnit: item.purchase_unit,
        purchaseUnitFactor: item.purchase_unit_factor,
        carryingValueRial: item.carrying_value_rial,
        isProduced: item.is_produced,
        isActive: item.is_active,
      })),
      menuIngredients: menuIngredientRes.rows.map((ingredient) => ({
        menuItemId: ingredient.menu_item_id,
        inventoryItemId: ingredient.inventory_item_id,
        quantity: ingredient.quantity,
      })),
      modifierIngredients: modifierIngredientRes.rows.map((ingredient) => ({
        modifierId: ingredient.modifier_id,
        inventoryItemId: ingredient.inventory_item_id,
        quantityDelta: ingredient.quantity_delta,
      })),
    },
    paymentMethods: paymentMethodRes.rows.map((method) => ({
      id: method.id,
      code: method.code,
      name: method.name,
      settlement: method.settlement,
      sortOrder: method.sort_order,
      isActive: method.is_active,
      isBuiltin: method.is_builtin,
      opensDrawer: method.opens_drawer,
      requiresReference: method.requires_reference,
    })),
    settings: [
      ...snapshotSettings(businessSettingRows),
      ...(resolvedOrderControls
        ? [{ key: SETTING_KEYS.orderControls, value: resolvedOrderControls.value }]
        : []),
    ],
    branchSettings: snapshotSettings(branchSettingRows),
    dataClassification: PAIRING_DATA_CLASSIFICATION,
    features,
    syncToken,
  };
}

const PAIRING_DATA_CLASSIFICATION = {
  bootstrapMasterData: [
    "business identity and selected location",
    "active users, location assignments, and credential hashes",
    "chart of accounts",
    "feature entitlements and selected operational settings",
    "menu categories, items, modifier groups, modifiers, and recipes",
    "dining tables (availability state resets locally)",
    "inventory item catalogue (not stock balances or lots)",
    "named payment methods",
    "site-device identity and one-time sync credential",
    // Issue #839 §19 (Wave 6) — the one part of the trade a paired dealership
    // desktop holds locally, disclosed in the bucket the replication catalogue
    // also puts it in (`automotive_vehicle_board`, bootstrap «snapshot»): the
    // branch *board* only, read-only and refreshed on every sync tick, with no
    // acquisition cost, no capitalized cost and no minimum price in it. The two
    // operations it may queue — hold a car, release a hold — are requests the
    // cloud decides, and a sale is not offline-finalizable at all.
    "the branch's vehicle board mirror (read-only; filled from the cloud on the first sync after pairing and refreshed continuously) and that branch's queued hold requests",
  ],
  // Derived from the machine-readable replication contract. Bootstrap-only
  // master data is intentionally absent: pairing must not imply that later
  // catalogue/customer/staff edits already propagate continuously.
  ongoingDomainEvents: Array.from(
    new Set(
      REPLICATION_DOMAIN_CONTRACT.domains
        .filter((domain) => domain.continuousSync === "active")
        .flatMap((domain) =>
          domain.events
            .filter((event) => event.disposition === "outbox_and_inbox")
            .map((event) => `${event.type}@${event.schemaVersion}`),
        ),
    ),
  ),
  siteLocalOperationalData: [
    "embedded PostgreSQL files and local backup destinations",
    "desktop identity, secrets, certificates, LAN gateway, logs, and firewall preference",
    "IndexedDB offline mutation queue",
    "printer and print-connector machine configuration",
  ],
  centralOnlyData: [
    "platform administrators, impersonation grants, plans, wallet billing, and global feature catalogue",
    "cloud media/update/backup distribution credentials",
    "cross-business support and platform audit data",
    // Issue #799 §26. The AEC registers are classified in
    // `aec-sync-classification.ts` (every table in one of §26's two buckets,
    // with the reason and the protocol each would need first) and nothing there
    // replicates today: a pair is a till, and an AEC business has no till
    // modules, so the desktop shows the cloud pane rather than a half-copy of a
    // register. This line is what the operator and the desktop both read, so the
    // absence is stated instead of assumed.
    "AEC project registers (site capture, documents, RFI/submittal and the commercial registers) — cloud-only until a field-capture protocol exists",
    // Issue #839 §22. Automotive unit rows, sale/reversal occurrences, media
    // links and CRM extensions are all classified in
    // `automotive-sync-classification.ts`. The same answer applies: `item_serials`
    // never syncs, so neither can the VIN record hanging off it. The till half
    // of the trade still works on a paired laptop because `pos` is one of its
    // modules and the make/model catalogue does sync.
    "Automotive vehicle records (VIN/chassis identity, landed cost, price and sale history, holds, transfers and media links) — cloud-only: a second writer holding the same VINs could sell one car twice",
  ],
  notYetReplicated: [
    "historical/full orders, tenders, payments, refunds, reservations, and shifts",
    "journal entries, fiscal periods, bank reconciliation, payroll, tax filings, and accounting documents",
    "stock balances, lots, movements, counts, purchases, suppliers, production, and transfers",
    "customers, CRM activity, loyalty, campaigns, coupons, and Growth/Marketing history",
    "website content, WooCommerce mappings/outbox, WordPress, Holoo, API/MCP, and other integration state",
    "media binaries and media-library history",
    "continuous changes to bootstrap-only master data (users/permissions, F&B menus/recipes/prices, business profile settings beyond the operational settings the site-profile tick carries, customers and CRM) after pairing; retail_catalogue brands, items, product attribute definitions and variant snapshots are continuously synchronized by the master feed",
  ],
} satisfies PairingSnapshot["dataClassification"];

/**
 * The settings a till needs to operate, and nothing else. Backup destinations
 * and rollup/sync targets are machine-specific, and wizard progress is
 * recomputed on the local side (see applyPairingSnapshot), so none of them
 * travel.
 */
const SNAPSHOT_SETTING_KEYS = [
  SETTING_KEYS.businessPrefs,
  SETTING_KEYS.businessProfile,
  SETTING_KEYS.costing,
  SETTING_KEYS.tax,
  SETTING_KEYS.pricing,
  SETTING_KEYS.uiInteraction,
  SETTING_KEYS.orderControls,
  "printing.behavior",
];

/**
 * Branch-scoped rows the snapshot reads. `orders.controls` is read at both
 * scopes and sent as one *resolved* business setting below: a branch override
 * wins, and the paired till must inherit the same effective policy. It is
 * deliberately not copied as a branch row, so an older desktop's strict branch
 * allowlist still accepts the snapshot.
 */
const SNAPSHOT_BRANCH_QUERY_KEYS = [...SNAPSHOT_BRANCH_SETTING_KEYS, SETTING_KEYS.orderControls];
