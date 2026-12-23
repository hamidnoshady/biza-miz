/**
 * Watchmid quantity-sale eligibility: only plain, active, sellable, untracked
 * branch stock may settle as an `accessory` invoice line. The picker and the
 * server share the same rules, while serialized watch units keep their
 * dedicated serial/warranty sale path.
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
let itemsService: typeof import("../src/lib/items-service");
let accessories: typeof import("../src/lib/accessories-service");
let invoiceService: typeof import("../src/lib/retail-invoice-service");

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
  databaseName = `pos_watch_stock_sale_${randomUUID().replaceAll("-", "")}`;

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
  itemsService = await import("../src/lib/items-service");
  accessories = await import("../src/lib/accessories-service");
  invoiceService = await import("../src/lib/retail-invoice-service");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
}, 300_000);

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
}, 120_000);

beforeEach(async () => {
  await db.query("ROLLBACK").catch(() => {});
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.factory_reset', 'true', true)");
  await db.query("DELETE FROM serial_warranties");
  await db.query("DELETE FROM serial_reservations");
  await db.query("DELETE FROM serial_returns");
  await db.query("DELETE FROM commission_accruals");
  await db.query("DELETE FROM customer_points");
  await db.query("DELETE FROM payments");
  await db.query("DELETE FROM order_items");
  await db.query("DELETE FROM orders");
  await db.query("DELETE FROM order_number_counters");
  await db.query("DELETE FROM audit_log");
  await db.query("COMMIT");
  await db.query("DELETE FROM item_serials");
  await db.query("DELETE FROM item_stock");
  await db.query("DELETE FROM domain_events");
  await db.query("DELETE FROM journal_lines");
  await db.query("DELETE FROM journal_entries");
  await db.query("DELETE FROM items");
  await db.query("DELETE FROM accounts");
  await db.query("DELETE FROM businesses");

  const bizRow = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug, industry) VALUES ('Watchmid', $1, 'watch') RETURNING id",
    [`watch-stock-${randomUUID().slice(0, 8)}`],
  );
  biz.id = bizRow.rows[0].id;

  const locRow = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Central') RETURNING id",
    [biz.id],
  );
  biz.locationId = locRow.rows[0].id;

  await db.query(
    `INSERT INTO accounts (business_id, code, name, type)
     VALUES ($1, '1100', 'Cash', 'asset'),
            ($1, '4550', 'Watch Sales Revenue', 'revenue'),
            ($1, '2200', 'VAT Payable', 'liability'),
            ($1, '5120', 'Watch COGS', 'expense'),
            ($1, '1330', 'Watch Inventory', 'asset')`,
    [biz.id],
  );
});

async function withTransaction<T>(fn: (client: import("pg").PoolClient) => Promise<T>): Promise<T> {
  const client = await dbLib.getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function makeStockedItem(
  options: {
    name?: string;
    sku?: string;
    locationId?: string;
    quantity?: string;
    unitCost?: number;
    unitPrice?: number;
    isSellable?: boolean;
  } = {},
) {
  const item = await itemsService.createItem({
    locationId: options.locationId ?? biz.locationId,
    name: options.name ?? "شارژر ساعت",
    sku: options.sku ?? `SKU-${randomUUID().slice(0, 6)}`,
    tracking: "none",
  });
  if (options.isSellable === false) {
    await itemsService.updateItemMeta(item.id, { isSellable: false });
  }
  await accessories.receiveStock(item.id, {
    quantity: options.quantity ?? "5",
    unitCost: options.unitCost ?? 60_000,
  });
  await accessories.setUnitPrice(item.id, options.unitPrice ?? 120_000);
  return item;
}

async function invoice(
  lines: Parameters<typeof invoiceService.createRetailInvoice>[1]["lines"],
  overrides: Partial<Parameters<typeof invoiceService.createRetailInvoice>[1]> = {},
) {
  return withTransaction((client) =>
    invoiceService.createRetailInvoice(client, {
      businessId: biz.id,
      locationId: biz.locationId,
      industry: "watch",
      tenders: [{ method: "cash" }],
      lines,
      ...overrides,
    }),
  );
}

async function writeCounts() {
  const [orders, orderItems, entries, events] = await Promise.all([
    db.query<{ count: string }>("SELECT count(*)::text AS count FROM orders"),
    db.query<{ count: string }>("SELECT count(*)::text AS count FROM order_items"),
    db.query<{ count: string }>("SELECT count(*)::text AS count FROM journal_entries"),
    db.query<{ count: string }>("SELECT count(*)::text AS count FROM domain_events"),
  ]);
  return {
    orders: Number(orders.rows[0].count),
    orderItems: Number(orderItems.rows[0].count),
    entries: Number(entries.rows[0].count),
    events: Number(events.rows[0].count),
  };
}

describe("Watchmid quantity-sale eligibility", () => {
  it("sells an eligible ordinary in-stock item through the invoice and posts to the watch chart", async () => {
    const item = await makeStockedItem({ name: "0581093303100", sku: "MID-00005", quantity: "5", unitPrice: 123_000 });

    const result = await invoice([
      { kind: "accessory", itemId: item.id, quantity: "2", vatPercent: 9 },
    ]);

    // 2 × 123,000 = 246,000 + 9% VAT = 268,140.
    expect(result.total).toBe("268140");
    expect((await accessories.getStock(item.id))?.quantity).toBe("3.000000000");
    expect(await writeCounts()).toMatchObject({ orders: 1, orderItems: 1, entries: 2 });

    const { rows: events } = await db.query<{ event_type: string }>(
      "SELECT event_type FROM domain_events WHERE event_type LIKE 'watch.stock_sale%' ORDER BY event_type",
    );
    expect(events.map((row) => row.event_type)).toEqual([
      "watch.stock_sale_cogs",
      "watch.stock_sale_revenue",
    ]);
  });

  it("rejects not-for-sale stock in the service and invoice before any stock, invoice or ledger write", async () => {
    const item = await makeStockedItem({ name: "کالای غیرقابل فروش", sku: "NO-SALE", isSellable: false });

    await expect(
      invoice([{ kind: "accessory", itemId: item.id, quantity: "1", vatPercent: 9 }]),
    ).rejects.toThrow(/قابل فروش نیست/);

    await expect(
      withTransaction((client) =>
        accessories.sellAccessoryUnits(client, {
          businessId: biz.id,
          locationId: biz.locationId,
          itemId: item.id,
          quantity: "1",
          vatPercent: 9,
          paymentMethod: "cash",
        }),
      ),
    ).rejects.toThrow(/قابل فروش نیست/);

    expect((await accessories.getStock(item.id))?.quantity).toBe("5.000000000");
    expect(await writeCounts()).toEqual({ orders: 0, orderItems: 0, entries: 0, events: 0 });
  });

  it("rejects inactive stock before settlement", async () => {
    const item = await makeStockedItem({ name: "کالای غیرفعال", sku: "INACTIVE" });
    await db.query("UPDATE items SET is_active = false WHERE id = $1", [item.id]);

    await expect(
      invoice([{ kind: "accessory", itemId: item.id, quantity: "1", vatPercent: 9 }]),
    ).rejects.toThrow(/غیرفعال/);

    expect((await accessories.getStock(item.id))?.quantity).toBe("5.000000000");
    expect(await writeCounts()).toEqual({ orders: 0, orderItems: 0, entries: 0, events: 0 });
  });

  it("rejects stock from another branch or tenant before settlement", async () => {
    const otherLocation = await db.query<{ id: string }>(
      "INSERT INTO locations (business_id, name) VALUES ($1, 'Branch 2') RETURNING id",
      [biz.id],
    );
    const otherBranchItem = await makeStockedItem({
      name: "کالای شعبه دیگر",
      sku: "BRANCH-2",
      locationId: otherLocation.rows[0].id,
    });

    await expect(
      invoice([{ kind: "accessory", itemId: otherBranchItem.id, quantity: "1", vatPercent: 9 }]),
    ).rejects.toThrow(/کالا یافت نشد/);

    const mainItem = await makeStockedItem({ name: "کالای مرکزی", sku: "MAIN-1" });
    await expect(
      withTransaction((client) =>
        accessories.sellAccessoryUnits(client, {
          businessId: randomUUID(),
          locationId: biz.locationId,
          itemId: mainItem.id,
          quantity: "1",
          vatPercent: 9,
          paymentMethod: "cash",
        }),
      ),
    ).rejects.toThrow(/کالا یافت نشد/);

    expect((await accessories.getStock(otherBranchItem.id))?.quantity).toBe("5.000000000");
    expect((await accessories.getStock(mainItem.id))?.quantity).toBe("5.000000000");
    expect(await writeCounts()).toEqual({ orders: 0, orderItems: 0, entries: 0, events: 0 });
  });

  it("blocks serialized, weighted, batch and family items from quantity sale without touching a live serial unit", async () => {
    const serialModel = await itemsService.createItem({
      locationId: biz.locationId,
      name: "ساعت سریال‌دار",
      sku: "W-SERIAL",
      tracking: "serial",
      salePriceRial: 50_000_000,
    });
    const serial = await itemsService.addSerial(serialModel.id, "SN-LIVE", {
      unitCost: 30_000_000,
      warrantyMonths: 24,
    });
    // Simulate a stale/legacy item_stock row that the old invoice path relieved.
    await db.query(
      "INSERT INTO item_stock (item_id, quantity, unit_cost, unit_price) VALUES ($1, 1, 20000000, 50000000)",
      [serialModel.id],
    );

    const weightItem = await itemsService.createItem({
      locationId: biz.locationId,
      name: "گلد وزنی",
      sku: "W-WEIGHT",
      tracking: "weight",
    });
    await db.query(
      "INSERT INTO item_stock (item_id, quantity, unit_cost, unit_price) VALUES ($1, 1, 10000000, 20000000)",
      [weightItem.id],
    );

    const batchItem = await itemsService.createItem({
      locationId: biz.locationId,
      name: "کالای دسته‌ای",
      sku: "W-BATCH",
      tracking: "batch",
    });
    await db.query(
      "INSERT INTO item_stock (item_id, quantity, unit_cost, unit_price) VALUES ($1, 1, 10000000, 20000000)",
      [batchItem.id],
    );

    const family = await itemsService.createItem({
      locationId: biz.locationId,
      name: "خانواده ساعت",
      sku: "W-FAMILY",
      kind: "variant_parent",
    });

    for (const itemId of [serialModel.id, weightItem.id, batchItem.id]) {
      await expect(
        invoice([{ kind: "accessory", itemId, quantity: "1", vatPercent: 9 }]),
      ).rejects.toThrow(/فروش تعدادی/);
    }
    await expect(
      invoice([{ kind: "accessory", itemId: family.id, quantity: "1", vatPercent: 9 }]),
    ).rejects.toThrow(/خانوادهٔ کالا/);

    const live = await itemsService.getSerial(serial.id);
    expect(live?.status).toBe("in_stock");
    expect((await accessories.getStock(serialModel.id))?.quantity).toBe("1.000000000");
    expect(await writeCounts()).toEqual({ orders: 0, orderItems: 0, entries: 0, events: 0 });
  });

  it("keeps the serialized watch sale path working and refuses a not-for-sale model", async () => {
    const model = await itemsService.createItem({
      locationId: biz.locationId,
      name: "ساعت لوکس",
      sku: "W-OK",
      tracking: "serial",
    });
    const serial = await itemsService.addSerial(model.id, "SN-OK", {
      unitCost: 30_000_000,
      warrantyMonths: 24,
    });

    const sold = await invoice([
      { kind: "watch", serialId: serial.id, price: 45_000_000, vatPercent: 9 },
    ]);
    // 45,000,000 + 9% VAT = 49,050,000.
    expect(sold.total).toBe("49050000");
    expect((await itemsService.getSerial(serial.id))?.status).toBe("sold");
    expect(await writeCounts()).toMatchObject({ orders: 1, orderItems: 1, entries: 2 });

    const blockedModel = await itemsService.createItem({
      locationId: biz.locationId,
      name: "ساعت غیرقابل فروش",
      sku: "W-NO-SALE",
      tracking: "serial",
    });
    await itemsService.updateItemMeta(blockedModel.id, { isSellable: false });
    const blockedSerial = await itemsService.addSerial(blockedModel.id, "SN-BLOCKED", {
      unitCost: 20_000_000,
      warrantyMonths: 12,
    });
    await expect(
      invoice([{ kind: "watch", serialId: blockedSerial.id, price: 30_000_000, vatPercent: 9 }]),
    ).rejects.toThrow(/قابل فروش نیست/);
    expect((await itemsService.getSerial(blockedSerial.id))?.status).toBe("in_stock");
  });
});
