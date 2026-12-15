/**
 * Hierarchical General Ledger & Subsidiary Ledger reporting (issue #1319).
 *
 * Proves the direct/consolidated contract against a real Postgres with a
 * synthetic four-level chart:
 *
 *  - a parent's consolidated figures include its own direct postings plus
 *    every descendant recursively, each once; a leaf is identical in both
 *    scopes; archived descendants with history stay traceable;
 *  - trial-balance totals use one non-overlapping set and reconcile; contra
 *    accounts use their effective normal side;
 *  - account statements are exact BIGINT strings (no Number conversion), keep
 *    opening + period = closing across bounded/unbounded/empty ranges, and
 *    expose voucher number, multi-counterpart accounts, party, branch, project,
 *    dimensions, foreign currency snapshot and linked financial account;
 *  - branch/project/dimension filters apply consistently; tenant isolation and
 *    cross-tenant branch/project refusal hold.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let ledgerReports: typeof import("../src/lib/ledger-reports-service");
let reportsService: typeof import("../src/lib/reports-service");

const biz = { id: "", user: "", location1: "", location2: "", partyCustomer: "", partySupplier: "", project1: "", project2: "", cc1: "", cc2: "", financialAccount: "", exchangeRate: "" };
const other = { id: "", account: "" };
const acct: Record<string, string> = {};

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
  databaseName = `pos_gl_hierarchy_${randomUUID().replaceAll("-", "")}`;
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
  ledgerReports = await import("../src/lib/ledger-reports-service");
  reportsService = await import("../src/lib/reports-service");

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

beforeEach(async () => {
  await db.query("DELETE FROM fx_settlement_applications");
  await db.query("DELETE FROM journal_lines");
  await db.query("DELETE FROM journal_entries");
  await db.query("DELETE FROM financial_accounts");
  await db.query("DELETE FROM accounting_dimension_values");
  await db.query("DELETE FROM accounting_dimension_settings");
  await db.query("DELETE FROM ai_projects");
  await db.query("DELETE FROM parties");
  await db.query("DELETE FROM locations");
  await db.query("DELETE FROM accounts");
  await db.query("DELETE FROM businesses");

  const bizRow = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ('هدایت‌یافته', $1) RETURNING id",
    [`gl-${randomUUID().slice(0, 8)}`],
  );
  biz.id = bizRow.rows[0].id;
  biz.user = (
    await db.query<{ id: string }>(
      `INSERT INTO users (business_id, role, full_name, pin_hash) VALUES ($1, 'owner', 'Owner', 'x') RETURNING id`,
      [biz.id],
    )
  ).rows[0].id;

  const locs = await db.query<{ id: string; name: string }>(
    `INSERT INTO locations (business_id, name, timezone, is_active)
     VALUES ($1, 'شعبه مرکزی', 'Asia/Tehran', true), ($1, 'شعبه دوم', 'Asia/Tehran', true)
     RETURNING id, name`,
    [biz.id],
  );
  biz.location1 = locs.rows.find((l) => l.name === "شعبه مرکزی")!.id;
  biz.location2 = locs.rows.find((l) => l.name === "شعبه دوم")!.id;

  const parties = await db.query<{ id: string; role: string }>(
    `INSERT INTO parties (business_id, name, role, roles)
     VALUES ($1, 'مشتری نمونه', 'customer', ARRAY['customer']), ($1, 'تأمین‌کننده نمونه', 'supplier', ARRAY['supplier'])
     RETURNING id, role`,
    [biz.id],
  );
  biz.partyCustomer = parties.rows.find((p) => p.role === "customer")!.id;
  biz.partySupplier = parties.rows.find((p) => p.role === "supplier")!.id;

  const projects = await db.query<{ id: string; name: string }>(
    `INSERT INTO ai_projects (business_id, name, created_by, owner_user_id)
     VALUES ($1, 'پروژه الف', $2::text, $2::uuid), ($1, 'پروژه ب', $2::text, $2::uuid)
     RETURNING id, name`,
    [biz.id, biz.user],
  );
  biz.project1 = projects.rows.find((p) => p.name === "پروژه الف")!.id;
  biz.project2 = projects.rows.find((p) => p.name === "پروژه ب")!.id;

  const dims = await db.query<{ id: string; code: string }>(
    `INSERT INTO accounting_dimension_values (business_id, kind, code, name, is_active)
     VALUES ($1, 'cost_center', 'CC-1', 'مرکز فروش', true), ($1, 'cost_center', 'CC-2', 'مرکز اداری', true)
     RETURNING id, code`,
    [biz.id],
  );
  biz.cc1 = dims.rows.find((d) => d.code === "CC-1")!.id;
  biz.cc2 = dims.rows.find((d) => d.code === "CC-2")!.id;

  const accounts = await db.query<{ id: string; code: string }>(
    `INSERT INTO accounts (business_id, code, name, type, level, is_active, is_contra)
     VALUES
       ($1, '1000', 'دارایی‌ها', 'asset', 'group', true, false),
       ($1, '1100', 'دارایی‌های جاری', 'asset', 'kol', true, false),
       ($1, '1110', 'صندوق‌ها', 'asset', 'moein', true, false),
       ($1, '1111', 'صندوق شعبه مرکزی', 'asset', 'tafsili', true, false),
       ($1, '1112', 'صندوق شعبه دوم', 'asset', 'tafsili', true, false),
       ($1, '1120', 'صندوق بایگانی', 'asset', 'tafsili', false, false),
       ($1, '1190', 'ذخیره کاهش وجه', 'asset', 'moein', true, true),
       ($1, '4100', 'درآمد فروش', 'revenue', 'kol', true, false),
       ($1, '5300', 'هزینه اداری', 'expense', 'kol', true, false)
     RETURNING id, code`,
    [biz.id],
  );
  for (const row of accounts.rows) acct[row.code] = row.id;
  const parentCode: Record<string, string | null> = {
    "1000": null,
    "1100": "1000",
    "1110": "1100",
    "1111": "1110",
    "1112": "1110",
    "1120": "1100",
    "1190": "1100",
    "4100": null,
    "5300": null,
  };
  for (const [code, parent] of Object.entries(parentCode)) {
    if (!parent) continue;
    await db.query("UPDATE accounts SET parent_id = $1 WHERE id = $2", [acct[parent], acct[code]]);
  }

  biz.financialAccount = (
    await db.query<{ id: string }>(
      `INSERT INTO financial_accounts (business_id, location_id, kind, name, gl_account_id, currency_code)
       VALUES ($1, $2, 'cash', 'صندوق مرکزی', $3, 'IRR') RETURNING id`,
      [biz.id, biz.location1, acct["1111"]],
    )
  ).rows[0].id;

  biz.exchangeRate = (
    await db.query<{ id: string }>(
      `INSERT INTO exchange_rates (business_id, currency_code, rate, effective_from, created_by)
       VALUES ($1, 'USD', 6000, '2025-01-01T00:00:00Z', $2) RETURNING id`,
      [biz.id, biz.user],
    )
  ).rows[0].id;

  // A second tenant with its own account and posting — never visible to biz A.
  other.id = (
    await db.query<{ id: string }>(
      "INSERT INTO businesses (name, slug) VALUES ('دیگری', $1) RETURNING id",
      [`other-${randomUUID().slice(0, 8)}`],
    )
  ).rows[0].id;
  other.account = (
    await db.query<{ id: string }>(
      `INSERT INTO accounts (business_id, code, name, type, level) VALUES ($1, '1110', 'صندوق دیگری', 'asset', 'moein') RETURNING id`,
      [other.id],
    )
  ).rows[0].id;
  await postEntry({
    businessId: other.id,
    date: "2026-03-05",
    memo: "سند تنانت دیگر",
    lines: [
      { accountId: other.account, debit: "777000" },
      { accountId: (await db.query<{ id: string }>(
        `INSERT INTO accounts (business_id, code, name, type, level) VALUES ($1, '4100', 'درآمد', 'revenue', 'kol') RETURNING id`,
        [other.id],
      )).rows[0].id, credit: "777000" },
    ],
  });
});

interface EntryLine {
  accountId: string;
  debit?: string;
  credit?: string;
  foreignDebit?: string;
  foreignCredit?: string;
  partyId?: string;
  costCenterId?: string;
  financialAccountId?: string;
}

async function postEntry(input: {
  businessId?: string;
  date: string;
  memo: string;
  sourceType?: string;
  locationId?: string | null;
  projectId?: string | null;
  voucherNumber?: string | null;
  voucherReference?: string | null;
  currencyCode?: string | null;
  exchangeRateId?: string | null;
  exchangeRate?: string | null;
  lines: EntryLine[];
}): Promise<string> {
  const businessId = input.businessId ?? biz.id;
  const entry = await db.query<{ id: string }>(
    `INSERT INTO journal_entries
       (business_id, location_id, entry_date, memo, source_type, created_by, project_id,
        voucher_number, voucher_reference, currency_code, base_currency_code,
        exchange_rate_id, exchange_rate, rounding_version)
     VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,'IRR',$11,$12,$13)
     RETURNING id`,
    [
      businessId,
      input.locationId ?? null,
      input.date,
      input.memo,
      input.sourceType ?? "manual",
      biz.user,
      input.projectId ?? null,
      input.voucherNumber ?? null,
      input.voucherReference ?? null,
      input.currencyCode ?? null,
      input.exchangeRateId ?? null,
      input.exchangeRate ?? null,
      input.currencyCode ? 1 : null,
    ],
  );
  const values: unknown[] = [entry.rows[0].id];
  const rowsSql = input.lines.map((line, index) => {
    const base = 1 + index * 8;
    values.push(
      line.accountId,
      line.debit ?? "0",
      line.credit ?? "0",
      line.foreignDebit ?? "0",
      line.foreignCredit ?? "0",
      line.partyId ?? null,
      line.costCenterId ?? null,
      line.financialAccountId ?? null,
    );
    return `($1, $${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`;
  });
  // Both lines land in one INSERT statement so the deferred foreign-balance
  // trigger sees the complete document.
  await db.query(
    `INSERT INTO journal_lines
       (entry_id, account_id, debit, credit, foreign_debit, foreign_credit,
        party_id, cost_center_id, financial_account_id)
     VALUES ${rowsSql.join(", ")}`,
    values,
  );
  return entry.rows[0].id;
}

async function seedReportingBook() {
  // Opening balance before March on the central till.
  await postEntry({
    date: "2026-02-10",
    memo: "مانده ورودی",
    lines: [
      { accountId: acct["1111"], debit: "50000000" },
      { accountId: acct["4100"], credit: "50000000" },
    ],
  });
  // Main March sale with full attribution metadata on the central till line.
  await postEntry({
    date: "2026-03-05",
    memo: "فروش نقدی",
    sourceType: "order",
    locationId: biz.location1,
    projectId: biz.project1,
    voucherNumber: "RJ-1405-000042",
    voucherReference: "OLD-9",
    lines: [
      {
        accountId: acct["1111"],
        debit: "100000000",
        partyId: biz.partyCustomer,
        costCenterId: biz.cc1,
        financialAccountId: biz.financialAccount,
      },
      { accountId: acct["4100"], credit: "100000000", partyId: biz.partyCustomer },
    ],
  });
  // Direct posting on the moein parent (not a leaf) — included once in the
  // parent's consolidated figure.
  await postEntry({
    date: "2026-03-06",
    memo: "فروش صندوق‌ها",
    locationId: biz.location1,
    lines: [
      { accountId: acct["1110"], debit: "20000000" },
      { accountId: acct["4100"], credit: "20000000" },
    ],
  });
  // Second leaf.
  await postEntry({
    date: "2026-03-07",
    memo: "فروش شعبه دوم",
    locationId: biz.location2,
    lines: [
      { accountId: acct["1112"], debit: "30000000" },
      { accountId: acct["4100"], credit: "30000000" },
    ],
  });
  // Archived descendant with historical postings.
  await postEntry({
    date: "2026-03-08",
    memo: "فروش صندوق بایگانی",
    locationId: biz.location1,
    lines: [
      { accountId: acct["1120"], debit: "7000000" },
      { accountId: acct["4100"], credit: "7000000" },
    ],
  });
  // Multi-line voucher — two debit accounts and one credit account, so the
  // central-till line has two counterpart accounts.
  await postEntry({
    date: "2026-03-09",
    memo: "فروش چندردیفی",
    locationId: biz.location1,
    lines: [
      { accountId: acct["1111"], debit: "5000000" },
      { accountId: acct["1112"], debit: "3000000" },
      { accountId: acct["4100"], credit: "8000000" },
    ],
  });
  // Contra-asset account (credit normal side) — credit balance reduces assets.
  await postEntry({
    date: "2026-03-10",
    memo: "ذخیره کاهش",
    locationId: biz.location1,
    lines: [
      { accountId: acct["5300"], debit: "15000000" },
      { accountId: acct["1190"], credit: "15000000" },
    ],
  });
  // Foreign-currency voucher with rate snapshot and foreign amounts.
  await postEntry({
    date: "2026-03-11",
    memo: "فروش ارزی",
    locationId: biz.location1,
    currencyCode: "USD",
    exchangeRateId: biz.exchangeRate,
    exchangeRate: "6000",
    lines: [
      { accountId: acct["1111"], debit: "60000000", foreignDebit: "10000", partyId: biz.partyCustomer },
      { accountId: acct["4100"], credit: "60000000", foreignCredit: "10000", partyId: biz.partyCustomer },
    ],
  });
  // Amount above Number.MAX_SAFE_INTEGER.
  await postEntry({
    date: "2026-03-12",
    memo: "مبلغ بزرگ",
    locationId: biz.location1,
    lines: [
      { accountId: acct["1111"], debit: "9007199254740993" },
      { accountId: acct["4100"], credit: "9007199254740993" },
    ],
  });
  // Branch/project/dimension filtered entry.
  await postEntry({
    date: "2026-03-13",
    memo: "پروژه ب شعبه دوم",
    locationId: biz.location2,
    projectId: biz.project2,
    lines: [
      { accountId: acct["1111"], debit: "13000000", costCenterId: biz.cc2 },
      { accountId: acct["4100"], credit: "13000000" },
    ],
  });
}

describe("direct and consolidated trial balance", () => {
  it("rolls a parent's own postings plus every descendant once, leaves leaves identical, and keeps totals non-overlapping", async () => {
    await seedReportingBook();

    const direct = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "direct",
    });
    const consolidated = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
    });
    expect(direct.scope).toBe("direct");
    expect(consolidated.scope).toBe("consolidated");
    expect(consolidated.totalsBasis).toBe("direct-rows");

    const row = (report: typeof direct, code: string) => report.accounts.find((r) => r.code === code)!;
    // 1110 direct = own 20,000,000 only; its consolidated subtree is
    // 1110 + 1111 + 1112. 1120 and 1190 are siblings under 1100.
    expect(row(direct, "1110").periodDebit).toBe("20000000");
    const expected1110Period =
      BigInt("20000000") +
      (BigInt("100000000") + BigInt("5000000") + BigInt("60000000") + BigInt("9007199254740993") + BigInt("13000000")) +
      (BigInt("30000000") + BigInt("3000000"));
    expect(consolidated.accounts.find((r) => r.code === "1110")!.periodDebit).toBe(expected1110Period.toString());
    // 1110 consolidated opening = 1111's 50M February opening.
    expect(consolidated.accounts.find((r) => r.code === "1110")!.openingDebit).toBe("50000000");
    // Archived descendant 1120 with history is included in its parent 1100's roll-up.
    const consolidated1100 = consolidated.accounts.find((r) => r.code === "1100")!;
    expect(consolidated1100.periodDebit).toBe(
      (expected1110Period + BigInt("7000000")).toString(),
    );
    // 1190 contra: credit normal; row normalBalance flips from asset debit to credit.
    const contra = consolidated.accounts.find((r) => r.code === "1190")!;
    expect(contra.normalBalance).toBe("credit");
    expect(contra.closingCredit).toBe("15000000");

    // Leaf identical in both scopes.
    for (const code of ["1111", "1112", "1120", "1190"]) {
      const d = direct.accounts.find((r) => r.code === code)!;
      const c = consolidated.accounts.find((r) => r.code === code)!;
      expect([d.openingDebit, d.openingCredit, d.periodDebit, d.periodCredit, d.closingDebit, d.closingCredit])
        .toEqual([c.openingDebit, c.openingCredit, c.periodDebit, c.periodCredit, c.closingDebit, c.closingCredit]);
    }

    // Totals are the same non-overlapping ledger total in both scopes and balance.
    expect(consolidated.totals).toEqual(direct.totals);
    expect(consolidated.totals.closingDebit).toBe(consolidated.totals.closingCredit);
    expect(consolidated.trialBalanceBalanced).toBe(true);
    // Every consolidated parent row carries its own direct figures for non-overlap.
    expect(consolidated1100.direct?.periodDebit).toBe("0");
  });

  it("reports an empty period consistently (opening = closing, no movement)", async () => {
    await seedReportingBook();
    const consolidated = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-04-01",
      dateTo: "2026-04-30",
      scope: "consolidated",
    });
    const account = consolidated.accounts.find((r) => r.code === "1110")!;
    expect(account.periodDebit).toBe("0");
    expect(account.periodCredit).toBe("0");
    expect(account.openingDebit).toBe(account.closingDebit);
    expect(consolidated.totals.closingDebit).toBe(consolidated.totals.closingCredit);
  });

  it("applies branch, project and dimension filters to the same lines", async () => {
    await seedReportingBook();
    const branch2 = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
      locationId: biz.location2,
    });
    const row1110 = branch2.accounts.find((r) => r.code === "1110")!;
    // Location 2 has the 1112 sale (30M) and the 1111 project-B/cost-centre-2
    // sale (13M); the multi-line voucher is location 1.
    expect(row1110.periodDebit).toBe("43000000");

    const project2 = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
      projectId: biz.project2,
    });
    expect(project2.accounts.find((r) => r.code === "1110")!.periodDebit).toBe("13000000");

    const cc2 = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
      dimension: { kind: "cost_center", valueId: biz.cc2 },
    });
    expect(cc2.accounts.find((r) => r.code === "1110")!.periodDebit).toBe("13000000");
  });
});

describe("hierarchical account statement", () => {
  it("direct vs consolidated: parent includes self + descendants; leaf results are identical", async () => {
    await seedReportingBook();
    const filters = { dateFrom: "2026-03-01", dateTo: "2026-03-31" };
    const direct = await reportsService.getAccountStatement(biz.id, acct["1110"], { ...filters, scope: "direct" });
    const consolidated = await reportsService.getAccountStatement(biz.id, acct["1110"], { ...filters, scope: "consolidated" });
    expect(direct).not.toBeNull();
    expect(consolidated).not.toBeNull();
    expect(direct!.scope).toBe("direct");
    expect(consolidated!.scope).toBe("consolidated");
    expect(direct!.periodDebit).toBe("20000000");
    expect(consolidated!.openingBalance).toBe("50000000");
    expect(consolidated!.lines.every((l) => l.accountCode === "1110" || l.accountCode === "1111" || l.accountCode === "1112")).toBe(true);
    expect(consolidated!.descendants.map((d) => d.code)).toEqual(["1111", "1112"]);
    // Opening + period movement = closing.
    expect(
      (BigInt(consolidated!.openingBalance) + BigInt(consolidated!.periodDebit) - BigInt(consolidated!.periodCredit)).toString(),
    ).toBe(consolidated!.closingBalance);
    // Running balance ends at closing.
    expect(consolidated!.lines.at(-1)?.balance).toBe(consolidated!.closingBalance);
    expect(consolidated!.path.map((p) => p.code)).toEqual(["1000", "1100", "1110"]);

    const leafDirect = await reportsService.getAccountStatement(biz.id, acct["1111"], { ...filters, scope: "direct" });
    const leafConsolidated = await reportsService.getAccountStatement(biz.id, acct["1111"], { ...filters, scope: "consolidated" });
    expect(leafConsolidated!.openingBalance).toBe(leafDirect!.openingBalance);
    expect(leafConsolidated!.periodDebit).toBe(leafDirect!.periodDebit);
    expect(leafConsolidated!.periodCredit).toBe(leafDirect!.periodCredit);
    expect(leafConsolidated!.closingBalance).toBe(leafDirect!.closingBalance);
    expect(leafConsolidated!.lines).toEqual(leafDirect!.lines);
    // An archived descendant's history remains traceable through its parent.
    const archived = await reportsService.getAccountStatement(biz.id, acct["1120"], { ...filters });
    expect(archived!.lines).toHaveLength(1);
    const parent = await reportsService.getAccountStatement(biz.id, acct["1100"], { ...filters, scope: "consolidated" });
    expect(parent!.lines.some((l) => l.accountCode === "1120")).toBe(true);
  });

  it("keeps BIGINT amounts exact and exposes every canonical attribution field", async () => {
    await seedReportingBook();
    const statement = await reportsService.getAccountStatement(
      biz.id,
      acct["1111"],
      { dateFrom: "2026-03-01", dateTo: "2026-03-31", scope: "direct" },
    );
    expect(statement).not.toBeNull();
    expect(statement!.openingBalance).toBe("50000000");
    expect(statement!.closingBalance).toBe(
      (
        BigInt("50000000") +
        BigInt("100000000") + BigInt("5000000") + BigInt("60000000") + BigInt("9007199254740993") + BigInt("13000000")
      ).toString(),
    );
    // Chronological ordering is deterministic and non-decreasing.
    const dates = statement!.lines.map((l) => l.date);
    expect(dates).toEqual([...dates].sort());

    const sale = statement!.lines.find((l) => l.voucherNumber === "RJ-1405-000042")!;
    expect(sale.voucherReference).toBe("OLD-9");
    expect(sale.sourceType).toBe("order");
    expect(sale.counterparts.map((c) => c.code)).toEqual(["4100"]);
    expect(sale.party).toEqual({ id: biz.partyCustomer, name: "مشتری نمونه", roles: ["customer"] });
    expect(sale.location).toEqual({ id: biz.location1, name: "شعبه مرکزی" });
    expect(sale.project).toEqual({ id: biz.project1, name: "پروژه الف" });
    expect(sale.dimensions).toEqual([
      { kind: "cost_center", valueId: biz.cc1, code: "CC-1", name: "مرکز فروش", isActive: true },
    ]);
    expect(sale.financialAccount).toMatchObject({ id: biz.financialAccount, name: "صندوق مرکزی", kind: "cash" });
    expect(sale.debit).toBe("100000000");

    // Multi-counterpart voucher: the central-till line names both 1112 and 4100.
    const multi = statement!.lines.find((l) => l.memo === "فروش چندردیفی" && l.accountCode === "1111")!;
    expect(multi.counterparts.map((c) => c.code).sort()).toEqual(["1112", "4100"]);
    expect(multi.counterparts.every((c) => c.accountId !== acct["1111"])).toBe(true);

    // Foreign-currency snapshot preserved alongside the exact base amount.
    const foreign = statement!.lines.find((l) => l.memo === "فروش ارزی")!;
    expect(foreign.foreign).toEqual({
      currencyCode: "USD",
      exchangeRate: "6000",
      debit: "10000",
      credit: "0",
    });
    expect(foreign.debit).toBe("60000000");

    // Large amount survives exactly through the API shape.
    const huge = statement!.lines.find((l) => l.debit === "9007199254740993");
    expect(huge).toBeTruthy();
    expect(statement!.linkedFinancialAccounts).toEqual([
      { id: biz.financialAccount, name: "صندوق مرکزی", kind: "cash", isActive: true },
    ]);
  });

  it("uses the effective normal side for contra accounts and supports branch/project/dimension filters", async () => {
    await seedReportingBook();
    const contra = await reportsService.getAccountStatement(biz.id, acct["1190"], {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
    });
    expect(contra!.isContra).toBe(true);
    expect(contra!.normalBalance).toBe("credit");
    expect(contra!.openingBalance).toBe("0");
    expect(contra!.closingBalance).toBe("15000000");
    expect(contra!.lines[0].balance).toBe("15000000");
    expect(contra!.lines[0].credit).toBe("15000000");

    const branch2 = await reportsService.getAccountStatement(biz.id, acct["1111"], {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      locationId: biz.location2,
    });
    expect(branch2!.periodDebit).toBe("13000000");
    expect(branch2!.openingBalance).toBe("0"); // opening entry was at branch 1
    expect(branch2!.closingBalance).toBe("13000000");

    const project2 = await reportsService.getAccountStatement(biz.id, acct["1111"], {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      projectId: biz.project2,
    });
    expect(project2!.lines.every((l) => l.project?.id === biz.project2)).toBe(true);
    expect(project2!.periodDebit).toBe("13000000");

    const cc2 = await reportsService.getAccountStatement(
      biz.id,
      acct["1111"],
      { dateFrom: "2026-03-01", dateTo: "2026-03-31" },
      { kind: "cost_center", valueId: biz.cc2 },
    );
    expect(cc2!.periodDebit).toBe("13000000");
    expect(cc2!.lines).toHaveLength(1);
  });

  it("rejects a cross-tenant account, project and location and never mixes another tenant's postings", async () => {
    await seedReportingBook();
    expect(await reportsService.getAccountStatement(biz.id, other.account)).toBeNull();
    await expect(
      ledgerReports.getTrialBalance(biz.id, { asOf: "2026-03-31", projectId: randomUUID() }),
    ).rejects.toThrow("invalid_project");
    await expect(
      ledgerReports.getTrialBalance(biz.id, { asOf: "2026-03-31", locationId: randomUUID() }),
    ).rejects.toThrow("invalid_location");

    const consolidate = await reportsService.getAccountStatement(biz.id, acct["1100"], {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
    });
    expect(consolidate!.lines.every((l) => l.accountCode !== "1110" || l.accountName !== "صندوق دیگری")).toBe(true);
    // The other tenant's 777,000 never appears in this business's 1110.
    const otherCheck = await ledgerReports.getTrialBalance(biz.id, {
      dateFrom: "2026-03-01",
      dateTo: "2026-03-31",
      scope: "consolidated",
    });
    expect(otherCheck.accounts.find((r) => r.code === "1110")!.periodDebit).not.toContain("777000");
  });
});
