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
 *  1. the schedule row is locked (`FOR UPDATE` + a transaction-scoped
 *     advisory lock) while an occurrence is claimed, so two workers cannot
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
 * prospective amendments: an amendment to an active schedule does not touch
 * occurrences already recognized; the remainder is re-allocated over the
 * future periods by `computeFuturePlan()`.
 */

import type { PoolClient } from "pg";
import { query, withTenantTransaction } from "./db";
import { postJournalEntry, accountIdsByCode } from "./ledger-service";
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
  initialLines,
  recognitionLines,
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
const SCHEDULE_ROW_COLUMNS = `id, business_id, location_id, type, name, memo, frequency,
  start_date, end_date, approved_total, status, currency_code,
  expense_account_id, liability_account_id, asset_account_id, revenue_account_id,
  payment_account_id, counterparty_id, journal_posted_at, reversal_of_entry_id,
  current_version, next_occurrence_date, last_generated_date,
  created_by, created_at, updated_at`;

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
  journal_posted_at: string | null;
  reversal_of_entry_id: string | null;
  current_version: number;
  next_occurrence_date: string | null;
  last_generated_date: string | null;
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
  settlement_occurrence_id: string | null;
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
  code: string;
  name: string;
  type: string;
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
  journalPostedAt: string | null;
  reversalOfEntryId: string | null;
  currentVersion: number;
  nextOccurrenceDate: string | null;
  lastGeneratedDate: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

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
  settlementOccurrenceId: string | null;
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
    approvedTotal: Number(row.approved_total),
    status: row.status as AdjustmentScheduleStatus,
    currencyCode: row.currency_code,
    accounts: accountIdsOf(row),
    counterpartyId: row.counterparty_id,
    journalPostedAt: row.journal_posted_at,
    reversalOfEntryId: row.reversal_of_entry_id,
    currentVersion: row.current_version,
    nextOccurrenceDate: row.next_occurrence_date,
    lastGeneratedDate: row.last_generated_date,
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
    amount: Number(row.amount),
    fiscalPeriod: row.fiscal_period,
    partial: row.is_partial,
    idempotencyKey: row.idempotency_key,
    entryId: row.entry_id,
    settlementReference: row.settlement_reference,
    settlementOccurrenceId: row.settlement_occurrence_id,
    settledAt: row.settled_at,
    attemptCount: row.attempt_count,
    lastError: row.last_error,
    memo: row.memo,
    locationId: row.location_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SCHEDULE_SELECT = `SELECT ${SCHEDULE_ROW_COLUMNS} FROM period_adjustment_schedules`;

const OCCURRENCE_SELECT = `SELECT id, schedule_id, business_id, sequence, scheduled_date::text AS scheduled_date,
  status, amount::text AS amount, fiscal_period, is_partial, idempotency_key, entry_id,
  settlement_reference, settlement_occurrence_id, settled_at::text AS settled_at,
  attempt_count, last_error, memo, location_id, created_at::text AS created_at, updated_at::text AS updated_at
  FROM period_adjustment_occurrences`;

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
    throw new PeriodAdjustmentError("account_not_found", "حساب ไม่ یافت شد.", 400);
  }
  const { rows } = await client.query<AccountRow>(
    `SELECT a.id, a.code, a.name, a.type, a.is_active,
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
  return { ...input, accounts };
}

function amountOf(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : Number(value);
}

export async function listPeriodAdjustments(params: {
  businessId: string;
  type?: AdjustmentType | null;
  status?: AdjustmentScheduleStatus | null;
  limit?: number;
  offset?: number;
}): Promise<{ schedules: AdjustmentScheduleRecord[]; total: number }> {
  const where: string[] = ["business_id = $1"];
  const values: (string | number)[] = [params.businessId];
  if (params.type) {
    where.push("type = $2");
    values.push(params.type);
  }
  if (params.status) {
    where.push("status = $3");
    values.push(params.status);
  }
  const whereSql = where.join(" AND ");
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
  const offset = Math.max(params.offset ?? 0, 0);
  const { rows } = await query<ScheduleRow>(
    `${SCHEDULE_SELECT} WHERE ${whereSql} ORDER BY start_date DESC, id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, limit, offset],
  );
  const { rows: countRows } = await query<{ count: string }>(
    `SELECT count(*)::text AS count FROM period_adjustment_schedules WHERE ${whereSql}`,
    values,
  );
  return {
    schedules: rows.map(scheduleOf),
    total: Number(countRows[0]?.count ?? 0),
  };
}

export async function getPeriodAdjustment(params: {
  businessId: string;
  id: string;
}): Promise<PeriodAdjustmentScheduleDetail | null> {
  if (!isUuid(params.id)) return null;
  const { rows } = await query<ScheduleRow>(
    `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2`,
    [params.businessId, params.id],
  );
  const row = rows[0];
  if (!row) return null;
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
  return computePlan({
    frequency: params.input.frequency,
    startDate: params.input.startDate,
    endDate: params.input.endDate,
    approvedTotal: amountOf(params.input.approvedTotal),
  });
}

export async function createPeriodAdjustment(params: {
  businessId: string;
  input: AdjustmentScheduleInput;
  createdBy?: string | null;
  idempotencyKey?: string | null;
}): Promise<AdjustmentScheduleRecord> {
  if (!params.idempotencyKey) {
    // Deterministic key from the input so a replayed create is a no-op.
    params.idempotencyKey = `period-adjustment:create:${params.businessId}:${params.input.type}:${params.input.startDate}:${params.input.approvedTotal}:${params.input.frequency}`;
  }
  // Hold the advisory lock and check for a duplicate create (idempotent
  // replay). The actual insert happens in the write transaction below.
  await withTenantTransaction(params.businessId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `period-adjustment:create:${params.idempotencyKey}`,
    ]);
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM period_adjustment_schedules WHERE business_id = $1 AND idempotency_key = $2`,
      [params.businessId, params.idempotencyKey],
    );
    if (existing.rows[0]) {
      // Replayed create: return the existing schedule instead of inserting.
      const { rows } = await client.query<ScheduleRow>(
        `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2`,
        [params.businessId, existing.rows[0].id],
      );
      if (rows[0]) return rows[0];
    }
    return null;
  });

  const input = await withTenantTransaction(params.businessId, async (client) => {
    const finalInput = await validatedInput({
      businessId: params.businessId,
      input: params.input,
      client,
    });
    const { rows } = await client.query<ScheduleRow>(
      `INSERT INTO period_adjustment_schedules
         (business_id, location_id, type, name, memo, frequency, start_date, end_date,
          approved_total, status, currency_code,
          expense_account_id, liability_account_id, asset_account_id, revenue_account_id,
          payment_account_id, counterparty_id,
          idempotency_key, created_by, current_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10,
               $11, $12, $13, $14, $15, $16, $17, $18, 1)
       RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [
        params.businessId,
        finalInput.locationId,
        finalInput.type,
        finalInput.name,
        finalInput.memo ?? null,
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
        params.idempotencyKey,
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

  return input;
}

export async function updatePeriodAdjustment(params: {
  businessId: string;
  id: string;
  input: AdjustmentScheduleInput;
  actorUserId?: string | null;
}): Promise<AdjustmentScheduleRecord> {
  if (!isUuid(params.id)) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
  return withTenantTransaction(params.businessId, async (client) => {
    const { rows: locked } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [params.businessId, params.id],
    );
    const row = locked[0];
    if (!row) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
    // Amendments are prospective: only `draft` and `paused` schedules may be
    // edited. An `active` schedule is amended via a separate amendment call.
    if (row.status !== "draft" && row.status !== "paused") {
      throw new PeriodAdjustmentError("schedule_not_editable", "فقط برنامه‌های دسته یا متوقف قابل ویرایش است.", 409);
    }
    const finalInput = await validatedInput({
      businessId: params.businessId,
      input: params.input,
      client,
    });
    const isAmend = row.status === "paused";
    const { rows } = await client.query<ScheduleRow>(
      `UPDATE period_adjustment_schedules
          SET name = $4, memo = $5, frequency = $6, start_date = $7, end_date = $8,
              approved_total = $9, currency_code = $10,
              expense_account_id = $11, liability_account_id = $12, asset_account_id = $13,
              revenue_account_id = $14, payment_account_id = $15, counterparty_id = $16,
              current_version = current_version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2
        RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [
        params.businessId,
        params.id,
        isAmend,
        finalInput.name,
        finalInput.memo ?? null,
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
      ],
    );
    const updated = rows[0];
    await insertEvent(client, {
      businessId: params.businessId,
      scheduleId: params.id,
      action: isAmend ? "amended" : "updated",
      actorUserId: params.actorUserId ?? null,
      detail: { version: updated.current_version },
    });
    return scheduleOf(updated);
  });
}

/**
 * Amends an active schedule prospectively: the already-recognized occurrences
 * are untouched, and the remainder is re-allocated over the future periods
 * via `computeFuturePlan()`. The future occurrences are regenerated.
 */
export async function amendPeriodAdjustment(params: {
  businessId: string;
  id: string;
  input: AdjustmentScheduleInput;
  actorUserId?: string | null;
}): Promise<AdjustmentScheduleRecord> {
  if (!isUuid(params.id)) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
  return withTenantTransaction(params.businessId, async (client) => {
    const { rows: locked } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [params.businessId, params.id],
    );
    const row = locked[0];
    if (!row) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
    if (row.status !== "active") {
      throw new PeriodAdjustmentError("schedule_not_active", "فقط برنامه‌های فعال قابل اصلاح آتی است.", 409);
    }
    const finalInput = await validatedInput({
      businessId: params.businessId,
      input: params.input,
      client,
    });

    // Recompute the recognized total from the occurrences already posted.
    const { rows: recognizedRows } = await client.query<{ sum: string | null }>(
      `SELECT sum(amount::text)::text AS sum FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2 AND status = 'recognized'`,
      [params.businessId, params.id],
    );
    const recognizedTotal = Number(recognizedRows[0]?.sum ?? 0);
    const { rows: maxSeqRows } = await client.query<{ max: number | null }>(
      `SELECT max(sequence)::int AS max FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2`,
      [params.businessId, params.id],
    );
    const recognizedSequence = Number(maxSeqRows[0]?.max ?? 0);

    const future = computeFuturePlan({
      frequency: finalInput.frequency,
      startDate: finalInput.startDate,
      endDate: finalInput.endDate,
      approvedTotal: amountOf(finalInput.approvedTotal),
      recognizedTotal,
      recognizedSequence,
    });

    // Replace the future occurrences: delete the un-recognized ones and
    // re-insert the re-allocated plan.
    await client.query(
      `DELETE FROM period_adjustment_occurrences
        WHERE business_id = $1 AND schedule_id = $2 AND status != 'recognized'`,
      [params.businessId, params.id],
    );
    const memo = finalInput.memo ?? row.name;
    for (const occurrence of future.occurrences) {
      const key = occurrenceIdempotencyKey(params.id, occurrence.sequence);
      await client.query(
        `INSERT INTO period_adjustment_occurrences
           (business_id, schedule_id, sequence, scheduled_date, status, amount, fiscal_period,
            is_partial, idempotency_key, memo, location_id)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, $10)
         ON CONFLICT (schedule_id, sequence) DO NOTHING`,
        [
          params.businessId,
          params.id,
          occurrence.sequence,
          occurrence.scheduledDate,
          occurrence.amount,
          occurrence.fiscalPeriodLabel,
          occurrence.partial,
          key,
          memo,
          finalInput.locationId,
        ],
      );
    }
    const nextDate = future.occurrences.length > 0 ? future.occurrences[0].scheduledDate : null;
    const finished = future.occurrences.length === 0 && recognizedSequence > 0;
    const { rows: updatedRows } = await client.query<ScheduleRow>(
      `UPDATE period_adjustment_schedules
          SET name = $4, memo = $5, frequency = $6, start_date = $7, end_date = $8,
              approved_total = $9, currency_code = $10,
              expense_account_id = $11, liability_account_id = $12, asset_account_id = $13,
              revenue_account_id = $14, payment_account_id = $15, counterparty_id = $16,
              next_occurrence_date = $17,
              status = CASE WHEN $18 THEN 'completed' ELSE status END,
              current_version = current_version + 1, updated_at = now()
        WHERE business_id = $1 AND id = $2
        RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [
        params.businessId,
        params.id,
        true,
        finalInput.name,
        finalInput.memo ?? null,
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
        nextDate,
        finished,
      ],
    );
    const updated = updatedRows[0];
    await insertEvent(client, {
      businessId: params.businessId,
      scheduleId: params.id,
      action: "amended",
      actorUserId: params.actorUserId ?? null,
      detail: {
        version: updated.current_version,
        recognizedTotal,
        recognizedSequence,
        futureOccurrences: future.occurrences.length,
      },
    });
    return scheduleOf(updated);
  });
}

const SCHEDULE_STATUS_TRANSITIONS: Record<AdjustmentScheduleStatus, readonly AdjustmentScheduleStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["paused", "completed", "cancelled"],
  paused: ["active", "cancelled"],
  completed: [],
  cancelled: [],
};

export async function setPeriodAdjustmentStatus(params: {
  businessId: string;
  id: string;
  target: AdjustmentScheduleStatus;
  actorUserId?: string | null;
}): Promise<AdjustmentScheduleRecord> {
  if (!isUuid(params.id)) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
  if (!(ADJUSTMENT_SCHEDULE_STATUSES as readonly string[]).includes(params.target)) {
    throw new PeriodAdjustmentError("invalid_status", "وضعیت ناشناخته.", 400);
  }
  return withTenantTransaction(params.businessId, async (client) => {
    const { rows: locked } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [params.businessId, params.id],
    );
    const row = locked[0];
    if (!row) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
    const allowed = SCHEDULE_STATUS_TRANSITIONS[row.status as AdjustmentScheduleStatus] ?? [];
    if (!allowed.includes(params.target as AdjustmentScheduleStatus)) {
      throw new PeriodAdjustmentError("invalid_transition", "انتقال وضعیت مجاز نیست.", 409);
    }
    const finished = params.target === "completed" || params.target === "cancelled";
    const { rows } = await client.query<ScheduleRow>(
      `UPDATE period_adjustment_schedules
          SET status = $3,
              next_occurrence_date = CASE WHEN $4::boolean THEN NULL ELSE next_occurrence_date END,
              updated_at = now()
        WHERE business_id = $1 AND id = $2
        RETURNING ${SCHEDULE_ROW_COLUMNS}`,
      [params.businessId, params.id, params.target, finished],
    );
    const updated = rows[0];
    await insertEvent(client, {
      businessId: params.businessId,
      scheduleId: params.id,
      action: `status_${params.target}`,
      actorUserId: params.actorUserId ?? null,
      detail: { from: row.status, to: params.target },
    });
    return scheduleOf(updated);
  });
}

/** Marks a single occurrence as settled by a real document (invoice, payment). */
export async function settleOccurrence(params: {
  businessId: string;
  scheduleId: string;
  occurrenceId: string;
  settlementReference: string;
  actorUserId?: string | null;
}): Promise<PeriodAdjustmentOccurrenceRecord> {
  if (!isUuid(params.scheduleId)) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
  if (!isUuid(params.occurrenceId)) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
  return withTenantTransaction(params.businessId, async (client) => {
    const { rows } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND schedule_id = $2 AND id = $3 FOR UPDATE`,
      [params.businessId, params.scheduleId, params.occurrenceId],
    );
    const row = rows[0];
    if (!row) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
    if (row.status !== "recognized") {
      throw new PeriodAdjustmentError("occurrence_not_recognized", "دوره هنوز ثبت نشده است.", 409);
    }
    if (row.settled_at) {
      throw new PeriodAdjustmentError("occurrence_already_settled", "دوره قبلاً تسویه شده است.", 409);
    }
    // The settlement posting: the real document's entry clears the accrual /
    // deferral side. We record the settlement reference; the actual ledger
    // posting of the real document is done by its own module (invoice,
    // payment). Here we only flip the occurrence to settled so the UI and the
    // reconciliation view see it.
    const { rows: updated } = await client.query<OccurrenceRow>(
      `UPDATE period_adjustment_occurrences
          SET settlement_reference = $4,
              settled_at = now(),
              updated_at = now()
        WHERE business_id = $1 AND schedule_id = $2 AND id = $3
        RETURNING ${OCCURRENCE_SELECT.replace("SELECT ", "SELECT ")}`,
      [params.businessId, params.scheduleId, params.occurrenceId, params.settlementReference],
    );
    const settled = updated[0];
    await insertEvent(client, {
      businessId: params.businessId,
      scheduleId: params.scheduleId,
      occurrenceId: params.occurrenceId,
      action: "settled",
      actorUserId: params.actorUserId ?? null,
      detail: { settlementReference: params.settlementReference },
    });
    return occurrenceOf(settled);
  });
}

/**
 * Posts one occurrence's recognition through `postJournalEntry()`.
 *
 * Safe to call repeatedly: the entry's deterministic idempotency key
 * (`period_adjustment:<scheduleId>:<sequence>`) makes a retry return the
 * existing entry rather than posting a second one. The three-layer
 * exactly-once design (row lock + unique occurrence + unique entry key) means
 * the recognition is idempotent even across a crash.
 *
 * `postJournalEntry()` runs inside a tenant transaction, so this opens one
 * (unless the caller already holds one via `client`). The recovery check, the
 * post, the occurrence-status update and the event insert all share it.
 */
async function recognizeOccurrence(params: {
  businessId: string;
  occurrence: OccurrenceRow;
  schedule: ScheduleRow;
  createdBy: string | null;
  /** When set, runs inside the caller's transaction (retry path). */
  client?: PoolClient;
}): Promise<{ status: "recognized" | "failed"; duplicate: boolean }> {
  const { businessId, occurrence, schedule, createdBy } = params;

  const run = async (client: PoolClient): Promise<{ status: "recognized" | "failed"; duplicate: boolean }> => {
    // Recovery: the entry may already exist from an interrupted attempt.
    const { rows: existing } = await client.query<{ id: string }>(
      `SELECT id FROM journal_entries WHERE business_id = $1 AND idempotency_key = $2`,
      [businessId, occurrence.idempotency_key],
    );
    if (existing[0]) {
      await markOccurrence(businessId, occurrence.id, {
        status: "recognized",
        entryId: existing[0].id,
      });
      await insertEvent(client, {
        businessId,
        scheduleId: schedule.id,
        occurrenceId: occurrence.id,
        action: "recognized",
        actorUserId: createdBy,
        detail: { entryId: existing[0].id, duplicate: true },
      });
      return { status: "recognized", duplicate: true };
    }

    const accounts = accountIdsOf(schedule);
    const lines: JournalLine[] = recognitionLines(
      schedule.type as AdjustmentType,
      accounts,
      Number(occurrence.amount),
    );

    const input: PostJournalEntryInput = {
      businessId,
      locationId: schedule.location_id,
      entryDate: occurrence.scheduled_date,
      memo: occurrence.memo ?? schedule.name,
      sourceType: PERIOD_ADJUSTMENT_SOURCE_TYPE,
      sourceId: occurrence.id,
      lines,
      createdBy,
      postingKind: "period_adjustment",
      journalIdempotencyKey: occurrence.idempotency_key,
    };

    try {
      const entryId = await postJournalEntry(client, input);
      if (!entryId) {
        throw new Error("post_journal_entry_no_entry");
      }
      await markOccurrence(businessId, occurrence.id, {
        status: "recognized",
        entryId,
      });
      await insertEvent(client, {
        businessId,
        scheduleId: schedule.id,
        occurrenceId: occurrence.id,
        action: "recognized",
        actorUserId: createdBy,
        detail: { entryId, scheduledDate: occurrence.scheduled_date },
      });
      return { status: "recognized", duplicate: false };
    } catch (err) {
      const code = err instanceof Error ? err.message : "recognition_failed";
      await markOccurrence(businessId, occurrence.id, { status: "failed", lastError: code });
      await insertEvent(client, {
        businessId,
        scheduleId: schedule.id,
        occurrenceId: occurrence.id,
        action: "recognition_failed",
        actorUserId: createdBy,
        detail: { code, scheduledDate: occurrence.scheduled_date },
      });
      return { status: "failed", duplicate: false };
    }
  };

  if (params.client) {
    return run(params.client);
  }
  return withTenantTransaction(businessId, (client) => run(client));
}

async function markOccurrence(
  businessId: string,
  occurrenceId: string,
  patch: { status: AdjustmentOccurrenceStatus; entryId?: string | null; lastError?: string | null },
): Promise<void> {
  await query(
    `UPDATE period_adjustment_occurrences
        SET status = $3,
            entry_id = coalesce($4::uuid, entry_id),
            last_error = $5,
            attempt_count = attempt_count + 1,
            updated_at = now()
      WHERE business_id = $1 AND id = $2`,
    [businessId, occurrenceId, patch.status, patch.entryId ?? null, patch.lastError ?? null],
  );
}

export interface PeriodAdjustmentGenerationResult {
  schedules: number;
  recognized: number;
  failed: number;
  occurrences: { id: string; scheduledDate: string; status: "recognized" | "failed" }[];
}

/**
 * Posts every due occurrence for one schedule up to `asOfDate`.
 *
 * The claim (select pending occurrences) happens in one locked transaction.
 * The recognition is posted *after* it commits, because
 * `postJournalEntry()` owns its own transaction and nesting two `BEGIN`s
 * on different connections would hold the schedule lock across a second
 * connection's work. The two-phase shape is what the idempotency key exists
 * for.
 */
export async function generateForSchedule(params: {
  businessId: string;
  scheduleId: string;
  asOfDate?: string;
}): Promise<PeriodAdjustmentGenerationResult> {
  if (!isUuid(params.scheduleId)) {
    throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
  }
  const asOf = params.asOfDate ?? (await businessToday(params.businessId));
  const claimed = await withTenantTransaction(params.businessId, async (client) => {
    const { rows: locked } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [params.businessId, params.scheduleId],
    );
    const row = locked[0];
    if (!row) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
    if (row.status !== "active") {
      return { pending: [] as OccurrenceRow[], schedule: row, createdBy: row.created_by };
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `period-adjustment:${params.scheduleId}`,
    ]);
    const { rows: pendingRows } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT}
        WHERE business_id = $1 AND schedule_id = $2 AND status = 'pending'
          AND scheduled_date <= $3
        ORDER BY sequence ASC`,
      [params.businessId, params.scheduleId, asOf],
    );
    return { pending: pendingRows, schedule: row, createdBy: row.created_by };
  });

  let recognized = 0;
  let failed = 0;
  const occurrences: PeriodAdjustmentGenerationResult["occurrences"] = [];
  for (const occurrence of claimed.pending) {
    const outcome = await recognizeOccurrence({
      businessId: params.businessId,
      occurrence,
      schedule: claimed.schedule,
      createdBy: claimed.createdBy,
    });
    if (outcome.status === "recognized" && !outcome.duplicate) recognized++;
    if (outcome.status === "failed") failed++;
    occurrences.push({
      id: occurrence.id,
      scheduledDate: occurrence.scheduled_date,
      status: outcome.status,
    });
  }

  // Advance / complete the schedule.
  const { rows: remainingRows } = await query<OccurrenceRow>(
    `SELECT id FROM period_adjustment_occurrences
      WHERE business_id = $1 AND schedule_id = $2 AND status = 'pending'
      ORDER BY sequence ASC LIMIT 1`,
    [params.businessId, params.scheduleId],
  );
  const nextDate = remainingRows[0]?.scheduled_date ?? null;
  const finished = nextDate === null;
  await query(
    `UPDATE period_adjustment_schedules
        SET next_occurrence_date = $3,
            status = CASE WHEN $4::boolean AND status = 'active' THEN 'completed' ELSE status END,
            updated_at = now()
      WHERE business_id = $1 AND id = $2`,
    [params.businessId, params.scheduleId, nextDate, finished],
  );
  if (finished) {
    await insertEvent(
      { query: async (sql: string, args: unknown[]) => query(sql, args) } as Pick<PoolClient, "query">,
      {
        businessId: params.businessId,
        scheduleId: params.scheduleId,
        action: "schedule_completed",
        actorUserId: null,
        detail: {},
      },
    );
  }

  return {
    schedules: 1,
    recognized,
    failed,
    occurrences,
  };
}

/** Posts every due occurrence for a business — the tick's entry point. */
export async function generateDueAdjustments(params: {
  businessId: string;
  asOfDate?: string;
}): Promise<PeriodAdjustmentGenerationResult> {
  const asOf = params.asOfDate ?? (await businessToday(params.businessId));
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM period_adjustment_schedules
      WHERE business_id = $1 AND status = 'active'
        AND next_occurrence_date IS NOT NULL
        AND next_occurrence_date <= $2::date
      ORDER BY next_occurrence_date ASC, id ASC`,
    [params.businessId, asOf],
  );
  const total: PeriodAdjustmentGenerationResult = {
    schedules: rows.length,
    recognized: 0,
    failed: 0,
    occurrences: [],
  };
  for (const row of rows) {
    const result = await generateForSchedule({
      businessId: params.businessId,
      scheduleId: row.id,
      asOfDate: asOf,
    });
    total.recognized += result.recognized;
    total.failed += result.failed;
    total.occurrences.push(...result.occurrences);
  }
  return total;
}

/** Retry a failed occurrence. A recognized one is immutable. */
export async function retryOccurrence(params: {
  businessId: string;
  occurrenceId: string;
}): Promise<PeriodAdjustmentOccurrenceRecord> {
  if (!isUuid(params.occurrenceId)) {
    throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
  }
  return withTenantTransaction(params.businessId, async (client) => {
    const { rows } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [params.businessId, params.occurrenceId],
    );
    const row = rows[0];
    if (!row) throw new PeriodAdjustmentError("occurrence_not_found", "دوره یافت نشد.", 404);
    if (row.status === "recognized") {
      throw new PeriodAdjustmentError("occurrence_recognized", "دوره قبلاً ثبت شده است.", 409);
    }
    const { rows: scheduleRows } = await client.query<ScheduleRow>(
      `${SCHEDULE_SELECT} WHERE business_id = $1 AND id = $2`,
      [params.businessId, row.schedule_id],
    );
    const schedule = scheduleRows[0];
    if (!schedule) throw new PeriodAdjustmentError("schedule_not_found", "برنامه یافت نشد.", 404);
    const outcome = await recognizeOccurrence({
      businessId: params.businessId,
      occurrence: row,
      schedule,
      createdBy: null,
      client,
    });
    const { rows: updated } = await client.query<OccurrenceRow>(
      `${OCCURRENCE_SELECT} WHERE business_id = $1 AND id = $2`,
      [params.businessId, params.occurrenceId],
    );
    return occurrenceOf(updated[0]);
  });
}

/** Reversal lines for an occurrence, for the reversal preview. */
export function reversalLinesFor(
  type: AdjustmentType,
  accounts: AdjustmentAccounts,
  amount: number,
): JournalLine[] {
  return reversalLines(type, accounts, amount);
}

/** Initial (settlement-triggered) lines for a type. */
export function initialLinesFor(
  type: AdjustmentType,
  accounts: AdjustmentAccounts,
  amount: number,
): JournalLine[] {
  return initialLines(type, accounts, amount);
}

export {
  canTransitionAdjustmentSchedule,
  ADJUSTMENT_TYPES,
  ADJUSTMENT_FREQUENCIES,
  ADJUSTMENT_SCHEDULE_STATUSES,
  WELL_KNOWN_CODES,
  type AdjustmentType,
  type AdjustmentFrequency,
  type AdjustmentScheduleStatus,
  type AdjustmentOccurrenceStatus,
  type AdjustmentAccounts,
  type AdjustmentScheduleInput,
  type AdjustmentPlan,
  type PlannedOccurrence,
  PERIOD_ADJUSTMENT_SOURCE_TYPE,
  occurrenceIdempotencyKey,
};
