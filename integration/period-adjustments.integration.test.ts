import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppRole, dropAppRole } from "../scripts/create-app-role";
import { runMigrations } from "../scripts/migrate";
import type { SessionPayload } from "../src/lib/auth";
import { jalaliToIsoDate } from "../src/lib/jalali";
import type { AdjustmentScheduleInput } from "../src/lib/period-adjustments";
import type { PeriodAdjustmentListResult } from "../src/lib/period-adjustments-service";

// Stub session acquisition only; the GET uses live branch access and restricted PostgreSQL.
const registerAuth = vi.hoisted(() => ({ session: null as SessionPayload | null }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/lib/auth")>(),
  withTenantScope: (handler: unknown) => handler,
  requirePermission: () => ({ session: registerAuth.session, error: null }),
}));

const root = process.env.DATABASE_URL;
if (!root) throw new Error("DATABASE_URL is required for database integration tests");
const suffix = randomUUID().replaceAll("-", "");
const database = `pos_adjustments_${suffix}`;
const role = `adjustments_app_${suffix}`;
const password = randomUUID();
const first = jalaliToIsoDate(1404, 1, 31);
const last = jalaliToIsoDate(1404, 3, 31);
let owner: Client;
let db: typeof import("../src/lib/db");
let service: typeof import("../src/lib/period-adjustments-service");
let fiscal: typeof import("../src/lib/fiscal-periods-service");
let authorization: typeof import("../src/lib/authorize");
let businessId: string, locationId: string, otherBranch: string, actorUserId: string;
const accounts = { expenseAccountId: "", liabilityAccountId: "", assetAccountId: "", revenueAccountId: "", paymentAccountId: "" };

function urlFor(name: string) {
  const url = new URL(root!);
  url.pathname = `/${name}`;
  return url;
}

beforeAll(async () => {
  const maintenance = new Client({ connectionString: urlFor("postgres").href });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${database}"`);
  } finally {
    await maintenance.end();
  }
  const url = urlFor(database);
  await runMigrations({ databaseUrl: url.href, quiet: true });
  await createAppRole({ databaseUrl: url.href, roleName: role, password, quiet: true });
  owner = new Client({ connectionString: url.href });
  await owner.connect();
  // Only the fixture connection owns the database. Service calls and raw RLS
  // assertions use the same restricted role as the application.
  url.username = role;
  url.password = password;
  process.env.DATABASE_URL = url.href;
  db = await import("../src/lib/db");
  service = await import("../src/lib/period-adjustments-service");
  fiscal = await import("../src/lib/fiscal-periods-service");
  authorization = await import("../src/lib/authorize");
}, 180_000);

afterAll(async () => {
  await db?.closeDatabasePool();
  await owner?.end();
  process.env.DATABASE_URL = root;
  const maintenance = new Client({ connectionString: urlFor("postgres").href });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await dropAppRole(maintenance, role);
  } finally {
    await maintenance.end();
  }
});

async function business() {
  const { rows } = await owner.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ('Adjustments', $1) RETURNING id",
    [`adj-${randomUUID().slice(0, 8)}`],
  );
  return rows[0].id;
}

async function branch(tenant: string, name: string) {
  const { rows } = await owner.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, $2) RETURNING id", [tenant, name],
  );
  return rows[0].id;
}

beforeEach(async () => {
  businessId = await business();
  locationId = await branch(businessId, "Main");
  otherBranch = await branch(businessId, "Other");
  const users = await owner.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash, location_id, location_scope)
     VALUES ($1, 'owner', 'Owner', 'x', $2, 'all') RETURNING id`, [businessId, locationId],
  );
  actorUserId = users.rows[0].id;
  const { rows } = await owner.query<{ code: string; id: string }>(
    `INSERT INTO accounts (business_id, code, name, type) VALUES
      ($1, '1100', 'Cash', 'asset'), ($1, '1200', 'Accrued / prepaid asset', 'asset'),
      ($1, '2100', 'Liability', 'liability'), ($1, '4100', 'Revenue', 'revenue'),
      ($1, '5100', 'Expense', 'expense') RETURNING code, id`, [businessId],
  );
  const ids = Object.fromEntries(rows.map(({ code, id }) => [code, id]));
  Object.assign(accounts, {
    expenseAccountId: ids["5100"], liabilityAccountId: ids["2100"], assetAccountId: ids["1200"],
    revenueAccountId: ids["4100"], paymentAccountId: ids["1100"],
  });
});

function input(type: AdjustmentScheduleInput["type"] = "accrued_expense"): AdjustmentScheduleInput {
  return {
    name: `Recognition: ${type}`, type, locationId, accounts: { ...accounts },
    frequency: "monthly", startDate: jalaliToIsoDate(1404, 1, 1), endDate: last, approvedTotal: 100_001,
  };
}

function create(schedule: AdjustmentScheduleInput) {
  return service.createPeriodAdjustment({ businessId, input: schedule, createdBy: actorUserId, idempotencyKey: randomUUID() });
}

function status(id: string, target: Parameters<typeof service.setPeriodAdjustmentStatus>[0]["target"]) {
  return service.setPeriodAdjustmentStatus({ businessId, id, target, actorUserId });
}

async function occurrences(id: string) {
  const detail = await service.getPeriodAdjustment({ businessId, id, locationIds: [locationId] });
  expect(detail).not.toBeNull();
  return detail!.occurrences;
}

async function journalIds() {
  const { rows } = await owner.query<{ id: string }>(
    "SELECT id FROM journal_entries WHERE business_id = $1 ORDER BY id", [businessId],
  );
  return rows.map(({ id }) => id);
}

// Query the posted ledger, not the preview or the service's line builder.
async function lines(entryId: string) {
  const { rows } = await owner.query<{ account_id: string; debit: string; credit: string }>(
    `SELECT l.account_id, l.debit::text, l.credit::text FROM journal_lines l
       JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.business_id = $1 AND e.location_id = $2 AND e.id = $3 ORDER BY l.debit DESC`,
    [businessId, locationId, entryId],
  );
  return rows.map((row) => [row.account_id, BigInt(row.debit), BigInt(row.credit)]);
}

const cases = [
  ["accrued_expense", "expenseAccountId", "liabilityAccountId"],
  ["accrued_revenue", "assetAccountId", "revenueAccountId"],
  ["prepaid_expense", "expenseAccountId", "assetAccountId"],
  ["deferred_revenue", "liabilityAccountId", "revenueAccountId"],
] as const;

describe("period adjustments against PostgreSQL", () => {
  for (const [type, debit, credit] of cases) {
    it(`${type}: validates, seeds once, posts one due slice and settles without repeating P&L`, () =>
      db.withTenant(businessId, async () => {
        const plan = input(type);
        await expect(create({ ...plan, accounts: { ...accounts, [debit]: null } })).rejects.toMatchObject({ status: 400 });
        const draft = await create(plan);
        expect(draft).toMatchObject({ status: "draft", type, locationId, approvedTotal: plan.approvedTotal });
        expect(await occurrences(draft.id)).toEqual([]);
        expect(await journalIds()).toEqual([]);
        await status(draft.id, "active");
        const seeded = await occurrences(draft.id);
        expect(seeded.map((o) => [o.sequence, o.status])).toEqual([[1, "pending"], [2, "pending"], [3, "pending"]]);
        expect(seeded[0].scheduledDate).toBe(first);
        const initial = await journalIds();
        const prepaid = type === "prepaid_expense";
        expect(initial).toHaveLength(prepaid || type === "deferred_revenue" ? 1 : 0);
        if (initial.length) {
          expect(await lines(initial[0])).toEqual([
            [prepaid ? accounts.assetAccountId : accounts.paymentAccountId, 100001n, 0n],
            [prepaid ? accounts.paymentAccountId : accounts.liabilityAccountId, 0n, 100001n],
          ]);
        }
        await status(draft.id, "active");
        await status(draft.id, "paused");
        await status(draft.id, "active");
        expect((await occurrences(draft.id)).map((o) => o.id)).toEqual(seeded.map((o) => o.id));
        expect(await journalIds()).toEqual(initial);

        const tick = { businessId, asOfDate: first };
        const generations = await Promise.all([
          service.generateDueAdjustments(tick), service.generateDueAdjustments(tick),
        ]);
        expect(generations.map((result) => result.recognized).sort()).toEqual([0, 1]);
        expect(generations.map((result) => result.failed)).toEqual([0, 0]);
        const [posted, ...remaining] = await occurrences(draft.id);
        expect(posted).toMatchObject({ id: seeded[0].id, status: "recognized", amount: 33_334 });
        expect(remaining.map((o) => o.status)).toEqual(["pending", "pending"]);
        const linked = await owner.query(
          `SELECT e.id FROM period_adjustment_occurrences o JOIN journal_entries e ON e.id = o.entry_id
           WHERE o.id = $1 AND e.business_id = $2 AND e.location_id = $3 AND e.entry_date = $4 AND e.source_id = o.id`,
          [posted.id, businessId, locationId, first],
        );
        expect(linked.rows).toEqual([{ id: posted.entryId }]);
        expect(await lines(posted.entryId!)).toEqual([
          [accounts[debit], 33334n, 0n], [accounts[credit], 0n, 33334n],
        ]);
        const expected = [...initial, posted.entryId!].sort();
        expect(await journalIds()).toEqual(expected);
        expect((await service.generateDueAdjustments(tick)).recognized).toBe(0);
        await expect(service.retryOccurrence({ businessId, occurrenceId: posted.id, actorUserId })).rejects.toMatchObject({ status: 409 });
        expect(await journalIds()).toEqual(expected);

        const settlement = { businessId, scheduleId: draft.id, occurrenceId: posted.id, actorUserId, settlementReference: "INV-42" };
        await service.settleOccurrence(settlement);
        const [settled] = await occurrences(draft.id);
        expect(settled.settledAt).toBeTruthy();
        expect(settled.settlementReference).toBe("INV-42");
        expect(await service.settleOccurrence(settlement)).toMatchObject({ settledAt: settled.settledAt, entryId: posted.entryId });
        await expect(service.settleOccurrence({ ...settlement, settlementReference: "INV-43" })).rejects.toMatchObject({ status: 409 });
        expect(await journalIds()).toEqual(expected);
      }));
  }

  it("serializes branch-scoped register rows and full-filtered summaries on every page", () =>
    db.withTenant(businessId, async () => {
      const { GET } = await import("../src/app/api/ledger/period-adjustments/route");
      const [{ rows: [reader] }, { rows: parties }] = await Promise.all([
        owner.query<{ id: string }>(
          `INSERT INTO users (business_id, role, full_name, pin_hash, location_id, location_scope)
           VALUES ($1, 'accountant', 'Reader', 'x', $2, 'home') RETURNING id`, [businessId, locationId],
        ),
        // The owner can attach a party from another branch; the register must
        // not resolve that party's name for the single-branch reader.
        db.query<{ id: string; name: string }>(
          `INSERT INTO parties (business_id, location_id, name, role)
           VALUES ($1, $2, 'Local party', 'customer'), ($1, $3, 'Other branch party', 'customer')
           RETURNING id, name`, [businessId, locationId, otherBranch],
        ),
      ]);
      const partyIds = Object.fromEntries(parties.map(({ id, name }) => [name, id]));
      registerAuth.session = { sub: reader.id, businessId, locationId, role: "accountant", fullName: "Reader" };
      const active = await create({ ...input(), counterpartyId: partyIds["Local party"] });
      const draft = await create({
        ...input(), counterpartyId: partyIds["Other branch party"], frequency: "one_time",
        startDate: last, endDate: null, approvedTotal: Number.MAX_SAFE_INTEGER - 1,
      });
      await create(input("accrued_revenue"));
      const scopedOut = await create({ ...input(), locationId: otherBranch });
      for (const { id } of [active, scopedOut]) {
        await status(id, "active");
        expect(await service.generateForSchedule({ businessId, scheduleId: id, actorUserId, asOfDate: first }))
          .toMatchObject({ recognized: 1, failed: 0 });
      }
      await db.query(
        `UPDATE period_adjustment_occurrences SET status = 'failed', last_error = 'fiscal_period_locked'
          WHERE business_id = $1 AND schedule_id = ANY($2::uuid[]) AND sequence = 2`,
        [businessId, [active.id, scopedOut.id]],
      );

      const request = (params: string) => GET(new NextRequest(`http://localhost/api/ledger/period-adjustments?${params}`));
      const list = async (params: string) => {
        const response = await request(`type=accrued_expense&limit=1&${params}`);
        expect(response.status).toBe(200);
        return await response.json() as PeriodAdjustmentListResult;
      };
      const summary = { activeCount: 1, approvedTotal: "9007199254840991", recognizedTotal: "33334", failedCount: 1 };
      const firstPage = await list("offset=0");
      expect(firstPage).toMatchObject({
        total: 2, summary,
        schedules: [{ id: draft.id, recognizedTotal: 0, occurrenceCount: 0, failedCount: 0, counterpartyName: null }],
      });
      const secondPage = await list("offset=1");
      expect(secondPage).toMatchObject({
        total: 2, summary,
        schedules: [{ id: active.id, recognizedTotal: 33_334, occurrenceCount: 3, failedCount: 1, counterpartyName: "Local party" }],
      });
      expect(await list("startDateOrder=asc&offset=0")).toEqual(secondPage);
      expect(await list("startDateOrder=asc&offset=1")).toEqual(firstPage);
      expect(await list("offset=42")).toEqual({ schedules: [], total: 2, summary });
      expect(await list("status=active&offset=42")).toEqual({
        schedules: [], total: 1,
        summary: { activeCount: 1, approvedTotal: "100001", recognizedTotal: "33334", failedCount: 1 },
      });
      expect(await list("status=cancelled")).toEqual({
        schedules: [], total: 0, summary: { activeCount: 0, approvedTotal: "0", recognizedTotal: "0", failedCount: 0 },
      });
      for (const invalid of ["limit=abc", "limit=201", "offset=-1", "offset=0.5"]) {
        const response = await request(invalid);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_pagination" });
      }

      const [recognized] = await occurrences(active.id);
      const settled = await service.settleOccurrence({
        businessId, scheduleId: active.id, occurrenceId: recognized.id, actorUserId, settlementReference: "INV-42",
      });
      expect(settled.settledAt).toBeTruthy();
      expect(await list("offset=1")).toEqual(secondPage);
    }));

  it("preserves the recognized entry and allocates exactly the remaining Rial on a paused amendment", () =>
    db.withTenant(businessId, async () => {
      const original = input();
      const { id } = await create(original);
      await status(id, "active");
      await service.generateForSchedule({ businessId, scheduleId: id, actorUserId, asOfDate: first });
      const [posted] = await occurrences(id);
      expect(posted.status).toBe("recognized");
      await status(id, "paused");
      const amended = { ...original, approvedTotal: 123_457 };
      await expect(service.updatePeriodAdjustment({ businessId, id, input: amended, actorUserId })).rejects.toMatchObject({ status: 409 });
      expect(await service.amendPeriodAdjustment({ businessId, id, input: amended, actorUserId }))
        .toMatchObject({ status: "paused", nextOccurrenceDate: null });
      const [unchanged, ...future] = await occurrences(id);
      expect(unchanged).toMatchObject({ id: posted.id, entryId: posted.entryId, amount: posted.amount, status: "recognized" });
      expect(future.map((o) => [o.sequence, o.status])).toEqual([[2, "pending"], [3, "pending"]]);
      const remaining = BigInt(amended.approvedTotal) - BigInt(posted.amount);
      expect(future.reduce((sum, o) => sum + BigInt(o.amount), 0n)).toBe(remaining);
      const { rows } = await db.query<{ total: string }>(
        `SELECT sum(amount)::text AS total FROM period_adjustment_occurrences
          WHERE schedule_id = $1 AND status = 'pending'`, [id],
      );
      expect(BigInt(rows[0].total)).toBe(remaining);
      expect(await journalIds()).toEqual([posted.entryId]);
    }));

  it("holds a locked fiscal period without a journal and posts exactly once after reopening", () =>
    db.withTenant(businessId, async () => {
      const asOwner = <T>(fn: () => Promise<T>) => authorization.withAuthorizationMemo(async () => {
        await authorization.authorize({ sub: actorUserId, businessId, role: "owner", locationId, fullName: "Owner" }, {});
        return fn();
      });
      const year = await asOwner(() => fiscal.createFiscalYear(businessId, 1404, actorUserId));
      const [period] = await fiscal.listPeriods(businessId, year.id);
      expect(period.startsOn).toBe(input().startDate);
      const { id } = await create(input());
      await status(id, "active");
      const periodStatus = (target: "soft_closed" | "locked" | "open") =>
        asOwner(() => fiscal.setPeriodStatus(businessId, period.id, target, actorUserId));
      await periodStatus("soft_closed");
      const automatic = await service.generateDueAdjustments({ businessId, asOfDate: first });
      expect(automatic).toMatchObject({ recognized: 0, failed: 1 });
      expect((await occurrences(id))[0]).toMatchObject({ status: "failed", lastError: "fiscal_period_soft_closed" });
      expect(await journalIds()).toEqual([]);
      await periodStatus("locked");
      const prepaid = await create(input("prepaid_expense"));
      await expect(status(prepaid.id, "active")).rejects.toMatchObject({ status: 409, code: "fiscal_period_locked" });
      expect(await occurrences(prepaid.id)).toEqual([]);
      const result = await service.generateForSchedule({ businessId, scheduleId: id, asOfDate: first, actorUserId });
      expect(result).toMatchObject({ recognized: 0, failed: 1 });
      const [held] = await occurrences(id);
      expect(held).toMatchObject({ status: "failed", entryId: null });
      expect(held.lastError).toMatch(/fiscal_period_locked/);
      expect(await journalIds()).toEqual([]);
      const retry = { businessId, occurrenceId: held.id, actorUserId };
      await service.retryOccurrence(retry);
      expect((await occurrences(id))[0]).toMatchObject({ status: "failed", entryId: null });
      expect(await journalIds()).toEqual([]);
      await periodStatus("open");
      const recognized = await service.retryOccurrence(retry);
      expect(recognized).toMatchObject({ id: held.id, status: "recognized" });
      expect(recognized.entryId).toBeTruthy();
      await expect(service.retryOccurrence(retry)).rejects.toMatchObject({ status: 409 });
      expect(await journalIds()).toEqual([recognized.entryId]);
    }, { userId: actorUserId }));

  it("enforces tenant RLS even without business predicates and filters schedule reads by branch", async () => {
    const other = await business();
    const foreignLocation = await branch(other, "Foreign");
    const id = await db.withTenant(businessId, async () => {
      await expect(create({ ...input(), locationId: foreignLocation })).rejects.toMatchObject({ status: 403 });
      const draft = await create(input());
      await status(draft.id, "active");
      expect(await service.getPeriodAdjustment({ businessId, id: draft.id, locationIds: [otherBranch] })).toBeNull();
      expect((await service.listPeriodAdjustments({ businessId, locationIds: [otherBranch] })).total).toBe(0);
      expect((await service.listPeriodAdjustments({ businessId, locationIds: [locationId] })).total).toBe(1);
      const [occurrence] = await occurrences(draft.id);
      const otherSchedule = await create(input());
      await expect(db.query(
        `INSERT INTO period_adjustment_events (business_id, schedule_id, occurrence_id, action)
         VALUES ($1, $2, $3, 'test_mismatched_occurrence')`,
        [businessId, otherSchedule.id, occurrence.id],
      )).rejects.toMatchObject({ code: "23503" });
      return draft.id;
    });
    for (const table of ["period_adjustment_schedules", "period_adjustment_occurrences", "period_adjustment_events"]) {
      const sql = `SELECT count(*)::int AS n FROM ${table}`;
      const mine = await db.withTenant(businessId, () => db.query<{ n: number }>(sql));
      expect(mine.rows[0].n).toBeGreaterThan(0);
      const theirs = await db.withTenant(other, () => db.query<{ n: number }>(sql));
      expect(theirs.rows[0].n).toBe(0);
    }
    await db.withTenant(other, async () => {
      expect(await service.getPeriodAdjustment({ businessId: other, id })).toBeNull();
      expect(await service.listPeriodAdjustments({ businessId: other, locationIds: [locationId, foreignLocation] })).toEqual({
        schedules: [], total: 0, summary: { activeCount: 0, approvedTotal: "0", recognizedTotal: "0", failedCount: 0 },
      });
      await expect(db.query(
        `INSERT INTO period_adjustment_events (business_id, schedule_id, action)
         VALUES ($1, $2, 'test_foreign_schedule')`, [other, id],
      )).rejects.toMatchObject({ code: "23503" });
    });
  });

  it("only completes a drained plan and preserves posted history on cancellation", () =>
    db.withTenant(businessId, async () => {
      const firstSchedule = await create(input());
      await status(firstSchedule.id, "active");
      await expect(status(firstSchedule.id, "completed")).rejects.toMatchObject({ status: 409 });
      await service.generateForSchedule({ businessId, scheduleId: firstSchedule.id, asOfDate: first, actorUserId });
      await status(firstSchedule.id, "cancelled");
      const cancelled = await service.getPeriodAdjustment({ businessId, id: firstSchedule.id });
      expect(cancelled?.schedule).toMatchObject({ status: "cancelled", nextOccurrenceDate: null });
      expect(cancelled?.occurrences.map((o) => o.status)).toEqual(["recognized", "skipped", "skipped"]);

      const second = await create({ ...input(), frequency: "one_time", startDate: first, endDate: null });
      await status(second.id, "active");
      await service.generateForSchedule({ businessId, scheduleId: second.id, asOfDate: first, actorUserId });
      const completed = await service.getPeriodAdjustment({ businessId, id: second.id });
      expect(completed?.schedule).toMatchObject({ status: "completed", nextOccurrenceDate: null });
      expect(completed?.occurrences).toHaveLength(1);
      expect(completed?.occurrences[0].status).toBe("recognized");
    }));

  it("pauses automatic generation when the posting approver loses access", () =>
    db.withTenant(businessId, async () => {
      const { id } = await create(input());
      await status(id, "active");
      await owner.query("UPDATE users SET is_active = false WHERE business_id = $1 AND id = $2", [businessId, actorUserId]);
      expect(await service.generateDueAdjustments({ businessId, asOfDate: first })).toMatchObject({ recognized: 0 });
      const detail = await service.getPeriodAdjustment({ businessId, id });
      expect(detail?.schedule.status).toBe("paused");
      expect(detail?.occurrences[0].status).toBe("pending");
      expect(await journalIds()).toEqual([]);
    }));

  it("rejects a real accountant without ledger.post and a posting accountant from another branch", () =>
    db.withTenant(businessId, async () => {
      const { rows } = await owner.query<{ id: string }>(
        `INSERT INTO users (business_id, role, full_name, pin_hash, location_id, location_scope, permissions)
         VALUES ($1, 'accountant', 'No posting', 'x', $2, 'home', '{"revoked":["ledger.post"]}'),
                ($1, 'accountant', 'Other branch', 'x', $3, 'home', '{}') RETURNING id`,
        [businessId, locationId, otherBranch],
      );
      const unprivilegedId = rows[0].id;
      const { id } = await service.createPeriodAdjustment({ businessId, input: input(), createdBy: unprivilegedId });
      await expect(service.setPeriodAdjustmentStatus({ businessId, id, target: "active", actorUserId: unprivilegedId }))
        .rejects.toMatchObject({ status: 403 });
      expect(await occurrences(id)).toEqual([]);
      await status(id, "active");
      const due = { businessId, scheduleId: id, asOfDate: first };
      for (const member of rows) {
        await expect(service.amendPeriodAdjustment({ businessId, id, input: input(), actorUserId: member.id }))
          .rejects.toMatchObject({ status: 403 });
        await expect(service.generateForSchedule({ ...due, actorUserId: member.id })).rejects.toMatchObject({ status: 403 });
      }
      expect(await journalIds()).toEqual([]);
      expect((await occurrences(id))[0].status).toBe("pending");
      expect((await service.generateForSchedule({ ...due, actorUserId })).recognized).toBe(1);
    }));
});
