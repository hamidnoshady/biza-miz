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
let automotiveService: typeof import("../src/lib/automotive-service");

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

const retail = { businessId: "", branchA: "", branchB: "", family: "", childA: "", childB: "", inactive: "", branchBChild: "", otherTenantChild: "" };
const watch = {
  businessId: "", branch: "", model: "", modelNoCost: "", itemStockDisagrees: "",
  serials: {} as Record<string, string>,
};
const jewelry = { businessId: "", branch: "", piece: "", soldPiece: "" };
const food = { businessId: "", branch: "", flour: "" };
const automotive = {
  businessId: "", branchA: "", branchB: "",
  model: "", modelB: "",
  cars: {} as Record<string, string>,
  otherBusinessId: "", otherBranch: "", otherModel: "", otherCar: "",
};

const inv = new Set([PERMISSIONS.inventoryView]);
const invAndSettings = new Set([PERMISSIONS.inventoryView, PERMISSIONS.settingsManage]);
const invVehicles = new Set([PERMISSIONS.inventoryView, PERMISSIONS.vehiclesView]);
const invVehiclesCost = new Set([
  PERMISSIONS.inventoryView,
  PERMISSIONS.vehiclesView,
  PERMISSIONS.vehiclesCostView,
]);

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
  automotiveService = await import("../src/lib/automotive-service");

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
  retail.branchBChild = await insertItem(retail.branchB, "Second Branch Tee", { sku: "TEE-B2", kind: "simple" });
  await insertStock(retail.branchBChild, "9", 1000);
  // A second tenant with the same SKU never leaks into the first.
  const other = await seedBusiness("Other Retail ESH", "accessories");
  retail.otherTenantChild = await insertItem(other.branches[0], "Classic Tee / M", { sku: "TEE-M", kind: "simple" });
  await insertStock(retail.otherTenantChild, "42", 100);

  // --- retail movement documents (branch A unless noted) -------------------
  // Every row below is a real immutable document/row the derived movement
  // history reads. They deliberately do not touch item_stock, so the stock
  // level fixtures above keep their exact totals.
  {
    // 1. Purchase receipt: +10 childA at 2026-12-01T08:00Z.
    const purchase = await db.query<{ id: string }>(
      `INSERT INTO item_purchases (business_id, location_id, note, received_at)
       VALUES ($1, $2, 'ESH-249 purchase', '2026-12-01T08:00:00Z') RETURNING id`,
      [retail.businessId, retail.branchA],
    );
    await db.query(
      `INSERT INTO item_purchase_items (purchase_id, item_id, quantity, unit_cost)
       VALUES ($1, $2, 10, 1000)`,
      [purchase.rows[0].id, retail.childA],
    );
    // 2. Supplier returns: posted -2 at 12-02; reversed -1 at 12-03 and +1 at 12-04.
    const postedReturn = await db.query<{ id: string }>(
      `INSERT INTO item_supplier_returns
         (business_id, location_id, purchase_id, settlement_method, total_value_rial, reason, idempotency_key, created_at, status, return_number)
       VALUES ($1, $2, $3, 'cash', 2000, 'damaged', 'esh249-return-posted', '2026-12-02T08:00:00Z', 'posted', 1) RETURNING id`,
      [retail.businessId, retail.branchA, purchase.rows[0].id],
    );
    await db.query(
      `INSERT INTO item_supplier_return_items (return_id, item_id, quantity, value_rial, purchase_item_id)
       SELECT $1::uuid, $2::uuid, 2, 2000, pi.id FROM item_purchase_items pi WHERE pi.purchase_id = $3::uuid LIMIT 1`,
      [postedReturn.rows[0].id, retail.childA, purchase.rows[0].id],
    );
    await db.query(
      `INSERT INTO item_supplier_returns
         (business_id, location_id, purchase_id, settlement_method, total_value_rial, reason, idempotency_key, created_at, status, reversed_at, return_number)
       VALUES ($1, $2, $3, 'cash', 1000, 'wrong model', 'esh249-return-reversed', '2026-12-03T08:00:00Z', 'reversed', '2026-12-04T08:00:00Z', 2)`,
      [retail.businessId, retail.branchA, purchase.rows[0].id],
    );
    await db.query(
      `INSERT INTO item_supplier_return_items (return_id, item_id, quantity, value_rial)
       SELECT sr.id, $1::uuid, 1, 1000 FROM item_supplier_returns sr WHERE sr.idempotency_key = 'esh249-return-reversed'`,
      [retail.childA],
    );
  }
  {
    // 3. Transfers branch A -> branch B: received (+/-3), cancelled (+/-1), draft (no movement).
    const received = await db.query<{ id: string }>(
      `INSERT INTO item_stock_transfers
         (business_id, source_location_id, destination_location_id, status, note, idempotency_key, shipped_at, received_at)
       VALUES ($1, $2, $3, 'received', 'esh249 received', 'esh249-transfer-received', '2026-12-03T08:00:00Z', '2026-12-03T12:00:00Z')
       RETURNING id`,
      [retail.businessId, retail.branchA, retail.branchB],
    );
    await db.query(
      `INSERT INTO item_stock_transfer_items (transfer_id, source_item_id, destination_item_id, quantity, value_rial)
       VALUES ($1, $2, $3, 3, 3000)`,
      [received.rows[0].id, retail.childA, retail.branchBChild],
    );
    const cancelled = await db.query<{ id: string }>(
      `INSERT INTO item_stock_transfers
         (business_id, source_location_id, destination_location_id, status, note, idempotency_key, shipped_at, cancelled_at)
       VALUES ($1, $2, $3, 'cancelled', 'esh249 cancelled', 'esh249-transfer-cancelled', '2026-12-05T08:00:00Z', '2026-12-05T10:00:00Z')
       RETURNING id`,
      [retail.businessId, retail.branchA, retail.branchB],
    );
    await db.query(
      `INSERT INTO item_stock_transfer_items (transfer_id, source_item_id, destination_item_id, quantity, value_rial)
       VALUES ($1, $2, $3, 1, 1000)`,
      [cancelled.rows[0].id, retail.childA, retail.branchBChild],
    );
    const draft = await db.query<{ id: string }>(
      `INSERT INTO item_stock_transfers
         (business_id, source_location_id, destination_location_id, status, idempotency_key)
       VALUES ($1, $2, $3, 'draft', 'esh249-transfer-draft') RETURNING id`,
      [retail.businessId, retail.branchA, retail.branchB],
    );
    await db.query(
      `INSERT INTO item_stock_transfer_items (transfer_id, source_item_id, destination_item_id, quantity)
       VALUES ($1, $2, $3, 2)`,
      [draft.rows[0].id, retail.childA, retail.branchBChild],
    );
  }
  {
    // 4. Stock count variance -1 at 12-06 and its reversing row (+1) at 12-07.
    const count = await db.query<{ id: string }>(
      `INSERT INTO item_stock_counts (business_id, location_id, note, counted_at)
       VALUES ($1, $2, 'esh249 cycle count', '2026-12-06T08:00:00Z') RETURNING id`,
      [retail.businessId, retail.branchA],
    );
    await db.query(
      `INSERT INTO item_stock_count_lines (stock_count_id, item_id, system_qty, counted_qty, variance, unit_cost, variance_value)
       VALUES ($1, $2, 5, 4, -1, 1000, -1000)`,
      [count.rows[0].id, retail.childA],
    );
    await db.query(
      `INSERT INTO item_stock_counts (business_id, location_id, note, counted_at, reversal_of, status)
       VALUES ($1, $2, 'esh249 reversal', '2026-12-07T08:00:00Z', $3, 'posted')`,
      [retail.businessId, retail.branchA, count.rows[0].id],
    );
    // 5. Posted opening stock for childB: +4 at cutover date 2026-11-30.
    const opening = await db.query<{ id: string }>(
      `INSERT INTO item_opening_stock_documents
         (business_id, location_id, status, cutover_date, source, note, idempotency_key, posted_fingerprint, posted_at, total_quantity, total_value_rial)
       VALUES ($1, $2, 'posted', '2026-11-30', 'manual', 'esh249 opening', 'esh249-opening-key',
               repeat('a', 64), '2026-11-30T09:00:00Z', 4, 1200) RETURNING id`,
      [retail.businessId, retail.branchA],
    );
    await db.query(
      `INSERT INTO item_opening_stock_lines (document_id, business_id, item_id, quantity, unit_cost)
       VALUES ($1, $2, $3, 4, 300)`,
      [opening.rows[0].id, retail.businessId, retail.childB],
    );
  }
  {
    // 6. Warehouse documents: receipt +6 childA at 12-08, issue -1 childB at 12-09.
    const receipt = await db.query<{ id: string }>(
      `INSERT INTO retail_warehouse_documents (business_id, location_id, kind, document_number, note, created_at, total_value_rial)
       VALUES ($1, $2, 'receipt', 'RCV-ESH-1', 'esh249 receipt', '2026-12-08T08:00:00Z', 6000) RETURNING id`,
      [retail.businessId, retail.branchA],
    );
    await db.query(
      `INSERT INTO retail_warehouse_document_lines (document_id, item_id, quantity, unit_cost, value_rial)
       VALUES ($1, $2, 6, 1000, 6000)`,
      [receipt.rows[0].id, retail.childA],
    );
    const issue = await db.query<{ id: string }>(
      `INSERT INTO retail_warehouse_documents (business_id, location_id, kind, document_number, note, created_at, total_value_rial)
       VALUES ($1, $2, 'issue', 'ISS-ESH-1', 'esh249 issue', '2026-12-09T08:00:00Z', 300) RETURNING id`,
      [retail.businessId, retail.branchA],
    );
    await db.query(
      `INSERT INTO retail_warehouse_document_lines (document_id, item_id, quantity, unit_cost, value_rial)
       VALUES ($1, $2, 1, 300, 300)`,
      [issue.rows[0].id, retail.childB],
    );
  }
  {
    // 7. Retail invoices: completed sale -2 childA at 12-10; voided sale -1 at 12-11 then +1 at 12-12.
    // Orders are written the real way: open -> lines inserted -> completed / voided.
    const sale = await db.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, opened_at)
       VALUES ($1, 9001, 'retail', 'open', '2026-12-10T07:55:00Z') RETURNING id`,
      [retail.branchA],
    );
    const saleLine = await db.query<{ id: string }>(
      `INSERT INTO order_items (location_id, order_id, item_id, name_snapshot, unit_price, quantity, status, retail_snapshot)
       VALUES ($1, $2, $3, 'Classic Tee / M', 2000, 1, 'served', '{"kind":"accessory","quantity":"2"}'::jsonb) RETURNING id`,
      [retail.branchA, sale.rows[0].id, retail.childA],
    );
    await db.query(`UPDATE orders SET status = 'completed', closed_at = '2026-12-10T08:00:00Z' WHERE id = $1`, [sale.rows[0].id]);
    const voided = await db.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, opened_at)
       VALUES ($1, 9002, 'retail', 'open', '2026-12-11T07:55:00Z') RETURNING id`,
      [retail.branchA],
    );
    await db.query(
      `INSERT INTO order_items (location_id, order_id, item_id, name_snapshot, unit_price, quantity, status, retail_snapshot)
       VALUES ($1, $2, $3, 'Classic Tee / M', 2000, 1, 'served', '{"kind":"accessory","quantity":"1"}'::jsonb)`,
      [retail.branchA, voided.rows[0].id, retail.childA],
    );
    await db.query(`UPDATE orders SET status = 'completed', closed_at = '2026-12-11T08:00:00Z' WHERE id = $1`, [voided.rows[0].id]);
    await db.query(`UPDATE orders SET status = 'voided', voided_reason = 'esh249 void', amended_at = now() WHERE id = $1`, [voided.rows[0].id]);
    await db.query(
      `INSERT INTO order_amendments
         (business_id, location_id, order_id, kind, reason, before_snapshot, after_snapshot, previous_total, new_total, entry_date, created_at)
       VALUES ($1, $2, $3, 'void', 'esh249 void', '{}'::jsonb, '{}'::jsonb, 2000, 0, '2026-12-11', '2026-12-12T08:00:00Z')`,
      [retail.businessId, retail.branchA, voided.rows[0].id],
    );
    // 8. Restockable customer return on the completed invoice: +1 childA at 12-12T09:00Z.
    const customerReturn = await db.query<{ id: string }>(
      `INSERT INTO customer_returns
         (business_id, location_id, order_id, refund_method, refund_amount_rial, reason, idempotency_key, created_at)
       VALUES ($1, $2, $3, 'cash', 0, 'esh249 return', 'esh249-customer-return', '2026-12-12T09:00:00Z') RETURNING id`,
      [retail.businessId, retail.branchA, sale.rows[0].id],
    );
    await db.query(
      `INSERT INTO customer_return_lines (customer_return_id, order_item_id, quantity, disposition)
       VALUES ($1, $2, 1, 'restockable')`,
      [customerReturn.rows[0].id, saleLine.rows[0].id],
    );
  }
  {
    // 9. Production: issue -2 at 12-13T08, return +1 at 12-13T09, finished receipt +5 childB at 12-13T10.
    const order = await db.query<{ id: string }>(
      `INSERT INTO item_production_orders (business_id, location_id, output_item_id, reference, planned_quantity, status)
       VALUES ($1, $2, $3, 'WO-ESH-249', 5, 'in_progress') RETURNING id`,
      [retail.businessId, retail.branchA, retail.childB],
    );
    const orderId = order.rows[0].id;
    await db.query(
      `INSERT INTO item_production_order_actions (business_id, order_id, action, idempotency_key, detail, at)
       VALUES ($1, $2, 'issue', 'esh249-prod-issue', $3::jsonb, '2026-12-13T08:00:00Z'),
              ($1, $2, 'return', 'esh249-prod-return', $4::jsonb, '2026-12-13T09:00:00Z'),
              ($1, $2, 'receive', 'esh249-prod-receive', '{"quantity":"5"}'::jsonb, '2026-12-13T10:00:00Z')`,
      [
        retail.businessId,
        orderId,
        JSON.stringify({ issued: [{ materialItemId: retail.childA, quantity: "2.000000000", valueRial: "2000" }] }),
        JSON.stringify({ returned: [{ materialItemId: retail.childA, quantity: "1" }] }),
      ],
    );
  }

  // --- watch tenant: models vs physical serial units -----------------------
  const w = await seedBusiness("Watch ESH", "watch");
  watch.businessId = w.businessId;
  watch.branch = w.branches[0];
  watch.model = await insertItem(watch.branch, "Diver 300", { sku: "W-DIVER", tracking: "serial" });
  watch.modelNoCost = await insertItem(watch.branch, "Field 38", { sku: "W-FIELD", tracking: "serial" });
  watch.itemStockDisagrees = await insertItem(watch.branch, "Retired Model", { sku: "W-OLD", tracking: "serial", active: false });
  // Deliberately wrong item_stock figure: watch stock must use item_serials.
  await insertStock(watch.model, "99", 1);
  const serial = async (itemId: string, serialNumber: string, status: string, unitCost: number | null) => {
    const row = await db.query<{ id: string }>(
      `INSERT INTO item_serials (item_id, serial_number, status, unit_cost) VALUES ($1, $2, $3, $4) RETURNING id`,
      [itemId, serialNumber, status, unitCost],
    );
    watch.serials[serialNumber] = row.rows[0].id;
  };
  await serial(watch.model, "D-001", "in_stock", 100000);
  await serial(watch.model, "D-002", "in_stock", 120000);
  await serial(watch.model, "D-003", "reserved", 90000);
  await serial(watch.model, "D-004", "sold", 80000);
  await serial(watch.modelNoCost, "F-001", "in_stock", null);
  await serial(watch.itemStockDisagrees, "R-001", "in_stock", 50000);

  // --- watch movement documents (direct source rows, statuses untouched) ----
  {
    // Purchase receipt for D-001: +1 at 2026-12-01T08:00Z.
    const purchase = await db.query<{ id: string }>(
      `INSERT INTO item_purchases (business_id, location_id, note, received_at)
       VALUES ($1, $2, 'ESH-249 watch purchase', '2026-12-01T08:00:00Z') RETURNING id`,
      [watch.businessId, watch.branch],
    );
    await db.query(
      `INSERT INTO item_purchase_items (purchase_id, item_id, quantity, unit_cost, serial_id)
       VALUES ($1, $2, 1, 100000, $3)`,
      [purchase.rows[0].id, watch.model, watch.serials["D-001"]],
    );
    // Supplier return for D-003: -1 at 2026-12-02T08:00Z.
    const supplierReturn = await db.query<{ id: string }>(
      `INSERT INTO item_supplier_returns
         (business_id, location_id, purchase_id, settlement_method, total_value_rial, reason, idempotency_key, created_at, status, return_number)
       VALUES ($1, $2, $3, 'cash', 90000, 'esh249 watch return', 'esh249-watch-supplier-return', '2026-12-02T08:00:00Z', 'posted', 1)
       RETURNING id`,
      [watch.businessId, watch.branch, purchase.rows[0].id],
    );
    await db.query(
      `INSERT INTO item_supplier_return_items (return_id, item_id, serial_id, quantity, value_rial)
       VALUES ($1, $2, $3, 1, 90000)`,
      [supplierReturn.rows[0].id, watch.model, watch.serials["D-003"]],
    );
    // Watch sale occurrence event for D-004: -1 at 2026-12-05T08:00Z.
    await db.query(
      `INSERT INTO domain_events (business_id, location_id, event_type, payload, source_type, source_id, created_at)
       VALUES ($1, $2, 'watch.sale_revenue', $3::jsonb, 'watch_sale', $4, '2026-12-05T08:00:00Z')`,
      [
        watch.businessId,
        watch.branch,
        JSON.stringify({ serialId: watch.serials["D-004"], itemId: watch.model }),
        randomUUID(),
      ],
    );
    // Serial transfers: D-003 leaves at 12-06, D-001 arrives at 12-07.
    await db.query(
      `INSERT INTO domain_events (business_id, location_id, event_type, payload, source_type, source_id, created_at)
       VALUES ($1, $2, 'watch.serial_transfer', $3::jsonb, 'serial_transfer', $4, '2026-12-06T08:00:00Z'),
              ($1, $2, 'watch.serial_transfer', $5::jsonb, 'serial_transfer', $6, '2026-12-07T08:00:00Z')`,
      [
        watch.businessId,
        watch.branch,
        JSON.stringify({
          serialId: watch.serials["D-003"], fromLocationId: watch.branch, toLocationId: randomUUID(),
          fromItemId: watch.model, toItemId: randomUUID(),
        }),
        watch.serials["D-003"],
        JSON.stringify({
          serialId: watch.serials["D-001"], fromLocationId: randomUUID(), toLocationId: watch.branch,
          fromItemId: randomUUID(), toItemId: watch.model,
        }),
        watch.serials["D-001"],
      ],
    );
    // Reservation hold on D-002: placed 12-08T08, released 12-08T12.
    const customer = await db.query<{ id: string }>(
      `INSERT INTO parties (business_id, name) VALUES ($1, 'ESH Watch Customer') RETURNING id`,
      [watch.businessId],
    );
    await db.query(
      `INSERT INTO serial_reservations
         (business_id, location_id, serial_id, customer_id, status, release_reason, created_at, closed_at)
       VALUES ($1, $2, $3, $4, 'released', 'changed mind', '2026-12-08T08:00:00Z', '2026-12-08T12:00:00Z')`,
      [watch.businessId, watch.branch, watch.serials["D-002"], customer.rows[0].id],
    );
    // Serial customer return of D-004: requested 12-09T08, dispositioned sellable 12-09T10.
    const watchOrder = await db.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, opened_at)
       VALUES ($1, 9101, 'retail', 'open', '2026-12-05T07:55:00Z') RETURNING id`,
      [watch.branch],
    );
    const watchOrderItem = await db.query<{ id: string }>(
      `INSERT INTO order_items (location_id, order_id, item_id, name_snapshot, unit_price, quantity, status, retail_snapshot)
       VALUES ($1, $2, $3, 'Diver 300', 100000, 1, 'served', '{"kind":"watch","quantity":"1"}'::jsonb) RETURNING id`,
      [watch.branch, watchOrder.rows[0].id, watch.model],
    );
    await db.query(`UPDATE orders SET status = 'completed', closed_at = '2026-12-05T08:00:00Z' WHERE id = $1`, [watchOrder.rows[0].id]);
    await db.query(
      `INSERT INTO serial_returns
         (business_id, location_id, order_id, order_item_id, serial_id, status, disposition, reason, created_at, dispositioned_at)
       VALUES ($1, $2, $3, $4, $5, 'dispositioned', 'returned_sellable', 'esh249 serial return', '2026-12-09T08:00:00Z', '2026-12-09T10:00:00Z')`,
      [watch.businessId, watch.branch, watchOrder.rows[0].id, watchOrderItem.rows[0].id, watch.serials["D-004"]],
    );
    // Repair ticket for D-002: received 12-10T08, closed 12-10T12.
    await db.query(
      `INSERT INTO repair_tickets (location_id, ticket_number, serial_id, item_description, status, created_at, closed_at)
       VALUES ($1, 1, $2, 'Diver 300', 'closed', '2026-12-10T08:00:00Z', '2026-12-10T12:00:00Z')`,
      [watch.branch, watch.serials["D-002"]],
    );
  }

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
  // --- jewelry movement events ----------------------------------------------
  // Owned sale of soldPiece at 12-05, consignment sale of piece at 12-06 and a
  // gold buy-back creating piece at 12-07. These are the recorded sources the
  // gold/jewelry sell services emit.
  await db.query(
    `INSERT INTO domain_events (business_id, location_id, event_type, payload, source_type, source_id, created_at)
     VALUES ($1, $2, 'gold.sale_revenue', $3::jsonb, 'gold_sale', $4, '2026-12-05T08:00:00Z'),
            ($1, $2, 'gold.consignment_sale_revenue', $5::jsonb, 'gold_consignment_sale', $6, '2026-12-06T08:00:00Z'),
            ($1, $2, 'jewelry.gold_buy_back', $5::jsonb, 'gold_buy_back', $6, '2026-12-07T08:00:00Z')`,
    [
      jewelry.businessId,
      jewelry.branch,
      JSON.stringify({ itemId: jewelry.soldPiece }),
      jewelry.soldPiece,
      JSON.stringify({ itemId: jewelry.piece }),
      jewelry.piece,
    ],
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
  const a = await seedBusiness("Cars ESH", "automotive", ["Main", "Second"]);
  automotive.businessId = a.businessId;
  automotive.branchA = a.branches[0];
  automotive.branchB = a.branches[1];
  const seller = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, location_id, role, full_name, pin_hash)
     VALUES ($1, $2, 'owner', 'ESH Seller', 'x') RETURNING id`,
    [automotive.businessId, automotive.branchA],
  );
  const sellerId = seller.rows[0].id;
  automotive.model = await insertItem(automotive.branchA, "Peugeot 207 Panorama 1403", { sku: "CAR-207", tracking: "serial" });
  automotive.modelB = await insertItem(automotive.branchB, "Kia Cerato 1403", { sku: "CAR-KIA", tracking: "serial" });
  const insertCar = async (input: {
    key: string;
    locationId: string;
    modelId: string;
    serialNumber: string;
    serialStatus: string;
    stockNumber: string;
    make: string;
    model: string;
    trim?: string | null;
    modelYear?: number | null;
    state: string;
    condition?: "new" | "used";
    acquisitionDate: string;
    purchaseCost: number;
    askingPrice: number;
    minimumPrice?: number | null;
    soldOn?: string | null;
    salePrice?: number | null;
    frozenCost?: number | null;
    soldAt?: string | null;
  }): Promise<string> => {
    const serialRow = await db.query<{ id: string }>(
      `INSERT INTO item_serials (item_id, serial_number, status, unit_cost, sold_at)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.modelId, input.serialNumber, input.serialStatus, input.purchaseCost, input.soldAt ?? null],
    );
    const serialId = serialRow.rows[0].id;
    await db.query(
      `INSERT INTO automotive_vehicle_attributes
         (serial_id, business_id, location_id, make, model, trim, model_year, stock_number, vin, condition, state,
          acquisition_date, acquisition_source, purchase_cost_rial, asking_price_rial, minimum_price_rial,
          sold_on, sale_price_rial, frozen_effective_cost_rial, created_at, updated_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$19,$9,$10,$11,'dealer_purchase',$12,$13,$14,$15,$16,$17,$11::date + interval '8 hours',$11::date + interval '8 hours',$18)`,
      [
        serialId, automotive.businessId, input.locationId, input.make, input.model, input.trim ?? null,
        input.modelYear ?? null, input.stockNumber, input.condition ?? "new", input.state,
        input.acquisitionDate, input.purchaseCost, input.askingPrice, input.minimumPrice ?? null,
        input.soldOn ?? null, input.salePrice ?? null, input.frozenCost ?? null, sellerId, input.serialNumber,
      ],
    );
    automotive.cars[input.key] = serialId;
    return serialId;
  };
  // Branch A, model 1: six physical cars exercising every availability bucket.
  // S1 available (purchase 8bn + capitalized 0.5bn = effective 8.5bn, asking 10bn)
  const s1 = await insertCar({
    key: "S1", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-001",
    serialStatus: "in_stock", stockNumber: "CAR-001", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "in_stock", acquisitionDate: "2026-11-20", purchaseCost: 8_000_000_000,
    askingPrice: 10_000_000_000, minimumPrice: 9_500_000_000,
  });
  await db.query(
    `INSERT INTO automotive_vehicle_costs (business_id, location_id, serial_id, category, posting, amount_rial, incurred_on, notes)
     VALUES ($1, $2, $3, 'repair', 'capitalized', 500000000, '2026-11-21', 'esh249 capitalized cost')`,
    [automotive.businessId, automotive.branchA, s1],
  );
  // S2 reserved by an active hold while its own state is still in_stock (effective 6bn, asking 8bn)
  const s2 = await insertCar({
    key: "S2", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-002",
    serialStatus: "reserved", stockNumber: "CAR-002", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "in_stock", acquisitionDate: "2026-11-25", purchaseCost: 6_000_000_000,
    askingPrice: 8_000_000_000,
  });
  const carCustomer = await db.query<{ id: string }>(
    `INSERT INTO parties (business_id, name) VALUES ($1, 'ESH Car Customer') RETURNING id`,
    [automotive.businessId],
  );
  // S2 carries an ACTIVE hold (that is what makes it read «reserved» on the board).
  await db.query(
    `INSERT INTO serial_reservations
       (business_id, location_id, serial_id, customer_id, status, created_at)
     VALUES ($1, $2, $3, $4, 'active', '2026-12-06T08:00:00Z')`,
    [automotive.businessId, automotive.branchA, s2, carCustomer.rows[0].id],
  );
  // S3 sold on 2026-12-05 (sale occurrence active, excluded from stock value)
  const s3 = await insertCar({
    key: "S3", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-003",
    serialStatus: "sold", stockNumber: "CAR-003", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "sold", acquisitionDate: "2026-12-01", purchaseCost: 5_000_000_000,
    askingPrice: 7_500_000_000, soldOn: "2026-12-05", salePrice: 7_000_000_000, frozenCost: 5_000_000_000,
    soldAt: "2026-12-05",
  });
  await db.query(
    `INSERT INTO automotive_vehicle_sales
       (sale_id, business_id, location_id, serial_id, sold_on, acquired_on, stock_number, make, model, trim, model_year, condition, sale_price_rial, frozen_effective_cost_rial, sold_by, status)
     VALUES ($1,$2,$3,$4,'2026-12-05','2026-12-01','CAR-003','Peugeot','207','Panorama',1403,'new',7000000000,5000000000,$5,'active')`,
    [randomUUID(), automotive.businessId, automotive.branchA, s3, sellerId],
  );
  // S4 archived (unavailable)
  await insertCar({
    key: "S4", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-004",
    serialStatus: "in_stock", stockNumber: "CAR-004", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "archived", acquisitionDate: "2026-11-24", purchaseCost: 1_000_000_000,
    askingPrice: 1_500_000_000,
  });
  // S5 in transit to branch B (unavailable on both lots)
  const s5 = await insertCar({
    key: "S5", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-005",
    serialStatus: "in_stock", stockNumber: "CAR-005", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "transferred", acquisitionDate: "2026-11-28", purchaseCost: 4_000_000_000,
    askingPrice: 5_500_000_000,
  });
  await db.query(
    `INSERT INTO automotive_vehicle_transfers (business_id, serial_id, from_location_id, to_location_id, status, note, started_by, started_at)
     VALUES ($1, $2, $3, $4, 'in_transit', 'esh249 in transit', $5, '2026-12-08T08:00:00Z')`,
    [automotive.businessId, s5, automotive.branchA, automotive.branchB, sellerId],
  );
  // S7 sold 12-03, reversed 12-04, returned to the lot (available; effective 3bn, asking 4.5bn)
  const s7 = await insertCar({
    key: "S7", locationId: automotive.branchA, modelId: automotive.model, serialNumber: "VIN-007",
    serialStatus: "in_stock", stockNumber: "CAR-007", make: "Peugeot", model: "207", trim: "Panorama",
    modelYear: 1403, state: "returned", acquisitionDate: "2026-11-30", purchaseCost: 3_000_000_000,
    askingPrice: 4_500_000_000,
  });
  // A released historical hold on S7 (placed 12-06T09, released 12-06T10) — closed holds
  // do not affect current availability, they are history.
  await db.query(
    `INSERT INTO serial_reservations
       (business_id, location_id, serial_id, customer_id, status, release_reason, created_at, closed_at)
     VALUES ($1, $2, $3, $4, 'released', 'changed mind', '2026-12-06T09:00:00Z', '2026-12-06T10:00:00Z')`,
    [automotive.businessId, automotive.branchA, s7, carCustomer.rows[0].id],
  );
  const reversedSaleId = randomUUID();
  await db.query(
    `INSERT INTO automotive_vehicle_sales
       (sale_id, business_id, location_id, serial_id, sold_on, acquired_on, stock_number, make, model, trim, model_year, condition, sale_price_rial, frozen_effective_cost_rial, status, reversal_reason, reversed_at, created_at)
     VALUES ($1,$2,$3,$4,'2026-12-03','2026-11-30','CAR-007','Peugeot','207','Panorama',1403,'new',4000000000,3000000000,'reversed','esh249 customer changed mind','2026-12-04T10:00:00Z','2026-12-03T10:00:00Z')`,
    [reversedSaleId, automotive.businessId, automotive.branchA, s7],
  );
  // Cancelled transfer of S7 from branch A: out at 12-02T08, restored at 12-02T09.
  await db.query(
    `INSERT INTO automotive_vehicle_transfers (business_id, serial_id, from_location_id, to_location_id, status, note, started_by, started_at, cancelled_by, cancelled_at, cancel_reason)
     VALUES ($1, $2, $3, $4, 'cancelled', 'esh249 cancelled', $5, '2026-12-02T08:00:00Z', $5, '2026-12-02T09:00:00Z', 'changed route')`,
    [automotive.businessId, s7, automotive.branchA, automotive.branchB, sellerId],
  );
  // S6: completed transfer from branch A to branch B on 12-09; now model B's car at branch B.
  const s6 = await insertCar({
    key: "S6", locationId: automotive.branchB, modelId: automotive.modelB, serialNumber: "VIN-006",
    serialStatus: "in_stock", stockNumber: "CAR-006", make: "Kia", model: "Cerato", trim: null,
    modelYear: 1403, state: "in_stock", acquisitionDate: "2026-11-29", purchaseCost: 7_000_000_000,
    askingPrice: 9_500_000_000,
  });
  await db.query(
    `INSERT INTO automotive_vehicle_transfers (business_id, serial_id, from_location_id, to_location_id, status, note, started_by, started_at, completed_by, completed_at)
     VALUES ($1, $2, $3, $4, 'completed', 'esh249 completed', $5, '2026-12-09T08:00:00Z', $5, '2026-12-09T13:00:00Z')`,
    [automotive.businessId, s6, automotive.branchA, automotive.branchB, sellerId],
  );
  // A second automotive tenant: never leaks into the first tenant's reads.
  const otherAuto = await seedBusiness("Other Cars ESH", "automotive");
  automotive.otherBusinessId = otherAuto.businessId;
  automotive.otherBranch = otherAuto.branches[0];
  automotive.otherModel = await insertItem(automotive.otherBranch, "Other Tenant Car", { sku: "CAR-OTHER", tracking: "serial" });
  const otherSerial = await db.query<{ id: string }>(
    `INSERT INTO item_serials (item_id, serial_number, status, unit_cost)
     VALUES ($1, 'OTHER-VIN', 'in_stock', 1000) RETURNING id`,
    [automotive.otherModel],
  );
  automotive.otherCar = otherSerial.rows[0].id;
  await db.query(
    `INSERT INTO automotive_vehicle_attributes
       (serial_id, business_id, location_id, make, model, stock_number, condition, state, acquisition_date, purchase_cost_rial, asking_price_rial)
     VALUES ($1, $2, $3, 'Other', 'Car', 'OTHER-001', 'new', 'in_stock', '2026-11-01', 1000, 2000)`,
    [automotive.otherCar, automotive.otherBusinessId, automotive.otherBranch],
  );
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

  it("requires inventory.view for every operational read", async () => {
    const denied = await call("list_stock_levels", {}, retail.businessId, retail.branchA, new Set([PERMISSIONS.reportsView]));
    expect(denied.ok).toBe(false);
    const deniedMovements = await call("list_stock_movements", {}, retail.businessId, retail.branchA, new Set([PERMISSIONS.reportsView]));
    expect(deniedMovements.ok).toBe(false);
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

type MovementData = {
  supported: boolean;
  adapter: string;
  scope: { locationId: string; branchScoped: boolean };
  filters: { itemId: string | null; dateFrom: string | null; dateTo: string | null };
  definitions: string;
  sources: string[];
  unsupportedMetrics: string[];
  page: {
    limit: number; offset: number; total: number; returned: number; hasMore: boolean; nextOffset: number | null;
    rows: Array<{
      id: string; sourceType: string; sourceId: string; itemId: string | null; itemName: string | null;
      type: string; quantityDelta: string; unit: string; occurredAt: string; occurredOn: string; branchId: string;
      serialId?: string | null; serialNumber?: string | null; reference?: string | null;
    }>;
  };
};

describe("ESH-249 follow-up: derived stock movements for retail, watch and jewellery", () => {
  it("derives retail item movement history from source documents, newest first, and keeps totals independent of item_stock", async () => {
    const movements = await call("list_stock_movements", {}, retail.businessId, retail.branchA);
    expect(movements.ok).toBe(true);
    const data = dataOf<MovementData>(movements);
    expect(data.supported).toBe(true);
    expect(data.adapter).toBe("retail-variants");
    expect(data.scope).toEqual({ locationId: retail.branchA, branchScoped: true });
    expect(data.filters).toEqual({ itemId: null, dateFrom: null, dateTo: null });
    expect(data.sources.length).toBeGreaterThanOrEqual(9);
    expect(data.definitions).toMatch(/derived/i);
    expect(data.unsupportedMetrics.join(" ")).toMatch(/NRV/);
    expect(data.unsupportedMetrics.join(" ")).toMatch(/consign/i);
    expect(data.page.total).toBe(19);
    expect(data.page.returned).toBe(19);
    // Newest first: 2026-12-13T10:00Z production receipt is the latest row.
    expect(data.page.rows[0]).toMatchObject({
      type: "production_receipt",
      sourceType: "item_production_order",
      itemId: retail.childB,
      quantityDelta: "+5",
      unit: "item-quantity",
      occurredAt: "2026-12-13T10:00:00Z",
      occurredOn: "2026-12-13",
      branchId: retail.branchA,
    });
    expect(data.page.rows[1]).toMatchObject({ type: "production_material_returned", itemId: retail.childA, quantityDelta: "+1" });
    expect(data.page.rows[2]).toMatchObject({ type: "production_material_issued", itemId: retail.childA, quantityDelta: "-2" });
    for (let i = 1; i < data.page.rows.length; i += 1) {
      expect(data.page.rows[i - 1].occurredOn >= data.page.rows[i].occurredOn, `row ${i} order`).toBe(true);
    }

    const byType = (type: string) => data.page.rows.filter((r) => r.type === type);
    expect(byType("purchase_received")).toHaveLength(1);
    expect(byType("purchase_received")[0]).toMatchObject({
      sourceType: "item_purchase", itemId: retail.childA, quantityDelta: "+10.000000000", occurredOn: "2026-12-01",
    });
    expect(byType("supplier_return")).toHaveLength(2);
    expect(byType("supplier_return").find((r) => r.occurredOn === "2026-12-02")).toMatchObject({
      itemId: retail.childA, quantityDelta: "-2.000000000",
    });
    expect(byType("supplier_return").find((r) => r.occurredOn === "2026-12-03")).toMatchObject({
      itemId: retail.childA, quantityDelta: "-1.000000000",
    });
    expect(byType("supplier_return_reversed")[0]).toMatchObject({ itemId: retail.childA, quantityDelta: "+1.000000000", occurredOn: "2026-12-04" });
    const transferOuts = byType("transfer_out");
    expect(transferOuts).toHaveLength(2);
    expect(transferOuts.map((r) => r.quantityDelta).sort()).toEqual(["-1.000000000", "-3.000000000"]);
    expect(byType("transfer_cancelled_return")[0]).toMatchObject({ quantityDelta: "+1.000000000", occurredOn: "2026-12-05" });
    expect(byType("stock_count_variance")[0]).toMatchObject({ itemId: retail.childA, quantityDelta: "-1.000000000", occurredOn: "2026-12-06" });
    expect(byType("stock_count_reversal")[0]).toMatchObject({ itemId: retail.childA, quantityDelta: "+1.000000000", occurredOn: "2026-12-07" });
    expect(byType("opening_stock")[0]).toMatchObject({
      sourceType: "item_opening_stock", itemId: retail.childB, quantityDelta: "+4.000000000",
      occurredAt: "2026-11-30", occurredOn: "2026-11-30",
    });
    expect(byType("warehouse_receipt")[0]).toMatchObject({ itemId: retail.childA, quantityDelta: "+6.000000000", occurredOn: "2026-12-08" });
    expect(byType("warehouse_issue")[0]).toMatchObject({ itemId: retail.childB, quantityDelta: "-1.000000000", occurredOn: "2026-12-09" });
    // Retail invoice quantities come from the sold-line snapshot as numeric text ("2", "1").
    expect(byType("sold").map((r) => r.quantityDelta).sort()).toEqual(["-1", "-2"]);
    expect(byType("sale_void")[0]).toMatchObject({
      sourceType: "order_amendment", itemId: retail.childA, quantityDelta: "+1", occurredOn: "2026-12-12",
    });
    expect(byType("customer_return_restocked")[0]).toMatchObject({
      sourceType: "customer_return", itemId: retail.childA, quantityDelta: "+1.000000000", occurredOn: "2026-12-12",
    });

    // itemId filter
    const byItem = await call("list_stock_movements", { itemId: retail.childA }, retail.businessId, retail.branchA);
    const itemData = dataOf<MovementData>(byItem);
    expect(itemData.page.total).toBe(16);
    expect(itemData.page.rows.every((r) => r.itemId === retail.childA)).toBe(true);

    // Inclusive date range
    const dated = await call("list_stock_movements", { dateFrom: "2026-12-02", dateTo: "2026-12-02" }, retail.businessId, retail.branchA);
    const datedData = dataOf<MovementData>(dated);
    expect(datedData.page.total).toBe(1);
    expect(datedData.page.rows[0]).toMatchObject({ type: "supplier_return", quantityDelta: "-2.000000000" });
    expect(datedData.filters).toEqual({ itemId: null, dateFrom: "2026-12-02", dateTo: "2026-12-02" });

    // Pagination
    const firstPage = dataOf<MovementData>(
      await call("list_stock_movements", { limit: 5, offset: 0 }, retail.businessId, retail.branchA),
    );
    expect(firstPage.page).toMatchObject({ limit: 5, offset: 0, total: 19, returned: 5, hasMore: true, nextOffset: 5 });
    const lastPage = dataOf<MovementData>(
      await call("list_stock_movements", { limit: 5, offset: 15 }, retail.businessId, retail.branchA),
    );
    expect(lastPage.page).toMatchObject({ total: 19, returned: 4, hasMore: false, nextOffset: null });
    expect(lastPage.page.rows[2]).toMatchObject({ type: "purchase_received", quantityDelta: "+10.000000000" });
    expect(lastPage.page.rows[3]).toMatchObject({ type: "opening_stock", quantityDelta: "+4.000000000", occurredOn: "2026-11-30" });

    // Branch pinning: branch B sees only the inbound transfer line.
    const branchB = dataOf<MovementData>(
      await call("list_stock_movements", {}, retail.businessId, retail.branchB),
    );
    expect(branchB.page.total).toBe(1);
    expect(branchB.page.rows[0]).toMatchObject({
      type: "transfer_in", itemId: retail.branchBChild, quantityDelta: "+3.000000000",
      branchId: retail.branchB, occurredOn: "2026-12-03",
    });

    // Invalid itemId is a meaningful error, never an empty list.
    const invalid = await call("list_stock_movements", { itemId: "not-a-uuid" }, retail.businessId, retail.branchA);
    expect(invalid.ok).toBe(false);
    expect(dataOf<{ error: string }>(invalid).error).toBe("invalid_product_id");
  });

  it("derives watch physical-unit events from serial documents and events", async () => {
    const movements = await call("list_stock_movements", {}, watch.businessId, watch.branch);
    expect(movements.ok).toBe(true);
    const data = dataOf<MovementData>(movements);
    expect(data.adapter).toBe("watch");
    expect(data.definitions).toMatch(/physical-unit/i);
    expect(data.sources.join(" ")).toMatch(/serial_reservations/);
    expect(data.unsupportedMetrics.join(" ")).toMatch(/manual serial registration/i);
    expect(data.page.total).toBe(11);
    expect(data.page.rows[0]).toMatchObject({
      type: "repair_closed", sourceType: "repair_ticket", serialId: watch.serials["D-002"],
      serialNumber: "D-002", quantityDelta: "0", occurredOn: "2026-12-10", unit: "physical-unit",
    });
    expect(data.page.rows[1]).toMatchObject({ type: "in_repair", serialId: watch.serials["D-002"], quantityDelta: "0" });
    const find = (type: string, serialNumber: string) =>
      data.page.rows.find((r) => r.type === type && r.serialNumber === serialNumber);
    expect(find("purchase_received", "D-001")).toMatchObject({
      sourceType: "item_purchase", itemId: watch.model, quantityDelta: "+1", occurredOn: "2026-12-01",
    });
    expect(find("supplier_return", "D-003")).toMatchObject({
      sourceType: "item_supplier_return", itemId: watch.model, quantityDelta: "-1.000000000", occurredOn: "2026-12-02",
    });
    expect(find("sold", "D-004")).toMatchObject({
      sourceType: "watch_sale", itemId: watch.model, quantityDelta: "-1", occurredOn: "2026-12-05",
    });
    expect(find("transfer_out", "D-003")).toMatchObject({ sourceType: "serial_transfer", quantityDelta: "-1", occurredOn: "2026-12-06" });
    expect(find("transfer_in", "D-001")).toMatchObject({ sourceType: "serial_transfer", quantityDelta: "+1", occurredOn: "2026-12-07" });
    expect(find("reserved", "D-002")).toMatchObject({ sourceType: "serial_reservation", quantityDelta: "0", occurredOn: "2026-12-08" });
    expect(find("reservation_released", "D-002")).toMatchObject({ quantityDelta: "0", occurredOn: "2026-12-08" });
    expect(find("return_requested", "D-004")).toMatchObject({ sourceType: "serial_return", quantityDelta: "0", occurredOn: "2026-12-09" });
    expect(find("return_dispositioned", "D-004")).toMatchObject({ quantityDelta: "+1", occurredOn: "2026-12-09" });
    for (let i = 1; i < data.page.rows.length; i += 1) {
      expect(data.page.rows[i - 1].occurredOn >= data.page.rows[i].occurredOn).toBe(true);
    }

    const byModel = dataOf<MovementData>(
      await call("list_stock_movements", { itemId: watch.model }, watch.businessId, watch.branch),
    );
    expect(byModel.page.total).toBe(11);
    const otherModel = dataOf<MovementData>(
      await call("list_stock_movements", { itemId: watch.modelNoCost }, watch.businessId, watch.branch),
    );
    expect(otherModel.page.total).toBe(0);
    const dated = dataOf<MovementData>(
      await call("list_stock_movements", { dateFrom: "2026-12-05", dateTo: "2026-12-05" }, watch.businessId, watch.branch),
    );
    expect(dated.page.total).toBe(1);
    expect(dated.page.rows[0]).toMatchObject({ type: "sold", serialNumber: "D-004", quantityDelta: "-1" });
    const page = dataOf<MovementData>(
      await call("list_stock_movements", { limit: 3, offset: 0 }, watch.businessId, watch.branch),
    );
    expect(page.page).toMatchObject({ total: 11, returned: 3, hasMore: true, nextOffset: 3 });
  });

  it("derives jewellery piece events from gold sale and buy-back domain events and names unsupported classes", async () => {
    const movements = await call("list_stock_movements", {}, jewelry.businessId, jewelry.branch);
    expect(movements.ok).toBe(true);
    const data = dataOf<MovementData>(movements);
    expect(data.adapter).toBe("jewelry");
    expect(data.unsupportedMetrics.join(" ")).toMatch(/reservation/i);
    expect(data.page.total).toBe(3);
    expect(data.page.rows[0]).toMatchObject({
      type: "gold_buy_back", sourceType: "gold_buy_back", itemId: jewelry.piece, quantityDelta: "+1",
      unit: "piece", occurredOn: "2026-12-07",
    });
    expect(data.page.rows[1]).toMatchObject({
      type: "sold", sourceType: "gold_consignment_sale", itemId: jewelry.piece, quantityDelta: "-1", occurredOn: "2026-12-06",
    });
    expect(data.page.rows[2]).toMatchObject({
      type: "sold", sourceType: "gold_sale", itemId: jewelry.soldPiece, quantityDelta: "-1", occurredOn: "2026-12-05",
    });
    const byItem = dataOf<MovementData>(
      await call("list_stock_movements", { itemId: jewelry.piece }, jewelry.businessId, jewelry.branch),
    );
    expect(byItem.page.total).toBe(2);
    expect(byItem.page.rows.every((r) => r.itemId === jewelry.piece)).toBe(true);
  });
});

describe("ESH-249 follow-up: automotive adapter over vehicles, models and physical cars", () => {
  it("lists vehicle model catalogue records with physical-car availability counts", async () => {
    const list = await call("list_products", {}, automotive.businessId, automotive.branchA, invVehicles);
    expect(list.ok).toBe(true);
    const data = dataOf<{
      supported: boolean;
      adapter: string;
      counts: Record<string, number>;
      unsupportedMetrics: string[];
      unsupportedFilters: string[];
      page: { total: number; rows: Array<Record<string, unknown>> };
    }>(list);
    expect(data).toMatchObject({ supported: true, adapter: "automotive" });
    expect(data.page.total).toBe(1);
    expect(data.page.rows[0]).toMatchObject({
      recordType: "vehicle_model",
      id: automotive.model,
      name: "Peugeot 207 Panorama 1403",
      sku: "CAR-207",
      isActive: true,
      make: "Peugeot",
      model: "207",
      trim: "Panorama",
      modelYear: 1403,
      physicalCarCount: 6,
      unitCounts: { available: 2, reserved: 1, sold: 1, unavailable: 2, total: 6 },
    });
    expect(data.counts).toMatchObject({
      modelRecords: 1, activeModelRecords: 1, inactiveModelRecords: 0, physicalCars: 6,
      availableCars: 2, reservedCars: 1, soldCars: 1, unavailableCars: 2,
    });
    expect(data.unsupportedMetrics.join(" ")).toMatch(/item_stock/);
    expect(data.page.rows[0]).not.toHaveProperty("purchaseCostRial");

    const summary = dataOf<{ counts: Record<string, number> }>(
      await call("get_catalogue_summary", {}, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(summary.counts).toEqual(data.counts);

    // Search matches model text or any physical car identity; no other tenant leaks in.
    const byVin = dataOf<{ page: { total: number } }>(
      await call("list_products", { query: "VIN-007" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(byVin.page.total).toBe(1);
    const byStockNumber = dataOf<{ page: { total: number } }>(
      await call("list_products", { query: "CAR-002" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(byStockNumber.page.total).toBe(1);
    const byOtherModel = dataOf<{ page: { total: number } }>(
      await call("list_products", { query: "Kia" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(byOtherModel.page.total).toBe(0);
    const byOtherTenant = dataOf<{ page: { total: number } }>(
      await call("list_products", { query: "Other Tenant Car" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(byOtherTenant.page.total).toBe(0);

    // Unsupported filters are named explicitly; no variant families exist.
    const family = dataOf<{ page: { total: number }; unsupportedFilters: string[] }>(
      await call("list_products", { type: "family", category: "suv" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(family.page.total).toBe(0);
    expect(family.unsupportedFilters.join(" ")).toMatch(/type:family/);
    expect(family.unsupportedFilters).toContain("category");
    const inactive = dataOf<{ page: { total: number } }>(
      await call("list_products", { status: "inactive" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(inactive.page.total).toBe(0);
  });

  it("returns model detail with its physical cars and redacts cost/margin without vehicles.cost_view exactly like the vehicle API", async () => {
    const withCost = await call("get_product", { productId: automotive.model }, automotive.businessId, automotive.branchA, invVehiclesCost);
    expect(withCost.ok).toBe(true);
    const detail = dataOf<{
      adapter: string;
      product: { recordType: string; costRedacted: boolean; cars: Array<Record<string, unknown>> };
    }>(withCost);
    expect(detail.adapter).toBe("automotive");
    expect(detail.product.recordType).toBe("vehicle_model");
    expect(detail.product.costRedacted).toBe(false);
    expect(detail.product.cars).toHaveLength(6);
    const car1 = detail.product.cars.find((c) => c.stockNumber === "CAR-001")!;
    expect(car1).toMatchObject({
      serialId: automotive.cars.S1,
      state: "in_stock",
      availability: "available",
      purchaseCostRial: 8_000_000_000,
      effectiveCostRial: 8_500_000_000,
      potentialMarginRial: 1_500_000_000,
      askingPriceRial: 10_000_000_000,
      minimumPriceRial: 9_500_000_000,
    });
    const car2 = detail.product.cars.find((c) => c.stockNumber === "CAR-002")!;
    expect(car2).toMatchObject({ state: "in_stock", availability: "reserved" });

    const redacted = await call("get_product", { productId: automotive.model }, automotive.businessId, automotive.branchA, invVehicles);
    expect(redacted.ok).toBe(true);
    const redactedData = dataOf<{ product: { costRedacted: boolean; cars: Array<Record<string, unknown>> } }>(redacted);
    expect(redactedData.product.costRedacted).toBe(true);
    const hiddenCar = redactedData.product.cars.find((c) => c.stockNumber === "CAR-001")!;
    for (const field of ["purchaseCostRial", "effectiveCostRial", "minimumPriceRial", "potentialMarginRial", "costs"]) {
      expect(Object.prototype.hasOwnProperty.call(hiddenCar, field), field).toBe(false);
    }
    expect(hiddenCar).toMatchObject({ askingPriceRial: 10_000_000_000, availability: "available", serialId: automotive.cars.S1 });

    // The adapter reads the same service as the vehicle API route.
    const apiList = await automotiveService.listVehicles({ businessId: automotive.businessId, locationId: automotive.branchA });
    expect(apiList.total).toBe(6);
    expect(detail.product.cars.map((c) => c.serialId).sort()).toEqual(apiList.vehicles.map((v) => v.serialId).sort());
    const apiCar = await automotiveService.getVehicle(automotive.businessId, automotive.cars.S1, undefined, { locationId: automotive.branchA });
    expect(apiCar?.effectiveCostRial).toBe(8_500_000_000);

    // Cross-branch and cross-tenant detail lookups answer not-found.
    const crossBranch = await call("get_product", { productId: automotive.modelB }, automotive.businessId, automotive.branchA, invVehicles);
    expect(crossBranch.ok).toBe(false);
    expect(dataOf<{ error: string }>(crossBranch).error).toBe("product_not_found");
    const crossTenant = await call("get_product", { productId: automotive.otherModel }, automotive.businessId, automotive.branchA, invVehicles);
    expect(crossTenant.ok).toBe(false);
    expect(dataOf<{ error: string }>(crossTenant).error).toBe("product_not_found");
  });

  it("reports model stock by car availability, values only held cars, and hides value/margin without vehicles.cost_view", async () => {
    const withCost = await call("list_stock_levels", {}, automotive.businessId, automotive.branchA, invVehiclesCost);
    expect(withCost.ok).toBe(true);
    const data = dataOf<{
      adapter: string;
      definitions: { quantity: string; value: string };
      unsupportedMetrics: string[];
      unsupportedFilters: string[];
      page: { total: number; rows: Array<Record<string, unknown>> };
      totals: Record<string, unknown>;
    }>(withCost);
    expect(data.adapter).toBe("automotive");
    expect(data.definitions.quantity).toMatch(/item_stock is never used/);
    expect(data.unsupportedMetrics.join(" ")).toMatch(/reorder point/i);
    expect(data.page.total).toBe(1);
    const row = data.page.rows[0];
    expect(row).toMatchObject({
      id: automotive.model,
      tracking: "serial",
      quantity: "2",
      costRedacted: false,
      hasMissingCost: false,
      level: "ok",
      unitCounts: { available: 2, reserved: 1, sold: 1, unavailable: 2, total: 6 },
      stockValueRial: 17_500_000_000,
      stockValueRialText: "17500000000",
      askingTotalRial: 22_500_000_000,
      askingTotalRialText: "22500000000",
      potentialMarginRial: 5_000_000_000,
    });
    expect(data.totals).toMatchObject({
      count: 1,
      lowStockCount: 0,
      outOfStockCount: 0,
      totalUnits: "2",
      totalAvailableCars: 2,
      totalReservedCars: 1,
      totalSoldCars: 1,
      totalUnavailableCars: 2,
      totalPhysicalCars: 6,
      totalStockValueRial: 17_500_000_000,
      totalStockValueRialText: "17500000000",
      totalPotentialMarginRial: 5_000_000_000,
      totalAskingRial: 22_500_000_000,
      totalAskingRialText: "22500000000",
      modelsWithMissingCost: 0,
      costRedacted: false,
    });
    expect(data.totals.totalPhysicalCars).toBe(
      (await automotiveService.listVehicles({ businessId: automotive.businessId, locationId: automotive.branchA })).total,
    );

    const summary = dataOf<{ totals: Record<string, unknown> }>(
      await call("get_stock_summary", {}, automotive.businessId, automotive.branchA, invVehiclesCost),
    );
    expect(summary.totals).toEqual(data.totals);

    const withoutCost = dataOf<{
      page: { rows: Array<Record<string, unknown>> };
      totals: Record<string, unknown>;
    }>(await call("list_stock_levels", {}, automotive.businessId, automotive.branchA, invVehicles));
    const hiddenRow = withoutCost.page.rows[0];
    expect(hiddenRow).toMatchObject({
      id: automotive.model, quantity: "2", costRedacted: true, askingTotalRial: 22_500_000_000,
      unitCounts: { available: 2, reserved: 1, sold: 1, unavailable: 2, total: 6 },
    });
    for (const field of ["stockValueRial", "stockValueRialText", "potentialMarginRial", "hasMissingCost"]) {
      expect(Object.prototype.hasOwnProperty.call(hiddenRow, field), field).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(withoutCost.totals, `total${field[0].toUpperCase()}${field.slice(1)}`), field).toBe(false);
    }
    expect(withoutCost.totals).toMatchObject({
      count: 1, totalUnits: "2", totalPhysicalCars: 6, costRedacted: true, totalAskingRial: 22_500_000_000,
    });
    expect(withoutCost.totals).not.toHaveProperty("totalStockValueRial");
    expect(withoutCost.totals).not.toHaveProperty("totalPotentialMarginRial");
    expect(withoutCost.totals).not.toHaveProperty("modelsWithMissingCost");

    const item = dataOf<{ item: Record<string, unknown> }>(
      await call("get_stock_item", { productId: automotive.model }, automotive.businessId, automotive.branchA, invVehiclesCost),
    );
    expect(item.item).toMatchObject({ id: automotive.model, quantity: "2", stockValueRial: 17_500_000_000 });
    const missing = await call("get_stock_item", { productId: randomUUID() }, automotive.businessId, automotive.branchA, invVehiclesCost);
    expect(missing.ok).toBe(false);
    expect(dataOf<{ error: string }>(missing).error).toBe("stock_item_not_found");
    const crossBranch = await call("get_stock_item", { productId: automotive.modelB }, automotive.businessId, automotive.branchA, invVehiclesCost);
    expect(crossBranch.ok).toBe(false);

    // Branch B has its own model's car only; unsupported filters are named.
    const branchB = dataOf<{ page: { total: number; rows: Array<Record<string, unknown>> }; unsupportedFilters: string[] }>(
      await call("list_stock_levels", { category: "sedan", valuation: "valued" }, automotive.businessId, automotive.branchB, invVehiclesCost),
    );
    expect(branchB.page.total).toBe(1);
    expect(branchB.page.rows[0]).toMatchObject({
      id: automotive.modelB, quantity: "1", stockValueRial: 7_000_000_000,
      unitCounts: { available: 1, reserved: 0, sold: 0, unavailable: 0, total: 1 },
    });
    expect(branchB.unsupportedFilters.sort()).toEqual(["category", "valuation"]);

    // Another automotive tenant sees only its own car.
    const otherTenant = dataOf<{ page: { rows: Array<{ id: string }> } }>(
      await call("list_stock_levels", {}, automotive.otherBusinessId, automotive.otherBranch, invVehicles),
    );
    expect(otherTenant.page.rows.map((r) => r.id)).toEqual([automotive.otherModel]);
  });

  it("requires vehicles.view in addition to inventory.view, and refuses uncovered trades explicitly", async () => {
    for (const [name, args] of [
      ["list_products", {}],
      ["get_product", { productId: automotive.model }],
      ["get_catalogue_summary", {}],
      ["list_stock_levels", {}],
      ["get_stock_item", { productId: automotive.model }],
      ["get_stock_summary", {}],
      ["list_stock_movements", {}],
    ] as const) {
      const denied = await call(name, args as Record<string, unknown>, automotive.businessId, automotive.branchA, inv);
      expect(denied.ok, name).toBe(false);
      expect(dataOf<{ error: string; permission?: string }>(denied), name).toMatchObject({
        error: "MISSING_PERMISSION",
        permission: PERMISSIONS.vehiclesView,
      });
    }
    // inventory.view alone keeps working on every other adapter.
    const watchOk = await call("list_stock_levels", {}, watch.businessId, watch.branch, inv);
    expect(watchOk.ok).toBe(true);

    // Accounting disabled blocks the automotive adapter through the same executor gate.
    await db.query(
      `INSERT INTO business_app_availability (business_id, app_key, state) VALUES ($1, 'accounting', 'disabled')`,
      [automotive.otherBusinessId],
    );
    try {
      const blocked = await call("list_stock_levels", {}, automotive.otherBusinessId, automotive.otherBranch, invVehicles);
      expect(blocked.ok).toBe(false);
      expect(dataOf<{ error: string; app: string }>(blocked)).toMatchObject({ error: "app_unavailable", app: "accounting" });
    } finally {
      await db.query(`DELETE FROM business_app_availability WHERE business_id = $1 AND app_key = 'accounting'`, [automotive.otherBusinessId]);
    }

    // A trade with no sellable catalogue (advertising agency) answers explicitly unsupported.
    const agency = await seedBusiness("Agency ESH", "advertising_agency");
    const noCatalogue = await call("list_products", {}, agency.businessId, agency.branches[0], inv);
    expect(noCatalogue.ok).toBe(true);
    expect(dataOf<{ supported: boolean; adapter: string; code: string }>(noCatalogue)).toMatchObject({
      supported: false,
      adapter: "unsupported",
      code: "no_sellable_catalogue:catalogue.list",
    });
    const noStock = dataOf<{ supported: boolean; code: string }>(
      await call("list_stock_levels", {}, agency.businessId, agency.branches[0], inv),
    );
    expect(noStock).toMatchObject({ supported: false, code: "no_sellable_catalogue:stock.list" });
  });

  it("derives automotive movement history from acquisition, transfer, sale and hold documents with branch and date filtering", async () => {
    const movements = await call("list_stock_movements", {}, automotive.businessId, automotive.branchA, invVehicles);
    expect(movements.ok).toBe(true);
    const data = dataOf<MovementData>(movements);
    expect(data.adapter).toBe("automotive");
    expect(data.supported).toBe(true);
    expect(data.scope).toEqual({ locationId: automotive.branchA, branchScoped: true });
    expect(data.unsupportedMetrics.join(" ")).toMatch(/cost ledger|price-history/i);
    expect(data.page.total).toBe(16);
    expect(data.page.rows[0]).toMatchObject({
      type: "transfer_out", sourceType: "automotive_vehicle_transfer", serialId: automotive.cars.S6,
      quantityDelta: "-1", unit: "physical-unit", occurredOn: "2026-12-09", branchId: automotive.branchA,
    });
    expect(data.page.rows[1]).toMatchObject({ type: "transfer_out", serialId: automotive.cars.S5, quantityDelta: "-1", occurredOn: "2026-12-08" });
    expect(data.page.rows[2]).toMatchObject({ type: "reservation_released", serialId: automotive.cars.S7, quantityDelta: "0", occurredOn: "2026-12-06" });
    expect(data.page.rows[3]).toMatchObject({ type: "reserved", serialId: automotive.cars.S7, quantityDelta: "0", occurredOn: "2026-12-06" });
    expect(data.page.rows[4]).toMatchObject({ type: "reserved", serialId: automotive.cars.S2, quantityDelta: "0", occurredOn: "2026-12-06" });
    expect(data.page.rows[5]).toMatchObject({ type: "sold", sourceType: "automotive_vehicle_sale", serialId: automotive.cars.S3, quantityDelta: "-1", occurredOn: "2026-12-05" });
    expect(data.page.rows[6]).toMatchObject({ type: "sale_reversed", serialId: automotive.cars.S7, quantityDelta: "+1", occurredOn: "2026-12-04" });
    expect(data.page.rows[7]).toMatchObject({ type: "sold", serialId: automotive.cars.S7, quantityDelta: "-1", occurredOn: "2026-12-03" });
    for (let i = 1; i < data.page.rows.length; i += 1) {
      expect(data.page.rows[i - 1].occurredOn >= data.page.rows[i].occurredOn, `row ${i} order`).toBe(true);
    }
    const sortedTypes = (type: string) => data.page.rows.filter((r) => r.type === type);
    expect(sortedTypes("acquired")).toHaveLength(6);
    expect(sortedTypes("acquired").every((r) => r.quantityDelta === "+1" && r.itemId === automotive.model)).toBe(true);
    expect(sortedTypes("transfer_out")).toHaveLength(3);
    expect(sortedTypes("transfer_cancelled_return")[0]).toMatchObject({
      serialId: automotive.cars.S7, quantityDelta: "+1", occurredOn: "2026-12-02",
    });
    expect(sortedTypes("sold").map((r) => r.serialId).sort()).toEqual([automotive.cars.S3, automotive.cars.S7].sort());
    expect(data.page.rows.some((r) => r.serialId === automotive.cars.S1 && r.type === "reserved")).toBe(false);

    // itemId + inclusive date range
    const dated = dataOf<MovementData>(
      await call(
        "list_stock_movements",
        { itemId: automotive.model, dateFrom: "2026-12-03", dateTo: "2026-12-04" },
        automotive.businessId,
        automotive.branchA,
        invVehicles,
      ),
    );
    expect(dated.page.total).toBe(2);
    expect(dated.page.rows.map((r) => r.type)).toEqual(["sale_reversed", "sold"]);
    expect(dated.page.rows.every((r) => r.serialId === automotive.cars.S7 && r.itemId === automotive.model)).toBe(true);

    const holdsOnly = dataOf<MovementData>(
      await call("list_stock_movements", { dateFrom: "2026-12-06", dateTo: "2026-12-06" }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(holdsOnly.page.total).toBe(3);
    expect(holdsOnly.page.rows.map((r) => r.type).sort()).toEqual(["reservation_released", "reserved", "reserved"]);

    // Pagination
    const firstPage = dataOf<MovementData>(
      await call("list_stock_movements", { limit: 4, offset: 0 }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(firstPage.page).toMatchObject({ total: 16, returned: 4, hasMore: true, nextOffset: 4 });
    const lastPage = dataOf<MovementData>(
      await call("list_stock_movements", { limit: 4, offset: 12 }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(lastPage.page).toMatchObject({ total: 16, returned: 4, hasMore: false, nextOffset: null });

    // Branch B sees its own car's acquisition and the completed inbound transfer only.
    const branchB = dataOf<MovementData>(
      await call("list_stock_movements", {}, automotive.businessId, automotive.branchB, invVehicles),
    );
    expect(branchB.page.total).toBe(2);
    expect(branchB.page.rows[0]).toMatchObject({
      type: "transfer_in", serialId: automotive.cars.S6, quantityDelta: "+1", occurredOn: "2026-12-09", branchId: automotive.branchB,
    });
    expect(branchB.page.rows[1]).toMatchObject({ type: "acquired", serialId: automotive.cars.S6, itemId: automotive.modelB, occurredOn: "2026-11-29" });

    // The car that moved to branch B now points at that branch's model row, so
    // filtering branch A's history by modelB returns only that outbound transfer
    // line — never branch B's own acquisition or inbound rows.
    const otherModel = dataOf<MovementData>(
      await call("list_stock_movements", { itemId: automotive.modelB }, automotive.businessId, automotive.branchA, invVehicles),
    );
    expect(otherModel.page.total).toBe(1);
    expect(otherModel.page.rows[0]).toMatchObject({
      type: "transfer_out", serialId: automotive.cars.S6, occurredOn: "2026-12-09", branchId: automotive.branchA,
    });
    const invalid = await call("list_stock_movements", { itemId: "nope" }, automotive.businessId, automotive.branchA, invVehicles);
    expect(invalid.ok).toBe(false);
    expect(dataOf<{ error: string }>(invalid).error).toBe("invalid_product_id");

    // Tenant isolation: the other automotive tenant sees only its own car's acquisition.
    const otherTenant = dataOf<MovementData>(
      await call("list_stock_movements", {}, automotive.otherBusinessId, automotive.otherBranch, invVehicles),
    );
    expect(otherTenant.page.total).toBe(1);
    expect(otherTenant.page.rows[0]).toMatchObject({ type: "acquired", serialId: automotive.otherCar });
    expect(otherTenant.page.rows.some((r) => r.itemId === automotive.model)).toBe(false);
    expect(data.page.rows.some((r) => r.serialId === automotive.otherCar)).toBe(false);
  });
});
