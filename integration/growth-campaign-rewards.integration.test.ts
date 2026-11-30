/**
 * Issue #901 — the campaign cashback engine, against real Postgres.
 *
 * The claims this file exists to prove, one per test:
 *
 *  - a settled POS sale grants exactly one reward, and a replay grants none;
 *  - two sweeps running at once still grant once (the campaign lock + the
 *    campaign/order unique key);
 *  - the campaign budget is a hard ceiling — a reward that does not fit is
 *    refused, not paid part-way;
 *  - a held reward cannot be redeemed; once the hold ends it can, and the
 *    payout posts against 2445, not store credit;
 *  - a repeated redemption request key pays once;
 *  - a partial refund takes back only the unspent remainder;
 *  - an expired reward leaves the liability;
 *  - a reward can pay part of a POS bill: the sale entry debits 2445 and
 *    nothing is paid out twice;
 *  - spending a reward at the till neither earns more reward nor can be
 *    replayed into a second spend;
 *  - a bill paid partly with the cashback tender is read the same way by the
 *    dry run and by the sweep — same net paid, same availability instant;
 *  - a return gives the reward back to the wallet (Dr 4400 / Cr 2445) instead
 *    of refunding it as cash, and restores it only once;
 *  - the liability summary counts a restore, and agrees with the wallet and
 *    with the 2445 balance after a tender and its full refund.
 *
 * Every journal assertion reads the lines that were actually posted, so a rule
 * that posted nothing (or the wrong account) fails rather than passing on the
 * campaign numbers alone.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { rialText } from "../src/lib/inventory-exact";
import { calculateRefundCapacity } from "../src/lib/customer-return-domain";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) throw new Error("DATABASE_URL is required for database integration tests");

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let builder: typeof import("../src/lib/campaign-builder-service");
let rewards: typeof import("../src/lib/campaign-reward-service");
let ledger: typeof import("../src/lib/ledger-service");

const biz = { id: "", locationId: "" };

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

beforeAll(async () => {
  databaseName = `pos_growth_rewards_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });
  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  builder = await import("../src/lib/campaign-builder-service");
  rewards = await import("../src/lib/campaign-reward-service");
  ledger = await import("../src/lib/ledger-service");
  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
}, 180_000);

afterAll(async () => {
  await db?.end();
  await dbLib?.getPool().end().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
});

// The reward ledger needs 2445/5600 and a payout account; the sale entry that
// carries a reward tender also needs the accounts every order payment posts
// against (bank clearing, receivable, the channel's revenue and VAT).
const SEED_ACCOUNTS: [string, string, string][] = [
  ["1100", "صندوق", "asset"],
  ["1110", "بانک", "asset"],
  ["1120", "بانک در راه", "asset"],
  ["1200", "حساب‌های دریافتنی", "asset"],
  ["2200", "مالیات بر ارزش افزوده", "liability"],
  ["2445", "بازگشت وجه تبلیغاتی", "liability"],
  ["4310", "فروش حضوری", "revenue"],
  ["4320", "فروش بیرون‌بر", "revenue"],
  ["4330", "فروش ارسالی", "revenue"],
  ["4400", "برگشت از فروش", "revenue"],
  ["5600", "بازاریابی و تبلیغات", "expense"],
];

beforeEach(async () => {
  // The reward ledger is append-only; its rows leave only with their position
  // (the cascade the migration guards), never on their own. The position goes
  // first, and it takes its events — and their redemption references — with it.
  await db.query("DELETE FROM growth_reward_entitlements");
  await db.query("DELETE FROM growth_campaign_budget_reservations");
  await db.query("DELETE FROM growth_reward_redemptions");
  // Campaigns go with their locked versions; the version guard permits the
  // cascade (the parent is already gone) and still refuses an edit.
  await db.query("DELETE FROM growth_campaigns");
  await db.query("DELETE FROM payments");
  await db.query("DELETE FROM order_items");
  await db.query("DELETE FROM orders");
  await db.query("DELETE FROM domain_events");
  await db.query("DELETE FROM journal_lines");
  await db.query("DELETE FROM journal_entries");
  // The till tests post a sale entry, which needs its inventory event; that row
  // references the location, so it leaves before the location does.
  await db.query("DELETE FROM inventory_events");
  await db.query("DELETE FROM parties");
  await db.query("DELETE FROM accounts");
  await db.query("DELETE FROM locations");
  await db.query("DELETE FROM businesses");

  const bizRow = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug, industry) VALUES ('Campaign Co', $1, 'food_service') RETURNING id",
    [`campaign-${randomUUID().slice(0, 8)}`],
  );
  biz.id = bizRow.rows[0].id;
  const locRow = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
    [biz.id],
  );
  biz.locationId = locRow.rows[0].id;
  for (const [code, name, type] of SEED_ACCOUNTS) {
    await db.query("INSERT INTO accounts (business_id, code, name, type) VALUES ($1, $2, $3, $4)", [
      biz.id,
      code,
      name,
      type,
    ]);
  }
}, 60_000);

const definition = (overrides: { percentBps?: number; holdDays?: number; budgetRial?: number; capRial?: number } = {}) => ({
  trigger: { type: "pos_sale_settled", minNetPaidRial: 0, locationIds: null },
  reward: {
    type: "cashback",
    mode: "percent",
    percentBps: overrides.percentBps ?? 1000,
    basis: "net_paid",
    maxPerOrderRial: null,
    holdDays: overrides.holdDays ?? 0,
  },
  limits: { totalBudgetRial: overrides.budgetRial ?? 1_000_000, perCustomerCapRial: overrides.capRial ?? null },
});

async function activeCampaign(overrides: Parameters<typeof definition>[0] = {}) {
  const created = await builder.createCampaign(biz.id, null, { name: "کمپین بازگشت وجه", definition: definition(overrides) });
  await builder.transitionCampaign(biz.id, null, created.id, "submit");
  // The approver is a different trust from the composer in production; this
  // test exercises the service, so it calls the transitions directly.
  await builder.transitionCampaign(biz.id, null, created.id, "approve");
  return builder.transitionCampaign(biz.id, null, created.id, "activate");
}

async function customer(name = "مشتری"): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO parties (business_id, name) VALUES ($1, $2) RETURNING id",
    [biz.id, name],
  );
  return rows[0].id;
}

/**
 * The database's clock — the one that stamped the campaign's `activated_at`.
 * A sale earns only inside the window that instant opens, and the window is
 * compared against this process's `now`. A fixture that timed one side by each
 * clock made a sale milliseconds after activation depend on how far the two had
 * drifted apart, so both sides are read from the same clock here.
 */
async function databaseNow(): Promise<Date> {
  const { rows } = await db.query<{ now: Date }>("SELECT now() AS now");
  return rows[0].now;
}

/**
 * These two tests pin the sale to a fixed instant (2026-11-29 21:00 UTC) to
 * assert the Tehran business-day boundary. Activation normally stamps `now()`,
 * so once the wall clock passed that fixture the sale fell before activation and
 * no reward was granted. Backdate activation before the fixed sale instead of
 * making the assertion depend on the day the suite runs.
 */
async function backdateActivation(campaignId: string, at: Date) {
  await db.query("UPDATE growth_campaigns SET activated_at = $2 WHERE id = $1", [campaignId, at.toISOString()]);
}

/** A sweep a second after the sale, on the database's clock (see `databaseNow`). */
async function sweep(campaignId: string, now?: Date) {
  const at = now ?? new Date((await databaseNow()).getTime() + 1_000);
  return rewards.sweepCampaignRewards(biz.id, campaignId, { now: at });
}

/**
 * A sale at the first 21:00 UTC after `now`, and the day starts its date
 * implies, for the two business-day cases below.
 *
 * A campaign only earns a sale inside the window its activation opened (see
 * `databaseNow`), so these fixtures cannot name a fixed instant: the pair of
 * hard-coded 2026-11-29 timestamps passed only while the suite ran before that
 * date had gone by, and then failed on every later run. The 21:00 UTC clock
 * time is what the cases are about — in Tehran (UTC+03:30, no DST) it is 00:30
 * the following day, so the sale's business date is not its UTC date.
 */
function tehranLateSale(now: Date) {
  const saleAt = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 21, 0, 0),
  );
  // Never before the activation: an out-of-window sale earns nothing at all,
  // which is a different case, covered above.
  if (saleAt.getTime() <= now.getTime()) saleAt.setUTCDate(saleAt.getUTCDate() + 1);
  const tehranMidnight = new Date(saleAt.getTime() - 30 * 60_000);
  return {
    saleAt,
    sweepAt: new Date(saleAt.getTime() + 5 * 60_000),
    // business_day_start_minutes = 0: the day opened 30 minutes before the sale.
    dayStart: tehranMidnight,
    // business_day_start_minutes = 360: 00:30 is still inside the day that
    // opened at 06:00 on the previous local morning.
    shiftedDayStart: new Date(tehranMidnight.getTime() - 18 * 3600_000),
  };
}

/** `YYYY-MM-DDTHH:MM:SSZ`, the shape the coverage assertions' `to_char()` returns. */
function utcSecond(at: Date): string {
  return at.toISOString().replace(/\.\d{3}Z$/, "Z");
}

async function settledOrder(customerId: string, amountRial: number, closedAt?: Date): Promise<string> {
  const at = closedAt ?? (await databaseNow());
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (location_id, order_number, status, customer_id, subtotal, tax, total, closed_at, opened_at)
     VALUES ($1, (SELECT COALESCE(MAX(order_number), 0) + 1 FROM orders WHERE location_id = $1),
             'completed', $2, $3, 0, $3, $4, $4)
     RETURNING id`,
    [biz.locationId, customerId, amountRial, at.toISOString()],
  );
  await db.query(
    "INSERT INTO payments (location_id, order_id, method, amount) VALUES ($1, $2, 'cash', $3)",
    [biz.locationId, rows[0].id, amountRial],
  );
  return rows[0].id;
}

async function postedLines(sourceType: string) {
  const { rows } = await db.query<{ code: string; debit: string; credit: string }>(
    `SELECT a.code, jl.debit::text AS debit, jl.credit::text AS credit
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
      WHERE je.business_id = $1 AND je.source_type = $2
      ORDER BY a.code`,
    [biz.id, sourceType],
  );
  return rows;
}

/** An open bill at the till, ready to be settled. */
async function openOrder(customerId: string, amountRial: number, openedAt: Date = new Date()): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO orders (location_id, order_number, status, customer_id, subtotal, tax, total, opened_at)
     VALUES ($1, (SELECT COALESCE(MAX(order_number), 0) + 1 FROM orders WHERE location_id = $1),
             'open', $2, $3, 0, $3, $4)
     RETURNING id`,
    [biz.locationId, customerId, amountRial, openedAt.toISOString()],
  );
  return rows[0].id;
}

/**
 * Settles a bill the way checkout does: the reward slice first, then the sale's
 * own payment entry for the whole total. `rewardRial` of it is the tender.
 * `closedAt` is the sale's own instant, so a test can place the bill on a
 * particular business day; the till always takes the default.
 */
async function payBillWithReward(
  customerId: string,
  billRial: number,
  rewardRial: number,
  closedAt: Date = new Date(),
): Promise<{ orderId: string; entryId: string | null }> {
  const orderId = await openOrder(customerId, billRial, closedAt);
  return dbLib.withTenantTransaction(biz.id, async (client) => {
    await rewards.applyCampaignRewardTender(client, {
      businessId: biz.id,
      locationId: biz.locationId,
      orderId,
      customerId,
      amountRial: rewardRial,
      now: closedAt,
    });
    // Exactly what the route writes: one `payments` row per slice, each with
    // its own settlement sequence (0092's unique index is per order+seq).
    await client.query(
      `INSERT INTO payments (location_id, order_id, method, amount, reference, settlement_seq)
       VALUES ($1, $2, 'cashback', $3, 'campaign-reward', 1)`,
      [biz.locationId, orderId, String(rewardRial)],
    );
    await client.query(
      `INSERT INTO payments (location_id, order_id, method, amount, settlement_seq)
       VALUES ($1, $2, 'cash', $3, 2)`,
      [biz.locationId, orderId, String(billRial - rewardRial)],
    );
    const { rows: events } = await client.query<{ id: string }>(
      `INSERT INTO inventory_events
         (business_id, location_id, event_type, source_type, source_id, idempotency_key, costing_version)
       VALUES ($1, $2, 'sale_consumption', 'order', $3::uuid, 'order-payment:' || $3::text, 2)
       RETURNING id`,
      [biz.id, biz.locationId, orderId],
    );
    const entryId = await ledger.postExactOrderPaymentEntry(client, {
      businessId: biz.id,
      locationId: biz.locationId,
      orderId,
      createdBy: null,
      tenders: [
        { settlement: "cash", amount: rialText(String(billRial - rewardRial)) },
        { settlement: "cashback", amount: rialText(String(rewardRial)) },
      ],
      amount: rialText(String(billRial)),
      tax: rialText("0"),
      inventoryEventId: events[0].id,
      orderChannel: "dine_in",
    });
    await client.query(
      `UPDATE orders SET status = 'completed', closed_at = $2 WHERE id = $1`,
      [orderId, closedAt.toISOString()],
    );
    return { orderId, entryId };
  });
}

describe("granting a reward", () => {
  it("grants once for a settled sale and never again on replay", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);

    const first = await sweep(campaign.id);
    expect(first.granted).toBe(1);
    expect(first.grantedRial).toBe(100_000);

    const second = await sweep(campaign.id);
    expect(second.granted).toBe(0);

    const { rows } = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM growth_reward_entitlements WHERE campaign_id = $1",
      [campaign.id],
    );
    expect(rows[0].n).toBe("1");

    const lines = await postedLines("growth_campaign_reward");
    expect(lines).toEqual([
      { code: "2445", debit: "0", credit: "100000" },
      { code: "5600", debit: "100000", credit: "0" },
    ]);
  });

  it("grants once when two sweeps race", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);

    const results = await Promise.all([
      sweep(campaign.id),
      sweep(campaign.id),
    ]);
    expect(results.reduce((total, result) => total + result.granted, 0)).toBe(1);

    const { rows } = await db.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM growth_reward_entitlements WHERE campaign_id = $1",
      [campaign.id],
    );
    expect(rows[0].n).toBe("1");
  });

  it("starts the hold at the location's business-day start, not UTC midnight", async () => {
    await db.query(
      "UPDATE locations SET timezone = 'Asia/Tehran', business_day_start_minutes = 0 WHERE id = $1",
      [biz.locationId],
    );
    const campaign = await activeCampaign();
    await backdateActivation(campaign.id, new Date("2026-11-29T20:00:00.000Z"));
    const customerId = await customer();
    const late = tehranLateSale(await databaseNow());
    // 21:00 UTC is 00:30 the next day in Tehran, so this sale belongs to a
    // business date whose UTC midnight is still 3½ hours away.
    await settledOrder(customerId, 1_000_000, late.saleAt);
    await sweep(campaign.id, late.sweepAt);

    const { rows } = await db.query<{ available_at: string; status: string }>(
      `SELECT to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS available_at, status
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    // The Tehran day began at 00:00 that morning — half an hour before the
    // sale — so a no-hold reward is spendable as soon as it is granted.
    expect(rows[0]).toEqual({ available_at: utcSecond(late.dayStart), status: "available" });
  });

  it("applies the location's business-day offset to the hold", async () => {
    await db.query(
      "UPDATE locations SET timezone = 'Asia/Tehran', business_day_start_minutes = 360 WHERE id = $1",
      [biz.locationId],
    );
    const campaign = await activeCampaign();
    await backdateActivation(campaign.id, new Date("2026-11-29T20:00:00.000Z"));
    const customerId = await customer();
    const late = tehranLateSale(await databaseNow());
    await settledOrder(customerId, 1_000_000, late.saleAt);
    await sweep(campaign.id, late.sweepAt);

    const { rows } = await db.query<{ available_at: string }>(
      `SELECT to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS available_at
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    // 00:30 Tehran is still inside the 06:00-start day that opened on the
    // previous local morning.
    expect(rows[0].available_at).toBe(utcSecond(late.shiftedDayStart));
  });

  it("refuses a reward that does not fit the remaining budget", async () => {
    const campaign = await activeCampaign({ budgetRial: 50_000 });
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);

    const result = await sweep(campaign.id);
    expect(result.granted).toBe(0);
    expect(result.skipped.budget_exhausted).toBe(1);

    const lines = await postedLines("growth_campaign_reward");
    expect(lines).toEqual([]);
  });

  it("does not pay for a sale that happened before activation", async () => {
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000, new Date(Date.now() - 3 * 86_400_000));
    const campaign = await activeCampaign();

    const result = await sweep(campaign.id);
    expect(result.granted).toBe(0);
  });
});

describe("hold, redemption and replay", () => {
  it("keeps a held reward unspendable, then pays it out once", async () => {
    const campaign = await activeCampaign({ holdDays: 7 });
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    await expect(
      rewards.redeemCampaignReward(biz.id, {
        customerId,
        amountRial: 100_000,
        payoutMethod: "cash",
        requestKey: randomUUID(),
        actorId: null,
        businessDate: new Date().toISOString().slice(0, 10),
        locationId: biz.locationId,
      }),
    ).rejects.toMatchObject({ code: "reward_balance_insufficient", status: 409 });

    // Eight days later the return hold has ended.
    const later = new Date(Date.now() + 8 * 86_400_000);
    await sweep(campaign.id, later);

    const requestKey = randomUUID();
    const paid = await rewards.redeemCampaignReward(biz.id, {
      customerId,
      amountRial: 100_000,
      payoutMethod: "cash",
      requestKey,
      actorId: null,
      businessDate: new Date().toISOString().slice(0, 10),
      locationId: biz.locationId,
      now: later,
    });
    expect(paid.replayed).toBe(false);
    expect(paid.entryId).not.toBeNull();

    const replayed = await rewards.redeemCampaignReward(biz.id, {
      customerId,
      amountRial: 100_000,
      payoutMethod: "cash",
      requestKey,
      actorId: null,
      businessDate: new Date().toISOString().slice(0, 10),
      locationId: biz.locationId,
      now: later,
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.amountRial).toBe(100_000);

    const lines = await postedLines("growth_cashback_redemption");
    expect(lines).toEqual([
      { code: "1100", debit: "0", credit: "100000" },
      { code: "2445", debit: "100000", credit: "0" },
    ]);
  });
});

describe("refund and expiry", () => {
  it("takes back only the unspent remainder of a partially refunded sale", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    const orderId = await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    // Spend 40 000 of the 100 000 first.
    await rewards.redeemCampaignReward(biz.id, {
      customerId,
      amountRial: 40_000,
      payoutMethod: "cash",
      requestKey: randomUUID(),
      actorId: null,
      businessDate: new Date().toISOString().slice(0, 10),
      locationId: biz.locationId,
    });

    // A 20 000 refund leaves 980 000 net paid → the reward should be 98 000.
    await db.query(
      "INSERT INTO payments (location_id, order_id, method, amount) VALUES ($1, $2, 'cash', -20000)",
      [biz.locationId, orderId],
    );
    const result = await sweep(campaign.id);
    expect(result.reversedRial).toBe(2_000);

    const { rows } = await db.query<{ earned: string; redeemed: string; reversed: string; status: string }>(
      `SELECT earned_rial::text AS earned, redeemed_rial::text AS redeemed,
              reversed_rial::text AS reversed, status
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    expect(rows[0]).toEqual({ earned: "100000", redeemed: "40000", reversed: "2000", status: "partially_redeemed" });

    const wallet = await rewards.campaignRewardWallet(biz.id, customerId);
    expect(wallet.spendableRial).toBe(58_000);
  });

  it("expires what is left and removes it from the liability", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    await sweep(campaign.id, new Date(Date.now() + 400 * 86_400_000));

    const { rows } = await db.query<{ expired: string }>(
      "SELECT expired_rial::text AS expired FROM growth_reward_entitlements WHERE campaign_id = $1",
      [campaign.id],
    );
    expect(rows[0].expired).toBe("100000");

    const liability = await rewards.cashbackLiabilitySummary(biz.id);
    expect(liability.outstandingRial).toBe(0);
  });
});

describe("paying a bill with the reward", () => {
  it("spends part of a bill from the wallet and debits 2445 through the sale", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    // A 400 000 bill: 100 000 of the earned reward, 300 000 in cash.
    const { orderId } = await payBillWithReward(customerId, 400_000, 100_000);

    const { rows: redemptions } = await db.query<{
      channel: string; order_id: string; payout_method: string; amount_rial: string;
    }>(
      `SELECT channel, order_id, payout_method, amount_rial::text AS amount_rial
         FROM growth_reward_redemptions WHERE business_id = $1`,
      [biz.id],
    );
    expect(redemptions).toEqual([
      { channel: "pos_tender", order_id: orderId, payout_method: "pos_tender", amount_rial: "100000" },
    ]);

    const { rows: position } = await db.query<{ redeemed: string; status: string }>(
      `SELECT redeemed_rial::text AS redeemed, status
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    expect(position[0]).toEqual({ redeemed: "100000", status: "redeemed" });

    // The bill's own entry carries the liability: 300 000 cash + 100 000 reward
    // against 400 000 of revenue.
    expect(await postedLines("order")).toEqual([
      { code: "1100", debit: "300000", credit: "0" },
      { code: "2445", debit: "100000", credit: "0" },
      { code: "4310", debit: "0", credit: "400000" },
    ]);
    // …and nothing paid the reward out a second time as cash.
    expect(await postedLines("growth_cashback_redemption")).toEqual([]);
    // The wallet's own ledger shows the value spent, and the liability it came
    // from nets to zero once the sale has debited it.
    expect(await rewards.cashbackLiabilitySummary(biz.id)).toMatchObject({
      earnedRial: 100_000,
      redeemedRial: 100_000,
      outstandingRial: 0,
    });

    const wallet = await rewards.campaignRewardWallet(biz.id, customerId);
    expect(wallet.spendableRial).toBe(0);
  });

  it("spends once for one order, whatever the till retries", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    const orderId = await openOrder(customerId, 400_000);
    const first = await dbLib.withTenantTransaction(biz.id, (client) =>
      rewards.applyCampaignRewardTender(client, {
        businessId: biz.id, locationId: biz.locationId, orderId, customerId, amountRial: 60_000,
      }),
    );
    expect(first.replayed).toBe(false);

    // A retried checkout of the same bill finds the spend, not a second one.
    const replay = await dbLib.withTenantTransaction(biz.id, (client) =>
      rewards.applyCampaignRewardTender(client, {
        businessId: biz.id, locationId: biz.locationId, orderId, customerId, amountRial: 60_000,
      }),
    );
    expect(replay).toMatchObject({ replayed: true, amountRial: 60_000 });

    // Paying a different amount for the same bill is a conflict, never a top-up.
    await expect(
      dbLib.withTenantTransaction(biz.id, (client) =>
        rewards.applyCampaignRewardTender(client, {
          businessId: biz.id, locationId: biz.locationId, orderId, customerId, amountRial: 90_000,
        }),
      ),
    ).rejects.toMatchObject({ code: "reward_tender_conflict", status: 409 });

    const { rows } = await db.query<{ spent: string; events: string; redemptions: string }>(
      `SELECT (SELECT COALESCE(SUM(redeemed_rial),0)::text FROM growth_reward_entitlements) AS spent,
              (SELECT count(*)::text FROM growth_reward_events
                WHERE event_type = 'redeemed' AND reason = 'pos_sale_tender') AS events,
              (SELECT count(*)::text FROM growth_reward_redemptions WHERE channel = 'pos_tender') AS redemptions`,
    );
    expect(rows[0]).toEqual({ spent: "60000", events: "1", redemptions: "1" });
  });

  it("refuses a spend the wallet cannot cover and writes nothing", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    const orderId = await openOrder(customerId, 400_000);
    await expect(
      dbLib.withTenantTransaction(biz.id, (client) =>
        rewards.applyCampaignRewardTender(client, {
          businessId: biz.id, locationId: biz.locationId, orderId, customerId, amountRial: 150_000,
        }),
      ),
    ).rejects.toMatchObject({ code: "reward_balance_insufficient", status: 409, details: { availableRial: 100_000 } });

    const { rows } = await db.query<{ redemptions: string; spent: string }>(
      `SELECT (SELECT count(*)::text FROM growth_reward_redemptions) AS redemptions,
              (SELECT COALESCE(SUM(redeemed_rial),0)::text FROM growth_reward_entitlements) AS spent`,
    );
    expect(rows[0]).toEqual({ redemptions: "0", spent: "0" });
  });

  it("does not earn a reward on the reward it just spent", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);

    // 400 000 bill paid 100 000 reward + 300 000 cash. Only the money is a sale
    // the campaign pays on, or spending a reward would mint another one.
    await payBillWithReward(customerId, 400_000, 100_000);
    const result = await sweep(campaign.id);
    expect(result.grantedRial).toBe(30_000);
  });
});

describe("campaign dry run against the ledger", () => {
  /**
   * The preview and the sweep decide the same two facts about a sale: what money
   * it actually took, and when its reward becomes spendable. They read it in
   * different places — `loadSimulationSales` builds the sale in TypeScript, the
   * sweep's candidate query in SQL — so this pins one bill, paid partly with the
   * campaign's own cashback tender, through both and requires that they agree.
   */
  it("reads the sale the sweep reads — same net paid, same availability instant", async () => {
    await db.query(
      "UPDATE locations SET timezone = 'Asia/Tehran', business_day_start_minutes = 0 WHERE id = $1",
      [biz.locationId],
    );
    const campaign = await activeCampaign({ holdDays: 3 });
    const customerId = await customer();
    const settledAt = await databaseNow();

    // 1 000 000 of money earns 100 000, held for three business days.
    const firstOrderId = await settledOrder(customerId, 1_000_000, settledAt);
    await sweep(campaign.id, new Date(settledAt.getTime() + 1_000));
    const { rows: first } = await db.query<{ available_at: Date }>(
      "SELECT available_at FROM growth_reward_entitlements WHERE campaign_id = $1 AND order_id = $2",
      [campaign.id, firstOrderId],
    );

    // The hold ends, so the reward is spendable and the till can put it on a bill.
    const releasedAt = new Date(first[0].available_at.getTime() + 1_000);
    expect((await sweep(campaign.id, releasedAt)).released).toBe(1);

    // A 400 000 bill: 100 000 of it paid with the campaign's cashback tender,
    // 300 000 in cash — settled a minute into the business day the hold ended on.
    const billAt = new Date(releasedAt.getTime() + 60_000);
    const { orderId: billOrderId } = await payBillWithReward(customerId, 400_000, 100_000, billAt);

    const billSweep = await sweep(campaign.id, new Date(billAt.getTime() + 1_000));
    expect(billSweep).toMatchObject({ granted: 1, grantedRial: 30_000 });

    const { rows: positions } = await db.query<{ order_id: string; earned: string; available_at: Date; status: string }>(
      `SELECT order_id, earned_rial::text AS earned, available_at, status
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    const bill = positions.find((row) => row.order_id === billOrderId)!;
    // 400 000 passed over the counter, but only 300 000 of it was money: the
    // 100 000 of reward spent on the bill is not, so the sweep paid 30 000.
    // Counting the tender would have promised 40 000.
    expect(bill).toMatchObject({ earned: "30000", status: "pending" });

    const previewAt = (asOf: Date) => builder.simulateSavedCampaign(biz.id, campaign.id, { asOf });

    // One millisecond before the instant the sweep wrote, the preview still
    // holds the bill's reward back…
    const before = await previewAt(new Date(bill.available_at.getTime() - 1));
    expect(before.result).toMatchObject({ exposureRial: 130_000, availableRial: 100_000, pendingRial: 30_000 });
    expect(before.result.outcomes.find((row) => row.orderId === billOrderId)).toMatchObject({
      rewardRial: 30_000,
      reason: null,
    });

    // …and at that exact instant the preview releases it, as the sweep does.
    const at = await previewAt(bill.available_at);
    expect(at.result).toMatchObject({ exposureRial: 130_000, availableRial: 130_000, pendingRial: 0 });
    expect(at.result.outcomes.find((row) => row.orderId === billOrderId)).toMatchObject({ rewardRial: 30_000 });
    expect((await sweep(campaign.id, bill.available_at)).released).toBe(1);

    const { rows: released } = await db.query<{ status: string }>(
      "SELECT status FROM growth_reward_entitlements WHERE campaign_id = $1 AND order_id = $2",
      [campaign.id, billOrderId],
    );
    expect(released[0].status).toBe("available");
  });
});

describe("refunding a bill paid with the reward", () => {
  async function restore(orderId: string) {
    return dbLib.withTenantTransaction(biz.id, (client) =>
      rewards.restoreCampaignRewardTenders(client, { businessId: biz.id, orderId }),
    );
  }

  async function rewardPaidBill(customerId: string) {
    const campaign = await activeCampaign();
    await settledOrder(customerId, 1_000_000);
    await sweep(campaign.id);
    // A 400 000 bill, 100 000 of it paid from the reward: the same path the
    // checkout takes, including the sale entry that debits 2445.
    const { orderId } = await payBillWithReward(customerId, 400_000, 100_000);
    return { campaign, orderId };
  }

  it("gives the reward back to the wallet instead of paying it out in cash", async () => {
    const customerId = await customer();
    const { orderId, campaign } = await rewardPaidBill(customerId);

    // The return refunds the money it collected (300 000), recorded as a
    // negative tender exactly like `createCustomerReturn` writes it.
    await db.query(
      `INSERT INTO payments (location_id, order_id, method, amount, reference, settlement_seq)
       VALUES ($1, $2, 'cash', -300000, 'customer-return:test', 3)`,
      [biz.locationId, orderId],
    );

    const first = await restore(orderId);
    expect(first.restoredRial).toBe(100_000);
    expect(first.entryId).not.toBeNull();

    // The value is spendable again, and the reward it came from is not reversed
    // (that would take back a reward the customer has now been given twice).
    const { rows: position } = await db.query<{ redeemed: string; reversed: string; status: string }>(
      `SELECT redeemed_rial::text AS redeemed, reversed_rial::text AS reversed, status
         FROM growth_reward_entitlements WHERE campaign_id = $1`,
      [campaign.id],
    );
    expect(position[0]).toEqual({ redeemed: "0", reversed: "0", status: "available" });
    const wallet = await rewards.campaignRewardWallet(biz.id, customerId);
    expect(wallet.spendableRial).toBe(100_000);

    // Contra-revenue against the reward liability: the customer got value back,
    // not money, so the cash drawer is untouched by this leg.
    expect(await postedLines("growth_cashback_tender")).toEqual([
      { code: "2445", debit: "0", credit: "100000" },
      { code: "4400", debit: "100000", credit: "0" },
    ]);

    // A replayed return, or the sweep running again, restores nothing more.
    expect((await restore(orderId)).restoredRial).toBe(0);
    await sweep(campaign.id);
    expect(await postedLines("growth_cashback_tender")).toHaveLength(2);
  });

  it("keeps the liability summary equal to the wallet and to the 2445 balance", async () => {
    const customerId = await customer();
    const { orderId } = await rewardPaidBill(customerId);

    // Before the return the sale has already spent the reward: nothing is owed.
    expect(await rewards.cashbackLiabilitySummary(biz.id)).toEqual({
      earnedRial: 100_000,
      redeemedRial: 100_000,
      restoredRial: 0,
      reversedRial: 0,
      expiredRial: 0,
      outstandingRial: 0,
    });

    // The customer returns the whole bill: 300 000 of money comes back, and the
    // 100 000 of reward goes back to their wallet.
    await db.query(
      `INSERT INTO payments (location_id, order_id, method, amount, reference, settlement_seq)
       VALUES ($1, $2, 'cash', -300000, 'customer-return:test', 3)`,
      [biz.locationId, orderId],
    );
    expect((await restore(orderId)).restoredRial).toBe(100_000);

    const summary = await rewards.cashbackLiabilitySummary(biz.id);
    // The summary used to drop `restored`, so it reported 0 here while the
    // wallet — correctly — held 100 000 the business still owes.
    expect(summary).toEqual({
      earnedRial: 100_000,
      redeemedRial: 100_000,
      restoredRial: 100_000,
      reversedRial: 0,
      expiredRial: 0,
      outstandingRial: 100_000,
    });

    const wallet = await rewards.campaignRewardWallet(biz.id, customerId);
    expect(summary.outstandingRial).toBe(wallet.spendableRial + wallet.pendingRial);

    // …and that is the balance the books actually carry on the liability.
    const { rows: account } = await db.query<{ balance: string }>(
      `SELECT (COALESCE(SUM(jl.credit), 0) - COALESCE(SUM(jl.debit), 0))::text AS balance
         FROM journal_lines jl
         JOIN accounts a ON a.id = jl.account_id
        WHERE a.business_id = $1 AND a.code = '2445'`,
      [biz.id],
    );
    expect(Number(account[0].balance)).toBe(summary.outstandingRial);
  });

  it("leaves the reward portion out of the cash a return may refund", async () => {
    const customerId = await customer();
    const { orderId } = await rewardPaidBill(customerId);

    // The capacity the return service derives: real tenders only, so a full
    // return of a 400 000 bill can refund 300 000 — the reward slice is restored
    // to the wallet, never paid twice.
    const { rows } = await db.query<{ real_tender: string; cashback_tender: string }>(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE method NOT IN ('credit', 'cashback')), 0)::text AS real_tender,
              COALESCE(SUM(amount) FILTER (WHERE method = 'cashback'), 0)::text AS cashback_tender
         FROM payments WHERE order_id = $1`,
      [orderId],
    );
    expect(rows[0]).toEqual({ real_tender: "300000", cashback_tender: "100000" });
    expect(
      calculateRefundCapacity({
        orderTotalRial: "400000",
        previouslyRefundedRial: "0",
        netNonCreditTenderRial: rows[0].real_tender,
      }).remainingRefundRial,
    ).toBe("300000");
  });
});

describe("campaign lifecycle", () => {
  it("refuses to activate a campaign that has not been approved", async () => {
    const created = await builder.createCampaign(biz.id, null, { name: "پیش‌نویس", definition: definition() });
    await expect(builder.transitionCampaign(biz.id, null, created.id, "activate")).rejects.toMatchObject({
      code: "campaign_not_approved",
      status: 409,
    });
  });

  it("locks the rules on submit and refuses later draft edits", async () => {
    const created = await builder.createCampaign(biz.id, null, { name: "قفل", definition: definition() });
    await builder.transitionCampaign(biz.id, null, created.id, "submit");
    await expect(
      builder.saveCampaignDraft(biz.id, null, created.id, { name: "تغییر" }),
    ).rejects.toMatchObject({ code: "campaign_not_editable", status: 409 });
  });

  it("pauses a running campaign so it stops granting", async () => {
    const campaign = await activeCampaign();
    const customerId = await customer();
    await settledOrder(customerId, 1_000_000);
    await builder.transitionCampaign(biz.id, null, campaign.id, "pause");

    const result = await sweep(campaign.id);
    expect(result.granted).toBe(0);
  });
});
