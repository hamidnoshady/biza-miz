/**
 * Issue #1429 — the Superadmin MCP's per-business usage and reporting tools.
 *
 * These tests pin the MCP-side contract without a database: catalogue
 * visibility and capability gating, fail-closed single-business selection,
 * strict argument validation/auditing, the currency metadata envelope, and
 * pass-through parity (the tool returns the reporting boundary's data
 * verbatim rather than recomputing or converting it).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlatformReportingContext } from "../platform-business-reporting";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => {}),
  getBusiness: vi.fn(),
  businessUsage: vi.fn(),
  resolveBusinessMoneyUnit: vi.fn(async () => "toman" as "toman" | "rial"),
  withBusinessReporting: vi.fn(),
  platformReportSection: vi.fn(),
  platformStandardReport: vi.fn(),
  platformCustomReport: vi.fn(),
}));

vi.mock("../db", () => ({
  query: vi.fn(async () => ({ rows: [] })),
  withoutTenantScope: (_reason: string, work: () => unknown) => work(),
}));

vi.mock("../platform-auth", () => ({
  platformAudit: mocks.audit,
  revokeAllPlatformAdminSessions: vi.fn(async () => {}),
}));

vi.mock("../platform-service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../platform-service")>();
  return {
    ...actual,
    getBusiness: mocks.getBusiness,
    businessUsage: mocks.businessUsage,
  };
});

vi.mock("../platform-business-reporting", () => ({
  withBusinessReporting: mocks.withBusinessReporting,
  platformReportSection: mocks.platformReportSection,
  platformStandardReport: mocks.platformStandardReport,
  platformCustomReport: mocks.platformCustomReport,
}));

vi.mock("../ai-money-unit", () => ({
  resolveBusinessMoneyUnit: mocks.resolveBusinessMoneyUnit,
}));

import { PlatformReportError } from "../platform-report-request";
import {
  PLATFORM_MCP_TOOLS,
  callPlatformMcpTool,
  platformMcpToolCatalogue,
  type PlatformMcpConnection,
} from "./platform-mcp";

const BUSINESS_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_BUSINESS_ID = "33333333-3333-4333-8333-333333333333";
const LOCATION_ID = "22222222-2222-4222-8222-222222222222";

const REPORT_TOOL_NAMES = [
  "get_business_usage",
  "list_business_reports",
  "get_business_report_day",
  "get_business_report_overview",
  "run_business_report",
  "run_business_report_query",
  "get_business_report_branches",
  "get_business_report_crm",
  "get_business_report_growth",
  "get_business_report_websites",
  "get_business_report_cms",
  "get_business_report_health",
] as const;

function connection(overrides: Partial<PlatformMcpConnection> = {}): PlatformMcpConnection {
  return {
    id: "connection-1",
    adminId: "admin-1",
    adminName: "Desk",
    adminRole: "support",
    name: "test-connector",
    origin: "token",
    capabilities: ["business.reports.read"],
    businessIds: null,
    status: "active",
    lastUsedAt: null,
    expiresAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

function contextFor(businessId: string): PlatformReportingContext {
  return {
    businessId,
    industry: "food_service",
    options: { compare: false },
    apps: ["accounting"],
    reports: [],
    accounting: true,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveBusinessMoneyUnit.mockResolvedValue("toman");
  mocks.withBusinessReporting.mockImplementation(
    async (businessId: string, _options: unknown, read: (context: PlatformReportingContext) => unknown) =>
      read(contextFor(businessId)),
  );
  mocks.getBusiness.mockImplementation(async (id: string) => ({ id, name: "Cafe", slug: "cafe" }));
  mocks.businessUsage.mockResolvedValue({
    orders: 4,
    openOrders: 1,
    members: 3,
    locations: 2,
    menuItems: 12,
    journalEntries: 5,
    lastActivity: "2026-11-30T10:00:00.000Z",
  });
  mocks.platformReportSection.mockResolvedValue({ panel: "value" });
  mocks.platformStandardReport.mockResolvedValue({ rows: [{ value: "1250000" }] });
  mocks.platformCustomReport.mockResolvedValue({ rows: [{ value: "42" }] });
});

describe("issue #1429 — MCP catalogue and capability gate", () => {
  it("exposes every new tool to a credential holding business.reports.read", () => {
    const names = platformMcpToolCatalogue(connection()).map((tool) => tool.name);
    for (const name of REPORT_TOOL_NAMES) expect(names).toContain(name);
  });

  it("hides them from a credential without business.reports.read and denies the call", async () => {
    const conn = connection({ capabilities: ["businesses.read"] });
    const names = platformMcpToolCatalogue(conn).map((tool) => tool.name);
    for (const name of REPORT_TOOL_NAMES) expect(names).not.toContain(name);

    const result = await callPlatformMcpTool(conn, "get_business_usage", { businessId: BUSINESS_ID });
    expect(result.text).toContain("denied");
    expect(mocks.businessUsage).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ outcome: "denied_capability", tool: "get_business_usage" }),
      }),
    );
  });

  it("marks every new tool read-only, bridged and strictly schematized", () => {
    const byName = new Map(PLATFORM_MCP_TOOLS.map((tool) => [tool.name, tool]));
    for (const name of REPORT_TOOL_NAMES) {
      const tool = byName.get(name);
      expect(tool, name).toBeDefined();
      expect(tool?.capability, name).toBe("business.reports.read");
      expect(tool?.bridged, name).toBe(true);
      expect(tool?.stepUp, name).toBeFalsy();
      expect(tool?.inputSchema.additionalProperties, name).toBe(false);
      expect(tool?.inputSchema.required, name).toContain("businessId");
      expect(tool?.description, name).toContain("business.reports.read");
    }
    const queryTool = byName.get("run_business_report_query");
    expect(queryTool?.inputSchema.required).toEqual(["businessId", "reportQuery"]);
    expect(queryTool?.description).toContain("Rial");
  });

  it("describes the standard and custom query tools with their bounded limits", () => {
    const byName = new Map(PLATFORM_MCP_TOOLS.map((tool) => [tool.name, tool]));
    expect(byName.get("run_business_report")?.inputSchema.required).toEqual(["businessId", "reportKey"]);
    expect(byName.get("run_business_report")?.description).toContain("366 days");
    expect(byName.get("run_business_report_query")?.description).toContain("limit 1–1000");
    expect(byName.get("list_business_reports")?.description).toContain("currency metadata");
  });
});

describe("issue #1429 — fail-closed business selection", () => {
  it("refuses a missing businessId before any service is called", async () => {
    for (const name of REPORT_TOOL_NAMES) {
      const result = await callPlatformMcpTool(connection(), name, {});
      expect(result.text, name).toMatch(/businessId/);
    }
    expect(mocks.withBusinessReporting).not.toHaveBeenCalled();
    expect(mocks.businessUsage).not.toHaveBeenCalled();
  });

  it("refuses a batch/ambiguous business selection", async () => {
    for (const name of REPORT_TOOL_NAMES) {
      const result = await callPlatformMcpTool(connection(), name, {
        businessIds: [BUSINESS_ID, OTHER_BUSINESS_ID],
      });
      expect(result.data, name).toMatchObject({ error: "invalid_arguments" });
      expect(result.text, name).toMatch(/exactly one business/);
    }
    expect(mocks.withBusinessReporting).not.toHaveBeenCalled();
  });

  it("refuses a non-UUID business id as invalid arguments", async () => {
    const result = await callPlatformMcpTool(connection(), "get_business_usage", {
      businessId: "not-a-uuid",
    });
    expect(result.data).toMatchObject({ error: "invalid_arguments" });
    expect(result.text).toContain("UUID");
    expect(mocks.getBusiness).not.toHaveBeenCalled();
  });

  it("stays inside the credential's bridge list", async () => {
    const scoped = connection({ businessIds: [BUSINESS_ID] });
    const result = await callPlatformMcpTool(scoped, "get_business_report_day", {
      businessId: OTHER_BUSINESS_ID,
    });
    expect(result.text).toContain("outside this credential's bridge list");
    expect(mocks.withBusinessReporting).not.toHaveBeenCalled();
  });
});

describe("issue #1429 — get_business_usage", () => {
  it("returns the businessUsage snapshot for the selected business", async () => {
    const result = await callPlatformMcpTool(connection(), "get_business_usage", {
      businessId: BUSINESS_ID,
      correlationId: "corr-usage",
    });
    expect(mocks.getBusiness).toHaveBeenCalledWith(BUSINESS_ID);
    expect(mocks.businessUsage).toHaveBeenCalledWith(BUSINESS_ID);
    expect(result.data).toEqual({
      ok: true,
      businessId: BUSINESS_ID,
      found: true,
      usage: {
        orders: 4,
        openOrders: 1,
        members: 3,
        locations: 2,
        menuItems: 12,
        journalEntries: 5,
        lastActivity: "2026-11-30T10:00:00.000Z",
      },
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: BUSINESS_ID,
        payload: expect.objectContaining({
          tool: "get_business_usage",
          outcome: "ok",
          correlationId: "corr-usage",
        }),
      }),
    );
  });

  it("reports a missing business as found:false without fabricating usage", async () => {
    mocks.getBusiness.mockResolvedValue(null);
    const result = await callPlatformMcpTool(connection(), "get_business_usage", {
      businessId: BUSINESS_ID,
    });
    expect(result.data).toEqual({ ok: true, businessId: BUSINESS_ID, found: false, usage: null });
    expect(mocks.businessUsage).not.toHaveBeenCalled();
  });

  it("rejects unknown options and audits the refusal", async () => {
    const result = await callPlatformMcpTool(connection(), "get_business_usage", {
      businessId: BUSINESS_ID,
      dateFrom: "2026-01-01",
    });
    expect(result.data).toMatchObject({ error: "invalid_arguments" });
    expect(result.text).toContain("dateFrom");
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          tool: "get_business_usage",
          outcome: "invalid_arguments",
        }),
      }),
    );
  });
});

describe("issue #1429 — report families and metadata", () => {
  const familyCases = [
    ["list_business_reports", "catalog"],
    ["get_business_report_day", "day"],
    ["get_business_report_overview", "overview"],
    ["get_business_report_branches", "branches"],
    ["get_business_report_crm", "crm"],
    ["get_business_report_growth", "growth"],
    ["get_business_report_websites", "websites"],
    ["get_business_report_cms", "cms"],
    ["get_business_report_health", "health"],
  ] as const;

  it.each(familyCases)("%s calls platformReportSection(%s) and wraps its data verbatim", async (tool, family) => {
    mocks.platformReportSection.mockResolvedValueOnce({ familyData: family, amountRial: 1_250_000 });
    const result = await callPlatformMcpTool(connection(), tool, { businessId: BUSINESS_ID });

    expect(mocks.withBusinessReporting).toHaveBeenCalledWith(
      BUSINESS_ID,
      { compare: false },
      expect.any(Function),
    );
    expect(mocks.platformReportSection).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: BUSINESS_ID }),
      family,
    );
    expect(result.data).toEqual({
      ok: true,
      businessId: BUSINESS_ID,
      family,
      currency: {
        storageUnit: "rial",
        displayUnit: "toman",
        rialPerDisplayUnit: 10,
        conversionRule: "Toman display = trunc(Rial / 10); 1 Toman = 10 Rial",
        note: expect.stringContaining("integer Rial"),
      },
      data: { familyData: family, amountRial: 1_250_000 },
    });
  });

  it("uses the business's own display unit without converting or relabelling amounts", async () => {
    mocks.resolveBusinessMoneyUnit.mockResolvedValue("rial");
    mocks.platformReportSection.mockResolvedValue({ amountRial: 1_250_000 });
    const result = await callPlatformMcpTool(connection(), "get_business_report_overview", {
      businessId: BUSINESS_ID,
      locationId: LOCATION_ID,
      dateFrom: "2026-01-01",
      dateTo: "2026-01-31",
      compare: true,
    });
    const data = result.data as {
      currency: { storageUnit: string; displayUnit: string; rialPerDisplayUnit: number };
      data: { amountRial: number };
    };
    expect(data.currency).toMatchObject({
      storageUnit: "rial",
      displayUnit: "rial",
      rialPerDisplayUnit: 1,
    });
    // Data stays integer Rial exactly as the API returned it.
    expect(data.data.amountRial).toBe(1_250_000);
    expect(mocks.withBusinessReporting).toHaveBeenCalledWith(
      BUSINESS_ID,
      {
        locationId: LOCATION_ID,
        dateFrom: "2026-01-01",
        dateTo: "2026-01-31",
        compare: true,
      },
      expect.any(Function),
    );
  });

  it("runs a standard report by key through platformStandardReport", async () => {
    const result = await callPlatformMcpTool(connection(), "run_business_report", {
      businessId: BUSINESS_ID,
      reportKey: "daily_sales_summary",
      dateFrom: "2026-01-01",
      dateTo: "2026-01-31",
      page: 2,
    });
    expect(mocks.platformStandardReport).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: BUSINESS_ID }),
      "daily_sales_summary",
    );
    expect(result.data).toMatchObject({
      ok: true,
      family: "standard",
      currency: { storageUnit: "rial", displayUnit: "toman" },
      data: { rows: [{ value: "1250000" }] },
    });
  });

  it("runs a validated custom query through platformCustomReport", async () => {
    const reportQuery = {
      view: "v_sales_by_day",
      metric: "total",
      dimension: "day",
      aggregation: "sum",
      limit: 100,
    };
    const result = await callPlatformMcpTool(connection(), "run_business_report_query", {
      businessId: BUSINESS_ID,
      locationId: LOCATION_ID,
      reportQuery,
    });
    expect(mocks.platformCustomReport).toHaveBeenCalledWith(
      expect.objectContaining({ businessId: BUSINESS_ID }),
      expect.objectContaining({ ...reportQuery, limit: 100 }),
    );
    expect(result.data).toMatchObject({ ok: true, family: "query", data: { rows: [{ value: "42" }] } });
  });

  it("rejects malformed/excessive queries and ignored family filters as invalid arguments", async () => {
    const cases: [string, Record<string, unknown>][] = [
      ["run_business_report_query", { businessId: BUSINESS_ID, reportQuery: { view: "orders; DROP TABLE users", metric: "total", dimension: "day", aggregation: "sum" } }],
      ["run_business_report_query", { businessId: BUSINESS_ID, reportQuery: { view: "v_sales_by_day", metric: "total", dimension: "day", aggregation: "sum", limit: 5000 } }],
      ["run_business_report", { businessId: BUSINESS_ID, reportKey: "daily_sales_summary", dateFrom: "2025-01-01", dateTo: "2026-01-02" }],
      ["get_business_report_crm", { businessId: BUSINESS_ID, locationId: LOCATION_ID }],
      ["get_business_report_growth", { businessId: BUSINESS_ID, dateFrom: "2026-01-01" }],
    ];
    for (const [name, args] of cases) {
      const result = await callPlatformMcpTool(connection(), name, args);
      expect(result.data, name).toMatchObject({ error: "invalid_arguments" });
      expect(result.text, name).toContain("invalid arguments");
    }
    expect(mocks.withBusinessReporting).not.toHaveBeenCalled();
  });

  it("returns a structured not_found refusal for an unknown business or disabled section", async () => {
    mocks.withBusinessReporting.mockRejectedValueOnce(new PlatformReportError("not_found", 404));
    const result = await callPlatformMcpTool(connection(), "get_business_report_crm", {
      businessId: BUSINESS_ID,
    });
    expect(result.data).toEqual({
      ok: false,
      businessId: BUSINESS_ID,
      family: "crm",
      error: "not_found",
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          tool: "get_business_report_crm",
          outcome: "failed",
          errorCode: "not_found",
        }),
      }),
    );
  });

  it("maps a sibling-branch rejection to invalid_arguments", async () => {
    mocks.withBusinessReporting.mockRejectedValueOnce(new PlatformReportError("invalid_location", 400));
    const result = await callPlatformMcpTool(connection(), "get_business_report_branches", {
      businessId: BUSINESS_ID,
      locationId: LOCATION_ID,
    });
    expect(result.data).toMatchObject({ error: "invalid_arguments", message: "invalid_location" });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ outcome: "invalid_arguments" }),
      }),
    );
  });
});
