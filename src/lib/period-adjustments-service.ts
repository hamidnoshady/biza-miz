/**
 * «تسویه‌های پایان دوره» — period-end adjustments (issue #1321 / ESH-158):
 * accrued expense, accrued revenue, prepaid expense and deferred revenue.
 *
 * ## What this is not
 *
 * It is not a posting engine. Every recognition ends at
 * `ledger-service.ts`'s `postJournalEntry()`, which means the fiscal-period
 * trigger, the voucher numbering, the idempotency-key constraint and the
 * dimension checks are all the existing ones. There is no code path here that
 * inserts into `journal_entries`.
 *
 * ## Exactly-once
 *
 * Three layers, mirroring `recurring-voucher-service.ts`:
 *
 *  1. the schedule row is locked (`FOR UPDATE`) while an occurrence is claimed, so two workers cannot
 *     both post the same occurrence;
 *  2. `period_adjustment_occurrences (schedule_id, sequence)` is unique, so a
 *     replayed claim is a no-op;
 *  3. the journal entry's idempotency key is deterministic
 *     (`period_adjustment:<scheduleId>:<sequence>`) and
 *     `journal_entries (business_id, idempotency_key)` is unique, so even a
 *     crash between "claimed" and "posted" cannot produce two entries.
 *
 * The recognition is therefore safe to *attempt* repeatedly: it is the
 * database that decides, never a read-then-write.
 *
 * ## Settlement, not double counting
 *
 * An accrued expense is a Cr to an accrued-liability account; when the real
 * invoice arrives it settles that liability *without* posting the expense
 * again. An accrued revenue is a Dr to an accrued-receivable account; when
 * the invoice is issued it settles the receivable *without* posting revenue
 * again. The `settled_at` / `settlement_reference` columns on an occurrence
 * record when the corresponding real document cleared it, so "recognized but
 * un-settled" is a distinct, queryable state and the reversal-on-settlement
 * path never touches the expense/revenue line twice.
 *
 * ## Schedule lifecycle
 *
 * `draft → active → (paused ⇄ active) → completed | cancelled`, with
 * prospective amendments to paused and active schedules preserve recognized
 * occurrences and re-allocate the remainder with `computeFuturePlan()`.
 */

import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { canActInLocation, loadMembership } from "./authorize";
import { PERMISSIONS, type Permission } from "./permissions";
import { query, withTenantTransaction } from "./db";
import { postJournalEntry } from "./ledger-service";
import type { PostJournalEntryInput } from "./ledger-service";
import { WELL_KNOWN_CODES } from "./coa-template";
import { businessToday } from "./business-day-service";
import {
  ADJUSTMENT_TYPES,
  ADJUSTMENT_FREQUENCIES,
  ADJUSTMENT_SCHEDULE_STATUSES,
  PERIOD_ADJUSTMENT_SOURCE_TYPE,
  type AdjustmentType,
  type AdjustmentFrequency,
  type AdjustmentScheduleStatus,
  type AdjustmentAccounts,
  type AdjustmentOccurrenceStatus,
  canTransitionAdjustmentSchedule,
  computePlan,
  computeFuturePlan,
  initialPostingIdempotencyKey,
  initialLines,
  recognitionLines,
  recognitionFailureCode,
  validAdjustmentPage,
  reversalLines,
  periodAdjustmentProblem,
  occurrenceIdempotencyKey,
  type AdjustmentScheduleInput,
  type AdjustmentPlan,
  type PlannedOccurrence,
} from "./period-adjustments";
import type { JournalLine } from "./ledger";
import type { Rial } from "./money";
import { isUuid } from "./uuid";

/** Thrown for a business-data problem that maps to a specific status code. */
export class PeriodAdjustmentError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "PeriodAdjustmentError";
    this.code = code;
    this.status = status;
  }
}

/** Column set shared by every schedule read. */
const SCHEDULE_ROW_COLUMNS = `id, business_id, location_id, adjustment_type AS type, name, memo, frequency,
  start_date::text, end_date::text, approved_total::text, status, currency_code,
  expense_account_id, liability_account_id, asset_account_id, revenue_account_id,
  payment_account_id, party_id AS counterparty_id, initial_entry_id, owner_user_id,
  current_version, next_date::text AS next_occurrence_date, last_recognized_at::text,
  created_by, created_at::text, updated_at::text`;

interface ScheduleRow {
  [key: string]: unknown;
  id: string;
  business_id: string;
  location_id: string;
  type: string;
  name: string;
  memo: string | null;
  frequency: string;
  start_date: string;
  end_date: string | null;
  approved_total: string;
  status: string;
  currency_code: string | null;
  expense_account_id: string | null;
  liability_account_id: string | null;
  asset_account_id: string | null;
  revenue_account_id: string | null;
  payment_account_id: string | null;
  counterparty_id: string | null;
  initial_entry_id: string | null;
  owner_user_id: string | null;
  current_version: number;
  next_occurrence_date: string | null;
  last_recognized_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface OccurrenceRow {
  [key: string]: unknown;
  id: string;
  schedule_id: string;
  business_id: string;
  sequence: number;
  scheduled_date: string;
  status: string;
  amount: string;
  fiscal_period: string;
  is_partial: boolean;
  idempotency_key: string;
  entry_id: string | null;
  settlement_reference: string | null;
  settled_at: string | null;
  attempt_count: number;
  last_error: string | null;
  memo: string | null;
  location_id: string;
  created_at: string;
  updated_at: string;
}

interface AccountRow {
  id: string;
  is_active: boolean;
  has_children: boolean;
}

/** A schedule row plus its resolved plan, for reads that need both. */
export interface PeriodAdjustmentScheduleDetail {
  schedule: AdjustmentScheduleRecord;
  plan: AdjustmentPlan;
  occurrences: PeriodAdjustmentOccurrenceRecord[];
}

export interface AdjustmentScheduleRecord {
  id: string;
  businessId: string;
  locationId: string;
  type: AdjustmentType;
  name: string;
  memo: string | null;
  frequency: AdjustmentFrequency;
  startDate: string;
  endDate: string | null;
  approvedTotal: Rial;
  status: AdjustmentScheduleStatus;
  currencyCode: string | null;
  accounts: AdjustmentAccounts;
  counterpartyId: string | null;
  initialEntryId: string | null;
  currentVersion: number;
  nextOccurrenceDate: string | null;
  lastRecognizedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PeriodAdjustmentListRow extends AdjustmentScheduleRecord {
  /** Posted recognitions, including those with a settlement reference. */
  recognizedTotal: Rial;
  occurrenceCount: number;
  failedCount: number;
  counterpartyName: string | null;
}

export interface PeriodAdjustmentListResult {
  schedules: PeriodAdjustmentListRow[];
  total: number;
  /** Across all matching schedules, not only the current page. */
  summary: {
    activeCount: number;
    /** Exact integer Rial text: sums can exceed Number.MAX_SAFE_INTEGER. */
    approvedTotal: string;
    recognizedTotal: string;
    failedCount: number;
  };
}

type ScheduleListRow = {
  total: string;
  active_count: string;
  approved_total_sum: string;
  recognized_total_sum: string;
  failed_count_sum: string;
} & ({ id: null } | (ScheduleRow & {
  recognized_total: string;
  occurrence_count: string;
  failed_count: string;
  counterparty_name: string | null;
}));

export interface PeriodAdjustmentOccurrenceRecord {
  id: string;
  scheduleId: string;
  sequence: number;
  scheduledDate: string;
  status: AdjustmentOccurrenceStatus;
  amount: Rial;
  fiscalPeriod: string;
  partial: boolean;
  idempotencyKey: string;
  entryId: string | null;
  settlementReference: string | null;
  settledAt: string | null;
  attemptCount: number;
  lastError: string | null;
  memo: string | null;
  locationId: string;
  createdAt: string;
  updatedAt: string;
}

function accountIdsOf(row: ScheduleRow): AdjustmentAccounts {
  return {
    expenseAccountId: row.expense_account_id ?? null,
    liabilityAccountId: row.liability_account_id ?? null,
    assetAccountId: row.asset_account_id ?? null,
    revenueAccountId: row.revenue_account_id ?? null,
    paymentAccountId: row.payment_account_id ?? null,
  };
}

function scheduleOf(row: ScheduleRow): AdjustmentScheduleRecord {
  return {
    id: row.id,
    businessId: row.business_id,
    locationId: row.location_id,
    type: row.type as AdjustmentType,
    name: row.name,
    memo: row.memo,
    frequency: row.frequency as AdjustmentFrequency,
    startDate: row.start_date,
    endDate: row.end_date,
    approvedTotal: amountOf(row.approved_total),
    status: row.status as AdjustmentScheduleStatus,
    currencyCode: row.currency_code,
    accounts: accountIdsOf(row),
    counterpartyId: row.counterparty_id,
    initialEntryId: row.initial_entry_id,
    currentVersion: row.current_version,
    nextOccurrenceDate: row.next_occurrence_date,
    lastRecognizedAt: row.last_recognized_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function occurrenceOf(row: OccurrenceRow): PeriodAdjustmentOccurrenceRecord {
  return {
    id: row.id,
    scheduleId: row.schedule_id,
    sequence: row.sequence,
    scheduledDate: row.scheduled_date,
    status: row.status as AdjustmentOccurrenceStatus,
    amount: amountOf(row.amount),
    fiscalPeriod: row.fiscal_period,
    partial: row.is_partial,
    idempotencyKey: row.idempotency_key,
    entryId: row.entry_id,
    settlementReference: row.settlement_reference,
    settledAt: row.settled_at,
    attemptCount: row.attempt_count,
    lastError: row.last_error === null ? null : recognitionFailureCode(new Error(row.last_error)),
    memo: row.memo,
    locationId: row.location_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SCHEDULE_SELECT = `SELECT ${SCHEDULE_ROW_COLUMNS} FROM period_adjustment_schedules`;

const OCCURRENCE_COLUMNS = `id, schedule_id, business_id, sequence, scheduled_date::text,
  status, amount::text, fiscal_period_label AS fiscal_period, is_partial, idempotency_key, entry_id,
  settlement_reference, settled_at::text, attempt_count, last_error, memo, location_id, created_at::text, updated_at::text`;
const OCCURRENCE_SELECT = `SELECT ${OCCURRENCE_COLUMNS} FROM period_adjustment_occurrences`;

/** Insert one row into the schedule's event trail. */
async function insertEvent(
  client: Pick<PoolClient, "query">,
  params: {
    businessId: string;
    scheduleId: string;
    occurrenceId?: string | null;
    action: string;
    actorUserId?: string | null;
    detail?: Record<string, unknown> | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO period_adjustment_events
       (business_id, schedule_id, occurrence_id, action, actor_user_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      params.businessId,
      params.scheduleId,
      params.occurrenceId ?? null,
      params.action,
      params.actorUserId ?? null,
      params.detail ? JSON.stringify(params.detail) : null,
    ],
  );
}

/**
 * Validates that every referenced account exists, is active and is a
 * leaf (no children) — the same rule `assertAccountsPostable` enforces for
 * manual journals. Returns the resolved account map keyed by slot.
 */
async function resolveAccounts(
  client: Pick<PoolClient, "query">,
  businessId: string,
  accounts: AdjustmentAccounts,
): Promise<AdjustmentAccounts> {
  const slots: { slot: keyof AdjustmentAccounts; accountId: string | null }[] = [
    { slot: "expenseAccountId", accountId: accounts.expenseAccountId ?? null },
    { slot: "liabilityAccountId", accountId: accounts.liabilityAccountId ?? null },
    { slot: "assetAccountId", accountId: accounts.assetAccountId ?? null },
    { slot: "revenueAccountId", accountId: accounts.revenueAccountId ?? null },
    { slot: "paymentAccountId", accountId: accounts.paymentAccountId ?? null },
  ];
  const ids = [...new Set(slots.map((s) => s.accountId).filter((id): id is string => !!id))];
  if (ids.some((id) => !isUuid(id))) {
    throw new PeriodAdjustmentError("account_not_found", "حساب یافت نشد.", 400);
  }
  const { rows } = await client.query<AccountRow>(
    `SELECT a.id, a.is_active,
            EXISTS (SELECT 1 FROM accounts k WHERE k.parent_id = a.id) AS has_children
       FROM accounts a
      WHERE a.business_id = $1 AND a.id = ANY($2::uuid[])`,
    [businessId, ids],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const slot of slots) {
    const id = slot.accountId;
    if (!id) continue;
    const account = byId.get(id);
    if (!account || !account.is_active || account.has_children) {
      throw new PeriodAdjustmentError("account_not_postable", `حساب ${slot.slot} قابل استناد نیست.`, 400);
    }
  }
  return accounts;
}

/**
 * Validates a schedule input: the pure `periodAdjustmentProblem` rule plus
 * account resolution. Returns the validated input, ready to write.
 */
async function validatedInput(params: {
  businessId: string;
  input: AdjustmentScheduleInput;
  client: Pick<PoolClient, "query">;
}): Promise<AdjustmentScheduleInput & { accounts: AdjustmentAccounts }> {
  const { businessId, input, client } = params;
  const problem = periodAdjustmentProblem(input as unknown as {
    type?: unknown;
    name?: unknown;
    memo?: unknown;
    frequency?: unknown;
    startDate?: unknown;
    endDate?: unknown;
    approvedTotal?: unknown;
    accounts?: AdjustmentAccounts | null;
  });
  if (problem) throw new PeriodAdjustmentError("invalid_schedule", problem, 400);
  if (!isUuid(input.locationId)) {
    throw new PeriodAdjustmentError("location_not_found", "بازوی ناشناخته.", 404);
  }
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM locations WHERE business_id = $1 AND id = $2`,
    [businessId, input.locationId],
  );
  if (rows.length === 0) throw new PeriodAdjustmentError("location_not_found", "بازوی ناشناخته.", 404);
  if (input.counterpartyId && !isUuid(input.counterpartyId)) {
    throw new PeriodAdjustmentError("counterparty_not_found", "طرف مقابل ناشناخته.", 400);
  }
  if (input.counterpartyId) {
    const { rows: partyRows } = await client.query<{ id: string }>(
      `SELECT id FROM parties WHERE business_id = $1 AND id = $2`,
      [businessId, input.counterpartyId],
    );
    if (partyRows.length === 0) {
      throw new PeriodAdjustmentError("counterparty_not_found", "طرف مقابل ناشناخته.", 400);
    }
  }
  const accounts = await resolveAccounts(client, businessId, input.accounts ?? {});
  if (input.currencyCode != null && input.currencyCode !== "IRR") {
    throw new PeriodAdjustmentError("invalid_currency", "مبلغ باید به ریال باشد.");
  }
  checkedPlan(input);
  return { ...input, accounts };
}

function amountOf(value: unknown): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new PeriodAdjustmentError("invalid_amount", "مبلغ معتبر نیست.");
  }
  return amount;
}

function checkedPlan(input: AdjustmentScheduleInput): AdjustmentPlan {
  const plan = computePlan({ ...input, endDate: input.endDate ?? null });
  if (plan.occurrences.some((item) => item.amount < 1)) {
    throw new PeriodAdjustmentError("invalid_amount", "مبلغ برای تعداد دوره‌ها کافی نیست.");
  }
  return plan;
}

/** Resolve privileges from live membership, not the role of the draft author.
 * loadMembership reads the real role from users; no token role grants access. */
async function requireActor(businessId: string, locationId: string, userId: string | null | undefined, permission: Permission) {
  if (userId && isUuid(userId) && isUuid(locationId)) {
    const member = await loadMembership({ sub: userId, businessId, locationId, role: "cashier", fullName: "" });
    if (member?.isActive && member.businessStatus === "active" && member.permissions.has(permission)
        && await canActInLocation(member, locationId)) return userId;
  }
  throw new PeriodAdjustmentError("forbidden", "دسترسی مجاز نیست.", 403);
}

export async function listPeriodAdjustments(params: {
  businessId: string;
  locationIds?: readonly string[];
  type?: AdjustmentType | null;
  status?: AdjustmentScheduleStatus | null;
  limit?: number;
  offset?: number;
  startDateOrder?: "asc" | "desc";
}): Promise<PeriodAdjustmentListResult> {
  const where: string[] = ["business_id = $1"];
  const values: (string | number | readonly string[])[] = [params.businessId];
  const locationScope = params.locationIds ? `$${values.push(params.locationIds)}::uuid[]` : null;
  if (locationScope) where.push(`location_id = ANY(${locationScope})`);
  if (params.type) {
    where.push(`adjustment_type = $${values.push(params.type)}`);
  }
  if (params.status) {
    where.push(`status = $${values.push(params.status)}`);
  }
  const whereSql = where.join(" AND ");
  const limit = params.limit ?? 50;
  const offset = params.offset ?? 0;
  if (!validAdjustmentPage(limit, offset)) {
    throw new PeriodAdjustmentError("invalid_pagination", "محدودهٔ صفحه معتبر نیست.", 400);
  }
  const direction = params.startDateOrder === "asc" ? "ASC" : "DESC";
  // Use one database snapshot for both the page and the full filtered summary.
  // The summary always has a row, even when the requested page is empty.
  const { rows } = await query<ScheduleListRow>(
    `WITH filtered_schedules AS (
       SELECT * FROM period_adjustment_schedules WHERE ${whereSql}
     ), occurrence_totals AS (
       SELECT o.schedule_id, count(*) AS occurrence_count,
              count(*) FILTER (WHERE o.status = 'failed') AS failed_count,
              sum(o.amount) FILTER (WHERE o.status = 'recognized') AS recognized_total
         FROM period_adjustment_occurrences o
         JOIN filtered_schedules s
           ON s.id = o.schedule_id AND s.business_id = o.business_id AND s.location_id = o.location_id
        GROUP BY o.schedule_id
     ), summary AS (
       SELECT count(*)::text AS total,
              (count(*) FILTER (WHERE s.status = 'active'))::text AS active_count,
              COALESCE(sum(s.approved_total), 0)::text AS approved_total_sum,
              COALESCE(sum(o.recognized_total), 0)::text AS recognized_total_sum,
              COALESCE(sum(o.failed_count), 0)::text AS failed_count_sum
         FROM filtered_schedules s LEFT JOIN occurrence_totals o ON o.schedule_id = s.id
     ), page AS (
       SELECT ${SCHEDULE_ROW_COLUMNS}, start_date AS sort_date FROM filtered_schedules s
        ORDER BY s.start_date ${direction}, s.id ${direction} LIMIT $${values.length + 1} OFFSET $${values.length + 2}
     )
     SELECT page.*, summary.*, p.name AS counterparty_name,
            COALESCE(o.recognized_total, 0)::text AS recognized_total,
            COALESCE(o.occurrence_count, 0)::text AS occurrence_count,
            COALESCE(o.failed_count, 0)::text AS failed_count
       FROM summary LEFT JOIN page ON TRUE
       LEFT JOIN occurrence_totals o ON o.schedule_id = page.id
       LEFT JOIN parties p ON p.business_id = page.business_id AND p.id = page.counterparty_id
         ${locationScope ? `AND (p.location_id IS NULL OR p.location_id = ANY(${locationScope}))` : ""}
      ORDER BY page.sort_date ${direction}, page.id ${direction}`,
    [...values, limit, offset],
  );
  const [summary] = rows;
  return {
    schedules: rows.flatMap((row) => row.id === null ? [] : [{
      ...scheduleOf(row),
      recognizedTotal: Number(row.recognized_total),
      occurrenceCount: Number(row.occurrence_count),
      failedCount: Number(row.failed_count),
      counterpartyName: row.counterparty_name,
    }]),
    total: Number(summary.total),
    summary: {
      activeCount: Number(summary.active_count),
      approvedTotal: summary.approved_total_sum,
      recognizedTotal: summary.recognized_total_sum,
      failedCount: Number(summary.failed_count_sum),
    },
  };
}

export async function getPeriodAdjustment(params: {
  businessId: string;
  id: string;
  locationIds?: readonly string[];
}): Promise<PeriodAdjustmentScheduleDetail | null> {
  if (!isUuid(params.id)) return null;
  const { rows } = await query<ScheduleRow>(
    `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2`,
    [params.businessId, params.id],
  );
  const row = rows[0];
  if (!row || (params.locationIds && !params.locationIds.includes(row.location_id))) return null;
  const schedule = scheduleOf(row);
  const plan = computePlan({
    frequency: schedule.frequency,
    startDate: schedule.startDate,
    endDate: schedule.endDate,
    approvedTotal: schedule.approvedTotal,
  });
  const { rows: occRows } = await query<OccurrenceRow>(
    `${OCCURRENCE_SELECT} WHERE business_id = $1 AND schedule_id = $2 ORDER BY sequence ASC`,
    [params.businessId, params.id],
  );
  if (occRows.length) {
    plan.occurrences = occRows.map((o) => ({
      sequence: o.sequence, scheduledDate: o.scheduled_date, fiscalPeriodLabel: o.fiscal_period,
      amount: amountOf(o.amount), partial: o.is_partial,
    }));
  }
  return { schedule, plan, occurrences: occRows.map(occurrenceOf) };
}

/** The plan a schedule will produce, for the create/edit preview. */
export async function previewPeriodAdjustment(params: {
  businessId: string;
  input: AdjustmentScheduleInput;
}): Promise<AdjustmentPlan> {
  const problem = periodAdjustmentProblem(params.input as unknown as {
    type?: unknown;
    name?: unknown;
    memo?: unknown;
    frequency?: unknown;
    startDate?: unknown;
    endDate?: unknown;
    approvedTotal?: unknown;
    accounts?: AdjustmentAccounts | null;
  });
  if (problem) throw new PeriodAdjustmentError("invalid_schedule", problem, 400);
  return checkedPlan(params.input);
}

export async function createPeriodAdjustment(params: {
  businessId: string;
  input: AdjustmentScheduleInput;
  createdBy?: string | null;
  idempotencyKey?: string | null;
}): Promise<AdjustmentScheduleRecord> {
  const key = params.idempotencyKey?.trim() || randomUUID();
  if (key.length > 200) throw new PeriodAdjustmentError("invalid_key", "کلید نامعتبر است.");
  return withTenantTransaction(params.businessId, async (client) => {
    await requireActor(params.businessId, params.input.locationId, params.createdBy, PERMISSIONS.ledgerPropose);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`period-adjustment:${params.businessId}:${key}`]);
    const existing = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND idempotency_key = $2`, [params.businessId, key],
    );
    if (existing.rows[0]) {
      const previous = existing.rows[0];
      if (previous.location_id !== params.input.locationId || previous.created_by !== params.createdBy) {
        throw new PeriodAdjustmentError("key_conflict", "کلید تکراری است.", 409);
      }
      return scheduleOf(previous);
    }
    const finalInput = await validatedInput({
      businessId: params.businessId,
      input: params.input,
      client,
    });
    const { rows } = await client.query<ScheduleRow>(
      `INSERT INTO period_adjustment_schedules
         (business_id, location_id, adjustment_type, name, memo, frequency, start_date, end_date,
          approved_total, status, currency_code,
          expense_account_id, liability_account_id, asset_account_id, revenue_account_id,
          payment_account_id, party_id,
          idempotency_key, created_by, current_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10,
               $11, $12, $13, $14, $15, $16, $17, $18, 1)
       RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [
        params.businessId,
        finalInput.locationId,
        finalInput.type,
        finalInput.name,
        finalInput.memo ?? "",
        finalInput.frequency,
        finalInput.startDate,
        finalInput.endDate ?? null,
        finalInput.approvedTotal,
        finalInput.currencyCode ?? "IRR",
        finalInput.accounts.expenseAccountId ?? null,
        finalInput.accounts.liabilityAccountId ?? null,
        finalInput.accounts.assetAccountId ?? null,
        finalInput.accounts.revenueAccountId ?? null,
        finalInput.accounts.paymentAccountId ?? null,
        finalInput.counterpartyId ?? null,
        key,
        params.createdBy ?? null,
      ],
    );
    const row = rows[0];
    await insertEvent(client, {
      businessId: params.businessId,
      scheduleId: row.id,
      action: "created",
      actorUserId: params.createdBy ?? null,
      detail: { type: finalInput.type, frequency: finalInput.frequency },
    });
    return scheduleOf(row);
  });
}

type ScheduleMutation = { businessId: string; id: string; actorUserId?: string | null };

async function lockSchedule(client: PoolClient, businessId: string, id: string): Promise<ScheduleRow> {
  if (isUuid(id)) {
    const { rows } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`, [businessId, id],
    );
    if (rows[0]) return rows[0];
  }
  throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
}

async function writeScheduleInput(client: PoolClient, row: ScheduleRow, input: AdjustmentScheduleInput) {
  if (input.locationId !== row.location_id || input.type !== row.type) {
    throw new PeriodAdjustmentError("immutable_schedule_scope", "نوع و شعبه برنامه قابل تغییر نیست.", 409);
  }
  const valid = await validatedInput({ businessId: row.business_id, input, client });
  const a = valid.accounts;
  const { rows } = await client.query<ScheduleRow>(
    `UPDATE period_adjustment_schedules
        SET name = $3, memo = $4, frequency = $5, start_date = $6, end_date = $7,
            approved_total = $8, expense_account_id = $9, liability_account_id = $10,
            asset_account_id = $11, revenue_account_id = $12, payment_account_id = $13,
            party_id = $14, current_version = current_version + 1, updated_at = now()
      WHERE business_id = $1 AND id = $2 RETURNING ${SCHEDULE_ROW_COLUMNS}`,
    [row.business_id, row.id, valid.name, valid.memo ?? "", valid.frequency, valid.startDate,
      valid.endDate ?? null, valid.approvedTotal, a.expenseAccountId ?? null,
      a.liabilityAccountId ?? null, a.assetAccountId ?? null, a.revenueAccountId ?? null,
      a.paymentAccountId ?? null, valid.counterpartyId ?? null],
  );
  return rows[0];
}

export async function updatePeriodAdjustment(params: ScheduleMutation & { input: AdjustmentScheduleInput }): Promise<AdjustmentScheduleRecord> {
  return withTenantTransaction(params.businessId, async (client) => {
    const row = await lockSchedule(client, params.businessId, params.id);
    const actorUserId = await requireActor(params.businessId, row.location_id, params.actorUserId, PERMISSIONS.ledgerPropose);
    if (row.status !== "draft") {
      throw new PeriodAdjustmentError("schedule_not_editable", "فقط پیش‌نویس قابل ویرایش است.", 409);
    }
    const updated = await writeScheduleInput(client, row, params.input);
    await insertEvent(client, { businessId: params.businessId, scheduleId: row.id, actorUserId,
      action: "updated", detail: { version: updated.current_version } });
    return scheduleOf(updated);
  });
}

async function seedPlan(client: PoolClient, row: ScheduleRow, plan: AdjustmentPlan) {
  for (const o of plan.occurrences) {
    await client.query(
      `INSERT INTO period_adjustment_occurrences
         (business_id, location_id, schedule_id, schedule_version, sequence, scheduled_date,
          fiscal_period_label, amount, is_partial, memo, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (schedule_id, sequence) DO NOTHING`,
      [row.business_id, row.location_id, row.id, row.current_version, o.sequence, o.scheduledDate,
        o.fiscalPeriodLabel, o.amount, o.partial, row.memo || row.name, occurrenceIdempotencyKey(row.id, o.sequence)],
    );
  }
}

/** A failed occurrence holds later slots, and only an empty open queue completes. */
async function advanceSchedule(client: PoolClient, row: ScheduleRow, actorUserId: string | null): Promise<ScheduleRow> {
  const { rows: [next] } = await client.query<Pick<OccurrenceRow, "scheduled_date" | "status">>(
    `SELECT scheduled_date::text, status FROM period_adjustment_occurrences
      WHERE business_id = $1 AND schedule_id = $2 AND status IN ('pending', 'failed')
      ORDER BY sequence LIMIT 1`, [row.business_id, row.id],
  );
  const completed = !next && row.status === "active";
  const nextDate = row.status === "active" && next?.status === "pending" ? next.scheduled_date : null;
  const { rows: [updated] } = await client.query<ScheduleRow>(
    `UPDATE period_adjustment_schedules SET next_date = $3, status = $4, updated_at = now()
      WHERE business_id = $1 AND id = $2 RETURNING ${SCHEDULE_ROW_COLUMNS}`,
    [row.business_id, row.id, nextDate, completed ? "completed" : row.status],
  );
  if (completed) {
    await insertEvent(client, { businessId: row.business_id, scheduleId: row.id, action: "schedule_completed", actorUserId });
  }
  return updated;
}

/** Keep posted history immutable and replace only the unposted tail. */
export async function amendPeriodAdjustment(params: ScheduleMutation & { input: AdjustmentScheduleInput }): Promise<AdjustmentScheduleRecord> {
  return withTenantTransaction(params.businessId, async (client) => {
    const row = await lockSchedule(client, params.businessId, params.id);
    const actorUserId = await requireActor(params.businessId, row.location_id, params.actorUserId, PERMISSIONS.ledgerPost);
    if (row.status !== "active" && row.status !== "paused") {
      throw new PeriodAdjustmentError("schedule_not_amendable", "برنامه قابل اصلاح نیست.", 409);
    }
    const input = params.input;
    if (row.initial_entry_id && (
      input.startDate !== row.start_date || input.approvedTotal !== amountOf(row.approved_total) ||
      (input.accounts?.assetAccountId ?? null) !== row.asset_account_id ||
      (input.accounts?.liabilityAccountId ?? null) !== row.liability_account_id ||
      (input.accounts?.paymentAccountId ?? null) !== row.payment_account_id
    )) throw new PeriodAdjustmentError("initial_posting_immutable", "ثبت اولیه قابل تغییر نیست.", 409);

    const { rows: [history] } = await client.query<{ total: string; sequence: number; last_date: string | null }>(
      `SELECT COALESCE(sum(amount), 0)::text AS total, COALESCE(max(sequence), 0) AS sequence,
              max(scheduled_date)::text AS last_date
         FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2 AND status = 'recognized'`, [row.business_id, row.id],
    );
    const updated = await writeScheduleInput(client, row, input);
    const recognized = BigInt(history.total);
    const remaining = BigInt(input.approvedTotal) - recognized;
    if (remaining < 0n || (history.sequence > 0 && (input.startDate !== row.start_date || input.frequency !== row.frequency))) {
      throw new PeriodAdjustmentError("invalid_amendment", "اصلاح نباید ثبت‌های قبلی را تغییر دهد.", 409);
    }
    const plan = computeFuturePlan({ ...input, endDate: input.endDate ?? null,
      recognizedTotal: Number(recognized), recognizedSequence: history.sequence });
    if (BigInt(plan.total) !== remaining || plan.occurrences.some((o) =>
      o.amount < 1 || (history.last_date !== null && o.scheduledDate <= history.last_date))) {
      throw new PeriodAdjustmentError("invalid_amendment", "مانده باید در دوره‌های بعد ثبت شود.", 409);
    }
    // Keep failed-attempt events. The occurrence IDs in the audit details
    // identify the old version even if a sequence is reused by an amendment.
    const { rows: replaced } = await client.query<{ id: string; sequence: number }>(
      `DELETE FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2 AND status IN ('pending', 'failed')
        RETURNING id, sequence`, [row.business_id, row.id],
    );
    await seedPlan(client, updated, plan);
    await insertEvent(client, { businessId: row.business_id, scheduleId: row.id, actorUserId, action: "amended",
      detail: { version: updated.current_version, recognizedTotal: history.total, replaced, futureOccurrences: plan.occurrences.length } });
    return scheduleOf(await advanceSchedule(client, updated, actorUserId));
  });
}

export async function setPeriodAdjustmentStatus(params: ScheduleMutation & { target: AdjustmentScheduleStatus }): Promise<AdjustmentScheduleRecord> {
  return withTenantTransaction(params.businessId, async (client) => {
    const row = await lockSchedule(client, params.businessId, params.id);
    const target = params.target;
    const actorUserId = await requireActor(params.businessId, row.location_id, params.actorUserId,
      target === "active" ? PERMISSIONS.ledgerPost : PERMISSIONS.ledgerPropose);
    if (row.status === target) return scheduleOf(row);
    if (!canTransitionAdjustmentSchedule(row.status as AdjustmentScheduleStatus, target)) {
      throw new PeriodAdjustmentError("invalid_transition", "انتقال وضعیت مجاز نیست.", 409);
    }
    let initialEntryId = row.initial_entry_id;
    if (row.status === "draft" && target === "active") {
      const schedule = scheduleOf(row);
      await validatedInput({ businessId: row.business_id, input: schedule, client });
      const plan = checkedPlan(schedule);
      const lines = initialLines(schedule.type, schedule.accounts, schedule.approvedTotal);
      if (lines.length) {
        try {
          initialEntryId = await postJournalEntry(client, {
            businessId: row.business_id, locationId: row.location_id, entryDate: row.start_date,
            memo: row.memo || row.name, sourceType: PERIOD_ADJUSTMENT_SOURCE_TYPE,
            sourceId: row.id, lines, createdBy: actorUserId, postingKind: "period_adjustment_initial",
            journalIdempotencyKey: initialPostingIdempotencyKey(row.id),
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : "initial_posting_failed";
          if (code.startsWith("fiscal_period_")) throw new PeriodAdjustmentError(code, "دوره مالی قابل ثبت نیست.", 409);
          throw error;
        }
      }
      await seedPlan(client, row, plan);
    }
    if (target === "cancelled") {
      await client.query(`UPDATE period_adjustment_occurrences SET status = 'skipped', updated_at = now()
        WHERE business_id = $1 AND schedule_id = $2 AND status IN ('pending', 'failed')`, [row.business_id, row.id]);
    }
    if (target === "completed") {
      const { rowCount } = await client.query(`SELECT 1 FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2 AND status IN ('pending', 'failed') LIMIT 1`, [row.business_id, row.id]);
      if (rowCount) throw new PeriodAdjustmentError("schedule_has_unposted_occurrences", "دوره‌های ثبت‌نشده باقی مانده‌اند.", 409);
    }
    const { rows: [updated] } = await client.query<ScheduleRow>(
      `UPDATE period_adjustment_schedules
        SET status = $3, initial_entry_id = $4, next_date = NULL,
            owner_user_id = CASE WHEN $3 = 'active' THEN $5::uuid ELSE owner_user_id END, updated_at = now()
        WHERE business_id = $1 AND id = $2 RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [row.business_id, row.id, target, initialEntryId, actorUserId],
    );
    await insertEvent(client, { businessId: row.business_id, scheduleId: row.id, actorUserId,
      action: `status_${target}`, detail: { from: row.status, to: target, initialEntryId } });
    return scheduleOf(target === "active" ? await advanceSchedule(client, updated, actorUserId) : updated);
  }, { userId: params.actorUserId });
}

/** The actual invoice/payment owns its posting; this records only its reference. */
export async function settleOccurrence(params: {
  businessId: string;
  scheduleId: string;
  occurrenceId: string;
  settlementReference: string;
  actorUserId?: string | null;
}): Promise<PeriodAdjustmentOccurrenceRecord> {
  const reference = params.settlementReference.trim();
  if (!reference || reference.length > 200) throw new PeriodAdjustmentError("invalid_settlement_reference", "مرجع تسویه معتبر نیست.");
  if (!isUuid(params.occurrenceId)) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
  return withTenantTransaction(params.businessId, async (client) => {
    const schedule = await lockSchedule(client, params.businessId, params.scheduleId);
    const actorUserId = await requireActor(params.businessId, schedule.location_id, params.actorUserId, PERMISSIONS.ledgerPropose);
    const { rows: [row] } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND schedule_id = $2 AND id = $3 FOR UPDATE`,
      [params.businessId, schedule.id, params.occurrenceId],
    );
    if (!row) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
    if (row.status !== "recognized") throw new PeriodAdjustmentError("occurrence_not_recognized", "دوره هنوز ثبت نشده است.", 409);
    if (row.settled_at) {
      if (row.settlement_reference === reference) return occurrenceOf(row);
      throw new PeriodAdjustmentError("occurrence_already_settled", "دوره قبلاً تسویه شده است.", 409);
    }
    const { rows: [settled] } = await client.query<OccurrenceRow>(
      `UPDATE period_adjustment_occurrences SET settlement_reference = $3, settled_at = now(), updated_at = now()
        WHERE business_id = $1 AND id = $2 RETURNING ${OCCURRENCE_COLUMNS}`,
      [params.businessId, row.id, reference],
    );
    await insertEvent(client, { businessId: params.businessId, scheduleId: schedule.id, occurrenceId: row.id,
      actorUserId, action: "settled", detail: { settlementReference: reference } });
    return occurrenceOf(settled);
  });
}

export interface PeriodAdjustmentGenerationResult {
  schedules: number;
  recognized: number;
  failed: number;
  occurrences: { id: string; scheduledDate: string; status: "recognized" | "failed" }[];
}

/** Hold the schedule lock through posting, linking and audit. A savepoint
 * lets the transaction durably record a fiscal rejection without retaining
 * any of the failed journal construction. */
async function recognizeOccurrence(client: PoolClient, row: ScheduleRow, occurrence: OccurrenceRow, actorUserId: string): Promise<"recognized" | "failed"> {
  const businessId = row.business_id;
  let entryId: string | null = null;
  let failure: string | null = null;
  await client.query("SAVEPOINT period_adjustment_post");
  try {
    entryId = await postJournalEntry(client, {
      businessId, locationId: row.location_id, entryDate: occurrence.scheduled_date,
      memo: occurrence.memo || row.name, sourceType: PERIOD_ADJUSTMENT_SOURCE_TYPE,
      sourceId: occurrence.id, createdBy: actorUserId, postingKind: "period_adjustment",
      journalIdempotencyKey: occurrence.idempotency_key,
      lines: recognitionLines(row.type as AdjustmentType, accountIdsOf(row), amountOf(occurrence.amount)),
    });
    if (!entryId) throw new Error("post_journal_entry_no_entry");
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT period_adjustment_post");
    entryId = null;
    failure = recognitionFailureCode(error);
  }
  await client.query("RELEASE SAVEPOINT period_adjustment_post");
  const status = entryId ? "recognized" : "failed";
  await client.query(
    `UPDATE period_adjustment_occurrences SET status = $3, entry_id = $4, last_error = $5,
        recognized_at = CASE WHEN $3 = 'recognized' THEN now() END,
        attempt_count = attempt_count + 1, updated_at = now()
      WHERE business_id = $1 AND id = $2`, [businessId, occurrence.id, status, entryId, failure],
  );
  if (entryId) {
    await client.query(`UPDATE period_adjustment_schedules SET last_recognized_at = now()
      WHERE business_id = $1 AND id = $2`, [businessId, row.id]);
  }
  await insertEvent(client, { businessId, scheduleId: row.id, occurrenceId: occurrence.id, actorUserId,
    action: entryId ? "recognized" : "recognition_failed",
    detail: { occurrenceId: occurrence.id, entryId, code: failure, scheduledDate: occurrence.scheduled_date } });
  return status;
}

async function runGeneration(params: {
  businessId: string;
  scheduleId: string;
  actorUserId?: string | null;
  asOfDate: string;
}, background: boolean): Promise<PeriodAdjustmentGenerationResult> {
  const { businessId, scheduleId, asOfDate } = params;
  return withTenantTransaction(businessId, async (client) => {
    const total: PeriodAdjustmentGenerationResult = { schedules: 1, recognized: 0, failed: 0, occurrences: [] };
    const schedule = await lockSchedule(client, businessId, scheduleId);
    if (background && schedule.status !== "active") return total;
    let actorUserId: string;
    try {
      actorUserId = await requireActor(businessId, schedule.location_id,
        background ? schedule.owner_user_id : params.actorUserId, PERMISSIONS.ledgerPost);
    } catch (error) {
      // A revoked/moved approver cannot lend their old authority to the tick.
      if (background && error instanceof PeriodAdjustmentError && error.status === 403) {
        await client.query(`UPDATE period_adjustment_schedules SET status = 'paused', next_date = NULL, updated_at = now()
          WHERE business_id = $1 AND id = $2`, [businessId, schedule.id]);
        await insertEvent(client, { businessId, scheduleId, action: "approval_revoked", detail: { approverId: schedule.owner_user_id } });
        return total;
      }
      throw error;
    }
    if (schedule.status !== "active") return total;
    const { rows } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND schedule_id = $2
        AND status IN ('pending', 'failed') AND scheduled_date <= $3::date ORDER BY sequence`,
      [businessId, scheduleId, asOfDate],
    );
    for (const occurrence of rows) {
      if (background && occurrence.status === "failed") break;
      const status = await recognizeOccurrence(client, schedule, occurrence, actorUserId);
      total.occurrences.push({ id: occurrence.id, scheduledDate: occurrence.scheduled_date, status });
      if (status === "failed") { total.failed++; break; }
      total.recognized++;
    }
    await advanceSchedule(client, schedule, actorUserId);
    return total;
  }, { userId: background ? null : params.actorUserId });
}

/** Manual generation always uses the requesting actor and may retry a held slot. */
export async function generateForSchedule(params: {
  businessId: string;
  scheduleId: string;
  asOfDate?: string;
  actorUserId?: string | null;
}): Promise<PeriodAdjustmentGenerationResult> {
  return runGeneration({ ...params, asOfDate: params.asOfDate ?? await businessToday(params.businessId) }, false);
}

/** Background recognition runs only under a live posting approver. No fiscal
 * close grant is set by the tick, even if the approver can close a period. */
export async function generateDueAdjustments(params: {
  businessId: string;
  asOfDate?: string;
}): Promise<PeriodAdjustmentGenerationResult> {
  const asOfDate = params.asOfDate ?? await businessToday(params.businessId);
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM period_adjustment_schedules
      WHERE business_id = $1 AND status = 'active' AND next_date <= $2::date
      ORDER BY next_date, id`, [params.businessId, asOfDate],
  );
  const total: PeriodAdjustmentGenerationResult = { schedules: rows.length, recognized: 0, failed: 0, occurrences: [] };
  for (const { id } of rows) {
    const result = await runGeneration({ ...params, scheduleId: id, asOfDate }, true);
    total.recognized += result.recognized;
    total.failed += result.failed;
    total.occurrences.push(...result.occurrences);
  }
  return total;
}

/** An explicit retry is limited to the first held slot in an active schedule. */
export async function retryOccurrence(params: {
  businessId: string;
  occurrenceId: string;
  actorUserId?: string | null;
}): Promise<PeriodAdjustmentOccurrenceRecord> {
  const { businessId, occurrenceId } = params;
  if (!isUuid(occurrenceId)) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
  return withTenantTransaction(businessId, async (client) => {
    const { rows: [found] } = await client.query<{ schedule_id: string }>(
      `SELECT schedule_id FROM period_adjustment_occurrences WHERE business_id = $1 AND id = $2`, [businessId, occurrenceId],
    );
    if (!found) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
    const schedule = await lockSchedule(client, businessId, found.schedule_id);
    const actorUserId = await requireActor(businessId, schedule.location_id, params.actorUserId, PERMISSIONS.ledgerPost);
    const { rows: [next] } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND schedule_id = $2 AND status IN ('pending', 'failed')
        ORDER BY sequence LIMIT 1`, [businessId, schedule.id],
    );
    if (schedule.status !== "active" || next?.id !== occurrenceId || next.status !== "failed") {
      throw new PeriodAdjustmentError("occurrence_not_retryable", "دوره قابل تلاش دوباره نیست.", 409);
    }
    await recognizeOccurrence(client, schedule, next, actorUserId);
    await advanceSchedule(client, schedule, actorUserId);
    const { rows: [updated] } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND id = $2`, [businessId, occurrenceId],
    );
    return occurrenceOf(updated);
  }, { userId: params.actorUserId });
}

/** Reversal preview only. Settlement does not post these lines. */
export function reversalLinesFor(type: AdjustmentType, accounts: AdjustmentAccounts, amount: number): JournalLine[] {
  return reversalLines(type, accounts, amount);
}

export function initialLinesFor(type: AdjustmentType, accounts: AdjustmentAccounts, amount: number): JournalLine[] {
  return initialLines(type, accounts, amount);
}

export {
  canTransitionAdjustmentSchedule, ADJUSTMENT_TYPES, ADJUSTMENT_FREQUENCIES, ADJUSTMENT_SCHEDULE_STATUSES,
  WELL_KNOWN_CODES, PERIOD_ADJUSTMENT_SOURCE_TYPE, occurrenceIdempotencyKey,
  type AdjustmentType, type AdjustmentFrequency, type AdjustmentScheduleStatus, type AdjustmentOccurrenceStatus,
  type AdjustmentAccounts, type AdjustmentScheduleInput, type AdjustmentPlan, type PlannedOccurrence,
};
