/**
 * ESH-193 / #1378 — coupon validation, holds and redemption.
 *
 * The lifecycle is deliberately three steps, not one:
 *
 *   1. **resolve** — read a code and answer whether *this business* may use it
 *      for *this term* right now. Read-only; a quote is built from the answer.
 *   2. **reserve** — take a hold for the quote. Inside one transaction the
 *      coupon row is locked, expired holds are released, the per-business cap
 *      is counted, and the hold is inserted. The global cap counts *live holds
 *      with redemptions*, not redemptions alone — otherwise every business
 *      could hold the last use simultaneously and only discover the
 *      exhaustion after paying. Capacity is therefore read across tenants
 *      through one documented, transaction-local RLS bypass while the coupon
 *      row is locked; the partial unique index is the final authority, so two
 *      concurrent checkouts cannot both hold one code.
 *   3. **redeem** — called from `consumeQuote` in the settlement transaction.
 *      The global cap is spent here (`redeemed_count < max_redemptions`), never
 *      at reservation: an abandoned quote must not exhaust a campaign.
 *
 * A coupon is one of two shapes, never both (a CHECK in migration 0304):
 * a percentage in basis points of the post-term-discount recurring total, or a
 * flat Rial amount clamped to that same base. There is no stacking: the quote
 * carries at most one coupon, and the product has no second coupon field.
 */
import type { PoolClient } from "pg";
import { query, withTenant, withTenantTransaction } from "../../db";
import type { QuoteCoupon } from "./plan-quote";

export type CouponRefusal =
  | "coupon_not_found"
  | "coupon_inactive"
  | "coupon_not_yet_valid"
  | "coupon_expired"
  | "coupon_term_not_eligible"
  | "coupon_already_used"
  | "coupon_exhausted";

interface CouponRow extends Record<string, unknown> {
  id: string;
  code: string;
  discount_kind: "percent" | "fixed";
  percent_basis_points: number | null;
  amount_rial: string | number | null;
  min_term_months: number;
  valid_from: Date | string;
  valid_until: Date | string | null;
  max_redemptions: number | null;
  max_redemptions_per_business: number;
  redeemed_count: number;
  status: "active" | "paused" | "retired";
}

export type ResolvedCoupon =
  | { ok: true; couponId: string; coupon: QuoteCoupon }
  | { ok: false; error: CouponRefusal };

export interface CouponPreview {
  code: string;
  found: boolean;
  eligible: boolean;
  refusal: CouponRefusal | null;
  termMonths: number;
  minTermMonths: number | null;
  termEligible: boolean | null;
  status: CouponRow["status"] | null;
  discountKind: "percent" | "fixed" | null;
  percentBasisPoints: number | null;
  amountRial: number | null;
  validFrom: string | null;
  validUntil: string | null;
  expired: boolean | null;
  notYetValid: boolean | null;
  maxRedemptions: number | null;
  redeemedCount: number | null;
  remainingUses: number | null;
  maxRedemptionsPerBusiness: number | null;
  businessRedeemedCount: number | null;
  activeBusinessHold: boolean;
  activeBusinessHoldUntil: string | null;
  businessRemainingUses: number | null;
  coupon: QuoteCoupon | null;
}

/**
 * The narrow query shape validation runs on; the pool, a tenant transaction or
 * a settlement client all satisfy it structurally.
 */
export interface CouponReader {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/**
 * May this business use this code for this term, right now?
 *
 * Read-only and non-binding: the answer can go stale before payment, which is
 * why `reserveCoupon` re-validates the same row under a lock. Errors are codes
 * because the UI renders its own sentences.
 */
export async function resolveCoupon(input: {
  code: string;
  businessId: string;
  termMonths: number;
  now?: Date;
}): Promise<ResolvedCoupon> {
  const code = input.code.trim();
  if (!code) return { ok: false, error: "coupon_not_found" };
  const now = input.now ?? new Date();

  const row = await withTenant(input.businessId, async () => {
    const { rows } = await query<CouponRow>(
      `SELECT id, code::text AS code, discount_kind, percent_basis_points, amount_rial,
              min_term_months, valid_from, valid_until, max_redemptions,
              max_redemptions_per_business, redeemed_count, status
         FROM billing_coupons
        WHERE code = $1`,
      [code],
    );
    return rows[0] ?? null;
  });
  if (!row) return { ok: false, error: "coupon_not_found" };

  const invalid = validateCoupon(row, input.termMonths, now);
  if (invalid) return { ok: false, error: invalid };

  const capReached = await withTenant(input.businessId, () =>
    businessCapReached({ query }, row.id, input.businessId, row.max_redemptions_per_business),
  );
  if (capReached) {
    return { ok: false, error: "coupon_already_used" };
  }

  return { ok: true, couponId: row.id, coupon: toQuoteCoupon(row) };
}

/**
 * Read-only coupon eligibility preview for the commercial simulator.
 *
 * Uses the same live row, validation rules, global exhaustion check, active
 * same-business hold check and per-business redemption count as the
 * quote/reservation path, but returns the facts an operator needs to understand
 * the answer (term compatibility, expiry window, remaining uses). Global
 * capacity is read from recorded redemptions because live holds are
 * cross-tenant and only counted under the reservation lock; the reservation
 * step remains the final authority. A live same-business hold is read with the
 * same predicate reserveCoupon uses (`status = 'reserved'` and unexpired): it
 * reduces the per-business remaining count and blocks a new reservation because
 * the one-open-hold unique index maps to `coupon_already_used`. Expired holds
 * are ignored because reserveCoupon releases them before inserting. It never
 * reserves, redeems or mutates anything.
 */
export async function previewCoupon(input: {
  code: string;
  businessId: string;
  termMonths: number;
  now?: Date;
}): Promise<CouponPreview> {
  const code = input.code.trim();
  const now = input.now ?? new Date();
  const base: CouponPreview = {
    code,
    found: false,
    eligible: false,
    refusal: "coupon_not_found",
    termMonths: input.termMonths,
    minTermMonths: null,
    termEligible: null,
    status: null,
    discountKind: null,
    percentBasisPoints: null,
    amountRial: null,
    validFrom: null,
    validUntil: null,
    expired: null,
    notYetValid: null,
    maxRedemptions: null,
    redeemedCount: null,
    remainingUses: null,
    maxRedemptionsPerBusiness: null,
    businessRedeemedCount: null,
    activeBusinessHold: false,
    activeBusinessHoldUntil: null,
    businessRemainingUses: null,
    coupon: null,
  };
  if (!code) return base;

  const row = await withTenant(input.businessId, async () => {
    const { rows } = await query<CouponRow>(
      `SELECT id, code::text AS code, discount_kind, percent_basis_points, amount_rial,
              min_term_months, valid_from, valid_until, max_redemptions,
              max_redemptions_per_business, redeemed_count, status
         FROM billing_coupons
        WHERE code = $1`,
      [code],
    );
    return rows[0] ?? null;
  });
  if (!row) return base;

  const { businessRedeemedCount, activeBusinessHoldUntil } = await withTenant(
    input.businessId,
    async () => ({
      businessRedeemedCount: await businessRedeemedCountFor({ query }, row.id, input.businessId),
      activeBusinessHoldUntil: await activeBusinessHoldUntilFor(
        { query },
        row.id,
        input.businessId,
        now,
      ),
    }),
  );
  const activeBusinessHold = activeBusinessHoldUntil !== null;
  const validUntil = row.valid_until === null ? null : new Date(row.valid_until).toISOString();
  const validFrom = new Date(row.valid_from).toISOString();
  const expired = validUntil !== null && new Date(validUntil).getTime() <= now.getTime();
  const notYetValid = new Date(validFrom).getTime() > now.getTime();
  const remainingUses =
    row.max_redemptions === null
      ? null
      : Math.max(0, row.max_redemptions - row.redeemed_count);
  const businessRemainingUses = Math.max(
    0,
    row.max_redemptions_per_business -
      businessRedeemedCount -
      (activeBusinessHold ? 1 : 0),
  );
  const termEligible = input.termMonths >= row.min_term_months;
  const refusal =
    validateCoupon(row, input.termMonths, now) ??
    (remainingUses === 0
      ? "coupon_exhausted"
      : businessRemainingUses === 0 || activeBusinessHold
        ? "coupon_already_used"
        : null);

  return {
    code: row.code,
    found: true,
    eligible: refusal === null,
    refusal,
    termMonths: input.termMonths,
    minTermMonths: row.min_term_months,
    termEligible,
    status: row.status,
    discountKind: row.discount_kind,
    percentBasisPoints:
      row.percent_basis_points === null ? null : Number(row.percent_basis_points),
    amountRial: row.amount_rial === null ? null : Number(row.amount_rial),
    validFrom,
    validUntil,
    expired,
    notYetValid,
    maxRedemptions: row.max_redemptions,
    redeemedCount: row.redeemed_count,
    remainingUses,
    maxRedemptionsPerBusiness: row.max_redemptions_per_business,
    businessRedeemedCount,
    activeBusinessHold,
    activeBusinessHoldUntil,
    businessRemainingUses,
    coupon: refusal === null ? toQuoteCoupon(row) : null,
  };
}

/**
 * Re-validate an existing quote's coupon on the connection that will honour it.
 *
 * A quote stores the coupon as it stood when it was shown. Between then and
 * settlement the campaign can be paused, reach its end date, tighten its
 * minimum term or change its discount — none of which the snapshot can see.
 * Settlement therefore re-reads the live row inside its own transaction. A
 * changed discount falls through to the caller's existing `quote_stale`
 * comparison; a coupon that is no longer usable is refused by name.
 */
export async function revalidateCoupon(
  reader: CouponReader,
  input: { couponId: string; businessId: string; termMonths: number; now: Date },
): Promise<ResolvedCoupon> {
  const { rows } = await reader.query<CouponRow>(
    `SELECT id, code::text AS code, discount_kind, percent_basis_points, amount_rial,
            min_term_months, valid_from, valid_until, max_redemptions,
            max_redemptions_per_business, redeemed_count, status
       FROM billing_coupons
      WHERE id = $1`,
    [input.couponId],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: "coupon_not_found" };

  const invalid = validateCoupon(row, input.termMonths, input.now);
  if (invalid) return { ok: false, error: invalid };
  if (await businessCapReached(reader, row.id, input.businessId, row.max_redemptions_per_business)) {
    return { ok: false, error: "coupon_already_used" };
  }
  return { ok: true, couponId: row.id, coupon: toQuoteCoupon(row) };
}

/** Has this business already spent its allowance for this coupon? */
async function businessCapReached(
  reader: CouponReader,
  couponId: string,
  businessId: string,
  maxPerBusiness: number,
): Promise<boolean> {
  return (await businessRedeemedCountFor(reader, couponId, businessId)) >= maxPerBusiness;
}

async function businessRedeemedCountFor(
  reader: CouponReader,
  couponId: string,
  businessId: string,
): Promise<number> {
  const { rows } = await reader.query<{ used: string }>(
    `SELECT count(*)::text AS used
       FROM billing_coupon_redemptions
      WHERE coupon_id = $1
        AND business_id = $2
        AND status = 'redeemed'`,
    [couponId, businessId],
  );
  return Number(rows[0]?.used ?? 0);
}

/**
 * Read-only mirror of reserveCoupon's live-hold predicate, scoped to one
 * business under the caller's tenant context. Expired holds are excluded
 * because reserveCoupon releases them before inserting its next hold.
 */
async function activeBusinessHoldUntilFor(
  reader: CouponReader,
  couponId: string,
  businessId: string,
  now: Date,
): Promise<string | null> {
  const { rows } = await reader.query<{ reserved_until: Date | string }>(
    `SELECT reserved_until
       FROM billing_coupon_redemptions
      WHERE coupon_id = $1
        AND business_id = $2
        AND status = 'reserved'
        AND reserved_until > $3
      ORDER BY reserved_until DESC
      LIMIT 1`,
    [couponId, businessId, now.toISOString()],
  );
  return rows[0] ? new Date(rows[0].reserved_until).toISOString() : null;
}

export type ReserveCouponResult =
  | { ok: true; redemptionId: string; reservedUntil: string }
  | { ok: false; error: CouponRefusal | "coupon_reservation_missing" };

/**
 * Hold a coupon for one quote.
 *
 * `reservedUntil` is the quote's own expiry, so a hold never outlives the quote
 * that justifies it. An expired hold is released on the next attempt instead of
 * blocking the business forever.
 */
export async function reserveCoupon(input: {
  couponId: string;
  businessId: string;
  termMonths: number;
  amountRial: number;
  reservedUntil: Date;
  now?: Date;
}): Promise<ReserveCouponResult> {
  if (!Number.isSafeInteger(input.amountRial) || input.amountRial < 0) {
    return { ok: false, error: "coupon_reservation_missing" };
  }
  const now = input.now ?? new Date();

  try {
    return await withTenantTransaction(input.businessId, async (client) => {
      // Capacity is a GLOBAL fact: a hold taken by another business spends the
      // same campaign limit, and an expired hold anywhere must stop blocking
      // it. The coupon row is locked first, so reservations serialise and the
      // cross-tenant read below sees a stable count. `billing_coupon_redemptions`
      // is tenant-owned (FORCE RLS), so the two statements run with the
      // transaction-local bypass `withoutTenantScope` documents; it is reset
      // immediately afterwards and cannot outlive this callback.
      const { rows } = await client.query<CouponRow>(
        `SELECT id, code::text AS code, discount_kind, percent_basis_points, amount_rial,
                min_term_months, valid_from, valid_until, max_redemptions,
                max_redemptions_per_business, redeemed_count, status
           FROM billing_coupons
          WHERE id = $1
          FOR UPDATE`,
        [input.couponId],
      );
      const row = rows[0];
      if (!row) return { ok: false as const, error: "coupon_not_found" as const };

      const invalid = validateCoupon(row, input.termMonths, now);
      if (invalid) return { ok: false as const, error: invalid };

      const { rows: priorBypass } = await client.query<{ value: string | null }>(
        `SELECT current_setting('app.rls_bypass', true) AS value`,
      );
      await client.query(`SELECT set_config('app.rls_bypass', 'on', true)`);
      let liveHolds = 0;
      try {
        await client.query(
          `UPDATE billing_coupon_redemptions
              SET status = 'released'
            WHERE coupon_id = $1
              AND status = 'reserved'
              AND reserved_until <= $2`,
          [input.couponId, now.toISOString()],
        );
        const { rows: holds } = await client.query<{ live: string }>(
          `SELECT count(*)::text AS live
             FROM billing_coupon_redemptions
            WHERE coupon_id = $1
              AND status = 'reserved'
              AND reserved_until > $2`,
          [input.couponId, now.toISOString()],
        );
        liveHolds = Number(holds[0]?.live ?? 0);
      } finally {
        // Restore whatever scope the caller had — never widen it beyond this
        // capacity read, and never turn a caller's bypass off under them.
        await client.query(`SELECT set_config('app.rls_bypass', $1, true)`, [
          priorBypass[0]?.value ?? "",
        ]);
      }

      if (
        row.max_redemptions !== null &&
        row.redeemed_count + liveHolds >= row.max_redemptions
      ) {
        return { ok: false as const, error: "coupon_exhausted" as const };
      }

      const { rows: usage } = await client.query<{ used: string }>(
        `SELECT count(*)::text AS used
           FROM billing_coupon_redemptions
          WHERE coupon_id = $1
            AND business_id = $2
            AND status = 'redeemed'`,
        [input.couponId, input.businessId],
      );
      if (Number(usage[0]?.used ?? 0) >= row.max_redemptions_per_business) {
        return { ok: false as const, error: "coupon_already_used" as const };
      }

      const { rows: inserted } = await client.query<{ id: string }>(
        `INSERT INTO billing_coupon_redemptions
           (coupon_id, business_id, status, amount_rial, reserved_until)
         VALUES ($1, $2, 'reserved', $3, $4)
         RETURNING id`,
        [input.couponId, input.businessId, input.amountRial, input.reservedUntil.toISOString()],
      );

      return {
        ok: true as const,
        redemptionId: inserted[0].id,
        reservedUntil: input.reservedUntil.toISOString(),
      };
    });
  } catch (error) {
    // The partial unique index is the authority on "one open hold"; a racing
    // checkout lands here rather than in a read-then-write gap.
    if (isUniqueViolation(error)) return { ok: false, error: "coupon_already_used" };
    throw error;
  }
}

/**
 * Give a hold back without spending it (quote cancelled or re-quoted).
 *
 * Global capacity is counted from live holds, so releasing one returns its
 * capacity immediately — no counter can drift out of step with the rows.
 */
export async function releaseCouponReservation(input: {
  redemptionId: string;
  businessId: string;
}): Promise<void> {
  await withTenant(input.businessId, () =>
    query(
      `UPDATE billing_coupon_redemptions
          SET status = 'released'
        WHERE id = $1
          AND business_id = $2
          AND status = 'reserved'`,
      [input.redemptionId, input.businessId],
    ),
  );
}

export type RedeemCouponResult =
  | { ok: true }
  | { ok: false; error: "coupon_exhausted" | "coupon_reservation_missing" };

/**
 * Spend a coupon's hold from inside the settlement transaction.
 *
 * Caller owns the transaction and must already have consumed the quote; a
 * refusal here rolls the settlement back, which is the point — a settlement
 * that cannot spend its coupon must not go through at the discounted price.
 */
export async function redeemCouponForQuote(
  client: PoolClient,
  input: { couponId: string; quoteId: string; businessId: string },
): Promise<RedeemCouponResult> {
  const { rows: reservation } = await client.query<{ id: string }>(
    `UPDATE billing_coupon_redemptions
        SET status = 'redeemed', redeemed_at = now()
      WHERE quote_id = $1
        AND business_id = $2
        AND status = 'reserved'
    RETURNING id`,
    [input.quoteId, input.businessId],
  );
  if (!reservation[0]) return { ok: false, error: "coupon_reservation_missing" };

  // The global cap is spent atomically: two settlements of the last use cannot
  // both increment. A refusal rolls the whole settlement back.
  const { rows: coupon } = await client.query<{ id: string }>(
    `UPDATE billing_coupons
        SET redeemed_count = redeemed_count + 1,
            updated_at     = now()
      WHERE id = $1
        AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)
    RETURNING id`,
    [input.couponId],
  );
  if (!coupon[0]) return { ok: false, error: "coupon_exhausted" };
  return { ok: true };
}

function validateCoupon(
  row: CouponRow,
  termMonths: number,
  now: Date,
): CouponRefusal | null {
  if (row.status !== "active") return "coupon_inactive";
  if (new Date(row.valid_from).getTime() > now.getTime()) return "coupon_not_yet_valid";
  if (row.valid_until !== null && new Date(row.valid_until).getTime() <= now.getTime()) {
    return "coupon_expired";
  }
  if (termMonths < row.min_term_months) return "coupon_term_not_eligible";
  return null;
}

function toQuoteCoupon(row: CouponRow): QuoteCoupon {
  return row.discount_kind === "percent"
    ? { kind: "percent", value: Number(row.percent_basis_points), code: row.code }
    : { kind: "fixed", value: Number(row.amount_rial), code: row.code };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23505"
  );
}
