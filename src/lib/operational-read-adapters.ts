import { isRetailCatalogueIndustry, type Industry } from "./industries";

/**
 * ESH-249 / #1674 — the adapter vocabulary shared by the operational catalogue
 * and stock read services and their tenant MCP tools.
 *
 * Each adapter names the exact data model it reads. Nothing here guesses across
 * models: a trade with no covered adapter gets an explicit `unsupported`
 * answer with a code, never an empty list that looks like "no stock".
 */
export type OperationalAdapter =
  | "retail-variants"
  | "watch"
  | "jewelry"
  | "food-service"
  | "automotive"
  | "unsupported";

export function operationalAdapterForIndustry(
  industry: Industry | null | undefined,
): OperationalAdapter {
  if (!industry) return "unsupported";
  if (industry === "food_service") return "food-service";
  if (industry === "watch") return "watch";
  if (industry === "jewelry") return "jewelry";
  if (industry === "automotive") return "automotive";
  if (isRetailCatalogueIndustry(industry)) return "retail-variants";
  return "unsupported";
}

export function unsupportedAdapterAnswer(
  adapter: OperationalAdapter,
  operation: string,
): {
  supported: false;
  adapter: OperationalAdapter;
  code: string;
  message: string;
} {
  // ESH-249 follow-up (#1674): automotive now has its own adapter over
  // `automotive_vehicle_attributes` / `item_serials` / `items`. What is left
  // here are the trades with no sellable catalogue at all (service, agency,
  // AEC) and a defensive fallback if an unknown adapter ever reaches this.
  const message =
    "این صنف کاتالوگ فروشنی ندارد؛ خواندن کاتالوگ یا موجودی عملیاتی برای آن تعریف نشده است.";
  return { supported: false, adapter, code: `no_sellable_catalogue:${operation}`, message };
}

/**
 * ESH-249 follow-up (#1674) — extra authorization data the tenant MCP / AI
 * executor resolves for the operational reads. `canViewVehicles` is
 * `vehicles.view`, `canSeeVehicleCost` is `vehicles.cost_view`; both are
 * enforced by the canonical services themselves (defence in depth beside the
 * tool-level permission check) so an API caller or a direct service caller
 * cannot read or see cost figures without them.
 */
export interface OperationalReadAccess {
  canViewVehicles: boolean;
  canSeeVehicleCost: boolean;
}

/**
 * Refusal for automotive reads when the caller lacks `vehicles.view`. Shaped
 * like the unsupported-adapter answer so every catalogue/stock tool returns a
 * machine-readable reason instead of an empty list.
 */
export function vehiclePermissionRefusal(operation: string): {
  supported: false;
  adapter: "automotive";
  code: string;
  message: string;
} {
  return {
    supported: false,
    adapter: "automotive",
    code: `vehicles_view_required:${operation}`,
    message: "برای خواندن کاتالوگ و موجودی خودرو مجوز «مشاهدهٔ خودرو» (vehicles.view) لازم است.",
  };
}

/** Requested pagination, clamped once so every adapter agrees on the bounds. */
export function parsePaging(
  limitValue: unknown,
  offsetValue: unknown,
  defaultLimit = 25,
  maxLimit = 100,
): { limit: number; offset: number } {
  const rawLimit = typeof limitValue === "number" && Number.isFinite(limitValue) ? Math.trunc(limitValue) : defaultLimit;
  const rawOffset = typeof offsetValue === "number" && Number.isFinite(offsetValue) ? Math.trunc(offsetValue) : 0;
  return {
    limit: Math.min(maxLimit, Math.max(1, rawLimit)),
    offset: Math.max(0, rawOffset),
  };
}

export interface Page<T> {
  limit: number;
  offset: number;
  total: number;
  returned: number;
  hasMore: boolean;
  nextOffset: number | null;
  rows: T[];
}

export function paginate<T>(rows: T[], limit: number, offset: number): Page<T> {
  const slice = rows.slice(offset, offset + limit);
  const nextOffset = offset + slice.length < rows.length ? offset + slice.length : null;
  return {
    limit,
    offset,
    total: rows.length,
    returned: slice.length,
    hasMore: nextOffset !== null,
    nextOffset,
    rows: slice,
  };
}

export function readSearchArg(args: Record<string, unknown>): string {
  const value = args.query ?? args.q ?? args.search;
  return typeof value === "string" ? value.trim().slice(0, 120) : "";
}

export type StatusFilter = "active" | "inactive" | "all";

export function readStatusArg(args: Record<string, unknown>): StatusFilter {
  return args.status === "inactive" || args.status === "all" ? args.status : "active";
}

/**
 * One derived stock-movement row. ESH-249 follow-up (#1674): retail, watch,
 * jewellery and automotive have no append-only movement ledger, so every row
 * here is derived from an existing immutable source document or event row and
 * names it (`sourceType` + `sourceId`). `quantityDelta` is a signed Decimal
 * string (exact, never narrowed to a JS number); unit-event rows that do not
 * change on-hand quantity carry "0" and say what happened in `type`.
 */
export interface OperationalMovementRow {
  id: string;
  sourceType: string;
  sourceId: string;
  itemId: string | null;
  itemName: string | null;
  type: string;
  quantityDelta: string;
  unit: "item-quantity" | "physical-unit" | "piece";
  occurredAt: string;
  occurredOn: string;
  branchId: string;
  serialId?: string | null;
  serialNumber?: string | null;
  reference?: string | null;
  note?: string | null;
  createdBy?: string | null;
}

export interface MovementCollectorResult {
  rows: OperationalMovementRow[];
  sources: string[];
  unsupportedMetrics: string[];
}

export interface MovementFilters {
  itemId: string | null;
  dateFrom: string | null;
  dateTo: string | null;
}

/**
 * Shared movement-list filter + ordering: newest first (occurrence date, then
 * ISO timestamp, then id descending), `itemId` exact, `dateFrom`/`dateTo`
 * inclusive against the occurrence date (UTC calendar date for timestamped
 * documents, the document's own date for date-only documents). Mirrors the
 * F&B `list_stock_movements` contract.
 */
export function filterAndSortMovements(
  rows: readonly OperationalMovementRow[],
  filters: MovementFilters,
): OperationalMovementRow[] {
  return rows
    .filter((row) => {
      if (filters.itemId && row.itemId !== filters.itemId) return false;
      if (filters.dateFrom && row.occurredOn < filters.dateFrom) return false;
      if (filters.dateTo && row.occurredOn > filters.dateTo) return false;
      return true;
    })
    .sort(
      (a, b) =>
        b.occurredOn.localeCompare(a.occurredOn) ||
        b.occurredAt.localeCompare(a.occurredAt) ||
        b.id.localeCompare(a.id),
    );
}

/** Reads the shared `itemId` / `dateFrom` / `dateTo` movement arguments. */
export function parseMovementFilters(args: Record<string, unknown>): MovementFilters & { error?: string } {
  const rawItem = typeof args.itemId === "string" ? args.itemId.trim() : "";
  if (rawItem && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawItem)) {
    return { itemId: null, dateFrom: null, dateTo: null, error: "invalid_product_id" };
  }
  return {
    itemId: rawItem || null,
    dateFrom: typeof args.dateFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.dateFrom) ? args.dateFrom : null,
    dateTo: typeof args.dateTo === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.dateTo) ? args.dateTo : null,
  };
}

/**
 * Signed quantity text preserving the source's own scale: a leading "+" or
 * "-" (zero stays "0.000…" without a sign), never narrowing through a JS
 * number. Used for every derived movement's `quantityDelta`.
 */
export function signedQuantity(value: string | number, sign: 1 | -1): string {
  const text = String(value ?? "0").trim();
  const negative = text.startsWith("-");
  const magnitude = text.replace(/^[+-]/, "");
  if (/^0(\.0+)?$/.test(magnitude)) return magnitude;
  const isNegative = sign === -1 ? !negative : negative;
  return `${isNegative ? "-" : "+"}${magnitude}`;
}
