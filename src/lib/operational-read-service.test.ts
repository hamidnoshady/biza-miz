import { describe, expect, it } from "vitest";
import {
  filterAndSortMovements,
  operationalAdapterForIndustry,
  paginate,
  parseMovementFilters,
  parsePaging,
  signedQuantity,
  unsupportedAdapterAnswer,
  vehiclePermissionRefusal,
  type OperationalMovementRow,
} from "./operational-read-adapters";
import { parseCatalogueListQuery } from "./operational-catalogue-read-service";
import { parseStockListQuery } from "./operational-stock-read-service";
import { INDUSTRIES } from "./industries";

describe("ESH-249 operational adapters", () => {
  it("maps every industry to exactly one explicit adapter", () => {
    const expected: Record<string, string> = {
      food_service: "food-service",
      watch: "watch",
      jewelry: "jewelry",
      accessories: "retail-variants",
      cosmetics: "retail-variants",
      wholesale: "retail-variants",
      tools_fittings: "retail-variants",
      haberdashery: "retail-variants",
      fashion_apparel: "retail-variants",
      automotive: "automotive",
      service_saas: "unsupported",
      advertising_agency: "unsupported",
      architecture_construction: "unsupported",
    };
    for (const industry of INDUSTRIES) {
      expect(operationalAdapterForIndustry(industry), industry).toBe(expected[industry]);
    }
    expect(operationalAdapterForIndustry(null)).toBe("unsupported");
  });

  it("reports service trades as unsupported, never as empty lists, and refuses automotive without vehicles.view", () => {
    const service = unsupportedAdapterAnswer("unsupported", "catalogue.summary");
    expect(service.supported).toBe(false);
    expect(service.code).toBe("no_sellable_catalogue:catalogue.summary");
    expect(service.message.length).toBeGreaterThan(10);
    const refusal = vehiclePermissionRefusal("stock.list");
    expect(refusal).toMatchObject({ supported: false, adapter: "automotive", code: "vehicles_view_required:stock.list" });
    expect(refusal.message).toMatch(/vehicles\.view/);
  });

  it("filters and orders derived movement rows newest first with inclusive dates and exact item ids", () => {
    const rows: OperationalMovementRow[] = [
      { id: "b", sourceType: "s", sourceId: "2", itemId: "item-1", itemName: "One", type: "sold", quantityDelta: "-1", unit: "physical-unit", occurredAt: "2026-12-02T10:00:00Z", occurredOn: "2026-12-02", branchId: "branch" },
      { id: "a", sourceType: "s", sourceId: "1", itemId: "item-1", itemName: "One", type: "purchase_received", quantityDelta: "+2", unit: "physical-unit", occurredAt: "2026-12-02T10:00:00Z", occurredOn: "2026-12-02", branchId: "branch" },
      { id: "c", sourceType: "s", sourceId: "3", itemId: "item-2", itemName: "Two", type: "sold", quantityDelta: "-1", unit: "physical-unit", occurredAt: "2026-12-05", occurredOn: "2026-12-05", branchId: "branch" },
      { id: "d", sourceType: "s", sourceId: "4", itemId: "item-1", itemName: "One", type: "sold", quantityDelta: "-1", unit: "physical-unit", occurredAt: "2026-12-01T09:00:00Z", occurredOn: "2026-12-01", branchId: "branch" },
    ];
    const all = filterAndSortMovements(rows, { itemId: null, dateFrom: null, dateTo: null });
    expect(all.map((r) => r.id)).toEqual(["c", "b", "a", "d"]);
    expect(filterAndSortMovements(rows, { itemId: "item-1", dateFrom: null, dateTo: null }).map((r) => r.id)).toEqual(["b", "a", "d"]);
    expect(filterAndSortMovements(rows, { itemId: null, dateFrom: "2026-12-02", dateTo: "2026-12-02" }).map((r) => r.id)).toEqual(["b", "a"]);
    expect(filterAndSortMovements(rows, { itemId: null, dateFrom: "2026-12-03", dateTo: "2026-12-05" }).map((r) => r.id)).toEqual(["c"]);

    expect(parseMovementFilters({ itemId: "not-a-uuid" })).toMatchObject({ error: "invalid_product_id" });
    expect(parseMovementFilters({ dateFrom: "2026-12-01", dateTo: "bogus" })).toEqual({
      itemId: null, dateFrom: "2026-12-01", dateTo: null,
    });
    expect(signedQuantity("5.000000000", -1)).toBe("-5.000000000");
    expect(signedQuantity("-1.000000000", -1)).toBe("+1.000000000");
    expect(signedQuantity("3", 1)).toBe("+3");
    expect(signedQuantity("0.000000000", -1)).toBe("0.000000000");
  });

  it("clamps pagination and reports the next offset", () => {
    expect(parsePaging(undefined, undefined)).toEqual({ limit: 25, offset: 0 });
    expect(parsePaging(500, -3)).toEqual({ limit: 100, offset: 0 });
    expect(parsePaging(0, 7.9)).toEqual({ limit: 1, offset: 7 });
    const page = paginate([1, 2, 3, 4, 5], 2, 2);
    expect(page).toEqual({
      limit: 2,
      offset: 2,
      total: 5,
      returned: 2,
      hasMore: true,
      nextOffset: 4,
      rows: [3, 4],
    });
    expect(paginate([1], 2, 0).hasMore).toBe(false);
    expect(paginate([1], 2, 5)).toMatchObject({ returned: 0, hasMore: false, nextOffset: null });
  });

  it("parses catalogue and stock list arguments with safe defaults", () => {
    expect(parseCatalogueListQuery({})).toEqual({
      search: "",
      status: "active",
      type: "all",
      category: "",
      limit: 25,
      offset: 0,
    });
    expect(parseCatalogueListQuery({ q: "  watch ", status: "all", type: "sellable", limit: 10 })).toMatchObject({
      search: "watch",
      status: "all",
      type: "sellable",
      limit: 10,
    });
    expect(parseStockListQuery({ search: "x", valuation: "missing" })).toMatchObject({
      search: "x",
      valuation: "missing",
      limit: 25,
      offset: 0,
    });
    expect(parseStockListQuery({ valuation: "bogus" }).valuation).toBe("all");
  });
});
