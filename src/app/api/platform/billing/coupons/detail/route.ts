import { NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";

/**
 * #1382 — Read-only coupon detail and history for the Superadmin catalogue.
 *
 * GET (`billing.view`) returns one global `billing_coupons` row with the same
 * redemption statistics as the list endpoint, its most recent redemption/hold
 * rows (business name, status, discount amount and timestamps), and the
 * `platform_audit_log` entries recorded for that coupon. It never mutates a
 * coupon, quote, redemption or audit row and never exposes another tenant's
 * quotes beyond the coupon redemption facts the platform already aggregates.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_LIMIT = 50;
const COUPON_ACTIONS = [
  "billing.coupon.created",
  "billing.coupon.updated",
  "billing.coupon.paused",
  "billing.coupon.resumed",
  "billing.coupon.retired",
] as const;

interface CouponRow {
  id: string;
  code: string;
  description: string | null;
  discount_kind: "percent" | "fixed";
  percent_basis_points: number | string | null;
  amount_rial: number | string | null;
  min_term_months: number | string;
  valid_from: Date | string;
  valid_until: Date | string | null;
  max_redemptions: number | string | null;
  max_redemptions_per_business: number | string;
  redeemed_count: number | string;
  status: "active" | "paused" | "retired";
  created_by: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  active_holds?: number | string | null;
  redeemed_rows?: number | string | null;
  released_rows?: number | string | null;
  redeemed_discount_rial?: number | string | null;
}

interface RedemptionRow {
  id: string;
  business_id: string;
  business_name: string | null;
  quote_id: string | null;
  status: "reserved" | "redeemed" | "released";
  amount_rial: number | string;
  reserved_until: Date | string;
  redeemed_at: Date | string | null;
  created_at: Date | string;
}

interface AuditRow {
  id: string | number;
  action: string;
  entity_id: string | null;
  payload: unknown;
  created_at: Date | string;
  actor_name: string | null;
  actor_role: string | null;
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

export const GET = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  const id = new URL(req.url).searchParams.get("id")?.trim() ?? "";
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "invalid_coupon_id" }, { status: 400 });
  }

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    const { rows: [couponRow] } = await client.query<CouponRow>(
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
        WHERE c.id = $1`,
      [id],
    );
    if (!couponRow) return { notFound: true as const };

    const { rows: redemptionRows } = await client.query<RedemptionRow>(
      `SELECT r.id, r.business_id, b.name AS business_name, r.quote_id, r.status,
              r.amount_rial, r.reserved_until, r.redeemed_at, r.created_at
         FROM billing_coupon_redemptions r
         LEFT JOIN businesses b ON b.id = r.business_id
        WHERE r.coupon_id = $1
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT $2`,
      [id, HISTORY_LIMIT],
    );
    const { rows: auditRows } = await client.query<AuditRow>(
      `SELECT a.id, a.action, a.entity_id, a.payload, a.created_at,
              adm.full_name AS actor_name, adm.role AS actor_role
         FROM platform_audit_log a
         LEFT JOIN platform_admins adm ON adm.id = a.platform_admin_id
        WHERE a.entity = 'billing_coupons'
          AND a.entity_id = $1
          AND a.action = ANY($2::text[])
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $3`,
      [id, COUPON_ACTIONS, HISTORY_LIMIT],
    );

    return {
      coupon: serializeCoupon(couponRow),
      redemptions: redemptionRows.map((row) => ({
        id: row.id,
        businessId: row.business_id,
        businessName: row.business_name,
        quoteId: row.quote_id,
        status: row.status,
        amountRial: Number(row.amount_rial),
        reservedUntil: toIso(row.reserved_until),
        redeemedAt: toIso(row.redeemed_at),
        createdAt: toIso(row.created_at),
      })),
      audit: auditRows.map((row) => ({
        id: String(row.id),
        action: row.action,
        entityId: row.entity_id,
        payload: row.payload,
        createdAt: toIso(row.created_at),
        actorName: row.actor_name,
        actorRole: row.actor_role,
      })),
      limits: { history: HISTORY_LIMIT },
    };
  });

  if ("notFound" in result && result.notFound) {
    return NextResponse.json({ error: "coupon_not_found" }, { status: 404 });
  }
  return NextResponse.json(result);
});
