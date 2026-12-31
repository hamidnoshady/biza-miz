import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { assertDemoDatabase } from "@/lib/demo-database";
import {
  escapeDemoLike,
  parseDemoSessionListParams,
  parseDemoTerminateInput,
  type DemoSessionStatus,
} from "@/lib/demo-admin";
import { isDemoDeployment, requireDemoDeployment } from "@/lib/demo-session-credentials";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";

/**
 * Issue #1343 — guarded Demo session visibility and termination.
 *
 * This route is intentionally limited to the schema-backed part of Demo
 * Management: the sessions recorded in `platform_demo_sessions` plus the
 * immediate termination of a live session (`revoked_at`). Per-industry
 * enable/disable, the global kill switch, template integrity/last-reset and
 * cross-deployment restart controls need schema and a control plane from
 * #1341/#1342/#1353, so they are not faked here.
 *
 * Safety boundary:
 *  - `demo.read` for the list/health read, `demo.manage` + recent auth for
 *    termination (server-side capability checks, never just hidden buttons).
 *  - Only a Demo deployment can use the route; every query runs in a bypass
 *    transaction that first proves the live database carries the configured
 *    `bizamiz-demo:<uuid>` marker and a restricted runtime role. A production
 *    database therefore answers 503 without reading or changing a row, even
 *    if the process environment were misconfigured.
 *  - The response never returns token hashes, credential secrets, user ids or
 *    platform-user ids; it exposes session lifecycle metadata only.
 *  - Termination locks the row, refuses already-ended sessions, updates only
 *    `revoked_at` (the immutable-binding trigger rejects anything else), and
 *    writes `platform_audit_log` in the same transaction.
 */
const STATUS_SQL = `CASE
  WHEN s.revoked_at IS NOT NULL THEN 'revoked'
  WHEN s.expires_at <= clock_timestamp() THEN 'expired'
  WHEN s.provisioning_state = 'provisioning' THEN 'provisioning'
  WHEN s.cleanup_state <> 'pending' THEN 'cleanup'
  ELSE 'active'
END`;

const SESSION_FROM = `FROM platform_demo_sessions s
  JOIN businesses b ON b.id = s.business_id AND b.ownership_kind = 'demo'`;

const DEMO_DB_MISMATCH_CODES = new Set([
  "demo_database_identity_mismatch",
  "demo_database_required",
]);

interface DemoSessionRow {
  id: string;
  business_id: string;
  business_name: string | null;
  business_subdomain: string;
  industry: string;
  template_version: string;
  created_at: Date | string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  provisioning_state: string;
  cleanup_state: string;
  status: DemoSessionStatus;
}

interface DemoHealthRow {
  total: number | string;
  active: number | string;
  provisioning: number | string;
  cleanup: number | string;
  expired: number | string;
  revoked: number | string;
  cleanup_failed: number | string;
  cleanup_outstanding: number | string;
}

interface DemoIndustryRow {
  industry: string;
  total: number | string;
  active: number | string;
  provisioning: number | string;
  template_versions: string[] | null;
  latest_created_at: Date | string | null;
  latest_expires_at: Date | string | null;
}

function noStore(body: unknown, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(body, init);
  res.headers.set("Cache-Control", "no-store");
  return res;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function serializeSession(row: DemoSessionRow) {
  return {
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name,
    businessSubdomain: row.business_subdomain,
    industry: row.industry,
    templateVersion: row.template_version,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
    revokedAt: toIso(row.revoked_at),
    provisioningState: row.provisioning_state,
    cleanupState: row.cleanup_state,
    status: row.status,
  };
}

/**
 * Resolve the demo deployment config without leaking why a production stack
 * is not a demo stack. Authentication has already run when this is called.
 */
function resolveDemoConfig():
  | { config: ReturnType<typeof requireDemoDeployment>; error: null }
  | { config: null; error: NextResponse } {
  if (!isDemoDeployment()) {
    return {
      config: null,
      error: noStore({ error: "demo_deployment_required" }, { status: 404 }),
    };
  }
  try {
    return { config: requireDemoDeployment(), error: null };
  } catch {
    return {
      config: null,
      error: noStore({ error: "demo_deployment_misconfigured" }, { status: 503 }),
    };
  }
}

function databaseUnverified(): NextResponse {
  return noStore({ error: "demo_database_unverified" }, { status: 503 });
}

function isDemoDatabaseMismatch(error: unknown): boolean {
  return error instanceof Error && DEMO_DB_MISMATCH_CODES.has(error.message);
}

export const GET = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("demo.read");
  if (error) return error;

  const demo = resolveDemoConfig();
  if (demo.error) return demo.error;

  const parsed = parseDemoSessionListParams(new URL(req.url).searchParams);
  if (!parsed.ok) return noStore({ error: parsed.error }, { status: 400 });
  const { status, industry, query: queryText, limit, offset } = parsed.value;
  const likeQuery = queryText ? `%${escapeDemoLike(queryText)}%` : null;

  const filterWhere = `WHERE ($1::text IS NULL OR (${STATUS_SQL}) = $1)
      AND ($2::text IS NULL OR s.industry = $2)
      AND ($3::text IS NULL
           OR b.subdomain::text ILIKE $3 ESCAPE '\\'
           OR s.industry ILIKE $3 ESCAPE '\\'
           OR s.template_version ILIKE $3 ESCAPE '\\')`;

  let result;
  try {
    result = await withoutTenantScopeTransaction("platform", async (client) => {
      await assertDemoDatabase(client, demo.config);

      const { rows: countRows } = await client.query<{ total: number | string }>(
        `SELECT count(*)::int AS total
           ${SESSION_FROM}
           ${filterWhere}`,
        [status, industry, likeQuery],
      );

      const { rows } = await client.query<DemoSessionRow>(
        `SELECT s.id, s.business_id, b.name AS business_name,
                b.subdomain::text AS business_subdomain, s.industry,
                s.template_version, s.created_at, s.expires_at, s.revoked_at,
                s.provisioning_state, s.cleanup_state, ${STATUS_SQL} AS status
           ${SESSION_FROM}
           ${filterWhere}
          ORDER BY s.created_at DESC, s.id DESC
          LIMIT $4 OFFSET $5`,
        [status, industry, likeQuery, limit, offset],
      );

      const { rows: healthRows } = await client.query<DemoHealthRow>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    AND s.provisioning_state = 'ready' AND s.cleanup_state = 'pending'
                )::int AS active,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    AND s.provisioning_state = 'provisioning'
                )::int AS provisioning,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    AND s.provisioning_state = 'ready' AND s.cleanup_state <> 'pending'
                )::int AS cleanup,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at <= clock_timestamp()
                )::int AS expired,
                count(*) FILTER (WHERE s.revoked_at IS NOT NULL)::int AS revoked,
                count(*) FILTER (WHERE s.cleanup_state = 'failed')::int AS cleanup_failed,
                count(*) FILTER (
                  WHERE s.cleanup_state <> 'complete'
                    AND (s.revoked_at IS NOT NULL OR s.expires_at <= clock_timestamp())
                )::int AS cleanup_outstanding
           ${SESSION_FROM}`,
      );

      const { rows: industryRows } = await client.query<DemoIndustryRow>(
        `SELECT s.industry,
                count(*)::int AS total,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    AND s.provisioning_state = 'ready' AND s.cleanup_state = 'pending'
                )::int AS active,
                count(*) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                    AND s.provisioning_state = 'provisioning'
                )::int AS provisioning,
                array_agg(DISTINCT s.template_version ORDER BY s.template_version) AS template_versions,
                max(s.created_at) AS latest_created_at,
                max(s.expires_at) FILTER (
                  WHERE s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
                ) AS latest_expires_at
           ${SESSION_FROM}
          GROUP BY s.industry
          ORDER BY s.industry`,
      );

      const health = healthRows[0];
      return {
        sessions: rows.map(serializeSession),
        total: Number(countRows[0]?.total ?? 0),
        limit,
        offset,
        query: queryText,
        status: status ?? "",
        industry: industry ?? "",
        health: {
          total: Number(health?.total ?? 0),
          active: Number(health?.active ?? 0),
          provisioning: Number(health?.provisioning ?? 0),
          cleanup: Number(health?.cleanup ?? 0),
          expired: Number(health?.expired ?? 0),
          revoked: Number(health?.revoked ?? 0),
          cleanupFailed: Number(health?.cleanup_failed ?? 0),
          cleanupOutstanding: Number(health?.cleanup_outstanding ?? 0),
        },
        industries: industryRows.map((row) => ({
          industry: row.industry,
          total: Number(row.total),
          active: Number(row.active),
          provisioning: Number(row.provisioning),
          templateVersions: row.template_versions ?? [],
          latestCreatedAt: toIso(row.latest_created_at),
          latestExpiresAt: toIso(row.latest_expires_at),
        })),
        deployment: { profile: "demo" as const, databaseVerified: true as const },
        generatedAt: new Date().toISOString(),
      };
    });
  } catch (err) {
    if (isDemoDatabaseMismatch(err)) return databaseUnverified();
    throw err;
  }

  return noStore(result);
});

export const POST = withPlatformScope(async (req: Request) => {
  const guard = await requirePlatformCapability("demo.manage");
  if (guard.error) return guard.error;
  const recentError = requireRecentAuth(guard.session);
  if (recentError) return recentError;

  const demo = resolveDemoConfig();
  if (demo.error) return demo.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return noStore({ error: "bad_request" }, { status: 400 });
  }
  const parsed = parseDemoTerminateInput(body);
  if (!parsed.ok) return noStore({ error: parsed.error }, { status: 400 });
  const { id, reason } = parsed.value;

  let result;
  try {
    result = await withoutTenantScopeTransaction("platform", async (client) => {
      await assertDemoDatabase(client, demo.config);

      const { rows: [current] } = await client.query<DemoSessionRow>(
        `SELECT s.id, s.business_id, b.name AS business_name,
                b.subdomain::text AS business_subdomain, s.industry,
                s.template_version, s.created_at, s.expires_at, s.revoked_at,
                s.provisioning_state, s.cleanup_state, ${STATUS_SQL} AS status
           ${SESSION_FROM}
          WHERE s.id = $1
          FOR UPDATE OF s`,
        [id],
      );
      if (!current) return { kind: "not_found" as const };

      if (
        current.revoked_at !== null ||
        (current.status !== "active" && current.status !== "provisioning")
      ) {
        return { kind: "not_active" as const, session: serializeSession(current) };
      }

      const before = serializeSession(current);
      const { rows: [revoked] } = await client.query<{ id: string; revoked_at: Date | string }>(
        `UPDATE platform_demo_sessions
            SET revoked_at = clock_timestamp()
          WHERE id = $1 AND revoked_at IS NULL AND expires_at > clock_timestamp()
          RETURNING id, revoked_at`,
        [id],
      );
      if (!revoked) {
        return { kind: "not_active" as const, session: before };
      }

      const after = serializeSession({
        ...current,
        revoked_at: revoked.revoked_at,
        status: "revoked",
      });
      await platformAudit(
        {
          adminId: guard.session.padmin,
          businessId: current.business_id,
          action: "demo.session.terminated",
          entity: "platform_demo_sessions",
          entityId: current.id,
          payload: { before, after, reason },
        },
        client,
      );
      return { kind: "ok" as const, session: after };
    });
  } catch (err) {
    if (isDemoDatabaseMismatch(err)) return databaseUnverified();
    throw err;
  }

  if (result.kind === "not_found") {
    return noStore({ error: "demo_session_not_found" }, { status: 404 });
  }
  if (result.kind === "not_active") {
    return noStore(
      { error: "demo_session_not_active", session: result.session },
      { status: 409 },
    );
  }
  return noStore({ session: result.session });
});
