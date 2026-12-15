/**
 * ESH-249 follow-up (#1674) — the automotive adapter for the shared
 * operational catalogue, stock and movement reads.
 *
 * The automotive model is deliberately not quantity-only stock:
 *   * `items` (tracking = 'serial') is the model/trim catalogue entry,
 *   * `item_serials` is one physical car,
 *   * `automotive_vehicle_attributes` (migration 0212) is the car's 1:1
 *     record: identity, condition, lifecycle `state`, pricing and cost facts.
 *
 * This module composes the same services the `/api/automotive/vehicles`
 * routes use (`listVehicles` for the board, `getVehicle` for one car) and the
 * board's own `availabilityForVehicle` rule, so the MCP answers cannot drift
 * from the screen. It never reads `item_stock`: a model carries no quantity of
 * its own; quantity is always a count of physical cars.
 *
 * Cost visibility follows the vehicle API exactly: `vehicles.cost_view` is
 * needed for cost/margin fields; without it every car DTO goes through
 * `redactVehicleCostSensitive` and the aggregate cost fields are omitted
 * (`costRedacted: true`). `vehicles.view` itself is checked by the caller
 * before this module runs.
 */
import Decimal from "decimal.js";
import { query } from "./db";
import { availabilityForVehicle, type VehicleAvailability } from "./automotive-board";
import { redactVehicleCostSensitive } from "./automotive";
import { listVehicles, type VehicleListItem } from "./automotive-service";
import { classifyStockLevel } from "./retail-stock";
import type { CatalogueDefinitions, CatalogueListQuery, CatalogueReadContext } from "./operational-catalogue-read-service";
import type { MovementCollectorResult, OperationalMovementRow } from "./operational-read-adapters";

export const AUTOMOTIVE_CATALOGUE_DEFINITIONS: CatalogueDefinitions = {
  record:
    "one vehicle model/trim catalogue entry (items row, tracking = 'serial') that has at least one physical car in automotive_vehicle_attributes at the branch; a physical car is one item_serials row with its automotive_vehicle_attributes record",
  quantity:
    "physical cars counted by derived availability: available, reserved, sold or unavailable; a model carries no item_stock quantity",
  value:
    "effective acquisition cost (purchase_cost_rial + active capitalized vehicle costs) of available and reserved cars, reported by the stock tools; requires vehicles.cost_view and is omitted otherwise",
};

export const AUTOMOTIVE_STOCK_DEFINITIONS = {
  quantity:
    "quantity = number of physical cars of this model whose derived availability is available (an active hold or state reserved reads reserved; state sold reads sold; archived or transferred reads unavailable); item_stock is never used",
  value:
    "effective cost = purchase_cost_rial + active capitalized vehicle costs for available and reserved cars; sold and unavailable cars are excluded; requires vehicles.cost_view, otherwise the cost fields are omitted and costRedacted is true; totals sum exact Decimal strings",
};

export const AUTOMOTIVE_MOVEMENT_DEFINITIONS =
  "derived movement history, newest first: vehicle acquisition (automotive_vehicle_attributes.acquisition_date), branch transfer start/completion/cancellation (automotive_vehicle_transfers), sale occurrences and reversals (automotive_vehicle_sales) and hold placement/closure (serial_reservations); branch-scoped to the connection's authorized branch; quantityDelta is cars (+1 in, -1 out, 0 for unit events) and never reads item_stock";

export const AUTOMOTIVE_MOVEMENT_SOURCES = [
  "automotive_vehicle_attributes (acquisition)",
  "automotive_vehicle_transfers",
  "automotive_vehicle_sales",
  "serial_reservations (vehicle holds)",
] as const;

export const AUTOMOTIVE_MOVEMENT_UNSUPPORTED = [
  "vehicle cost ledger rows and price-history revisions are value events, not stock quantity movements (costs require vehicles.cost_view)",
  "state-only changes without an acquisition, transfer, sale or reservation document (for example a direct archive or relist) are kept on the vehicle row and domain events, not as movement rows",
  "trade-in link rows are not a separate movement: each side is already recorded as the acquired car's acquisition and the sold car's sale occurrence",
] as const;

interface ModelRow {
  [key: string]: unknown;
  id: string;
  name: string;
  sku: string | null;
  is_active: boolean;
}

interface AvailableCar {
  car: VehicleListItem;
  modelId: string;
  availability: VehicleAvailability;
}

interface BranchFleet {
  models: Map<string, ModelRow>;
  carsByModel: Map<string, AvailableCar[]>;
  allCars: AvailableCar[];
}

function canSeeCost(ctx: CatalogueReadContext): boolean {
  return ctx.access?.canSeeVehicleCost === true;
}

/**
 * Every physical car at the branch, with its model catalogue row and derived
 * availability. `listVehicles` caps one page at 500 rows, so the read follows
 * its own `total` until every car is in hand — totals must never be a partial
 * page's totals.
 */
async function loadBranchFleet(ctx: CatalogueReadContext): Promise<BranchFleet> {
  const raw: VehicleListItem[] = [];
  let offset = 0;
  const limit = 500;
  for (let guard = 0; guard < 200; guard += 1) {
    const page = await listVehicles({ businessId: ctx.businessId, locationId: ctx.locationId, limit, offset });
    raw.push(...page.vehicles);
    offset += page.vehicles.length;
    if (page.vehicles.length === 0 || offset >= page.total) break;
  }
  if (raw.length === 0) {
    return { models: new Map(), carsByModel: new Map(), allCars: [] };
  }
  const serialIds = raw.map((car) => car.serialId);
  const { rows: serialRows } = await query<{ id: string; item_id: string }>(
    `SELECT s.id, s.item_id
       FROM item_serials s
       JOIN items i ON i.id = s.item_id
       JOIN locations l ON l.id = i.location_id
      WHERE s.id = ANY($1::uuid[]) AND l.business_id = $2 AND i.location_id = $3`,
    [serialIds, ctx.businessId, ctx.locationId],
  );
  const modelBySerial = new Map(serialRows.map((row) => [row.id, row.item_id]));
  const modelIds = [...new Set(serialRows.map((row) => row.item_id))];
  if (modelIds.length === 0) {
    return { models: new Map(), carsByModel: new Map(), allCars: [] };
  }
  const { rows: modelRows } = await query<ModelRow>(
    `SELECT i.id, i.name, i.sku, i.is_active
       FROM items i
       JOIN locations l ON l.id = i.location_id
      WHERE i.id = ANY($1::uuid[]) AND i.location_id = $2 AND l.business_id = $3`,
    [modelIds, ctx.locationId, ctx.businessId],
  );
  const models = new Map(modelRows.map((row) => [row.id, row]));
  const carsByModel = new Map<string, AvailableCar[]>();
  const allCars: AvailableCar[] = [];
  for (const car of raw) {
    const modelId = modelBySerial.get(car.serialId);
    if (!modelId || !models.has(modelId)) continue;
    const entry: AvailableCar = {
      car,
      modelId,
      availability: availabilityForVehicle({
        state: car.state,
        hasActiveReservation: car.reservedForCustomerId != null,
      }),
    };
    allCars.push(entry);
    const list = carsByModel.get(modelId);
    if (list) list.push(entry);
    else carsByModel.set(modelId, [entry]);
  }
  return { models, carsByModel, allCars };
}

function emptyCounts(): Record<VehicleAvailability, number> {
  return { available: 0, reserved: 0, sold: 0, unavailable: 0 };
}

function countByAvailability(cars: readonly AvailableCar[]): Record<VehicleAvailability, number> & { total: number } {
  const counts = emptyCounts();
  for (const entry of cars) counts[entry.availability] += 1;
  return { ...counts, total: cars.length };
}

function searchMatchesModel(model: ModelRow, cars: readonly AvailableCar[], needle: string): boolean {
  if (!needle) return true;
  if (`${model.name} ${model.sku ?? ""}`.toLowerCase().includes(needle)) return true;
  return cars.some(({ car }) =>
    [car.displayName, car.make, car.model, car.trim ?? "", car.stockNumber, car.vin ?? "", car.chassisNumber ?? "", car.plateNumber ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(needle),
  );
}

function modelIdentity(cars: readonly AvailableCar[]): {
  make: string | null;
  model: string | null;
  trim: string | null;
  modelYear: number | null;
} {
  const first = cars[0]?.car;
  return {
    make: first?.make ?? null,
    model: first?.model ?? null,
    trim: first?.trim ?? null,
    modelYear: first?.modelYear ?? null,
  };
}

function modelCounts(fleet: BranchFleet): Record<string, number> {
  const counts = { modelRecords: 0, activeModelRecords: 0, inactiveModelRecords: 0, physicalCars: fleet.allCars.length,
    availableCars: 0, reservedCars: 0, soldCars: 0, unavailableCars: 0 };
  for (const [modelId, model] of fleet.models) {
    if (!fleet.carsByModel.has(modelId)) continue;
    counts.modelRecords += 1;
    if (model.is_active) counts.activeModelRecords += 1;
    else counts.inactiveModelRecords += 1;
  }
  for (const entry of fleet.allCars) {
    if (entry.availability === "available") counts.availableCars += 1;
    else if (entry.availability === "reserved") counts.reservedCars += 1;
    else if (entry.availability === "sold") counts.soldCars += 1;
    else counts.unavailableCars += 1;
  }
  return counts;
}

function catalogueRows(fleet: BranchFleet, listQuery: CatalogueListQuery): Record<string, unknown>[] {
  const needle = listQuery.search.toLowerCase();
  const rows: Record<string, unknown>[] = [];
  for (const [modelId, model] of fleet.models) {
    const cars = fleet.carsByModel.get(modelId);
    if (!cars || cars.length === 0) continue;
    if (listQuery.status === "active" && !model.is_active) continue;
    if (listQuery.status === "inactive" && model.is_active) continue;
    if (listQuery.type === "family") continue; // automotive catalogue rows are single models; there are no variant families
    if (!searchMatchesModel(model, cars, needle)) continue;
    const unitCounts = countByAvailability(cars);
    rows.push({
      recordType: "vehicle_model",
      id: model.id,
      name: model.name,
      sku: model.sku,
      isActive: model.is_active,
      ...modelIdentity(cars),
      physicalCarCount: unitCounts.total,
      unitCounts,
    });
  }
  rows.sort((a, b) => String(a.name).localeCompare(String(b.name), "fa"));
  return rows;
}

function catalogueUnsupportedFilters(listQuery: CatalogueListQuery): string[] {
  const unsupported: string[] = [];
  if (listQuery.category) unsupported.push("category");
  if (listQuery.type === "family") unsupported.push("type:family (automotive catalogue entries are single models)");
  return unsupported;
}

export async function listAutomotiveCatalogueRows(
  ctx: CatalogueReadContext,
  listQuery: CatalogueListQuery,
): Promise<{ rows: Record<string, unknown>[]; counts: Record<string, number>; unsupportedMetrics: string[]; unsupportedFilters: string[] }> {
  const fleet = await loadBranchFleet(ctx);
  return {
    rows: catalogueRows(fleet, listQuery),
    counts: modelCounts(fleet),
    unsupportedMetrics: [
      "model-level item_stock quantity for serial-tracked cars (quantity is physical cars by availability)",
      "catalogue monetary value (use get_stock_summary with vehicles.cost_view)",
    ],
    unsupportedFilters: catalogueUnsupportedFilters(listQuery),
  };
}

export async function getAutomotiveCatalogueSummary(
  ctx: CatalogueReadContext,
): Promise<{ counts: Record<string, number>; unsupportedMetrics: string[] }> {
  const fleet = await loadBranchFleet(ctx);
  return {
    counts: modelCounts(fleet),
    unsupportedMetrics: [
      "model-level item_stock quantity for serial-tracked cars",
      "catalogue monetary value (use get_stock_summary with vehicles.cost_view)",
    ],
  };
}

export async function getAutomotiveProduct(
  ctx: CatalogueReadContext,
  productId: string,
): Promise<{ ok: true; product: Record<string, unknown> } | { ok: false; error: string }> {
  const canSee = canSeeCost(ctx);
  const fleet = await loadBranchFleet(ctx);
  const model = fleet.models.get(productId);
  const cars = fleet.carsByModel.get(productId);
  if (!model || !cars || cars.length === 0) return { ok: false, error: "product_not_found" };
  return {
    ok: true,
    product: {
      recordType: "vehicle_model",
      id: model.id,
      name: model.name,
      sku: model.sku,
      isActive: model.is_active,
      ...modelIdentity(cars),
      physicalCarCount: cars.length,
      unitCounts: countByAvailability(cars),
      costRedacted: !canSee,
      cars: cars.map(({ car, availability }) => {
        const visible = { ...car, availability };
        return canSee ? visible : redactVehicleCostSensitive(visible);
      }),
    },
  };
}

interface BuiltStockRow {
  row: Record<string, unknown>;
  quantity: string;
  availability: Record<VehicleAvailability, number> & { total: number };
  stockValue: Decimal;
  askingValue: Decimal;
  hasMissingCost: boolean;
}

function buildStockRow(model: ModelRow, cars: readonly AvailableCar[], canSee: boolean): BuiltStockRow {
  const counts = countByAvailability(cars);
  let stockValue = new Decimal(0);
  let askingValue = new Decimal(0);
  let hasMissingCost = false;
  for (const { car, availability } of cars) {
    if (availability !== "available" && availability !== "reserved") continue;
    askingValue = askingValue.plus(String(car.askingPriceRial ?? 0));
    if (canSee) {
      const cost = String(car.effectiveCostRial ?? 0);
      if (new Decimal(cost).lte(0)) hasMissingCost = true;
      stockValue = stockValue.plus(cost);
    }
  }
  const quantity = String(counts.available);
  const row: Record<string, unknown> = {
    id: model.id,
    name: model.name,
    sku: model.sku,
    tracking: "serial",
    isActive: model.is_active,
    quantity,
    unitCost: null,
    reorderPoint: "0",
    level: classifyStockLevel(quantity, 0),
    unitCounts: counts,
    ...modelIdentity(cars),
    askingTotalRial: Number(askingValue.toFixed(0)),
    askingTotalRialText: askingValue.toFixed(0),
    costRedacted: !canSee,
  };
  if (canSee) {
    row.stockValueRial = Number(stockValue.toFixed(0));
    row.stockValueRialText = stockValue.toFixed(0);
    row.potentialMarginRial = Number(askingValue.minus(stockValue).toFixed(0));
    row.hasMissingCost = hasMissingCost;
  }
  return { row, quantity, availability: counts, stockValue, askingValue, hasMissingCost };
}

function stockRows(
  fleet: BranchFleet,
  filters: { search: string; includeInactive: boolean },
  canSee: boolean,
): BuiltStockRow[] {
  const needle = filters.search.toLowerCase();
  const built: BuiltStockRow[] = [];
  for (const [modelId, model] of fleet.models) {
    const cars = fleet.carsByModel.get(modelId);
    if (!cars || cars.length === 0) continue;
    if (!filters.includeInactive && !model.is_active) continue;
    if (!searchMatchesModel(model, cars, needle)) continue;
    built.push(buildStockRow(model, cars, canSee));
  }
  built.sort((a, b) => String(a.row.name).localeCompare(String(b.row.name), "fa"));
  return built;
}

function stockTotals(rows: BuiltStockRow[], fleet: BranchFleet, canSee: boolean): Record<string, unknown> {
  let totalStockValue = new Decimal(0);
  let totalAsking = new Decimal(0);
  let totalAvailable = 0;
  let totalReserved = 0;
  let totalSold = 0;
  let totalUnavailable = 0;
  let modelsWithMissingCost = 0;
  for (const built of rows) {
    totalStockValue = totalStockValue.plus(built.stockValue);
    totalAsking = totalAsking.plus(built.askingValue);
    totalAvailable += built.availability.available;
    totalReserved += built.availability.reserved;
    totalSold += built.availability.sold;
    totalUnavailable += built.availability.unavailable;
    if (canSee && built.hasMissingCost) modelsWithMissingCost += 1;
  }
  const totals: Record<string, unknown> = {
    count: rows.length,
    lowStockCount: 0,
    outOfStockCount: rows.filter((built) => built.quantity === "0").length,
    totalUnits: String(totalAvailable),
    totalAvailableCars: totalAvailable,
    totalReservedCars: totalReserved,
    totalSoldCars: totalSold,
    totalUnavailableCars: totalUnavailable,
    totalPhysicalCars: fleet.allCars.length,
    totalAskingRial: Number(totalAsking.toFixed(0)),
    totalAskingRialText: totalAsking.toFixed(0),
    costRedacted: !canSee,
  };
  if (canSee) {
    totals.totalStockValueRial = Number(totalStockValue.toFixed(0));
    totals.totalStockValueRialText = totalStockValue.toFixed(0);
    totals.totalPotentialMarginRial = Number(totalAsking.minus(totalStockValue).toFixed(0));
    totals.modelsWithMissingCost = modelsWithMissingCost;
  }
  return totals;
}

export const AUTOMOTIVE_STOCK_UNSUPPORTED = [
  "reorder point / low-stock threshold per vehicle model",
  "average unit cost at model level (value is the sum of effective cost of available and reserved cars)",
  "model-level item_stock quantity for serial-tracked cars",
  "cost value and margin without vehicles.cost_view (fields omitted and costRedacted is true)",
];

export async function buildAutomotiveStockSet(
  ctx: CatalogueReadContext,
  filters: { search: string; includeInactive?: boolean },
): Promise<{
  rows: Record<string, unknown>[];
  totals: Record<string, unknown>;
  unsupportedMetrics: string[];
}> {
  const canSee = canSeeCost(ctx);
  const fleet = await loadBranchFleet(ctx);
  const built = stockRows(fleet, { search: filters.search, includeInactive: filters.includeInactive === true }, canSee);
  return {
    rows: built.map((entry) => entry.row),
    totals: stockTotals(built, fleet, canSee),
    unsupportedMetrics: [...AUTOMOTIVE_STOCK_UNSUPPORTED],
  };
}

export async function getAutomotiveStockItem(
  ctx: CatalogueReadContext,
  productId: string,
): Promise<{ ok: true; item: Record<string, unknown> } | { ok: false; error: string }> {
  const canSee = canSeeCost(ctx);
  const fleet = await loadBranchFleet(ctx);
  const model = fleet.models.get(productId);
  const cars = fleet.carsByModel.get(productId);
  if (!model || !cars || cars.length === 0) return { ok: false, error: "stock_item_not_found" };
  return { ok: true, item: buildStockRow(model, cars, canSee).row };
}

// ---------------------------------------------------------------------------
// Movement history — derived from real vehicle documents and rows
// ---------------------------------------------------------------------------

function utcDate(isoTimestamp: string): string {
  return isoTimestamp.slice(0, 10);
}

export async function collectAutomotiveMovementRows(
  ctx: CatalogueReadContext,
): Promise<MovementCollectorResult> {
  const rows: OperationalMovementRow[] = [];
  const branch = ctx.locationId;

  // The model id for a car: its item_serials row points at the branch's model
  // catalogue entry. Falls back to any item row so history survives a later
  // branch transfer of the physical unit.
  const { rows: acquisitions } = await query<{
    serial_id: string; model_id: string; serial_number: string; item_name: string | null;
    stock_number: string; acquisition_date: string; acquisition_source: string | null;
    created_at: string; created_by: string | null;
  }>(
    `SELECT v.serial_id, s.item_id AS model_id, s.serial_number, i.name AS item_name,
            v.stock_number, v.acquisition_date::text AS acquisition_date, v.acquisition_source,
            to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, v.created_by
       FROM automotive_vehicle_attributes v
       JOIN item_serials s ON s.id = v.serial_id
       LEFT JOIN items i ON i.id = s.item_id
      WHERE v.business_id = $2 AND v.location_id = $1 AND v.acquisition_date IS NOT NULL`,
    [branch, ctx.businessId],
  );
  for (const row of acquisitions) {
    rows.push({
      id: `${row.serial_id}:acquisition`,
      sourceType: "automotive_vehicle_acquisition",
      sourceId: row.serial_id,
      itemId: row.model_id,
      itemName: row.item_name,
      type: "acquired",
      quantityDelta: "+1",
      unit: "physical-unit",
      occurredAt: row.acquisition_date,
      occurredOn: row.acquisition_date,
      branchId: branch,
      serialId: row.serial_id,
      serialNumber: row.serial_number,
      reference: row.stock_number,
      note: row.acquisition_source,
      createdBy: row.created_by,
    });
  }

  const { rows: transfers } = await query<{
    id: string; serial_id: string; model_id: string; serial_number: string; item_name: string | null;
    stock_number: string; from_location_id: string; to_location_id: string; status: string;
    started_at: string | null; completed_at: string | null; cancelled_at: string | null;
    note: string | null; cancel_reason: string | null; started_by: string | null;
  }>(
    `SELECT t.id, t.serial_id, s.item_id AS model_id, s.serial_number, i.name AS item_name, v.stock_number,
            t.from_location_id, t.to_location_id, t.status::text AS status,
            to_char(t.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
            to_char(t.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS completed_at,
            to_char(t.cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS cancelled_at,
            t.note, t.cancel_reason, t.started_by
       FROM automotive_vehicle_transfers t
       JOIN automotive_vehicle_attributes v ON v.serial_id = t.serial_id AND v.business_id = t.business_id
       JOIN item_serials s ON s.id = t.serial_id
       LEFT JOIN items i ON i.id = s.item_id
      WHERE t.business_id = $2 AND (t.from_location_id = $1 OR t.to_location_id = $1)`,
    [branch, ctx.businessId],
  );
  for (const row of transfers) {
    const base = {
      sourceType: "automotive_vehicle_transfer" as const,
      sourceId: row.id,
      itemId: row.model_id,
      itemName: row.item_name,
      unit: "physical-unit" as const,
      branchId: branch,
      serialId: row.serial_id,
      serialNumber: row.serial_number,
      reference: row.stock_number,
      createdBy: row.started_by,
    };
    const outbound = row.from_location_id === branch && row.started_at != null &&
      (row.status === "in_transit" || row.status === "completed" || row.status === "cancelled");
    if (outbound) {
      rows.push({
        ...base,
        id: `${row.id}:started`,
        type: "transfer_out",
        quantityDelta: "-1",
        occurredAt: row.started_at!,
        occurredOn: utcDate(row.started_at!),
        note: row.note,
      });
    }
    if (row.to_location_id === branch && row.status === "completed" && row.completed_at != null) {
      rows.push({
        ...base,
        id: `${row.id}:completed`,
        type: "transfer_in",
        quantityDelta: "+1",
        occurredAt: row.completed_at,
        occurredOn: utcDate(row.completed_at),
        note: row.note,
      });
    }
    if (row.from_location_id === branch && row.status === "cancelled" && row.started_at != null && row.cancelled_at != null) {
      rows.push({
        ...base,
        id: `${row.id}:cancelled`,
        type: "transfer_cancelled_return",
        quantityDelta: "+1",
        occurredAt: row.cancelled_at,
        occurredOn: utcDate(row.cancelled_at),
        note: row.cancel_reason,
      });
    }
  }

  const { rows: sales } = await query<{
    sale_id: string; serial_id: string; model_id: string; serial_number: string; item_name: string | null;
    stock_number: string; status: string; sold_on: string; reversed_at: string | null;
    reversal_reason: string | null; sold_by: string | null;
  }>(
    `SELECT a.sale_id, a.serial_id, s.item_id AS model_id, s.serial_number, i.name AS item_name,
            a.stock_number, a.status::text AS status, a.sold_on::text AS sold_on,
            to_char(a.reversed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS reversed_at,
            a.reversal_reason, a.sold_by
       FROM automotive_vehicle_sales a
       JOIN item_serials s ON s.id = a.serial_id
       LEFT JOIN items i ON i.id = s.item_id
      WHERE a.business_id = $2 AND a.location_id = $1`,
    [branch, ctx.businessId],
  );
  for (const row of sales) {
    rows.push({
      id: `${row.sale_id}:sold`,
      sourceType: "automotive_vehicle_sale",
      sourceId: row.sale_id,
      itemId: row.model_id,
      itemName: row.item_name,
      type: "sold",
      quantityDelta: "-1",
      unit: "physical-unit",
      occurredAt: row.sold_on,
      occurredOn: row.sold_on,
      branchId: branch,
      serialId: row.serial_id,
      serialNumber: row.serial_number,
      reference: row.stock_number,
      note: row.status === "reversed" ? "reversed" : "active",
      createdBy: row.sold_by,
    });
    if (row.status === "reversed" && row.reversed_at != null) {
      rows.push({
        id: `${row.sale_id}:reversed`,
        sourceType: "automotive_vehicle_sale",
        sourceId: row.sale_id,
        itemId: row.model_id,
        itemName: row.item_name,
        type: "sale_reversed",
        quantityDelta: "+1",
        unit: "physical-unit",
        occurredAt: row.reversed_at,
        occurredOn: utcDate(row.reversed_at),
        branchId: branch,
        serialId: row.serial_id,
        serialNumber: row.serial_number,
        reference: row.stock_number,
        note: row.reversal_reason,
        createdBy: row.sold_by,
      });
    }
  }

  const { rows: holds } = await query<{
    id: string; serial_id: string; model_id: string; serial_number: string; item_name: string | null;
    stock_number: string; status: string; created_at: string; closed_at: string | null;
    created_by: string | null; release_reason: string | null;
  }>(
    `SELECT r.id, r.serial_id, s.item_id AS model_id, s.serial_number, i.name AS item_name, v.stock_number,
            r.status::text AS status,
            to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(r.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS closed_at,
            r.created_by, r.release_reason
       FROM serial_reservations r
       JOIN automotive_vehicle_attributes v ON v.serial_id = r.serial_id AND v.business_id = r.business_id
       JOIN item_serials s ON s.id = r.serial_id
       LEFT JOIN items i ON i.id = s.item_id
      WHERE r.business_id = $2 AND r.location_id = $1`,
    [branch, ctx.businessId],
  );
  for (const row of holds) {
    const base = {
      sourceType: "automotive_vehicle_hold" as const,
      sourceId: row.id,
      itemId: row.model_id,
      itemName: row.item_name,
      unit: "physical-unit" as const,
      branchId: branch,
      serialId: row.serial_id,
      serialNumber: row.serial_number,
      reference: row.stock_number,
    };
    rows.push({
      ...base,
      id: `${row.id}:placed`,
      type: "reserved",
      quantityDelta: "0",
      occurredAt: row.created_at,
      occurredOn: utcDate(row.created_at),
      createdBy: row.created_by,
    });
    if (row.closed_at != null && row.status !== "active") {
      const type =
        row.status === "converted" ? "reservation_converted" :
        row.status === "expired" ? "reservation_expired" : "reservation_released";
      rows.push({
        ...base,
        id: `${row.id}:closed`,
        type,
        quantityDelta: "0",
        occurredAt: row.closed_at,
        occurredOn: utcDate(row.closed_at),
        note: row.release_reason,
        createdBy: row.created_by,
      });
    }
  }

  // Filters are applied by the shared movement-list helper in the stock read
  // service; the branch scope is already enforced by every query above.
  return {
    rows,
    sources: [...AUTOMOTIVE_MOVEMENT_SOURCES],
    unsupportedMetrics: [...AUTOMOTIVE_MOVEMENT_UNSUPPORTED],
  };
}
