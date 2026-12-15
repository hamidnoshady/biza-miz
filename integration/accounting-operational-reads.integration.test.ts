/**
 * ESH-249 / #1674 — operational catalogue and stock reads against a real
 * PostgreSQL database, through the same `runReadTool` executor the tenant MCP
 * server dispatches to.
 *
 * Fixtures cover:
 *   - watch models vs physical serial units (item_stock deliberately disagrees);
 *   - retail families vs variant children, active vs inactive, two branches,
 *     two tenants and exact quantity/value totals (the API route's shared service);
 *   - jewellery weighted pieces and F&B inventory movements;
 *   - missing inventory.view, branch consent/branch pinning, wrong adapter,
 *     disabled Accounting and an additive setup-state pointer.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { PERMISSIONS } from "../src/lib/permissions";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) throw new Error("DATABASE_URL is required for database integration tests");

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db");
let aiTools: typeof import("../src/lib/ai-tools");
let retailService: typeof import("../src/lib/retail-stock-levels-service");

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

const retail = { businessId: "", branchA: "", branchB: "", family: "", childA: "", childB: "", inactive: "", otherTenantChild: "" };
const watch = { businessId: "", branch: "", model: "", modelNoCost: "", itemStockDisagrees: "" };
const jewelry = { businessId: "", branch: "", piece: "", soldPiece: "" };
const food = { businessId: "", branch: "", flour: "" };
const automotive = { businessId: "", branch: "" };

const inv = new Set([PERMISSIONS.inventoryView]);
const invAndSettings = new Set([PERMISSIONS.inventoryView, PERMISSIONS.settingsManage]);

async function seedBusiness(name: string, industry: string, branchNames: string[] = ["Main"]) {
  const business = await db.query<{ id: string }>(
    `INSERT INTO businesses (name, slug, industry) VALUES ($1, $2, $3) RETURNING id`,
    [name, `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 8)}`, industry],
  );
  const businessId = business.rows[0].id;
  const branches: string[] = [];
  for (const branchName of branchNames) {
    const loc = await db.query<{ id: string }>(
      `INSERT INTO locations (business_id, name) VALUES ($1, $2) RETURNING id`,
      [businessId, branchName],
    );
    branches.push(loc.rows[0].id);
  }
  return { businessId, branches };
}

async function insertItem(locationId: string, name: string, opts: { sku?: string; kind?: string; tracking?: string; active?: boolean; parent?: string | null } = {}) {
  const row = await db.query<{ id: string }>(
    `INSERT INTO items (location_id, parent_item_id, name, sku, kind, tracking, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [locationId, opts.parent ?? null, name, opts.sku ?? null, opts.kind ?? "simple", opts.tracking ?? "none", opts.active ?? true],
  );
  return row.rows[0].id;
}

async function insertStock(itemId: string, quantity: string, unitCost: number | null, opts: { unitPrice?: number | null; reorder?: number } = {}) {
  await db.query(
    `INSERT INTO item_stock (item_id, quantity, unit_cost, unit_price, reorder_point)
     VALUES ($1, $2, $3, $4, $5)`,
    [itemId, quantity, unitCost, opts.unitPrice ?? null, opts.reorder ?? 0],
  );
}

async function call(
  name: string,
  args: Record<string, unknown>,
  businessId: string,
  locationId?: string,
  permissions: ReadonlySet<string> = inv,
  mcpScope?: { allowedBranchIds: string[] | null },
) {
  return aiTools.runReadTool(name, args, businessId, undefined, undefined, permissions as never, locationId, mcpScope);
}

function dataOf<T = Record<string, unknown>>(result: { ok: boolean; data: unknown }): T {
  return result.data as T;
}

beforeAll(async () => {
  databaseName = `pos_esh249_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: urlFor("postgres") });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });
  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  aiTools = await import("../src/lib/ai-tools");
  retailService = await import("../src/lib/retail-stock-levels-service");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();

  // --- retail tenant, two branches -----------------------------------------
  const r = await seedBusiness("Retail ESH", "accessories", ["Main", "Second"]);
  retail.businessId = r.businessId;
  retail.branchA = r.branches[0];
  retail.branchB = r.branches[1];
  retail.family = await insertItem(retail.branchA, "Classic Tee", { sku: "FAM-1", kind: "variant_parent" });
  retail.childA = await insertItem(retail.branchA, "Classic Tee / M", { sku: "TEE-M", kind: "variant_child", parent: retail.family });
  retail.childB = await insertItem(retail.branchA, "Classic Tee / L", { sku: "TEE-L", kind: "variant_child", parent: retail.family });
  retail.inactive = await insertItem(retail.branchA, "Old Cap", { sku: "CAP-OLD", kind: "simple", active: false });
  const simpleOut = await insertItem(retail.branchA, "Plain Scarf", { sku: "S-1", kind: "simple" });
  await insertStock(retail.childA, "5", 1000, { unitPrice: 2000, reorder: 2 }); // ok, value 5000
  await insertStock(retail.childB, "1", 300, { unitPrice: 500, reorder: 3 }); // low, value 300
  await insertStock(simpleOut, "0", 50); // out of stock, value 0
  await insertStock(retail.inactive, "7", 100); // inactive: excluded from stock list
  await db.query(`INSERT INTO item_variant_attributes (item_id, name, value) VALUES ($1, 'size', 'M')`, [retail.childA]);
  // Branch B has its own sellable item.
  const branchBChild = await insertItem(retail.branchB, "Second Branch Tee", { sku: "TEE-B2", kind: "simple" });
  await insertStock(branchBChild, "9", 1000);
  // A second tenant with the same SKU never leaks into the first.
  const other = await seedBusiness("Other Retail ESH", "accessories");
  retail.otherTenantChild = await insertItem(other.branches[0], "Classic Tee / M", { sku: "TEE-M", kind: "simple" });
  await insertStock(retail.otherTenantChild, "42", 100);

  // --- watch tenant: models vs physical serial units -----------------------
  const w = await seedBusiness("Watch ESH", "watch");
  watch.businessId = w.businessId;
  watch.branch = w.branches[0];
  watch.model = await insertItem(watch.branch, "Diver 300", { sku: "W-DIVER", tracking: "serial" });
  watch.modelNoCost = await insertItem(watch.branch, "Field 38", { sku: "W-FIELD", tracking: "serial" });
  watch.itemStockDisagrees = await insertItem(watch.branch, "Retired Model", { sku: "W-OLD", tracking: "serial", active: false });
  // Deliberately wrong item_stock figure: watch stock must use item_serials.
  await insertStock(watch.model, "99", 1);
  const serial = (itemId: string, serialNumber: string, status: string, unitCost: number | null) =>
    db.query(`INSERT INTO item_serials (item_id, serial_number, status, unit_cost) VALUES ($1, $2, $3, $4)`, [itemId, serialNumber, status, unitCost]);
  await serial(watch.model, "D-001", "in_stock", 100000);
  await serial(watch.model, "D-002", "in_stock", 120000);
  await serial(watch.model, "D-003", "reserved", 90000);
  await serial(watch.model, "D-004", "sold", 80000);
  await serial(watch.modelNoCost, "F-001", "in_stock", null);
  await serial(watch.itemStockDisagrees, "R-001", "in_stock", 50000);

  // --- jewellery tenant -----------------------------------------------------
  const j = await seedBusiness("Jewelry ESH", "jewelry");
  jewelry.businessId = j.businessId;
  jewelry.branch = j.branches[0];
  jewelry.piece = await insertItem(jewelry.branch, "Gold Ring", { sku: "J-RING", tracking: "weight" });
  jewelry.soldPiece = await insertItem(jewelry.branch, "Gold Chain", { sku: "J-CHAIN", tracking: "weight" });
  await db.query(
    `INSERT INTO item_weight_attributes (item_id, purity, gross_weight, net_weight, unit_cost_per_gram, status)
     VALUES ($1, '18k', 10.5, 8.25, 1000, 'in_stock'), ($2, '18k', 5, 4, 1000, 'sold')`,
    [jewelry.piece, jewelry.soldPiece],
  );

  // --- food-service tenant --------------------------------------------------
  const f = await seedBusiness("Cafe ESH", "food_service");
  food.businessId = f.businessId;
  food.branch = f.branches[0];
  const flour = await db.query<{ id: string }>(
    `INSERT INTO inventory_items (location_id, name, sku, unit, reorder_level) VALUES ($1, 'Flour', 'RAW-FLOUR', 'kg', 10) RETURNING id`,
    [food.branch],
  );
  food.flour = flour.rows[0].id;
  const flourItem = flour.rows[0].id;
  await db.query(
    `INSERT INTO stock_movements (location_id, inventory_item_id, type, quantity, unit_cost, source_type)
     VALUES ($1, $2, 'purchase', 100, 50000, 'seed'), ($1, $2, 'sale', -20, NULL, 'seed')`,
    [food.branch, flourItem],
  );
  const category = await db.query<{ id: string }>(
    `INSERT INTO menu_categories (location_id, name) VALUES ($1, 'Bakery') RETURNING id`,
    [food.branch],
  );
  await db.query(
    `INSERT INTO menu_items (location_id, category_id, name, sku, price, is_active) VALUES ($1, $2, 'Bread', 'MENU-BREAD', 50000, true)`,
    [food.branch, category.rows[0].id],
  );

  // --- automotive tenant ----------------------------------------------------
  const a = await seedBusiness("Cars ESH", "automotive");
  automotive.businessId = a.businessId;
  automotive.branch = a.branches[0];
}, 600_000);

afterAll(async () => {
  await db?.end();
  await dbLib?.getPool().end().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;
  const maintenance = new Client({ connectionString: urlFor("postgres") });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
}, 600_000);

describe("ESH-249 watch models vs physical serial units", () => {
  it("lists models without treating a model as one unit, and counts every physical status", async () => {
    const list = await call("list_products", {}, watch.businessId, watch.branch);
    expect(list.ok).toBe(true);
    const data = dataOf<{ adapter: string; counts: Record<string, number>; page: { total: number; rows: Array<{ id: string; recordType: string }> } }>(list);
    expect(data.adapter).toBe("watch");
    expect(data.page.total).toBe(2); // active models; inactive retired model excluded
    expect(data.page.rows.every((r) => r.recordType === "watch_model")).toBe(true);
    expect(data.counts).toMatchObject({
      modelRecords: 3,
      activeModelRecords: 2,
      inactiveModelRecords: 1,
      physicalUnits: 6,
      inStockUnits: 4,
      reservedUnits: 1,
      soldUnits: 1,
      inRepairUnits: 0,
    });
    const all = await call("list_products", { status: "all" }, watch.businessId, watch.branch);
    expect(dataOf<{ page: { total: number } }>(all).page.total).toBe(3);
  });

  it("reports stock from item_serials (in_stock only) and ignores the disagreeing item_stock row", async () => {
    const levels = await call("list_stock_levels", {}, watch.businessId, watch.branch);
    expect(levels.ok).toBe(true);
    const data = dataOf<{
      adapter: string;
      page: { rows: Array<{ id: string; quantity: string; valueRial: number; valueRialText: string; hasMissingCost: boolean; unitCounts: Record<string, number> }> };
      totals: { count: number; totalUnits: string; totalValueRial: string; modelsWithMissingCost: number };
      unsupportedMetrics: string[];
    }>(levels);
    const diver = data.page.rows.find((r) => r.id === watch.model)!;
    expect(diver.quantity).toBe("2");
    expect(diver.unitCounts).toMatchObject({ inStock: 2, reserved: 1, sold: 1, inRepair: 0, total: 4 });
    expect(diver.valueRial).toBe(220000);
    expect(diver.valueRialText).toBe("220000");
    expect(diver.hasMissingCost).toBe(false);
    const field = data.page.rows.find((r) => r.id === watch.modelNoCost)!;
    expect(field.quantity).toBe("1");
    expect(field.valueRial).toBe(0);
    expect(field.hasMissingCost).toBe(true);
    expect(data.totals).toMatchObject({ count: 2, totalUnits: "3", totalValueRial: "220000", modelsWithMissingCost: 1 });
    expect(data.unsupportedMetrics.join(" ")).toMatch(/reorder point/i);
  });

  it("returns model detail with its physical units and stock detail for one model", async () => {
    const product = await call("get_product", { productId: watch.model }, watch.businessId, watch.branch);
    const detail = dataOf<{ adapter: string; product: { units: Array<{ serialNumber: string; status: string }> } }>(product);
    expect(product.ok).toBe(true);
    expect(detail.adapter).toBe("watch");
    expect(detail.product.units.map((u) => u.serialNumber).sort()).toEqual(["D-001", "D-002", "D-003", "D-004"]);

    const stock = await call("get_stock_item", { productId: watch.model }, watch.businessId, watch.branch);
    const item = dataOf<{ item: { quantity: string; valueRial: number } }>(stock);
    expect(stock.ok).toBe(true);
    expect(item.item).toMatchObject({ quantity: "2", valueRial: 220000 });
  });
});

describe("ESH-249 retail stock levels, catalogue and branch/tenant isolation", () => {
  it("returns the same rows and exact totals as the shared retail stock service", async () => {
    const levels = await call("list_stock_levels", {}, retail.businessId, retail.branchA);
    expect(levels.ok).toBe(true);
    const data = dataOf<{ adapter: string; page: { total: number; rows: Array<{ id: string; name: string; quantity: string; level: string; valueRialText: string }> }; totals: Record<string, unknown> }>(levels);
    expect(data.adapter).toBe("retail-variants");
    expect(data.page.total).toBe(3); // family and inactive item are not stock rows
    expect(data.page.rows.map((r) => r.id)).not.toContain(retail.family);
    expect(data.page.rows.map((r) => r.id)).not.toContain(retail.inactive);
    expect(data.totals).toEqual({
      count: 3,
      lowStockCount: 1,
      outOfStockCount: 1,
      totalUnits: "6",
      totalValueRial: "5300",
    });
    const shared = await retailService.listRetailStockLevels(retail.businessId, retail.branchA, {});
    expect(shared.items.map((i) => i.id).sort()).toEqual(data.page.rows.map((r) => r.id).sort());
    expect(shared.totals).toEqual(data.totals);
    const childA = data.page.rows.find((r) => r.id === retail.childA)!;
    expect(childA).toMatchObject({ quantity: "5.000000000", level: "ok", valueRialText: "5000" });
    const childB = data.page.rows.find((r) => r.id === retail.childB)!;
    expect(childB).toMatchObject({ quantity: "1.000000000", level: "low", valueRialText: "300" });

    const summary = await call("get_stock_summary", {}, retail.businessId, retail.branchA);
    expect(dataOf<{ totals: unknown }>(summary).totals).toEqual(data.totals);
  });

  it("separates families from sellable records, filters inactive products, searches and paginates", async () => {
    const active = await call("list_products", {}, retail.businessId, retail.branchA);
    const data = dataOf<{
      adapter: string;
      counts: Record<string, number>;
      page: { total: number; returned: number; hasMore: boolean; nextOffset: number | null; rows: Array<{ id: string; recordType: string }> };
    }>(active);
    expect(data.adapter).toBe("retail-variants");
    expect(data.page.total).toBe(4);
    expect(data.counts).toMatchObject({
      records: 5,
      families: 1,
      variants: 2,
      simple: 2,
      sellableRecords: 4,
      active: 4,
      inactive: 1,
      distinctSkus: 5,
    });
    const sellable = await call("list_products", { type: "sellable" }, retail.businessId, retail.branchA);
    expect(dataOf<{ page: { rows: Array<{ recordType: string }> } }>(sellable).page.rows.every((r) => r.recordType !== "family")).toBe(true);
    const inactive = await call("list_products", { status: "inactive" }, retail.businessId, retail.branchA);
    expect(dataOf<{ page: { rows: Array<{ id: string }> } }>(inactive).page.rows.map((r) => r.id)).toEqual([retail.inactive]);
    const search = await call("list_products", { query: "TEE-L" }, retail.businessId, retail.branchA);
    expect(dataOf<{ page: { rows: Array<{ id: string }> } }>(search).page.rows.map((r) => r.id)).toEqual([retail.childB]);
    const page = await call("list_products", { limit: 2, offset: 1 }, retail.businessId, retail.branchA);
    const pageData = dataOf<{ page: { total: number; returned: number; hasMore: boolean; nextOffset: number | null } }>(page);
    expect(pageData.page).toMatchObject({ total: 4, returned: 2, hasMore: true, nextOffset: 3 });

    const summary = await call("get_catalogue_summary", {}, retail.businessId, retail.branchA);
    expect(dataOf<{ counts: Record<string, number> }>(summary).counts).toMatchObject({ records: 5, families: 1, variants: 2 });
  });

  it("answers product/stock detail, family rejection and cross-tenant/cross-branch isolation", async () => {
    const family = await call("get_product", { productId: retail.family }, retail.businessId, retail.branchA);
    const detail = dataOf<{ product: { recordType: string; quantity: string; variants: Array<{ id: string }> } }>(family);
    expect(family.ok).toBe(true);
    expect(detail.product.recordType).toBe("family");
    expect(detail.product.quantity).toBe("0");
    expect(detail.product.variants).toHaveLength(2); // two variant_child rows; the inactive row is a simple product

    const child = await call("get_stock_item", { productId: retail.childA }, retail.businessId, retail.branchA);
    expect(dataOf<{ item: { quantity: string; valueRial: number } }>(child).item).toMatchObject({ quantity: "5.000000000", valueRial: 5000 });

    const familyStock = await call("get_stock_item", { productId: retail.family }, retail.businessId, retail.branchA);
    expect(familyStock.ok).toBe(false);
    expect(dataOf<{ error: string }>(familyStock).error).toBe("product_is_family");
    const inactiveStock = await call("get_stock_item", { productId: retail.inactive }, retail.businessId, retail.branchA);
    expect(inactiveStock.ok).toBe(false);
    expect(dataOf<{ error: string }>(inactiveStock).error).toBe("stock_item_inactive");

    // Other tenant's id is never found under this tenant/branch.
    const foreign = await call("get_stock_item", { productId: retail.otherTenantChild }, retail.businessId, retail.branchA);
    expect(foreign.ok).toBe(false);
    expect(dataOf<{ error: string }>(foreign).error).toBe("stock_item_not_found");
    const foreignList = await call("list_stock_levels", {}, retail.businessId, retail.branchB);
    expect(dataOf<{ page: { rows: Array<{ id: string }> } }>(foreignList).page.rows.map((r) => r.id)).not.toContain(retail.otherTenantChild);
    expect(dataOf<{ page: { rows: Array<{ id: string }> } }>(foreignList).page.rows).toHaveLength(1);

    // Branch pin: branch B only sees its own item; branch A cannot read it by id.
    const branchBList = await call("list_stock_levels", {}, retail.businessId, retail.branchB);
    const branchBIds = dataOf<{ page: { rows: Array<{ id: string }> } }>(branchBList).page.rows.map((r) => r.id);
    expect(branchBIds).toHaveLength(1);
    expect(branchBIds[0]).not.toBe(retail.childA);
    const crossBranch = await call("get_stock_item", { productId: branchBIds[0] }, retail.businessId, retail.branchA);
    expect(crossBranch.ok).toBe(false);

    // MCP branch consent: an explicit branch outside the consented set is refused.
    const consentRefused = await call(
      "list_stock_levels",
      { locationId: retail.branchB },
      retail.businessId,
      retail.branchA,
      inv,
      { allowedBranchIds: [retail.branchA] },
    );
    expect(consentRefused.ok).toBe(false);
    expect(dataOf<{ error: string }>(consentRefused).error).toMatch(/مجاز/);
  });

  it("requires inventory.view and answers explicitly unsupported for automotive and movements on retail", async () => {
    const denied = await call("list_stock_levels", {}, retail.businessId, retail.branchA, new Set([PERMISSIONS.reportsView]));
    expect(denied.ok).toBe(false);

    const carList = await call("list_products", {}, automotive.businessId, automotive.branch);
    expect(carList.ok).toBe(true);
    expect(dataOf<{ supported: boolean; adapter: string; code: string }>(carList)).toMatchObject({
      supported: false,
      adapter: "automotive",
      code: "adapter_not_covered:catalogue.list",
    });
    const carStock = await call("list_stock_levels", {}, automotive.businessId, automotive.branch);
    expect(dataOf<{ supported: boolean }>(carStock).supported).toBe(false);

    const movements = await call("list_stock_movements", {}, retail.businessId, retail.branchA);
    expect(movements.ok).toBe(true);
    const movementData = dataOf<{ supported: boolean; page: { total: number }; unsupportedMetrics: string[] }>(movements);
    expect(movementData.supported).toBe(true);
    expect(movementData.page.total).toBe(0);
    expect(movementData.unsupportedMetrics.join(" ")).toMatch(/movements/i);
  });

  it("refuses operational reads when the Accounting app is disabled", async () => {
    await db.query(
      `INSERT INTO business_app_availability (business_id, app_key, state) VALUES ($1, 'accounting', 'disabled')`,
      [retail.businessId],
    );
    try {
      const blocked = await call("list_stock_levels", {}, retail.businessId, retail.branchA);
      expect(blocked.ok).toBe(false);
      expect(dataOf<{ error: string; app: string }>(blocked)).toMatchObject({ error: "app_unavailable", app: "accounting" });
      const summaryBlocked = await call("get_stock_summary", {}, retail.businessId, retail.branchA);
      expect(summaryBlocked.ok).toBe(false);
    } finally {
      await db.query(`DELETE FROM business_app_availability WHERE business_id = $1 AND app_key = 'accounting'`, [retail.businessId]);
    }
    const restored = await call("list_stock_levels", {}, retail.businessId, retail.branchA);
    expect(restored.ok).toBe(true);
  });
});

describe("ESH-249 jewellery, food-service and setup compatibility", () => {
  it("values an in-stock jewellery piece from weight x cost per gram and reports sold pieces as zero quantity", async () => {
    const levels = await call("list_stock_levels", {}, jewelry.businessId, jewelry.branch);
    const data = dataOf<{
      adapter: string;
      page: { rows: Array<{ id: string; quantity: string; valueRialText: string; lifecycleStatus: string }> };
      totals: { totalUnits: string; totalValueRial: string };
    }>(levels);
    expect(data.adapter).toBe("jewelry");
    const ring = data.page.rows.find((r) => r.id === jewelry.piece)!;
    expect(ring).toMatchObject({ quantity: "1", lifecycleStatus: "in_stock", valueRialText: "8250" });
    const chain = data.page.rows.find((r) => r.id === jewelry.soldPiece)!;
    expect(chain).toMatchObject({ quantity: "0", lifecycleStatus: "sold", valueRialText: "0" });
    expect(data.totals).toMatchObject({ totalUnits: "1", totalValueRial: "8250" });
  });

  it("reads food-service inventory quantities and stock_movements independently of menu items", async () => {
    const levels = await call("list_stock_levels", {}, food.businessId, food.branch);
    const data = dataOf<{
      adapter: string;
      page: { rows: Array<{ id: string; quantity: string; unit: string }> };
      totals: { totalUnits: null; totalQuantityByUnit: Record<string, string> };
    }>(levels);
    expect(data.adapter).toBe("food-service");
    expect(data.page.rows[0]).toMatchObject({ id: food.flour, quantity: "80.000000000", unit: "kg" });
    expect(data.totals.totalUnits).toBeNull();
    expect(data.totals.totalQuantityByUnit).toEqual({ kg: "80" });

    const menu = await call("list_products", {}, food.businessId, food.branch);
    const menuData = dataOf<{ adapter: string; page: { rows: Array<{ name: string; recordType: string }> } }>(menu);
    expect(menuData.adapter).toBe("food-service");
    expect(menuData.page.rows.map((r) => r.name)).toEqual(["Bread"]);
    expect(menuData.page.rows[0].recordType).toBe("menu_item");

    const movements = await call("list_stock_movements", { itemId: food.flour }, food.businessId, food.branch);
    const movementData = dataOf<{ adapter: string; page: { total: number; rows: Array<{ type: string; quantity: string }> } }>(movements);
    expect(movementData.adapter).toBe("food-service");
    expect(movementData.page.total).toBe(2);
    expect(movementData.page.rows.map((r) => r.quantity).sort()).toEqual(["-20.000000000", "100.000000000"]);
  });

  it("keeps the setup response keys and adds the operational-read pointer", async () => {
    const setup = await call("get_setup_state", {}, watch.businessId, watch.branch, invAndSettings);
    expect(setup.ok).toBe(true);
    const data = dataOf<{ counts: Record<string, number>; operationalReads: { catalogue: string[]; stock: string[] } }>(setup);
    expect(data.counts).toHaveProperty("sellableItems");
    expect(data.counts).toHaveProperty("inventoryItems");
    expect(data.operationalReads.catalogue).toContain("list_products");
    expect(data.operationalReads.stock).toContain("list_stock_levels");
  });
});
