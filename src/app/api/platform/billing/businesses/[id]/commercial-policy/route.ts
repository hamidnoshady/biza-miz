import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { parseSafeIntInput } from "@/lib/platform-money";

/**
 * #1379 — explicit tenant enrolment in a reviewed commercial policy version
 * (migration 0309 + 0337 `independent_apps`).
 *
 * Absence of a row is legacy/grandfathered pricing (version 0). GET reads the
 * current enrolment with `billing.view`; PUT is a deliberate audited write
 * behind `billing.manage` + recent auth. Only an *active* policy version may be
 * enrolled. Enrolment takes the same per-policy-version advisory lock as
 * activation/retirement before locking the version row (`FOR SHARE`), so a
 * concurrent retirement serializes and yields a controlled conflict rather
 * than persisting a retired version. The optimistic token covers both the
 * current policy version and its `enrolled_at` revision timestamp so a
 * concurrent same-version note/independent-apps edit is also rejected. No
 * other business or historic commercial record is mutated. The writable actor
 * is `platform_admins`, while the legacy `enrolled_by` FK points at
 * `platform_users`; this route therefore stores NULL there and records the real
 * platform admin on the same-transaction `platform_audit_log` row.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface EnrollmentRow {
  policy_version: number | string;
  enrolled_at: Date | string;
  note: string | null;
  independent_apps: boolean;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function serializeEnrollment(businessId: string, row: EnrollmentRow | undefined) {
  if (!row) {
    return {
      businessId,
      policyVersion: 0,
      enrolled: false,
      enrolledAt: null,
      source: "legacy" as const,
      independentApps: false,
      note: "",
    };
  }
  return {
    businessId,
    policyVersion: Number(row.policy_version),
    enrolled: true,
    enrolledAt: toIso(row.enrolled_at),
    source: "enrolled" as const,
    independentApps: row.independent_apps === true,
    note: row.note ?? "",
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export const GET = withPlatformScope(
  async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const { error } = await requirePlatformCapability("billing.view");
    if (error) return error;
    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) return bad("invalid_business_id");

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      const { rows: businesses } = await client.query<{ id: string }>(
        `SELECT id FROM businesses WHERE id = $1`,
        [id],
      );
      if (!businesses[0]) return { notFound: true as const };
      const { rows: [current] } = await client.query<EnrollmentRow>(
        `SELECT policy_version, enrolled_at, note, independent_apps
           FROM business_commercial_policies
          WHERE business_id = $1`,
        [id],
      );
      return { policy: serializeEnrollment(id, current) } as const;
    });

    if ("notFound" in result && result.notFound) {
      return NextResponse.json({ error: "business_not_found" }, { status: 404 });
    }
    return NextResponse.json({ policy: result.policy });
  },
);

export const PUT = withPlatformScope(
  async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
    const guard = await requirePlatformCapability("billing.manage");
    if (guard.error) return guard.error;
    const recentError = requireRecentAuth(guard.session);
    if (recentError) return recentError;
    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) return bad("invalid_business_id");

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return bad("bad_request");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad_request");

    const policyVersion = parseSafeIntInput(body.policyVersion, { min: 1, max: 1_000_000 });
    if (policyVersion === null) return bad("invalid_policy_version");
    const expectedPolicyVersion = parseSafeIntInput(body.expectedPolicyVersion, {
      min: 0,
      max: 1_000_000,
    });
    if (expectedPolicyVersion === null) return bad("invalid_expected_version");
    const rawExpectedEnrolledAt = body.expectedEnrolledAt;
    if (rawExpectedEnrolledAt !== null && typeof rawExpectedEnrolledAt !== "string") {
      return bad("invalid_expected_enrolled_at");
    }
    let expectedEnrolledAt: string | null = null;
    if (typeof rawExpectedEnrolledAt === "string") {
      const trimmed = rawExpectedEnrolledAt.trim();
      const parsed = new Date(trimmed);
      if (!trimmed || Number.isNaN(parsed.getTime())) {
        return bad("invalid_expected_enrolled_at");
      }
      expectedEnrolledAt = parsed.toISOString();
    }
    if (body.note !== undefined && typeof body.note !== "string") return bad("invalid_note");
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > 500) return bad("invalid_note");
    if (body.independentApps !== undefined && typeof body.independentApps !== "boolean") {
      return bad("invalid_independent_apps");
    }
    const requestedIndependentApps =
      typeof body.independentApps === "boolean" ? body.independentApps : null;

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      // Same lock key as policy-version activate/retire: serializes enrolment
      // against retirement before we read the status or write the tenant row.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `billing_policy_version:${policyVersion}`,
      ]);
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `business_commercial_policy:${id}`,
      ]);
      const { rows: businesses } = await client.query<{ id: string }>(
        `SELECT id FROM businesses WHERE id = $1`,
        [id],
      );
      if (!businesses[0]) return { notFound: true as const };

      const { rows: [version] } = await client.query<{ status: string }>(
        `SELECT status FROM billing_policy_versions WHERE version = $1 FOR SHARE`,
        [policyVersion],
      );
      if (!version) return { error: "policy_version_not_found", status: 400 } as const;
      if (version.status !== "active") {
        return { error: "policy_version_not_active", status: 409 } as const;
      }

      const { rows: [current] } = await client.query<EnrollmentRow>(
        `SELECT policy_version, enrolled_at, note, independent_apps
           FROM business_commercial_policies
          WHERE business_id = $1
          FOR UPDATE`,
        [id],
      );
      const before = serializeEnrollment(id, current);
      if (
        before.policyVersion !== expectedPolicyVersion ||
        before.enrolledAt !== expectedEnrolledAt
      ) {
        return { conflict: true as const, current: before };
      }

      const independentApps =
        requestedIndependentApps === null ? before.independentApps : requestedIndependentApps;
      const { rows: [saved] } = await client.query<EnrollmentRow>(
        `INSERT INTO business_commercial_policies
           (business_id, policy_version, enrolled_by, note, enrolled_at, independent_apps)
         VALUES ($1, $2, NULL, $3, now(), $4)
         ON CONFLICT (business_id) DO UPDATE SET
           policy_version = EXCLUDED.policy_version,
           enrolled_by = NULL,
           note = EXCLUDED.note,
           enrolled_at = now(),
           independent_apps = EXCLUDED.independent_apps
         RETURNING policy_version, enrolled_at, note, independent_apps`,
        [id, policyVersion, note, independentApps],
      );
      const after = serializeEnrollment(id, saved);
      await platformAudit(
        {
          adminId: guard.session.padmin,
          businessId: id,
          action: "billing.policy_enrollment.changed",
          entity: "business_commercial_policies",
          entityId: id,
          payload: { before, after },
        },
        client,
      );
      return { policy: after } as const;
    });

    if ("notFound" in result && result.notFound) {
      return NextResponse.json({ error: "business_not_found" }, { status: 404 });
    }
    if ("conflict" in result && result.conflict) {
      return NextResponse.json(
        { error: "policy_enrollment_conflict", current: result.current },
        { status: 409 },
      );
    }
    if ("error" in result && result.error) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({ policy: result.policy });
  },
);
