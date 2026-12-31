/**
 * #1379 — read-only price-version history and affected-business preview.
 *
 * This composes the existing canonical catalogues without adding a second
 * price table or any write path:
 *
 *   - `billing_price_versions`: plan/month, meter and plan-feature prices;
 *   - `service_price_schedules`: published setup + hourly service tariffs;
 *   - `service_term_offers`: published 1/3/12-month prepaid service terms.
 *
 * The affected-business preview is an honest current snapshot, not a promise
 * of future billing:
 *
 *   - plan / capability / addon: customer businesses whose current plan is
 *     the target plan and whose subscription still carries that plan (using
 *     the canonical `isSubscriptionCarryingPlan` rule);
 *   - meter: customer businesses with recorded usage for that meter in the
 *     current Tehran billing month;
 *   - service: customer businesses with a non-purged activation of that
 *     service identity;
 *   - service_term: customer businesses with an active purchased term for
 *     that service and term length.
 *
 * No statement here writes: there is no quote persistence, price publish,
 * retroactive rating/invoice rewrite, coupon reservation, activation or wallet
 * debit. Historical versions and settled intervals stay untouched.
 */
import { query } from "../db";
import { isSubscriptionCarryingPlan } from "../billing-plans-service";
import { isServiceKey, isServiceKind } from "../service-activation/catalog";
import { METER_CATALOGUE } from "./catalog/meters";
import { monthWindow } from "./resolver/calendar";

export const PRICE_HISTORY_TARGET_TYPES = [
  "plan",
  "meter",
  "capability",
  "addon",
  "service",
  "service_term",
] as const;

export type PriceHistoryTargetType = (typeof PRICE_HISTORY_TARGET_TYPES)[number];

export const PRICE_HISTORY_SERVICE_TERM_MONTHS = [1, 3, 12] as const;
export type PriceHistoryServiceTermMonths = (typeof PRICE_HISTORY_SERVICE_TERM_MONTHS)[number];

export type PriceHistoryError =
  | "invalid_target_type"
  | "invalid_target_key"
  | "invalid_term"
  | "invalid_service";

export interface ValidatedPriceHistoryQuery {
  targetType: PriceHistoryTargetType;
  targetKey: string;
  termMonths?: PriceHistoryServiceTermMonths;
}

export type PriceHistoryQueryValidation =
  | { ok: true; value: ValidatedPriceHistoryQuery }
  | { ok: false; error: PriceHistoryError };

export type PriceHistoryVersionSource =
  | "billing_price_versions"
  | "service_price_schedules"
  | "service_term_offers";

export interface PriceHistoryVersion {
  id: string;
  source: PriceHistoryVersionSource;
  version: number;
  amountRial: number | null;
  unit: string | null;
  unitSize: number | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  /** No closing timestamp yet: the catalogue's open/editable interval. */
  open: boolean;
  /** The version's time window covers `asOf`. */
  inForce: boolean;
  /** The canonical in-force version (published where publication applies). */
  current: boolean;
  published: boolean | null;
  termMonths: number | null;
  setupMode: "fixed" | "hour_equivalent" | null;
  setupFixedRial: number | null;
  setupEquivalentHours: number | null;
  hourlyRateRial: number | null;
  independentApp: boolean | null;
  metadata: Record<string, unknown>;
  note: string | null;
}

export type AffectedBasis =
  | "plan_subscription"
  | "meter_usage_current_month"
  | "service_activation"
  | "service_term_active";

export interface AffectedBusiness {
  businessId: string;
  name: string;
  basis: AffectedBasis;
  /** Subscription status, or null for a legacy business with no row. */
  subscriptionStatus: string | null;
  usageQuantity: number | null;
  usageEvents: number | null;
  activationStates: string[];
  setupPaid: boolean | null;
  hasOpenInterval: boolean | null;
  activeTerm: {
    termMonths: number;
    priceRial: number;
    priceVersion: number;
    periodEnd: string;
    autoRenew: boolean;
  } | null;
}

export interface AffectedBusinessPreview {
  basis: AffectedBasis;
  asOf: string;
  /** Number of businesses in this capped preview (never a billing forecast). */
  totalBusinesses: number;
  limit: number;
  businesses: AffectedBusiness[];
  truncated: boolean;
  caveats: string[];
}

export interface PriceHistoryResult {
  readOnly: true;
  asOf: string;
  target: {
    type: PriceHistoryTargetType;
    key: string;
    label: string | null;
    termMonths?: PriceHistoryServiceTermMonths;
    /**
     * For capability/addon targets, the canonical current feature-config row.
     * A missing or different-model row means an open historical interval is
     * not the current canonical price and does not affect current plans.
     */
    configuration?: {
      state: "matched" | "missing" | "mismatch";
      pricingModel: string | null;
    };
  };
  versions: PriceHistoryVersion[];
  current: PriceHistoryVersion | null;
  affected: AffectedBusinessPreview;
}

function isTargetType(value: unknown): value is PriceHistoryTargetType {
  return typeof value === "string" && (PRICE_HISTORY_TARGET_TYPES as readonly string[]).includes(value);
}

function parseTermMonths(value: unknown): PriceHistoryServiceTermMonths | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return (PRICE_HISTORY_SERVICE_TERM_MONTHS as readonly number[]).includes(numeric)
    ? (numeric as PriceHistoryServiceTermMonths)
    : null;
}

/** Parse `kind:key` using the canonical service catalogue validators. */
export function parseServiceIdentityKey(
  targetKey: string,
): { kind: "app" | "workspace" | "agent"; key: string } | null {
  const separator = targetKey.indexOf(":");
  if (separator <= 0) return null;
  const kind = targetKey.slice(0, separator);
  const key = targetKey.slice(separator + 1);
  if (!isServiceKind(kind) || !isServiceKey(kind, key)) return null;
  return { kind, key };
}

export function validatePriceHistoryQuery(input: {
  targetType?: unknown;
  targetKey?: unknown;
  termMonths?: unknown;
}): PriceHistoryQueryValidation {
  if (!isTargetType(input.targetType)) return { ok: false, error: "invalid_target_type" };
  const targetKey = typeof input.targetKey === "string" ? input.targetKey.trim() : "";
  if (!targetKey || targetKey.length > 300) return { ok: false, error: "invalid_target_key" };

  if (input.targetType === "service" || input.targetType === "service_term") {
    if (!parseServiceIdentityKey(targetKey)) return { ok: false, error: "invalid_service" };
  }

  if (input.targetType === "service_term") {
    const termMonths = parseTermMonths(input.termMonths);
    if (termMonths === null) return { ok: false, error: "invalid_term" };
    return { ok: true, value: { targetType: input.targetType, targetKey, termMonths } };
  }

  return { ok: true, value: { targetType: input.targetType, targetKey } };
}

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function asNumber(value: unknown): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function coversAt(version: Pick<PriceHistoryVersion, "effectiveFrom" | "effectiveUntil">, atMs: number): boolean {
  const from = Date.parse(version.effectiveFrom);
  const until = version.effectiveUntil ? Date.parse(version.effectiveUntil) : Number.POSITIVE_INFINITY;
  return Number.isFinite(from) && from <= atMs && atMs < until;
}

function parsePlanFeatureKey(targetKey: string): { planKey: string; featureKey: string } | null {
  const separator = targetKey.indexOf(":");
  if (separator <= 0 || separator === targetKey.length - 1) return null;
  return {
    planKey: targetKey.slice(0, separator),
    featureKey: targetKey.slice(separator + 1),
  };
}

async function readPlanFeatureModel(planKey: string, featureKey: string): Promise<string | null> {
  const { rows } = await query<{ pricing_model: string }>(
    `SELECT pricing_model
       FROM billing_plan_features
      WHERE plan_key = $1 AND feature_key = $2
      LIMIT 1`,
    [planKey, featureKey],
  );
  return rows[0]?.pricing_model ?? null;
}

/**
 * Mark the canonical current version and whether each row covers `asOf`.
 * Rows are expected newest-first (version DESC, effective_from DESC). A row is
 * current only when it is in force, published where publication is a gate and
 * still matches the canonical current configuration when one exists; an
 * unpublished draft or a capability/addon row detached from the current
 * feature model is therefore visible but never labelled current.
 */
function markVersions(
  versions: PriceHistoryVersion[],
  asOf: string,
  options: { allowCurrent?: boolean } = {},
): { versions: PriceHistoryVersion[]; current: PriceHistoryVersion | null } {
  const atMs = Date.parse(asOf);
  let currentId: string | null = null;
  const withForce = versions.map((version) => {
    const inForce = coversAt(version, atMs);
    const eligible =
      options.allowCurrent !== false &&
      inForce &&
      (version.published === null || version.published === true);
    if (eligible && currentId === null) currentId = version.id;
    return { ...version, inForce };
  });
  const marked = withForce.map((version) => ({ ...version, current: version.id === currentId }));
  return { versions: marked, current: marked.find((version) => version.current) ?? null };
}

function baseVersion(row: {
  id: string;
  source: PriceHistoryVersionSource;
  version: number;
  effectiveFrom: string;
  effectiveUntil: string | null;
}): Omit<PriceHistoryVersion, "open" | "inForce" | "current"> {
  return {
    id: row.id,
    source: row.source,
    version: Number(row.version),
    amountRial: null,
    unit: null,
    unitSize: null,
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
    published: null,
    termMonths: null,
    setupMode: null,
    setupFixedRial: null,
    setupEquivalentHours: null,
    hourlyRateRial: null,
    independentApp: null,
    metadata: {},
    note: null,
  };
}

async function readBillingPriceVersions(
  targetType: "plan" | "meter" | "capability" | "addon",
  targetKey: string,
): Promise<PriceHistoryVersion[]> {
  const { rows } = await query<{
    id: string;
    version: number;
    unit: string;
    unit_amount_rial: string | number;
    unit_size: string | number;
    effective_from: Date | string;
    effective_until: Date | string | null;
    metadata: Record<string, unknown> | null;
  }>(
    `SELECT id, version, unit, unit_amount_rial, unit_size,
            effective_from, effective_until, metadata
       FROM billing_price_versions
      WHERE target_type = $1 AND target_key = $2
      ORDER BY version DESC, effective_from DESC`,
    [targetType, targetKey],
  );
  return rows
    .map((row) => {
      const effectiveFrom = iso(row.effective_from);
      if (!effectiveFrom) return null;
      const effectiveUntil = iso(row.effective_until);
      return {
        ...baseVersion({
          id: row.id,
          source: "billing_price_versions",
          version: row.version,
          effectiveFrom,
          effectiveUntil,
        }),
        amountRial: asNumber(row.unit_amount_rial),
        unit: row.unit,
        unitSize: asNumber(row.unit_size),
        metadata: row.metadata ?? {},
        open: effectiveUntil === null,
      } as PriceHistoryVersion;
    })
    .filter((row): row is PriceHistoryVersion => row !== null)
    .map((row) => ({ ...row, inForce: false, current: false }));
}

async function readServicePriceVersions(
  kind: "app" | "workspace" | "agent",
  key: string,
): Promise<PriceHistoryVersion[]> {
  const { rows } = await query<{
    id: string;
    version: number;
    setup_mode: "fixed" | "hour_equivalent";
    setup_fixed_rial: string | number;
    setup_equivalent_hours: string | number;
    hourly_rate_rial: string | number;
    published: boolean;
    effective_from: Date | string;
    effective_until: Date | string | null;
    note: string | null;
  }>(
    `SELECT id, version, setup_mode, setup_fixed_rial, setup_equivalent_hours,
            hourly_rate_rial, published, effective_from, effective_until, note
       FROM service_price_schedules
      WHERE service_kind = $1 AND service_key = $2
      ORDER BY version DESC, effective_from DESC`,
    [kind, key],
  );
  return rows
    .map((row) => {
      const effectiveFrom = iso(row.effective_from);
      if (!effectiveFrom) return null;
      const effectiveUntil = iso(row.effective_until);
      return {
        ...baseVersion({
          id: row.id,
          source: "service_price_schedules",
          version: row.version,
          effectiveFrom,
          effectiveUntil,
        }),
        published: row.published,
        setupMode: row.setup_mode,
        setupFixedRial: asNumber(row.setup_fixed_rial),
        setupEquivalentHours: asNumber(row.setup_equivalent_hours),
        hourlyRateRial: asNumber(row.hourly_rate_rial),
        note: row.note,
        open: effectiveUntil === null,
      } as PriceHistoryVersion;
    })
    .filter((row): row is PriceHistoryVersion => row !== null)
    .map((row) => ({ ...row, inForce: false, current: false }));
}

async function readServiceTermPriceVersions(
  kind: "app" | "workspace" | "agent",
  key: string,
  termMonths: PriceHistoryServiceTermMonths,
): Promise<PriceHistoryVersion[]> {
  const { rows } = await query<{
    id: string;
    version: number;
    term_months: number;
    price_rial: string | number;
    published: boolean;
    independent_app: boolean;
    effective_from: Date | string;
    effective_until: Date | string | null;
    note: string | null;
  }>(
    `SELECT id, version, term_months, price_rial, published, independent_app,
            effective_from, effective_until, note
       FROM service_term_offers
      WHERE service_kind = $1 AND service_key = $2 AND term_months = $3
      ORDER BY version DESC, effective_from DESC`,
    [kind, key, termMonths],
  );
  return rows
    .map((row) => {
      const effectiveFrom = iso(row.effective_from);
      if (!effectiveFrom) return null;
      const effectiveUntil = iso(row.effective_until);
      return {
        ...baseVersion({
          id: row.id,
          source: "service_term_offers",
          version: row.version,
          effectiveFrom,
          effectiveUntil,
        }),
        amountRial: asNumber(row.price_rial),
        unit: "term",
        unitSize: 1,
        published: row.published,
        termMonths: Number(row.term_months),
        independentApp: row.independent_app,
        metadata: { termMonths: Number(row.term_months), independentApp: row.independent_app },
        note: row.note,
        open: effectiveUntil === null,
        inForce: false,
        current: false,
      } as PriceHistoryVersion;
    })
    .filter((row): row is PriceHistoryVersion => row !== null)
    .map((row) => ({ ...row, inForce: false, current: false }));
}

const AFFECTED_LIMIT = 100;
const AFFECTED_ROW_LIMIT = 500;

async function readPlanAffected(planKey: string, asOf: string): Promise<AffectedBusinessPreview> {
  const { rows } = await query<{
    id: string;
    name: string;
    status: string | null;
    current_period_end: Date | string | null;
    cancel_at_period_end: boolean | null;
    auto_renew: boolean | null;
    grace_end: Date | string | null;
    trial_end: Date | string | null;
  }>(
    `SELECT b.id, b.name, s.status, s.current_period_end, s.cancel_at_period_end,
            s.auto_renew, s.grace_end, s.trial_end
       FROM businesses b
       LEFT JOIN business_subscriptions s ON s.business_id = b.id
      WHERE b.ownership_kind = 'customer' AND b.plan = $1
      ORDER BY b.name, b.id
      LIMIT $2`,
    [planKey, AFFECTED_ROW_LIMIT + 1],
  );
  const truncated = rows.length > AFFECTED_ROW_LIMIT;
  const businesses: AffectedBusiness[] = [];
  for (const row of rows.slice(0, AFFECTED_ROW_LIMIT)) {
    const carries = isSubscriptionCarryingPlan(
      {
        status: row.status,
        currentPeriodEnd: row.current_period_end,
        cancelAtPeriodEnd: row.cancel_at_period_end,
        autoRenew: row.auto_renew,
        graceEnd: row.grace_end,
        trialEnd: row.trial_end,
      },
      asOf,
    );
    if (!carries) continue;
    businesses.push({
      businessId: row.id,
      name: row.name,
      basis: "plan_subscription",
      subscriptionStatus: row.status ?? null,
      usageQuantity: null,
      usageEvents: null,
      activationStates: [],
      setupPaid: null,
      hasOpenInterval: null,
      activeTerm: null,
    });
    if (businesses.length >= AFFECTED_LIMIT) break;
  }
  return {
    basis: "plan_subscription",
    asOf,
    totalBusinesses: businesses.length,
    limit: AFFECTED_LIMIT,
    businesses,
    truncated: truncated || businesses.length >= AFFECTED_LIMIT,
    caveats: [
      "read_only_no_writes",
      "historical_records_unchanged",
      "future_effect_only",
      "affected_list_is_current_snapshot",
      "plan_carrying_only",
    ],
  };
}

async function readMeterAffected(
  meterKey: string,
  now: Date,
  asOf: string,
): Promise<AffectedBusinessPreview> {
  const window = monthWindow(now);
  const { rows } = await query<{
    id: string;
    name: string;
    quantity: string | number;
    events: string | number;
  }>(
    `SELECT b.id, b.name,
            COALESCE(SUM(e.quantity), 0)::text AS quantity,
            COUNT(*)::text AS events
       FROM billing_usage_events e
       JOIN businesses b ON b.id = e.business_id
      WHERE e.meter_key = $1
        AND b.ownership_kind = 'customer'
        AND e.occurred_at >= $2::timestamptz
        AND e.occurred_at < $3::timestamptz
      GROUP BY b.id, b.name
      ORDER BY SUM(e.quantity) DESC, b.name, b.id
      LIMIT $4`,
    [meterKey, window.startUtc.toISOString(), window.nextStartUtc.toISOString(), AFFECTED_ROW_LIMIT + 1],
  );
  const truncated = rows.length > AFFECTED_ROW_LIMIT;
  const businesses = rows.slice(0, AFFECTED_ROW_LIMIT).map((row) => ({
    businessId: row.id,
    name: row.name,
    basis: "meter_usage_current_month" as const,
    subscriptionStatus: null,
    usageQuantity: asNumber(row.quantity) ?? 0,
    usageEvents: asNumber(row.events) ?? 0,
    activationStates: [],
    setupPaid: null,
    hasOpenInterval: null,
    activeTerm: null,
  }));
  return {
    basis: "meter_usage_current_month",
    asOf,
    totalBusinesses: Math.min(businesses.length, AFFECTED_LIMIT),
    limit: AFFECTED_LIMIT,
    businesses: businesses.slice(0, AFFECTED_LIMIT),
    truncated: truncated || businesses.length > AFFECTED_LIMIT,
    caveats: [
      "read_only_no_writes",
      "historical_records_unchanged",
      "future_effect_only",
      "affected_list_is_current_snapshot",
      "meter_current_month_only",
    ],
  };
}

async function readServiceAffected(
  kind: "app" | "workspace" | "agent",
  key: string,
  asOf: string,
): Promise<AffectedBusinessPreview> {
  const { rows } = await query<{
    business_id: string;
    business_name: string;
    activation_id: string;
    state: string;
    setup_paid: boolean;
    has_open_interval: boolean;
  }>(
    `SELECT b.id AS business_id, b.name AS business_name,
            a.id AS activation_id, a.state, a.setup_paid,
            EXISTS (
              SELECT 1 FROM service_activation_intervals i
               WHERE i.activation_id = a.id AND i.ended_at IS NULL
            ) AS has_open_interval
       FROM business_service_activations a
       JOIN businesses b ON b.id = a.business_id
      WHERE a.service_kind = $1 AND a.service_key = $2
        AND b.ownership_kind = 'customer'
        AND a.state NOT IN ('data_purged', 'purging')
      ORDER BY b.name, b.id, a.id
      LIMIT $3`,
    [kind, key, AFFECTED_ROW_LIMIT + 1],
  );
  const truncated = rows.length > AFFECTED_ROW_LIMIT;
  const byBusiness = new Map<string, AffectedBusiness>();
  for (const row of rows.slice(0, AFFECTED_ROW_LIMIT)) {
    const existing = byBusiness.get(row.business_id);
    if (existing) {
      if (!existing.activationStates.includes(row.state)) existing.activationStates.push(row.state);
      existing.setupPaid = Boolean(existing.setupPaid || row.setup_paid);
      existing.hasOpenInterval = Boolean(existing.hasOpenInterval || row.has_open_interval);
      continue;
    }
    byBusiness.set(row.business_id, {
      businessId: row.business_id,
      name: row.business_name,
      basis: "service_activation",
      subscriptionStatus: null,
      usageQuantity: null,
      usageEvents: null,
      activationStates: [row.state],
      setupPaid: row.setup_paid,
      hasOpenInterval: row.has_open_interval,
      activeTerm: null,
    });
  }
  const businesses = [...byBusiness.values()].slice(0, AFFECTED_LIMIT);
  return {
    basis: "service_activation",
    asOf,
    totalBusinesses: businesses.length,
    limit: AFFECTED_LIMIT,
    businesses,
    truncated: truncated || byBusiness.size > AFFECTED_LIMIT,
    caveats: [
      "read_only_no_writes",
      "historical_records_unchanged",
      "future_effect_only",
      "affected_list_is_current_snapshot",
      "service_non_purged_only",
    ],
  };
}

async function readServiceTermAffected(
  kind: "app" | "workspace" | "agent",
  key: string,
  termMonths: PriceHistoryServiceTermMonths,
  asOf: string,
): Promise<AffectedBusinessPreview> {
  const { rows } = await query<{
    business_id: string;
    business_name: string;
    term_months: number;
    price_rial: string | number;
    price_version: number;
    period_end: Date | string;
    auto_renew: boolean;
  }>(
    `SELECT DISTINCT ON (b.id)
            b.id AS business_id, b.name AS business_name,
            t.term_months, t.price_rial, t.price_version, t.period_end, t.auto_renew
       FROM business_service_terms t
       JOIN business_service_activations a ON a.id = t.activation_id
       JOIN businesses b ON b.id = t.business_id
      WHERE t.service_kind = $1 AND t.service_key = $2
        AND a.service_kind = $1 AND a.service_key = $2
        AND a.state NOT IN ('data_purged', 'purging')
        AND t.term_months = $3
        AND t.status = 'active'
        AND t.period_start <= $4::timestamptz
        AND t.period_end > $4::timestamptz
        AND b.ownership_kind = 'customer'
      ORDER BY b.id, t.period_end DESC
      LIMIT $5`,
    [kind, key, termMonths, asOf, AFFECTED_ROW_LIMIT + 1],
  );
  const truncated = rows.length > AFFECTED_ROW_LIMIT;
  const businesses = rows
    .slice(0, AFFECTED_ROW_LIMIT)
    .map((row): AffectedBusiness | null => {
      const periodEnd = iso(row.period_end);
      if (!periodEnd) return null;
      return {
        businessId: row.business_id,
        name: row.business_name,
        basis: "service_term_active" as const,
        subscriptionStatus: null,
        usageQuantity: null,
        usageEvents: null,
        activationStates: [],
        setupPaid: null,
        hasOpenInterval: null,
        activeTerm: {
          termMonths: Number(row.term_months),
          priceRial: asNumber(row.price_rial) ?? 0,
          priceVersion: Number(row.price_version),
          periodEnd,
          autoRenew: row.auto_renew,
        },
      } satisfies AffectedBusiness;
    })
    .filter((row): row is AffectedBusiness => row !== null)
    .sort((a, b) => a.name.localeCompare(b.name) || a.businessId.localeCompare(b.businessId))
    .slice(0, AFFECTED_LIMIT);
  return {
    basis: "service_term_active",
    asOf,
    totalBusinesses: businesses.length,
    limit: AFFECTED_LIMIT,
    businesses,
    truncated: truncated || rows.length > AFFECTED_LIMIT,
    caveats: [
      "read_only_no_writes",
      "historical_records_unchanged",
      "future_effect_only",
      "affected_list_is_current_snapshot",
      "service_term_active_only",
    ],
  };
}

function emptyAffectedPreview(
  basis: AffectedBasis,
  asOf: string,
  extraCaveats: string[] = [],
): AffectedBusinessPreview {
  return {
    basis,
    asOf,
    totalBusinesses: 0,
    limit: AFFECTED_LIMIT,
    businesses: [],
    truncated: false,
    caveats: [
      "read_only_no_writes",
      "historical_records_unchanged",
      "future_effect_only",
      "affected_list_is_current_snapshot",
      ...extraCaveats,
    ],
  };
}

function targetLabel(type: PriceHistoryTargetType, key: string): string | null {
  if (type === "meter") {
    return METER_CATALOGUE.find((meter) => meter.key === key)?.name ?? null;
  }
  return null;
}

/**
 * Read one price target's full version history and its current affected
 * businesses. Every database statement is a SELECT; nothing is persisted.
 */
export async function readPriceHistory(input: {
  targetType: PriceHistoryTargetType;
  targetKey: string;
  termMonths?: PriceHistoryServiceTermMonths;
  now?: Date;
}): Promise<PriceHistoryResult> {
  const now = input.now ?? new Date();
  const asOf = now.toISOString();
  const targetKey = input.targetKey.trim();
  let versions: PriceHistoryVersion[];
  let affected: AffectedBusinessPreview;
  let configuration: { state: "matched" | "missing" | "mismatch"; pricingModel: string | null } | undefined;

  if (input.targetType === "plan") {
    [versions, affected] = await Promise.all([
      readBillingPriceVersions("plan", targetKey),
      readPlanAffected(targetKey, asOf),
    ]);
  } else if (input.targetType === "capability" || input.targetType === "addon") {
    const identity = parsePlanFeatureKey(targetKey);
    const [rawVersions, pricingModel] = await Promise.all([
      readBillingPriceVersions(input.targetType, targetKey),
      identity
        ? readPlanFeatureModel(identity.planKey, identity.featureKey)
        : Promise.resolve(null),
    ]);
    versions = rawVersions;
    const expectedTargetType =
      pricingModel === null ? null : pricingModel === "addon" ? "addon" : "capability";
    const matches = expectedTargetType === input.targetType;
    configuration = {
      state: pricingModel === null ? "missing" : matches ? "matched" : "mismatch",
      pricingModel,
    };
    affected =
      matches && identity
        ? await readPlanAffected(identity.planKey, asOf)
        : emptyAffectedPreview("plan_subscription", asOf, [
            "no_current_plan_feature_config",
            "plan_carrying_only",
          ]);
  } else if (input.targetType === "meter") {
    [versions, affected] = await Promise.all([
      readBillingPriceVersions("meter", targetKey),
      readMeterAffected(targetKey, now, asOf),
    ]);
  } else if (input.targetType === "service") {
    const identity = parseServiceIdentityKey(targetKey);
    if (!identity) throw new Error("invalid_service");
    [versions, affected] = await Promise.all([
      readServicePriceVersions(identity.kind, identity.key),
      readServiceAffected(identity.kind, identity.key, asOf),
    ]);
  } else {
    const identity = parseServiceIdentityKey(targetKey);
    if (!identity) throw new Error("invalid_service");
    if (!input.termMonths) throw new Error("invalid_term");
    [versions, affected] = await Promise.all([
      readServiceTermPriceVersions(identity.kind, identity.key, input.termMonths),
      readServiceTermAffected(identity.kind, identity.key, input.termMonths, asOf),
    ]);
  }

  const marked = markVersions(versions, asOf, {
    allowCurrent: configuration === undefined || configuration.state === "matched",
  });
  return {
    readOnly: true,
    asOf,
    target: {
      type: input.targetType,
      key: targetKey,
      label: targetLabel(input.targetType, targetKey),
      ...(input.targetType === "service_term" ? { termMonths: input.termMonths } : {}),
      ...(configuration ? { configuration } : {}),
    },
    versions: marked.versions,
    current: marked.current,
    affected,
  };
}
