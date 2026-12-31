import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { parseSafeIntInput } from "@/lib/platform-money";
import { parseBenefitId } from "@/lib/billing/resolver/identities";

const BENEFIT_COLUMNS = `benefit_id, benefit_kind, capability_key, service_kind, service_key,
  meter_key, inclusion, discount_basis_points, charges_tariff_when_included,
  provider_cost_policy, approved, policy_version, updated_by, updated_at`;

type Inclusion = "included" | "discounted" | "uncovered";
type ProviderCostPolicy = "pass_through" | "absorbed";

interface BenefitRow {
  benefit_id: string;
  benefit_kind: string;
  capability_key: string;
  service_kind: string | null;
  service_key: string | null;
  meter_key: string | null;
  inclusion: Inclusion;
  discount_basis_points: number | string;
  charges_tariff_when_included: boolean;
  provider_cost_policy: ProviderCostPolicy | null;
  approved: boolean;
  policy_version: number | string;
  updated_by: string | null;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function serializeBenefit(row: BenefitRow) {
  return {
    benefitId: row.benefit_id,
    benefitKind: row.benefit_kind,
    capabilityKey: row.capability_key,
    serviceKind: row.service_kind,
    serviceKey: row.service_key,
    meterKey: row.meter_key,
    inclusion: row.inclusion,
    discountBasisPoints: Number(row.discount_basis_points),
    chargesTariffWhenIncluded: row.charges_tariff_when_included === true,
    providerCostPolicy: row.provider_cost_policy,
    approved: row.approved === true,
    policyVersion: Number(row.policy_version),
    updatedBy: row.updated_by,
    updatedAt: toIso(row.updated_at),
  };
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * #1379 — plan-benefit rows for one plan.
 *
 * GET reads every row (including unapproved/inert rows) so an operator can
 * edit them, plus a read-only coverage preview for a requested policy version
 * using the same rule as `readPlanBenefits`: only approved rows with
 * `policy_version <= tenant policy version` take effect.
 *
 * POST validates the stable benefit identity, normalizes the derived
 * kind/capability/service/meter fields from it, and writes one row with
 * optimistic concurrency on `updated_at` and before/after platform audit.
 */
export const GET = withPlatformScope(
  async (req: Request, ctx: { params: Promise<{ key: string }> }) => {
    const { error } = await requirePlatformCapability("billing.view");
    if (error) return error;
    const { key: planKey } = await ctx.params;

    const url = new URL(req.url);
    const rawPolicyVersion = url.searchParams.get("policyVersion");
    let previewPolicyVersion = 0;
    if (rawPolicyVersion !== null && rawPolicyVersion !== "") {
      const parsed = parseSafeIntInput(rawPolicyVersion, { min: 0, max: 1_000_000 });
      if (parsed === null) return bad("invalid_policy_version");
      previewPolicyVersion = parsed;
    }

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      const { rows: planRows } = await client.query<{ status: string }>(
        `SELECT status FROM billing_plans WHERE key = $1`,
        [planKey],
      );
      if (!planRows[0]) return { notFound: true } as const;
      const { rows } = await client.query<BenefitRow>(
        `SELECT ${BENEFIT_COLUMNS}
           FROM billing_plan_benefits
          WHERE plan_key = $1
          ORDER BY benefit_id`,
        [planKey],
      );
      return {
        notFound: false,
        planStatus: planRows[0].status,
        benefits: rows.map(serializeBenefit),
      } as const;
    });

    if (result.notFound) {
      return NextResponse.json({ error: "plan_not_found" }, { status: 404 });
    }
    const benefits = result.benefits ?? [];
    return NextResponse.json({
      planKey,
      planStatus: result.planStatus,
      benefits,
      preview: {
        policyVersion: previewPolicyVersion,
        effective: benefits.filter(
          (benefit) => benefit.approved && benefit.policyVersion <= previewPolicyVersion,
        ),
      },
    });
  },
);

export const POST = withPlatformScope(
  async (req: Request, ctx: { params: Promise<{ key: string }> }) => {
    const guard = await requirePlatformCapability("billing.manage");
    if (guard.error) return guard.error;
    const recentError = requireRecentAuth(guard.session);
    if (recentError) return recentError;
    const { key: planKey } = await ctx.params;

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return bad("bad_request");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("bad_request");

    const rawBenefitId = typeof body.benefitId === "string" ? body.benefitId.trim() : "";
    if (rawBenefitId.length < 5 || rawBenefitId.length > 300) return bad("invalid_benefit_id");
    const identity = parseBenefitId(rawBenefitId);
    if (!identity) return bad("invalid_benefit_id");
    const needsService = identity.kind === "setup_once" || identity.kind === "enabled_time";
    const needsMeter =
      identity.kind === "metered_usage" ||
      identity.kind === "allowance_overage" ||
      identity.kind === "provider_cost";
    if (needsService && !identity.service) return bad("invalid_benefit_id");
    if (needsMeter && !identity.meterKey) return bad("invalid_benefit_id");

    const rawInclusion = body.inclusion;
    if (rawInclusion !== "included" && rawInclusion !== "discounted" && rawInclusion !== "uncovered") {
      return bad("invalid_inclusion");
    }
    const inclusion: Inclusion = rawInclusion;

    const discountBasisPoints = parseSafeIntInput(body.discountBasisPoints ?? 0, {
      min: 0,
      max: 10_000,
    });
    if (discountBasisPoints === null) return bad("invalid_discount");
    if (inclusion === "discounted" && discountBasisPoints <= 0) return bad("invalid_discount");
    if (inclusion !== "discounted" && discountBasisPoints !== 0) return bad("invalid_discount");

    if (
      body.chargesTariffWhenIncluded !== undefined &&
      typeof body.chargesTariffWhenIncluded !== "boolean"
    ) {
      return bad("invalid_charge_policy");
    }
    const chargesTariffWhenIncluded = body.chargesTariffWhenIncluded === true;
    if (chargesTariffWhenIncluded && inclusion !== "included") {
      return bad("invalid_charge_policy");
    }

    let providerCostPolicy: ProviderCostPolicy | null = null;
    if (body.providerCostPolicy !== undefined && body.providerCostPolicy !== null && body.providerCostPolicy !== "") {
      if (body.providerCostPolicy !== "pass_through" && body.providerCostPolicy !== "absorbed") {
        return bad("invalid_provider_cost_policy");
      }
      if (identity.kind !== "provider_cost") return bad("invalid_provider_cost_policy");
      providerCostPolicy = body.providerCostPolicy;
    }

    if (typeof body.approved !== "boolean") return bad("invalid_approved");
    const approved = body.approved;

    const policyVersion = parseSafeIntInput(body.policyVersion ?? 0, {
      min: 0,
      max: 1_000_000,
    });
    if (policyVersion === null) return bad("invalid_policy_version");

    let expectedUpdatedAt: string | null = null;
    if (
      body.expectedUpdatedAt !== undefined &&
      body.expectedUpdatedAt !== null &&
      body.expectedUpdatedAt !== ""
    ) {
      if (typeof body.expectedUpdatedAt !== "string") return bad("invalid_expected_version");
      const parsedDate = new Date(body.expectedUpdatedAt);
      if (Number.isNaN(parsedDate.getTime())) return bad("invalid_expected_version");
      expectedUpdatedAt = parsedDate.toISOString();
    }

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `billing_plan_benefit:${planKey}:${rawBenefitId}`,
      ]);

      const { rows: planRows } = await client.query<{ status: string }>(
        `SELECT status FROM billing_plans WHERE key = $1`,
        [planKey],
      );
      if (!planRows[0]) return { error: "plan_not_found", status: 404 } as const;
      if (planRows[0].status === "retired") return { error: "plan_retired", status: 409 } as const;

      if (policyVersion > 0) {
        const { rows: policyRows } = await client.query<{ version: number }>(
          `SELECT version FROM billing_policy_versions WHERE version = $1`,
          [policyVersion],
        );
        if (!policyRows[0]) return { error: "policy_version_not_found", status: 400 } as const;
      }

      const { rows: [current] } = await client.query<BenefitRow>(
        `SELECT ${BENEFIT_COLUMNS}
           FROM billing_plan_benefits
          WHERE plan_key = $1 AND benefit_id = $2`,
        [planKey, rawBenefitId],
      );
      const currentUpdatedAt = current ? toIso(current.updated_at) : null;
      if (expectedUpdatedAt !== currentUpdatedAt) {
        return {
          conflict: true,
          currentUpdatedAt,
        } as const;
      }

      const { rows: [saved] } = await client.query<BenefitRow>(
        `INSERT INTO billing_plan_benefits
           (plan_key, benefit_id, benefit_kind, capability_key, service_kind, service_key,
            meter_key, inclusion, discount_basis_points, charges_tariff_when_included,
            provider_cost_policy, approved, policy_version, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), now())
         ON CONFLICT (plan_key, benefit_id) DO UPDATE SET
           benefit_kind = EXCLUDED.benefit_kind,
           capability_key = EXCLUDED.capability_key,
           service_kind = EXCLUDED.service_kind,
           service_key = EXCLUDED.service_key,
           meter_key = EXCLUDED.meter_key,
           inclusion = EXCLUDED.inclusion,
           discount_basis_points = EXCLUDED.discount_basis_points,
           charges_tariff_when_included = EXCLUDED.charges_tariff_when_included,
           provider_cost_policy = EXCLUDED.provider_cost_policy,
           approved = EXCLUDED.approved,
           policy_version = EXCLUDED.policy_version,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING ${BENEFIT_COLUMNS}`,
        [
          planKey,
          rawBenefitId,
          identity.kind,
          identity.capabilityKey,
          identity.service?.kind ?? null,
          identity.service?.key ?? null,
          identity.meterKey ?? null,
          inclusion,
          discountBasisPoints,
          chargesTariffWhenIncluded,
          providerCostPolicy,
          approved,
          policyVersion,
          guard.session.padmin,
        ],
      );
      const benefit = serializeBenefit(saved);
      await platformAudit(
        {
          adminId: guard.session.padmin,
          action: "plan.benefit.changed",
          entity: "billing_plan_benefits",
          entityId: `${planKey}:${rawBenefitId}`,
          payload: {
            planKey,
            benefitId: rawBenefitId,
            before: current ? serializeBenefit(current) : null,
            after: benefit,
          },
        },
        client,
      );
      return { benefit } as const;
    });

    if ("error" in result && result.error) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    if ("conflict" in result && result.conflict) {
      return NextResponse.json(
        { error: "benefit_version_conflict", currentUpdatedAt: result.currentUpdatedAt },
        { status: 409 },
      );
    }
    return NextResponse.json({ benefit: result.benefit });
  },
);
