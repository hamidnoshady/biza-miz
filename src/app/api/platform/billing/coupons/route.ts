import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { parseSafeIntInput } from "@/lib/platform-money";

/**
 * #1382 — Superadmin coupon catalogue management (migration 0304).
 *
 * GET (`billing.view`) lists the existing global `billing_coupons` rows with
 * paged search/status filters and cross-tenant redemption statistics from
 * `billing_coupon_redemptions`. POST (`billing.manage` + recent auth) manages
 * the catalogue through explicit audited actions:
 *
 *   - create: normalized uppercase code, immutable identity;
 *   - update: editable terms/discount/limits only, never the code;
 *   - pause / resume / retire: explicit lifecycle transitions, with retired
 *     terminal.
 *
 * Every write locks the coupon row/advisory key, checks an optimistic token
 * (`expectedUpdatedAt` + `expectedRedeemedCount`) so concurrent edits or
 * redemptions are not silently overwritten, and records before/after
 * `platform_audit_log` in the same transaction. The quote/reservation/
 * redemption semantics stay in `src/lib/billing/quote/*`; this route never
 * consumes, reserves, redeems, or rewrites historical quotes/invoices.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{1,63}$/;
const ISO_TS_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/;
const COUPON_STATUSES = ["active", "paused", "retired"] as const;
type CouponStatus = (typeof COUPON_STATUSES)[number];
const DISCOUNT_KINDS = ["percent", "fixed"] as const;
type DiscountKind = (typeof DISCOUNT_KINDS)[number];
const MIN_TERMS = [1, 3, 12] as const;
type MinTermMonths = (typeof MIN_TERMS)[number];

const COUPON_COLUMNS = `id, code::text AS code, description, discount_kind,
  percent_basis_points, amount_rial, min_term_months, valid_from, valid_until,
  max_redemptions, max_redemptions_per_business, redeemed_count, status,
  created_by, created_at, updated_at`;

interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  discount_kind: DiscountKind;
  percent_basis_points: number | string | null;
  amount_rial: number | string | null;
  min_term_months: number | string;
  valid_from: Date | string;
  valid_until: Date | string | null;
  max_redemptions: number | string | null;
  max_redemptions_per_business: number | string;
  redeemed_count: number | string;
  status: CouponStatus;
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  active_holds?: number | string | null;
  redeemed_rows?: number | string | null;
  released_rows?: number | string | null;
  redeemed_discount_rial?: number | string | null;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function serializeCoupon(row: CouponRow) {
  const maxRedemptions = row.max_redemptions === null ? null : Number(row.max_redemptions);
  const redeemedCount = Number(row.redeemed_count);
  const activeHolds = Number(row.active_holds ?? 0);
  return {
    id: row.id,
    code: row.code,
    description: row.description ?? "",
    discountKind: row.discount_kind,
    percentBasisPoints:
      row.percent_basis_points === null ? null : Number(row.percent_basis_points),
    amountRial: row.amount_rial === null ? null : Number(row.amount_rial),
    minTermMonths: Number(row.min_term_months),
    validFrom: toIso(row.valid_from),
    validUntil: toIso(row.valid_until),
    maxRedemptions,
    maxRedemptionsPerBusiness: Number(row.max_redemptions_per_business),
    redeemedCount,
    status: row.status,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    stats: {
      activeHolds,
      redemptionRows: Number(row.redeemed_rows ?? 0),
      releasedAttempts: Number(row.released_rows ?? 0),
      redeemedDiscountRial: Number(row.redeemed_discount_rial ?? 0),
      remainingCapacity:
        maxRedemptions === null ? null : Math.max(0, maxRedemptions - redeemedCount - activeHolds),
    },
  };
}

function parseIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !ISO_TS_RE.test(trimmed)) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function normalizeCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return CODE_RE.test(code) ? code : null;
}

interface CouponFields {
  description: string;
  discountKind: DiscountKind;
  percentBasisPoints: number | null;
  amountRial: number | null;
  minTermMonths: MinTermMonths;
  validFrom: string;
  validUntil: string | null;
  maxRedemptions: number | null;
  maxRedemptionsPerBusiness: number;
}

type FieldsResult =
  | { ok: true; fields: CouponFields }
  | { ok: false; error: string };

function parseCouponFields(body: Record<string, unknown>): FieldsResult {
  if (body.description !== undefined && typeof body.description !== "string") {
    return { ok: false, error: "invalid_description" };
  }
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 500) return { ok: false, error: "invalid_description" };

  if (body.discountKind !== "percent" && body.discountKind !== "fixed") {
    return { ok: false, error: "invalid_discount_kind" };
  }
  const discountKind: DiscountKind = body.discountKind;
  let percentBasisPoints: number | null = null;
  let amountRial: number | null = null;
  if (discountKind === "percent") {
    if (body.amountRial !== undefined && body.amountRial !== null) {
      return { ok: false, error: "invalid_discount_shape" };
    }
    percentBasisPoints = parseSafeIntInput(body.percentBasisPoints, { min: 1, max: 10_000 });
    if (percentBasisPoints === null) return { ok: false, error: "invalid_percent_basis_points" };
  } else {
    if (body.percentBasisPoints !== undefined && body.percentBasisPoints !== null) {
      return { ok: false, error: "invalid_discount_shape" };
    }
    amountRial = parseSafeIntInput(body.amountRial, { min: 1, max: 1_000_000_000_000 });
    if (amountRial === null) return { ok: false, error: "invalid_amount_rial" };
  }

  const rawMinTerm = body.minTermMonths === undefined ? 1 : body.minTermMonths;
  const minTerm = parseSafeIntInput(rawMinTerm, { min: 1, max: 12 });
  if (minTerm === null || !(MIN_TERMS as readonly number[]).includes(minTerm)) {
    return { ok: false, error: "invalid_min_term" };
  }

  const validFrom = parseIsoTimestamp(body.validFrom);
  if (validFrom === null) return { ok: false, error: "invalid_valid_from" };
  let validUntil: string | null = null;
  if (body.validUntil !== undefined && body.validUntil !== null && body.validUntil !== "") {
    validUntil = parseIsoTimestamp(body.validUntil);
    if (validUntil === null) return { ok: false, error: "invalid_valid_until" };
    if (new Date(validUntil).getTime() <= new Date(validFrom).getTime()) {
      return { ok: false, error: "invalid_validity_window" };
    }
  }

  let maxRedemptions: number | null = null;
  if (
    body.maxRedemptions !== undefined &&
    body.maxRedemptions !== null &&
    body.maxRedemptions !== ""
  ) {
    maxRedemptions = parseSafeIntInput(body.maxRedemptions, { min: 1, max: 1_000_000 });
    if (maxRedemptions === null) return { ok: false, error: "invalid_max_redemptions" };
  }
  const rawPerBusiness =
    body.maxRedemptionsPerBusiness === undefined ? 1 : body.maxRedemptionsPerBusiness;
  const maxRedemptionsPerBusiness = parseSafeIntInput(rawPerBusiness, {
    min: 1,
    max: 1_000_000,
  });
  if (maxRedemptionsPerBusiness === null) {
    return { ok: false, error: "invalid_max_redemptions_per_business" };
  }

  return {
    ok: true,
    fields: {
      description,
      discountKind,
      percentBasisPoints,
      amountRial,
      minTermMonths: minTerm as MinTermMonths,
      validFrom,
      validUntil,
      maxRedemptions,
      maxRedemptionsPerBusiness,
    },
  };
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export const GET = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  const searchParams = new URL(req.url).searchParams;
  const rawQuery = searchParams.get("q");
  if (rawQuery !== null && rawQuery.length > 100) return bad("invalid_coupon_query");
  const queryText = rawQuery?.trim() ?? "";
  if (queryText.length > 100) return bad("invalid_coupon_query");

  const rawStatus = searchParams.get("status");
  if (
    rawStatus !== null &&
    rawStatus !== "" &&
    !(COUPON_STATUSES as readonly string[]).includes(rawStatus)
  ) {
    return bad("invalid_coupon_status");
  }
  const status = rawStatus === null || rawStatus === "" ? null : rawStatus;

  const rawLimit = searchParams.get("limit");
  const limit = rawLimit === null ? 50 : parseSafeIntInput(rawLimit, { min: 1, max: 100 });
  if (limit === null) return bad("invalid_coupon_limit");
  const rawOffset = searchParams.get("offset");
  const offset =
    rawOffset === null ? 0 : parseSafeIntInput(rawOffset, { min: 0, max: 1_000_000 });
  if (offset === null) return bad("invalid_coupon_offset");

  const likeQuery = queryText ? `%${escapeLike(queryText)}%` : null;
  const where = `WHERE ($1::text IS NULL OR c.status = $1)
      AND ($2::text IS NULL
           OR c.code::text ILIKE $2 ESCAPE '\\'
           OR c.description ILIKE $2 ESCAPE '\\')`;

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    const { rows: countRows } = await client.query<{ total: number | string }>(
      `SELECT count(*)::int AS total
         FROM billing_coupons c
        ${where}`,
      [status, likeQuery],
    );
    const { rows } = await client.query<CouponRow>(
      `SELECT c.id, c.code::text AS code, c.description, c.discount_kind,
              c.percent_basis_points, c.amount_rial, c.min_term_months,
              c.valid_from, c.valid_until, c.max_redemptions,
              c.max_redemptions_per_business, c.redeemed_count, c.status,
              c.created_by, c.created_at, c.updated_at,
              COALESCE(s.active_holds, 0)::int AS active_holds,
              COALESCE(s.redeemed_rows, 0)::int AS redeemed_rows,
              COALESCE(s.released_rows, 0)::int AS released_rows,
              COALESCE(s.redeemed_discount_rial, 0)::bigint AS redeemed_discount_rial
         FROM billing_coupons c
         LEFT JOIN (
           SELECT coupon_id,
                  count(*) FILTER (WHERE status = 'reserved' AND reserved_until > now()) AS active_holds,
                  count(*) FILTER (WHERE status = 'redeemed') AS redeemed_rows,
                  count(*) FILTER (
                    WHERE status = 'released'
                       OR (status = 'reserved' AND reserved_until <= now())
                  ) AS released_rows,
                  COALESCE(sum(amount_rial) FILTER (WHERE status = 'redeemed'), 0) AS redeemed_discount_rial
             FROM billing_coupon_redemptions
            GROUP BY coupon_id
         ) s ON s.coupon_id = c.id
        ${where}
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT $3 OFFSET $4`,
      [status, likeQuery, limit, offset],
    );
    return {
      coupons: rows.map(serializeCoupon),
      total: Number(countRows[0]?.total ?? 0),
      limit,
      offset,
      query: queryText,
      status: status ?? "",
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
  if (
    action !== "create" &&
    action !== "update" &&
    action !== "pause" &&
    action !== "resume" &&
    action !== "retire"
  ) {
    return bad("invalid_action");
  }

  if (action === "create") {
    const code = normalizeCode(body.code);
    if (code === null) return bad("invalid_coupon_code");
    const parsed = parseCouponFields(body);
    if (!parsed.ok) return bad(parsed.error);
    const rawStatus = body.status ?? "paused";
    if (rawStatus !== "active" && rawStatus !== "paused") return bad("invalid_coupon_status");
    const status: Extract<CouponStatus, "active" | "paused"> = rawStatus;
    const fields = parsed.fields;

    const result = await withoutTenantScopeTransaction("platform", async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
        `billing_coupon_code:${code.toLowerCase()}`,
      ]);
      const { rows: existing } = await client.query<CouponRow>(
        `SELECT ${COUPON_COLUMNS} FROM billing_coupons WHERE code = $1`,
        [code],
      );
      if (existing[0]) {
        return { conflict: true as const, current: serializeCoupon(existing[0]) };
      }
      const { rows: [created] } = await client.query<CouponRow>(
        `INSERT INTO billing_coupons
           (code, description, discount_kind, percent_basis_points, amount_rial,
            min_term_months, valid_from, valid_until, max_redemptions,
            max_redemptions_per_business, status, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                 clock_timestamp(), clock_timestamp())
         RETURNING ${COUPON_COLUMNS}`,
        [
          code,
          fields.description,
          fields.discountKind,
          fields.percentBasisPoints,
          fields.amountRial,
          fields.minTermMonths,
          fields.validFrom,
          fields.validUntil,
          fields.maxRedemptions,
          fields.maxRedemptionsPerBusiness,
          status,
          guard.session.padmin,
        ],
      );
      const coupon = serializeCoupon(created);
      await platformAudit(
        {
          adminId: guard.session.padmin,
          action: "billing.coupon.created",
          entity: "billing_coupons",
          entityId: created.id,
          payload: { before: null, after: coupon },
        },
        client,
      );
      return { coupon } as const;
    });

    if ("conflict" in result && result.conflict) {
      return NextResponse.json(
        { error: "coupon_code_conflict", current: result.current },
        { status: 409 },
      );
    }
    return NextResponse.json({ coupon: result.coupon });
  }

  const id = typeof body.id === "string" ? body.id.trim() : "";
  if (!UUID_RE.test(id)) return bad("invalid_coupon_id");
  const expectedUpdatedAt = parseIsoTimestamp(body.expectedUpdatedAt);
  if (expectedUpdatedAt === null) return bad("invalid_expected_updated_at");
  const expectedRedeemedCount = parseSafeIntInput(body.expectedRedeemedCount, {
    min: 0,
    max: 1_000_000_000,
  });
  if (expectedRedeemedCount === null) return bad("invalid_expected_redeemed_count");
  const fields = action === "update" ? parseCouponFields(body) : null;
  if (fields && !fields.ok) return bad(fields.error);

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
      `billing_coupon:${id}`,
    ]);
    const { rows: [current] } = await client.query<CouponRow>(
      `SELECT ${COUPON_COLUMNS} FROM billing_coupons WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!current) return { notFound: true as const };
    const before = serializeCoupon(current);
    if (
      before.updatedAt !== expectedUpdatedAt ||
      before.redeemedCount !== expectedRedeemedCount
    ) {
      return { conflict: true as const, error: "coupon_conflict", current: before };
    }

    const bumpUpdatedAt = `GREATEST(clock_timestamp(), updated_at + interval '1 millisecond')`;
    if (action === "update") {
      if (current.status === "retired") {
        return { conflict: true as const, error: "coupon_retired", current: before };
      }
      const nextFields = fields!.ok ? fields!.fields : null;
      if (!nextFields) return { notFound: true as const };
      if (nextFields.maxRedemptions !== null) {
        // The coupon row lock above serialises with reserveCoupon (which also
        // locks this row before inserting a hold), so live holds cannot change
        // while we decide. Count them through the platform transaction's RLS
        // bypass: a cap below redeemed + live holds would strand reservations
        // that were valid when quoted, because settlement spends holds only
        // while redeemed_count < max_redemptions. Expired holds are already
        // outside the canonical live-hold count and are not included.
        const { rows: holdRows } = await client.query<{ live: string }>(
          `SELECT count(*)::text AS live
             FROM billing_coupon_redemptions
            WHERE coupon_id = $1
              AND status = 'reserved'
              AND reserved_until > now()`,
          [id],
        );
        const liveHolds = Number(holdRows[0]?.live ?? 0);
        if (nextFields.maxRedemptions < before.redeemedCount + liveHolds) {
          return { conflict: true as const, error: "coupon_capacity_conflict", current: before };
        }
      }
      // The per-business cap has the same settlement invariant: every live
      // hold for a business can still redeem only while that business has
      // fewer than max_redemptions_per_business redemptions. Reject lowering
      // it below the busiest business's redeemed + live holds under the same
      // coupon-row lock and platform RLS bypass. Equality is safe.
      const { rows: businessRows } = await client.query<{ max_used: string }>(
        `SELECT COALESCE(max(used), 0)::text AS max_used
           FROM (
             SELECT business_id,
                    count(*) FILTER (WHERE status = 'redeemed')
                    + count(*) FILTER (
                        WHERE status = 'reserved' AND reserved_until > now()
                      ) AS used
               FROM billing_coupon_redemptions
              WHERE coupon_id = $1
              GROUP BY business_id
           ) per_business`,
        [id],
      );
      const maxBusinessUsage = Number(businessRows[0]?.max_used ?? 0);
      if (nextFields.maxRedemptionsPerBusiness < maxBusinessUsage) {
        return {
          conflict: true as const,
          error: "coupon_business_capacity_conflict",
          current: before,
        };
      }
      const { rows: [updated] } = await client.query<CouponRow>(
        `UPDATE billing_coupons
            SET description = $2,
                discount_kind = $3,
                percent_basis_points = $4,
                amount_rial = $5,
                min_term_months = $6,
                valid_from = $7,
                valid_until = $8,
                max_redemptions = $9,
                max_redemptions_per_business = $10,
                updated_at = ${bumpUpdatedAt}
          WHERE id = $1
          RETURNING ${COUPON_COLUMNS}`,
        [
          id,
          nextFields.description,
          nextFields.discountKind,
          nextFields.percentBasisPoints,
          nextFields.amountRial,
          nextFields.minTermMonths,
          nextFields.validFrom,
          nextFields.validUntil,
          nextFields.maxRedemptions,
          nextFields.maxRedemptionsPerBusiness,
        ],
      );
      const after = serializeCoupon(updated);
      await platformAudit(
        {
          adminId: guard.session.padmin,
          action: "billing.coupon.updated",
          entity: "billing_coupons",
          entityId: id,
          payload: { before, after },
        },
        client,
      );
      return { coupon: after } as const;
    }

    const requiredStatus: Record<"pause" | "resume" | "retire", CouponStatus | null> = {
      pause: "active",
      resume: "paused",
      retire: null,
    };
    if (
      (action === "retire" && current.status === "retired") ||
      (action !== "retire" && current.status !== requiredStatus[action])
    ) {
      return { conflict: true as const, error: "coupon_status_conflict", current: before };
    }
    const nextStatus: CouponStatus =
      action === "pause" ? "paused" : action === "resume" ? "active" : "retired";
    const { rows: [updated] } = await client.query<CouponRow>(
      `UPDATE billing_coupons
          SET status = $2,
              updated_at = ${bumpUpdatedAt}
        WHERE id = $1
        RETURNING ${COUPON_COLUMNS}`,
      [id, nextStatus],
    );
    const after = serializeCoupon(updated);
    await platformAudit(
      {
        adminId: guard.session.padmin,
        action:
          action === "pause"
            ? "billing.coupon.paused"
            : action === "resume"
              ? "billing.coupon.resumed"
              : "billing.coupon.retired",
        entity: "billing_coupons",
        entityId: id,
        payload: { before, after },
      },
      client,
    );
    return { coupon: after } as const;
  });

  if ("notFound" in result && result.notFound) {
    return NextResponse.json({ error: "coupon_not_found" }, { status: 404 });
  }
  if ("conflict" in result && result.conflict) {
    return NextResponse.json(
      { error: result.error, current: result.current },
      { status: 409 },
    );
  }
  return NextResponse.json({ coupon: result.coupon });
});
