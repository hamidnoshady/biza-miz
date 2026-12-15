/**
 * Issue #1429 — strict argument contract and currency metadata for the
 * Superadmin MCP usage/report tools.
 *
 * These are the properties the console's tolerant URL surface cannot express:
 * one explicit business, family-appropriate filters only (never silently
 * ignored), a bounded date span and query payload, and an explicit Rial →
 * display-unit rule that is tested rather than assumed.
 */
import { describe, expect, it } from "vitest";
import { PlatformMcpInputError } from "./platform-business-tools";
import {
  REPORT_MAX_RANGE_DAYS,
  REPORT_QUERY_MAX_CHARS,
  convertRialForDisplay,
  parseCustomReportArguments,
  parseReportFamilyArguments,
  parseSingleBusinessTarget,
  parseStandardReportArguments,
  parseUsageArguments,
  reportCurrencyMetadata,
} from "./platform-reporting-tools";
import { randomUUID } from "node:crypto";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";
const validQuery = {
  view: "v_sales_by_day",
  metric: "total",
  dimension: "day",
  aggregation: "sum",
} as const;

describe("parseSingleBusinessTarget", () => {
  it("accepts exactly one UUID business", () => {
    expect(parseSingleBusinessTarget([BUSINESS_ID])).toBe(BUSINESS_ID);
  });

  it.each([
    [[], /exactly one business/i],
    [[BUSINESS_ID, "33333333-3333-4333-8333-333333333333"], /exactly one business/i],
    [["not-a-uuid"], /UUID/i],
    [[""], /UUID/i],
  ])("fails closed for %j", (targets, pattern) => {
    expect(() => parseSingleBusinessTarget(targets)).toThrow(PlatformMcpInputError);
    expect(() => parseSingleBusinessTarget(targets)).toThrow(pattern);
  });
});

describe("parseUsageArguments", () => {
  it("allows only dispatcher/bridge keys", () => {
    expect(() =>
      parseUsageArguments({
        businessId: BUSINESS_ID,
        businessIds: undefined,
        correlationId: "corr-1",
        idempotencyKey: "key-1",
      }),
    ).not.toThrow();
  });

  it("rejects a query option on a usage snapshot", () => {
    expect(() => parseUsageArguments({ businessId: BUSINESS_ID, dateFrom: "2026-01-01" })).toThrow(
      /Unknown argument 'dateFrom'/,
    );
  });
});

describe("parseReportFamilyArguments", () => {
  it("translates strict options into the console's PlatformReportOptions", () => {
    expect(
      parseReportFamilyArguments("overview", {
        businessId: BUSINESS_ID,
        locationId: LOCATION_ID,
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        compare: true,
        previousAsOfDate: "2025-12-31",
        page: 2,
      }),
    ).toEqual({
      locationId: LOCATION_ID,
      dateFrom: "2026-01-01",
      dateTo: "2026-01-31",
      compare: true,
      previousAsOfDate: "2025-12-31",
      page: 2,
    });
  });

  it("defaults compare to false and passes no absent options", () => {
    expect(parseReportFamilyArguments("day", { businessId: BUSINESS_ID })).toEqual({
      compare: false,
    });
  });

  it("refuses a filter the family ignores instead of silently widening it", () => {
    expect(() =>
      parseReportFamilyArguments("crm", { businessId: BUSINESS_ID, locationId: LOCATION_ID }),
    ).toThrow(/Unknown argument 'locationId'/);
    expect(() =>
      parseReportFamilyArguments("websites", { businessId: BUSINESS_ID, dateFrom: "2026-01-01" }),
    ).toThrow(/Unknown argument 'dateFrom'/);
    expect(() =>
      parseReportFamilyArguments("health", { businessId: BUSINESS_ID, page: 2 }),
    ).toThrow(/Unknown argument 'page'/);
  });

  it("accepts every option a family advertises", () => {
    expect(
      parseReportFamilyArguments("branches", {
        dateFrom: "2026-01-01",
        dateTo: "2026-06-30",
        locationId: LOCATION_ID,
        compare: false,
        page: 1,
      }),
    ).toMatchObject({ compare: false, page: 1 });
  });

  it.each([
    [{ dateFrom: "2026/01/01" }, /invalid_filters/],
    [{ dateFrom: "2026-02-30" }, /invalid_filters/],
    [{ dateFrom: "   " }, /invalid_filters/],
    [{ locationId: "" }, /invalid_filters/],
    [{ locationId: "not-a-uuid" }, /invalid_filters/],
    [{ compare: "true" }, /compare must be a boolean/],
    [{ page: 0 }, /invalid_filters/],
    [{ page: 1.5 }, /page must be an integer/],
    [{ page: "2" }, /page must be an integer/],
    [{ dateFrom: 20260101 }, /dateFrom must be a string/],
    [{ unexpected: true }, /Unknown argument 'unexpected'/],
  ])("rejects malformed option %j", (args, pattern) => {
    expect(() => parseReportFamilyArguments("overview", args)).toThrow(PlatformMcpInputError);
    expect(() => parseReportFamilyArguments("overview", args)).toThrow(pattern);
  });

  it("rejects an inverted date range", () => {
    expect(() =>
      parseReportFamilyArguments("overview", { dateFrom: "2026-02-02", dateTo: "2026-02-01" }),
    ).toThrow(/invalid_date_range/);
  });

  it("bounds an excessive date range but accepts exactly the maximum inclusive span", () => {
    // 2025 (non-leap) from Jan 1 to Jan 1 2026 inclusive = 366 days.
    expect(
      parseReportFamilyArguments("overview", { dateFrom: "2025-01-01", dateTo: "2026-01-01" }).dateTo,
    ).toBe("2026-01-01");
    // One day longer is refused.
    expect(() =>
      parseReportFamilyArguments("overview", { dateFrom: "2025-01-01", dateTo: "2026-01-02" }),
    ).toThrow(PlatformMcpInputError);
    expect(() =>
      parseReportFamilyArguments("overview", { dateFrom: "2025-01-01", dateTo: "2026-01-02" }),
    ).toThrow(new RegExp(String(REPORT_MAX_RANGE_DAYS)));
  });

  it("rejects a comparison date that is not earlier than dateTo", () => {
    expect(() =>
      parseReportFamilyArguments("overview", {
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        previousAsOfDate: "2026-01-31",
      }),
    ).toThrow(/invalid_comparison_date/);
  });

  it("rejects a malformed UUID business id before any service call", () => {
    expect(() => parseSingleBusinessTarget(["nope"])).toThrow(/UUID/);
  });
});

describe("parseStandardReportArguments", () => {
  it("accepts a report key with shared options", () => {
    expect(
      parseStandardReportArguments({
        businessId: BUSINESS_ID,
        reportKey: "daily_sales_summary",
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        compare: true,
      }),
    ).toMatchObject({
      reportKey: "daily_sales_summary",
      options: { dateFrom: "2026-01-01", dateTo: "2026-01-31", compare: true },
    });
  });

  it.each([
    [{}, /reportKey is required/],
    [{ reportKey: "   " }, /reportKey is required/],
    [{ reportKey: "sales; drop table" }, /short report key/],
    [{ reportKey: 42 }, /reportKey must be a string/],
    [{ reportKey: "x", extra: 1 }, /Unknown argument 'extra'/],
  ])("rejects bad standard-report arguments %j", (args, pattern) => {
    expect(() => parseStandardReportArguments(args)).toThrow(PlatformMcpInputError);
    expect(() => parseStandardReportArguments(args)).toThrow(pattern);
  });
});

describe("parseCustomReportArguments", () => {
  it("validates and normalizes a custom-report configuration", () => {
    const parsed = parseCustomReportArguments({
      businessId: BUSINESS_ID,
      locationId: LOCATION_ID,
      reportQuery: {
        ...validQuery,
        filters: { dateFrom: "2026-01-01", dateTo: "2026-01-31" },
        sort: { by: "metric", dir: "desc" },
        limit: 50,
      },
    });
    expect(parsed.options.locationId).toBe(LOCATION_ID);
    expect(parsed.query).toMatchObject({
      ...validQuery,
      limit: 50,
      filters: { dateFrom: "2026-01-01", dateTo: "2026-01-31" },
      sort: { by: "metric", dir: "desc" },
    });
  });

  it("defaults limit to 1000", () => {
    expect(parseCustomReportArguments({ reportQuery: validQuery }).query.limit).toBe(1000);
  });

  it("accepts the upper limit and rejects a larger one", () => {
    expect(parseCustomReportArguments({ reportQuery: { ...validQuery, limit: 1000 } }).query.limit).toBe(1000);
    expect(() => parseCustomReportArguments({ reportQuery: { ...validQuery, limit: 1001 } })).toThrow(
      /invalid_config/,
    );
    expect(() => parseCustomReportArguments({ reportQuery: { ...validQuery, limit: 0 } })).toThrow(
      /invalid_config/,
    );
  });

  it("rejects raw SQL / unknown views, metrics, keys and excessive payloads", () => {
    expect(() =>
      parseCustomReportArguments({
        reportQuery: { ...validQuery, view: "orders; SELECT * FROM users" },
      }),
    ).toThrow(/invalid_config/);
    expect(() => parseCustomReportArguments({ reportQuery: { ...validQuery, sql: "DROP TABLE" } })).toThrow(
      /invalid_config/,
    );
    expect(() => parseCustomReportArguments({ reportQuery: { ...validQuery, metric: "nope" } })).toThrow(
      /invalid_config/,
    );
    expect(() =>
      parseCustomReportArguments({
        reportQuery: { ...validQuery, filters: { dateFrom: "2025-01-01", dateTo: "2026-01-02" } },
      }),
    ).toThrow(new RegExp(String(REPORT_MAX_RANGE_DAYS)));
    expect(() =>
      parseCustomReportArguments({
        reportQuery: { ...validQuery, filters: { equals: { note: "x".repeat(REPORT_QUERY_MAX_CHARS) } } },
      }),
    ).toThrow(/must not exceed/);
    expect(() => parseCustomReportArguments({ reportQuery: "SELECT 1" })).toThrow(
      /reportQuery must be a report configuration object/,
    );
    expect(() => parseCustomReportArguments({ reportQuery: [] })).toThrow(
      /reportQuery must be a report configuration object/,
    );
    expect(() => parseCustomReportArguments({})).toThrow(/reportQuery must be/);
    expect(() =>
      parseCustomReportArguments({ reportQuery: validQuery, dateFrom: "2026-01-01" }),
    ).not.toThrow();
  });
});

describe("report currency metadata", () => {
  it("states Rial storage and the business display unit without converting data", () => {
    expect(reportCurrencyMetadata("toman")).toMatchObject({
      storageUnit: "rial",
      displayUnit: "toman",
      rialPerDisplayUnit: 10,
    });
    expect(reportCurrencyMetadata("toman").conversionRule).toContain("trunc(Rial / 10)");
    expect(reportCurrencyMetadata("rial")).toMatchObject({
      storageUnit: "rial",
      displayUnit: "rial",
      rialPerDisplayUnit: 1,
    });
    expect(reportCurrencyMetadata("rial").conversionRule).toContain("no division");
  });

  it("implements the declared conversion rule for both units", () => {
    for (let rial = 0; rial <= 10_000; rial += 137) {
      expect(convertRialForDisplay(rial, "toman")).toBe(Math.trunc(rial / 10));
      expect(convertRialForDisplay(rial, "rial")).toBe(rial);
    }
    expect(convertRialForDisplay(1_250_000, "toman")).toBe(125_000);
    expect(convertRialForDisplay(1_250_000, "rial")).toBe(1_250_000);
    expect(convertRialForDisplay(9, "toman")).toBe(0);
  });

  it("refuses non-integer Rial input", () => {
    expect(() => convertRialForDisplay(10.5, "toman")).toThrow(/safe integers/);
    expect(() => convertRialForDisplay(Number.NaN, "rial")).toThrow(/safe integers/);
  });
});

// Ensures the fixture UUIDs stay valid for future edits to the suite.
it("fixture UUIDs parse as UUIDs", () => {
  expect(() => parseSingleBusinessTarget([randomUUID()])).not.toThrow();
  expect(() => parseSingleBusinessTarget([BUSINESS_ID])).not.toThrow();
});
