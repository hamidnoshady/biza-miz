import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { parseSafeIntInput } from "@/lib/platform-money";

/**
 * #1379 — deployment commercial policy versions (migration 0309).
 *
 * GET lists every version plus each business's current enrolment so the
 * console can preview who is legacy and who is enrolled. Writes are append-only
 * commercial decisions behind `billing.manage` + recent auth: a version's note
 * and snapshot never change after creation, and only explicit state transitions
 * (draft → active → retired) are allowed with an optimistic `expectedStatus`
 * token and before/after audit. Version 0 stays implicit legacy and is never
 * stored or enrolled here.
 */
const POLICY_STATUSES = ["draft", "active", "retired"] as const;
type PolicyStatus = (typeof POLICY_STATUSES)[number];

const VERSION_COLUMNS = `version, status, effective_from, note, snapshot, created_by, created_at`;

interface PolicyVersionRow {
  version: number | string;
  status: PolicyStatus;
  effective_from: Date | string;
  note: string | null;
  snapshot: unknown;
  created_by: string | null;
  created_at: Date | string;
}

interface BusinessEnrollmentRow {
  id: string;
  name: string;
  plan: string;
  policy_version: number | string | null;
  enrolled_at: Date | string | null;
  enrollment_note: string | null;
  independent_apps: boolean | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function normalizeSnapshot(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const encoded = JSON.stringify(value);
  if (!encoded || encoded.length > 32_768) return null;
  return value as Record<string, unknown>;
}

function serializeVersion(row: PolicyVersionRow) {
  let snapshot: Record<string, unknown> = {};
  if (row.snapshot && typeof row.snapshot === "object" && !Array.isArray(row.snapshot)) {
    snapshot = row.snapshot as Record<string, unknown>;
  } else if (typeof row.snapshot === "string") {
    try {
      const parsed = JSON.parse(row.snapshot);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        snapshot = parsed as Record<string, unknown>;
      }
    } catch {
      snapshot = {};
    }
  }
  return {
    version: Number(row.version),
    status: row.status,
    effectiveFrom: toIso(row.effective_from),
    note: row.note ?? "",
    snapshot,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  };
}

function serializeEnrollment(row: BusinessEnrollmentRow) {
  if (row.policy_version === null || row.policy_version === undefined) return null;
  return {
    policyVersion: Number(row.policy_version),
    enrolledAt: toIso(row.enrolled_at),
    note: row.enrollment_note ?? "",
    independentApps: row.independent_apps === true,
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export const GET = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  const searchParams = new URL(req.url).searchParams;
  const businessId = searchParams.get("businessId");
  if (businessId !== null && !UUID_RE.test(businessId.trim())) {
    return bad("invalid_business_id");
  }
  const filterBusinessId = businessId?.trim() || null;
  const rawQuery = searchParams.get("q");
  if (rawQuery !== null && rawQuery.length > 100) return bad("invalid_business_query");
  const businessQuery = rawQuery?.trim() ?? "";
  if (businessQuery.length > 100) return bad("invalid_business_query");
  const rawLimit = searchParams.get("limit");
  const businessLimit =
    rawLimit === null ? 50 : parseSafeIntInput(rawLimit, { min: 1, max: 100 });
  if (businessLimit === null) return bad("invalid_business_limit");
  const rawOffset = searchParams.get("offset");
  const businessOffset =
    rawOffset === null ? 0 : parseSafeIntInput(rawOffset, { min: 0, max: 1_000_000 });
  if (businessOffset === null) return bad("invalid_business_offset");
  const likeQuery = businessQuery ? `%${businessQuery}%` : null;
  const queryParam = businessQuery || null;
  const businessWhere = `WHERE ($1::uuid IS NULL OR b.id = $1::uuid)
          AND ($2::text IS NULL
               OR b.name ILIKE $2
               OR b.plan ILIKE $2
               OR b.id::text = $3)`;

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    const { rows: versionRows } = await client.query<PolicyVersionRow>(
      `SELECT ${VERSION_COLUMNS}
         FROM billing_policy_versions
        ORDER BY version DESC
        LIMIT 500`,
    );
    const { rows: countRows } = await client.query<{ total: number | string }>(
      `SELECT count(*)::int AS total
         FROM businesses b
        ${businessWhere}`,
      [filterBusinessId, likeQuery, queryParam],
    );
    const { rows: businessRows } = await client.query<BusinessEnrollmentRow>(
      `SELECT b.id, b.name, b.plan,
              p.policy_version, p.enrolled_at,
              p.note AS enrollment_note, p.independent_apps
         FROM businesses b
         LEFT JOIN business_commercial_policies p ON p.business_id = b.id
        ${businessWhere}
        ORDER BY b.name, b.id
        LIMIT $4 OFFSET $5`,
      [filterBusinessId, likeQuery, queryParam, businessLimit, businessOffset],
    );
    return {
      versions: versionRows.map(serializeVersion),
      businesses: businessRows.map((row) => ({
        id: row.id,
        name: row.name,
        planKey: row.plan,
        enrollment: serializeEnrollment(row),
      })),
      businessTotal: Number(countRows[0]?.total ?? 0),
      businessLimit,
      businessOffset,
      businessQuery,
    };
  });

  return NextResponse.json(result);
});

export const POST = withPlatformScope(async (req: Request) => {
  const guard = await requirePlatformCapability("billing.manage");
  if (guard.error) return guard.error;
  const recentError = requireRecentAuth(guard.session);
  if (recentError) return recentError;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return bad("bad_request");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad_request");

  const action = body.action;
  if (action !== "create" && action !== "activate" && action !== "retire") {
    return bad("invalid_action");
  }

  const version = parseSafeIntInput(body.version, { min: 1, max: 1_000_000 });
  if (version === null) return bad("invalid_policy_version");

  if (action === "create") {
    const rawStatus = body.status ?? "draft";
    if (rawStatus !== "draft" && rawStatus !== "active") {
      return bad("invalid_policy_status");
    }
    const status: Extract<PolicyStatus, "draft" | "active"> = rawStatus;
    if (body.note !== undefined && typeof body.note !== "string") return bad("invalid_note");
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > 1000) return bad("invalid_note");
    const snapshot = normalizeSnapshot(body.snapshot);
    if (snapshot === null) return bad("invalid_policy_snapshot");

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `billing_policy_version:${version}`,
      ]);
      const { rows: existing } = await client.query<PolicyVersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM billing_policy_versions WHERE version = $1`,
        [version],
      );
      if (existing[0]) {
        return { conflict: true as const, current: serializeVersion(existing[0]) };
      }
      const { rows: [created] } = await client.query<PolicyVersionRow>(
        `INSERT INTO billing_policy_versions
           (version, status, effective_from, note, snapshot, created_by, created_at)
         VALUES ($1, $2, clock_timestamp(), $3, $4::jsonb, $5, clock_timestamp())
         RETURNING ${VERSION_COLUMNS}`,
        [version, status, note, JSON.stringify(snapshot), guard.session.padmin],
      );
      const policyVersion = serializeVersion(created);
      await platformAudit(
        {
          adminId: guard.session.padmin,
          action: "billing.policy_version.created",
          entity: "billing_policy_versions",
          entityId: String(version),
          payload: { before: null, after: policyVersion },
        },
        client,
      );
      return { policyVersion } as const;
    });

    if ("conflict" in result && result.conflict) {
      return NextResponse.json(
        { error: "policy_version_conflict", current: result.current },
        { status: 409 },
      );
    }
    return NextResponse.json({ policyVersion: result.policyVersion });
  }

  const expectedStatus = body.expectedStatus;
  if (expectedStatus !== "draft" && expectedStatus !== "active" && expectedStatus !== "retired") {
    return bad("invalid_expected_status");
  }
  if (action === "activate" && expectedStatus !== "draft") return bad("invalid_expected_status");
  if (action === "retire" && expectedStatus !== "active") return bad("invalid_expected_status");

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
      `billing_policy_version:${version}`,
    ]);
    const { rows: [current] } = await client.query<PolicyVersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM billing_policy_versions WHERE version = $1 FOR UPDATE`,
      [version],
    );
    if (!current) return { notFound: true as const };
    if (current.status !== expectedStatus) {
      return {
        conflict: true as const,
        current: serializeVersion(current),
      };
    }
    const { rows: [updated] } = await client.query<PolicyVersionRow>(
      action === "activate"
        ? `UPDATE billing_policy_versions
              SET status = 'active', effective_from = clock_timestamp()
            WHERE version = $1
            RETURNING ${VERSION_COLUMNS}`
        : `UPDATE billing_policy_versions
              SET status = 'retired'
            WHERE version = $1
            RETURNING ${VERSION_COLUMNS}`,
      [version],
    );
    const before = serializeVersion(current);
    const policyVersion = serializeVersion(updated);
    await platformAudit(
      {
        adminId: guard.session.padmin,
        action:
          action === "activate"
            ? "billing.policy_version.activated"
            : "billing.policy_version.retired",
        entity: "billing_policy_versions",
        entityId: String(version),
        payload: { before, after: policyVersion },
      },
      client,
    );
    return { policyVersion } as const;
  });

  if ("notFound" in result && result.notFound) {
    return NextResponse.json({ error: "policy_version_not_found" }, { status: 404 });
  }
  if ("conflict" in result && result.conflict) {
    return NextResponse.json(
      { error: "policy_version_conflict", current: result.current },
      { status: 409 },
    );
  }
  return NextResponse.json({ policyVersion: result.policyVersion });
});
