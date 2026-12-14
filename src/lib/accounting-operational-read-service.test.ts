import { describe, expect, it } from "vitest";
import {
  operationalAdapterForIndustry,
  paginate,
  parsePaging,
  unsupportedAdapterAnswer,
} from "./accounting-operational-adapters";
import { parseCatalogueListQuery } from "./accounting-catalogue-read-service";
import { parseStockListQuery } from "./accounting-stock-read-service";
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

  it("reports automotive and service trades as unsupported, never as empty lists", () => {
    const automotive = unsupportedAdapterAnswer("automotive", "stock.list");
    expect(automotive.supported).toBe(false);
    expect(automotive.code).toBe("adapter_not_covered:stock.list");
    expect(automotive.message.length).toBeGreaterThan(10);
    const service = unsupportedAdapterAnswer("unsupported", "catalogue.summary");
    expect(service.supported).toBe(false);
    expect(service.code).toBe("no_sellable_catalogue:catalogue.summary");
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
