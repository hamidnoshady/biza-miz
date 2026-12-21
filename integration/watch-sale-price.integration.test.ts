/**
 * Postgres integration test for migration 0345 (`items.sale_price_rial`),
 * watch model sale prices, the shared price matrix (`listPriceMatrix`,
 * `saveStockPrices`, `quickUpdatePrices`), and immutable `product_price_history`.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
let watchCreation: typeof import("../src/lib/specialist-product-creation");
let watchPrice: typeof import("../src/lib/watch-model-price-service");
let watchSales: typeof import("../src/lib/watch-sales-service");
let itemsService: typeof import("../src/lib/items-service");
let priceLists: typeof import("../src/lib/price-lists-service");
let priceHistory: typeof import("../src/lib/price-history");
let dbLib: typeof import("../src/lib/db");

let businessId = "";
let locationId = "";
let ownerId = "";

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

beforeAll(async () => {
  databaseName = `bizamiz_watch_price_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client({ connectionString: rootDatabaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  await admin.end();

  const testUrl = urlFor(databaseName);
  process.env.DATABASE_URL = testUrl;
  await runMigrations({ databaseUrl: testUrl, quiet: true });

  db = new Client({ connectionString: testUrl });
  await db.connect();

  dbLib = await import("../src/lib/db");
  watchCreation = await import("../src/lib/specialist-product-creation");
  watchPrice = await import("../src/lib/watch-model-price-service");
  watchSales = await import("../src/lib/watch-sales-service");
  itemsService = await import("../src/lib/items-service");
  priceLists = await import("../src/lib/price-lists-service");
  priceHistory = await import("../src/lib/price-history");

  const { rows: [biz] } = await db.query<{ id: string }>(
    `INSERT INTO businesses (name, slug, industry) VALUES ('گالری ساعت تست', $1, 'watch') RETURNING id`,
    [`watch-price-${randomUUID().slice(0, 8)}`],
  );
  businessId = biz.id;
  const { rows: [loc] } = await db.query<{ id: string }>(
    `INSERT INTO locations (business_id, name) VALUES ($1, 'شعبه مرکزی') RETURNING id`,
    [businessId],
  );
  locationId = loc.id;
  const { rows: [usr] } = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash) VALUES ($1, 'owner', 'مدیر', 'x') RETURNING id`,
    [businessId],
  );
  ownerId = usr.id;
}, 120_000);

afterAll(async () => {
  await dbLib?.closeDatabasePool();
  await db?.end();
  const admin = new Client({ connectionString: rootDatabaseUrl });
  await admin.connect();
  await admin.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [databaseName],
  );
  await admin.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  await admin.end();
}, 60_000);

describe("watch model sale price, price matrix, and append-only price history", () => {
  it("stores watch model sale price, exposes it on serial units and price matrix, supports bulk updates, and preserves full price history", async () => {
    await dbLib.withTenant(businessId, async () => {
      const model = await watchCreation.createWatchModel({
        businessId,
        locationId,
        userId: ownerId,
        name: "ساعت تیسوت پروفشنال",
        sku: "TST-900",
        serviceIntervalMonths: 24,
        salePrice: 20_000_000,
        attributes: null,
      });
      expect(model.salePriceRial).toBe(20_000_000);

      await itemsService.addSerial(model.id, "SN-9001", {
        unitCost: 14_000_000,
        warrantyMonths: 24,
      });

      // Serial units expose the model's sale price for POS pre-fill
      const units = await watchSales.listSerialUnits(locationId);
      expect(units).toHaveLength(1);
      expect(units[0].salePrice).toBe(20_000_000);

      // Direct watch model price update appends a second immutable history row
      const updated = await watchPrice.setWatchModelSalePrice({
        businessId,
        locationId,
        itemId: model.id,
        salePrice: 24_000_000,
        actorId: ownerId,
        reason: "تغییر نرخ ارز",
      });
      expect(updated).toEqual({
        itemId: model.id,
        salePrice: 24_000_000,
        previousPrice: 20_000_000,
        changed: true,
      });

      // Shared price matrix sees the watch model row and lets manual + bulk updates move it
      const matrix1 = await priceLists.listPriceMatrix(locationId, { q: "تیسوت", limit: 20, offset: 0 });
      expect(matrix1.items).toHaveLength(1);
      expect(matrix1.items[0].unitPrice).toBe(24_000_000);
      expect(matrix1.items[0].version).toBeTruthy();

      const matrixSave = await priceLists.saveStockPrices(
        [
          { itemId: model.id, kind: "sale", price: 25_000_000, expectedVersion: matrix1.items[0].version },
          { itemId: model.id, kind: "purchase", price: 15_000_000 },
        ],
        { businessId, locationId, userId: ownerId },
      );
      expect(matrixSave.touched).toBe(1);
      expect(matrixSave.conflicts).toHaveLength(0);
      expect(matrixSave.skipped).toEqual([
        { itemId: model.id, kind: "purchase", reason: "purchase_cost_locked_with_stock" },
      ]);

      // No synthetic item_stock row was created for the serial model
      const stockRows = await db.query(`SELECT 1 FROM item_stock WHERE item_id = $1`, [model.id]);
      expect(stockRows.rowCount).toBe(0);

      // Bulk quick-update (+10%) moves the watch model sale price with a shared batchId
      const batchId = randomUUID();
      const bulk = await priceLists.quickUpdatePrices({
        locationId,
        businessId,
        actorId: ownerId,
        batchId,
        target: { kind: "sale" },
        mode: "percent",
        value: 10,
        round: false,
        itemIds: [],
        scope: { kind: "all" },
      });
      expect(bulk.changed).toBe(1);

      // All 4 immutable history rows are preserved in product_price_history
      const history = await priceHistory.listPriceHistory(locationId, {
        itemId: model.id,
        limit: 20,
      });
      expect(history.map((h) => [h.oldPrice, h.newPrice, h.source])).toEqual([
        [25_000_000, 27_500_000, "bulk"],
        [24_000_000, 25_000_000, "manual"],
        [20_000_000, 24_000_000, "manual"],
        [null, 20_000_000, "manual"],
      ]);
      expect(history[0].batchId).toBe(batchId);
    });
  });
});
