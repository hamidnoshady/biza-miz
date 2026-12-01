/**
 * The executable half of a legacy POS migration, against a real database.
 *
 * The unit acceptance suite proves the readers agree with the source files.
 * This suite proves the *writers* agree with the platform: the same customer
 * split across two rows becomes one party with the non-zero balance, a
 * catalogue without SKUs becomes distinct inventory items plus one service
 * item with an opening movement, and a flat invoice file becomes orders, lines
 * and payments — exactly once, even when the identical file is uploaded again.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) throw new Error("DATABASE_URL is required for database integration tests");

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let importService: typeof import("../src/lib/data-transfer/import-service");
let entities: typeof import("../src/lib/data-transfer/entities");
let reconciliation: typeof import("../src/lib/import-reconciliation/service");
let applyRunner: typeof import("../src/lib/import-reconciliation/apply-runner");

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
  databaseName = `pos_legacy_${randomUUID().replaceAll("-", "")}`;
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
  importService = await import("../src/lib/data-transfer/import-service");
  entities = await import("../src/lib/data-transfer/entities");
  entities.ensureAdaptersRegistered();
  reconciliation = await import("../src/lib/import-reconciliation/service");
  applyRunner = await import("../src/lib/import-reconciliation/apply-runner");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
  const business = await db.query<{ id: string }>(
    `INSERT INTO businesses (name, slug, industry) VALUES ('فروشگاه آزمون', $1, 'watch') RETURNING id`,
    [`legacy-${randomUUID().slice(0, 8)}`],
  );
  biz.id = business.rows[0].id;
  const location = await db.query<{ id: string }>(
    `INSERT INTO locations (business_id, name) VALUES ($1, 'شعبهٔ اصلی') RETURNING id`,
    [biz.id],
  );
  biz.locationId = location.rows[0].id;
}, 240_000);

afterAll(async () => {
  await db?.end();
  await dbLib?.closeDatabasePool();
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
});

beforeEach(async () => {
  for (const table of ["data_import_rows", "data_import_jobs"]) {
    await db.query(`DELETE FROM ${table}`);
  }
  await db.query(`DELETE FROM payments WHERE location_id = $1`, [biz.locationId]);
  await db.query(`DELETE FROM order_items WHERE location_id = $1`, [biz.locationId]);
  await db.query(`DELETE FROM orders WHERE location_id = $1`, [biz.locationId]);
  await db.query(`DELETE FROM stock_movements WHERE location_id = $1`, [biz.locationId]);
  await db.query(`DELETE FROM inventory_items WHERE location_id = $1`, [biz.locationId]);
  await db.query(`DELETE FROM parties WHERE business_id = $1`, [biz.id]);
  await db.query(`DELETE FROM audit_log WHERE business_id = $1`, [biz.id]);
});

async function upload(
  entityKey: string,
  csv: string,
  options: Record<string, unknown> = {},
) {
  return dbLib.withTenant(biz.id, () =>
    importService.createImportJob({
      businessId: biz.id,
      locationId: biz.locationId,
      entityKey,
      fileName: "legacy.csv",
      format: "csv",
      buffer: new TextEncoder().encode(csv).buffer as ArrayBuffer,
      actorUserId: null,
      actorName: "مهاجرت",
      options: { moneyUnit: "toman", duplicateStrategy: "skip", validOnly: true, ...options },
    }),
  );
}

async function run(jobId: string) {
  return dbLib.withTenant(biz.id, () =>
    importService.runImportJob(biz.id, jobId, {
      locationId: biz.locationId,
      actorUserId: null,
      actorName: "مهاجرت",
    }),
  );
}

describe("a legacy POS migration", () => {
  it("imports a customer split across two rows once, fills the zero balance, and never merges a same-phone stranger", async () => {
    const csv = [
      "نام,کد طرف حساب,تلفن,مانده",
      "آرمیتا علیزاده,04538,09368707073,0",
      "آرمیتا علیزاده,06448,09368707073,500000",
      "محمد الهی,06138,09127684595,0",
      "ناشناس,,,0",
    ].join("\n");
    const first = await upload("crm.customers", csv);
    const customerResult = await run(first.job.id);
    expect(customerResult.created).toBe(3);
    expect(customerResult.updated).toBe(1);
    const count = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM parties WHERE business_id = $1`,
      [biz.id],
    );
    expect(count.rows[0].n).toBe("3");
    const balance = await db.query<{ total: string }>(
      `SELECT coalesce(sum((financial_info->>'openingBalanceRial')::bigint), 0)::text AS total
         FROM parties WHERE business_id = $1`,
      [biz.id],
    );
    expect(balance.rows[0].total).toBe("5000000");

    const second = await upload("crm.customers", csv);
    const result = await run(second.job.id);
    expect(result.created).toBe(0);
    const after = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM parties WHERE business_id = $1`,
      [biz.id],
    );
    expect(after.rows[0].n).toBe("3");
  }, 120_000);

  it("imports a catalogue without SKUs, aggregates duplicate rows and records one opening movement per source row", async () => {
    const csv = [
      "ردیف,گروه اصلی,گروه فرعی,نام کالا,موجودی,میانگین خرید,قیمت فروش,آخرین بهای خرید,درصد تخفیف,واحد",
      "1,ساعتMID,پتک,پتک استیل,2,1000,2000,1000,0,",
      "2,ساعتMID,پتک,پتک استیل,3,1000,2000,1000,0,",
      "3,خدمات,خدمات,سرويس,1000000000,0,0,0,0,",
    ].join("\n");
    const first = await upload("inventory.items", csv);
    const result = await run(first.job.id);
    // Two distinct catalogue rows plus the branch's service item.
    expect(result.created).toBe(3);
    const items = await db.query<{ n: string; qty: string; value: string }>(
      `SELECT count(DISTINCT ii.id)::text AS n,
              coalesce(sum(sm.quantity), 0)::text AS qty,
              coalesce(sum(sm.quantity * ii.avg_cost), 0)::text AS value
         FROM inventory_items ii
         LEFT JOIN stock_movements sm ON sm.inventory_item_id = ii.id AND sm.source_type = 'opening'
        WHERE ii.location_id = $1`,
      [biz.locationId],
    );
    expect(items.rows[0].n).toBe("3");
    expect(Number(items.rows[0].qty)).toBe(5);
    expect(Number(items.rows[0].value)).toBe(50_000);

    const second = await upload("inventory.items", csv);
    const replay = await run(second.job.id);
    expect(replay.created).toBe(0);
    const after = await db.query<{ n: string; qty: string }>(
      `SELECT count(DISTINCT ii.id)::text AS n, coalesce(sum(sm.quantity), 0)::text AS qty
         FROM inventory_items ii
         LEFT JOIN stock_movements sm ON sm.inventory_item_id = ii.id AND sm.source_type = 'opening'
        WHERE ii.location_id = $1`,
      [biz.locationId],
    );
    expect(after.rows[0].n).toBe("3");
    expect(Number(after.rows[0].qty)).toBe(5);
  }, 120_000);

  it("stages a legacy catalogue into the anbar table even in a retail trade, and applies it there", async () => {
    const csv = [
      "ردیف,گروه اصلی,گروه فرعی,نام کالا,موجودی,میانگین خرید,قیمت فروش,آخرین بهای خرید,درصد تخفیف,واحد",
      "1,ساعتMID,پتک,پتک استیل,2,1000,2000,1000,0,",
    ].join("\n");
    const first = await upload("inventory.items", csv);
    const staged = await dbLib.withTenant(biz.id, () =>
      importService.stageImportJobToReconciliation(
        biz.id,
        first.job.id,
        { userId: null, name: "مهاجرت" },
        biz.locationId,
      ),
    );
    expect(staged.run.scope).toEqual({
      entityKey: "inventory.items",
      canonicalTable: "inventory_items",
    });

    const actor = { userId: null, name: "مهاجرت" };
    await dbLib.withTenant(biz.id, () =>
      reconciliation.approveSafeBatch(biz.id, staged.runId, actor),
    );
    const applied = await dbLib.withTenant(biz.id, () =>
      applyRunner.applyReconciliationRunWithDomainHandlers({
        businessId: biz.id,
        runId: staged.runId,
        locationId: biz.locationId,
        actor,
      }),
    );
    expect(applied.summary.run.status).toBe("applied");

    const item = await db.query<{
      name: string;
      legacy_code: string;
      group_name: string;
      subgroup_name: string;
      sale_price_rial: string;
      avg_cost: string;
    }>(
      `SELECT name, legacy_code, group_name, subgroup_name,
              sale_price_rial::text AS sale_price_rial, avg_cost::bigint::text AS avg_cost
         FROM inventory_items WHERE location_id = $1`,
      [biz.locationId],
    );
    expect(item.rows).toHaveLength(2);
    const product = item.rows.find((row) => row.name === "پتک استیل");
    expect(product).toMatchObject({
      name: "پتک استیل",
      legacy_code: "1",
      group_name: "ساعتMID",
      subgroup_name: "پتک",
      sale_price_rial: "20000",
      avg_cost: "10000",
    });
    expect(item.rows.some((row) => row.name === "خدمات")).toBe(true);
    const movement = await db.query<{ qty: string }>(
      `SELECT coalesce(sum(quantity), 0)::bigint::text AS qty
         FROM stock_movements
        WHERE location_id = $1 AND source_type = 'opening'`,
      [biz.locationId],
    );
    expect(movement.rows[0].qty).toBe("2");
    const retail = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM items WHERE location_id = $1`,
      [biz.locationId],
    );
    expect(retail.rows[0].n).toBe("0");
  }, 120_000);

  it("turns a flat invoice file into orders, lines and settled payments, idempotently", async () => {
    const csv = [
      "شماره فاکتور,تاریخ فاکتور,وضعیت فاکتور,نام طرف حساب,تلفن,نام کالا,مقدار,فی,جمع هر سطر",
      "1,1405/01/01,تسويه شده,عرفان سوري,09116000376,رولکس,1,1000,1000",
      "1,1405/01/01,تسويه شده,عرفان سوري,09116000376,ساعت دوم,2,1000,2000",
      "2,1405/01/02,تسويه نشده,مشتري ازاد,,کالا متفرقه,1,500,500",
    ].join("\n");
    const first = await upload("accounting.legacy_invoices", csv);
    const result = await run(first.job.id);
    expect(result.created).toBe(3);
    const orders = await db.query<{ n: string; total: string; paid: string }>(
      `SELECT count(*)::text AS n,
              coalesce(sum(total), 0)::text AS total,
              coalesce((SELECT sum(amount) FROM payments WHERE location_id = $1), 0)::text AS paid
         FROM orders WHERE location_id = $1`,
      [biz.locationId],
    );
    expect(orders.rows[0].n).toBe("2");
    expect(orders.rows[0].total).toBe("35000");
    expect(orders.rows[0].paid).toBe("30000");
    const lines = await db.query<{ n: string; sum: string }>(
      `SELECT count(*)::text AS n, coalesce(sum(unit_price * quantity), 0)::text AS sum
         FROM order_items WHERE location_id = $1`,
      [biz.locationId],
    );
    expect(lines.rows[0].n).toBe("3");
    expect(lines.rows[0].sum).toBe("35000");

    const second = await upload("accounting.legacy_invoices", csv);
    const replay = await run(second.job.id);
    expect(replay.created).toBe(0);
    expect(replay.skipped).toBe(3);
    const after = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM orders WHERE location_id = $1`,
      [biz.locationId],
    );
    expect(after.rows[0].n).toBe("2");
  }, 120_000);
});
