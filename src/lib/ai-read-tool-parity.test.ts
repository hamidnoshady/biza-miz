import { beforeEach, describe, expect, it, vi } from "vitest";
import { businessScope, runInTenantScope } from "./tenant-context";

const reads = vi.hoisted(() => ({
  available: vi.fn(), industry: vi.fn(), branch: vi.fn(), batches: vi.fn(),
  member: vi.fn(), query: vi.fn(), runs: vi.fn(), wages: vi.fn(), ledger: vi.fn(),
}));
vi.mock("./db", async (load) => ({ ...await load<typeof import("./db")>(), query: reads.query }));
vi.mock("./authorize", async (load) => ({ ...await load<typeof import("./authorize")>(), loadMembership: reads.member }));
vi.mock("./setup-state", async (load) => ({ ...await load<typeof import("./setup-state")>(), resolveActiveLocationForUser: reads.branch }));
vi.mock("./app-availability-service", async (load) => ({ ...await load<typeof import("./app-availability-service")>(), isAppAvailable: reads.available }));
vi.mock("./industry-guard", async (load) => ({ ...await load<typeof import("./industry-guard")>(), getBusinessIndustry: reads.industry }));
vi.mock("./features", async (load) => ({ ...await load<typeof import("./features")>(), isFeatureEnabled: reads.ledger }));
vi.mock("./cosmetics-service", async (load) => ({ ...await load<typeof import("./cosmetics-service")>(), nearExpiryBatches: reads.batches }));
vi.mock("./payroll-service", async (load) => ({ ...await load<typeof import("./payroll-service")>(), listPayrollRuns: reads.runs, listStaffWages: reads.wages }));
vi.mock("./ai-money-unit", () => ({ resolveBusinessMoneyUnit: async () => "rial" }));
import { buildSystemPrompt, toolDefinitions, type AgentMode } from "./ai";
import { aiToolPermission, SYSTEM_AI_READ_PERMISSIONS } from "./ai-capabilities";
import { selectAiTools } from "./ai-tool-selection";
import { READ_TOOL_NAMES, runReadTool } from "./ai-tools";
import { LEGACY_GRANTS } from "./mcp/grants";
import { mcpReadRegistryEntry } from "./mcp/registry";
import { findMcpTool, mcpReadTools, mcpToolCatalogue } from "./mcp/tools";
import { PERMISSIONS } from "./permissions";

const retired = [
  "get_expiring_batches",
  "get_delivery_zone_heatmap",
  "get_shift_coverage_gaps",
  "get_overtime_summary",
] as const;
const modes: AgentMode[] = ["dashboard", "wizard", "floor", "platform", "proactive", "autopilot", "support"];

const inventory = new Set([PERMISSIONS.inventoryView, PERMISSIONS.reportsView]);
const payroll = new Set([PERMISSIONS.payrollView, PERMISSIONS.reportsBusinessWide]);
const catalogue = toolDefinitions("dashboard", { industry: "cosmetics" });

function assistantNames(input: Partial<Parameters<typeof selectAiTools>[0]> = {}) {
  return selectAiTools({
    mode: "dashboard", catalogue, appFocus: "accounting", industry: "cosmetics",
    enabledFeatures: { ledger: true, stock: true }, enabledApps: ["accounting"],
    permissions: SYSTEM_AI_READ_PERMISSIONS, branchScope: "all", ...input,
  }).tools.map(({ function: { name } }) => name);
}

const mcpNames = () => mcpToolCatalogue(["pos.read"], SYSTEM_AI_READ_PERMISSIONS, LEGACY_GRANTS, { industry: "cosmetics" })
  .map(({ descriptor }) => descriptor.name);

// The original names were proposals, not callable stubs. Assert the bare
// catalogues as well as filtered discovery: a missing permission must not mask
// a dead definition, and prompting a model with a retired name is also wrong.
describe("#1724 — retired Phase 18b read IDs never surface", () => {
  it.each(retired)("does not advertise or dispatch %s", async (name) => {
    for (const mode of modes) {
      expect(toolDefinitions(mode).map((tool) => tool.function.name)).not.toContain(name);
      expect(buildSystemPrompt({ mode })).not.toContain(name);
    }
    expect(assistantNames()).not.toContain(name);
    expect(aiToolPermission(name)).toBeNull();
    expect(READ_TOOL_NAMES.has(name)).toBe(false);
    expect(mcpReadRegistryEntry(name)).toBeNull();
    expect(mcpReadTools().map(({ descriptor }) => descriptor.name)).not.toContain(name);
    expect(mcpNames()).not.toContain(name);
    expect(findMcpTool(name, ["pos.read"], SYSTEM_AI_READ_PERMISSIONS)).toBeNull();
    expect(await runReadTool(name, {}, "retired-read", undefined, undefined, SYSTEM_AI_READ_PERMISSIONS))
      .toMatchObject({ ok: false });
    expect(await runReadTool(name, {}, "retired-read")).toEqual({ ok: false, data: { error: `ابزار ناشناخته: ${name}` } });
  });

  it("keeps the canonical expiry and payroll reads discoverable only with suitable authority", () => {
    expect(assistantNames()).toEqual(expect.arrayContaining(["get_near_expiry_items", "get_payroll_summary"]));
    expect(mcpNames()).toEqual(expect.arrayContaining(["get_near_expiry_items", "get_payroll_summary"]));
    expect(toolDefinitions("dashboard", { industry: "jewelry" }).map((tool) => tool.function.name))
      .not.toContain("get_near_expiry_items");
    expect(assistantNames({ permissions: new Set([PERMISSIONS.payrollView]) })).not.toContain("get_payroll_summary");
    expect(assistantNames({ branchScope: "selected" })).not.toContain("get_payroll_summary");
    expect(assistantNames({ enabledFeatures: { ledger: false, stock: true } })).not.toContain("get_payroll_summary");
    expect(assistantNames({ enabledApps: [] })).not.toContain("get_near_expiry_items");

    const disabled = { industry: "cosmetics", unavailableApps: new Set(["pos", "accounting"]) } as const;
    expect(findMcpTool("get_near_expiry_items", ["pos.read"], inventory, LEGACY_GRANTS, { industry: "jewelry" })).toBeNull();
    expect(findMcpTool("get_near_expiry_items", ["pos.read"], inventory, LEGACY_GRANTS, disabled)).toBeNull();
    expect(findMcpTool("get_payroll_summary", ["pos.read"], payroll, LEGACY_GRANTS, disabled)).toBeNull();
    expect(findMcpTool("get_payroll_summary", ["pos.read"], new Set([PERMISSIONS.payrollView]))).toBeNull();
    expect(findMcpTool("get_payroll_summary", ["pos.read"], payroll, {
      apps: { accounting: { read: true, write: false } }, branches: ["11111111-1111-4111-8111-111111111111"],
    })).toBeNull();
  });
});

describe("#1724 — canonical read execution", () => {
  const expiry = () => runReadTool("get_near_expiry_items", {}, "tenant", undefined, "actor", inventory, "branch");
  const summary = (branches: string[] | null) => runReadTool("get_payroll_summary", {}, "tenant", undefined,
    "actor", payroll, "branch", { allowedBranchIds: branches });
  beforeEach(() => {
    vi.clearAllMocks();
    reads.available.mockResolvedValue(true);
    reads.industry.mockResolvedValue("cosmetics");
    reads.branch.mockResolvedValue({ id: "branch" });
    reads.member.mockResolvedValue({ isActive: true, locationScope: "all", permissions: payroll });
    reads.ledger.mockResolvedValue(true);
    reads.runs.mockResolvedValue({ runs: [] });
    reads.wages.mockResolvedValue([]);
    reads.query.mockResolvedValue({ rows: [] });
  });

  it("routes branch-pinned service reads without stock, but not into another industry's inventory", () =>
    runInTenantScope(businessScope("tenant", "branch", "actor"), async () => {
      const permitted = new Set([PERMISSIONS.ordersView]);
      reads.industry.mockResolvedValue("service_saas");
      const products = () => runReadTool("list_products", { locationId: "other" }, "tenant", undefined,
        "actor", permitted, "branch", { allowedBranchIds: ["branch"] });
      expect(await products()).toMatchObject({ ok: false });
      const summary = () => runReadTool("get_catalogue_summary", {}, "tenant", undefined,
        "actor", permitted, "branch", { allowedBranchIds: ["branch"] });
      expect(await summary()).toMatchObject({ ok: true, data: {
        adapter: "service-templates", scope: { locationId: "branch" }, counts: { records: 0 },
      } });
      reads.branch.mockResolvedValueOnce({ id: "other" });
      expect(await summary()).toMatchObject({ ok: false });
      reads.industry.mockResolvedValue("cosmetics");
      expect(await summary()).toMatchObject({ ok: false, data: { permission: PERMISSIONS.inventoryView } });
    }));

  it("offers service catalogue tools on Accounting without granting inventory actions", () => {
    const tools = assistantNames({ industry: "service_saas", enabledFeatures: {}, permissions: new Set([PERMISSIONS.ordersView]) });
    for (const name of ["list_products", "get_product", "get_catalogue_summary"]) expect(tools).toContain(name);
    expect(tools).not.toContain("list_stock_levels");
  });

  it("reads only the live authorized batch location and refuses stale pins", () =>
    runInTenantScope(businessScope("tenant", "branch", "actor"), async () => {
      reads.batches.mockResolvedValueOnce([{ expiryDate: "2026-01-01", bucket: "expired" }]).mockResolvedValueOnce([]);
      expect(await expiry()).toMatchObject({ ok: true, data: [{ bucketLabel: "منقضی" }] });
      expect(reads.batches).toHaveBeenCalledWith("branch");
      expect(await expiry()).toEqual({ ok: true, data: [] });
      reads.branch.mockResolvedValueOnce({ id: "fallback" });
      expect((await expiry()).ok).toBe(false);
      expect(reads.batches).toHaveBeenCalledTimes(2);
    }));

  it("refuses restricted consent, restricted membership even under all consent, and mismatched RLS", async () => {
    await runInTenantScope(businessScope("tenant", "branch", "actor"), async () => {
      expect((await summary(["branch"])).ok).toBe(false);
      reads.member.mockResolvedValueOnce({ isActive: true, locationScope: "selected", permissions: payroll });
      expect((await summary(null)).ok).toBe(false);
      expect(reads.member).toHaveBeenCalledTimes(1);
    });
    await runInTenantScope(businessScope("other", "branch", "actor"), async () => {
      expect((await summary(null)).ok).toBe(false);
      expect((await expiry()).ok).toBe(false);
    });
    expect(reads.runs).not.toHaveBeenCalled();
    expect(reads.batches).not.toHaveBeenCalled();
  });

  it("denies missing report permission and disabled apps before reading", () =>
    runInTenantScope(businessScope("tenant", "branch", "actor"), async () => {
      expect((await runReadTool("get_near_expiry_items", {}, "tenant", undefined, "actor", new Set([PERMISSIONS.inventoryView]))).ok).toBe(false);
      expect(reads.available).not.toHaveBeenCalled();
      reads.available.mockResolvedValue(false);
      expect((await expiry()).ok).toBe(false);
      expect((await summary(null)).ok).toBe(false);
      expect(reads.runs).not.toHaveBeenCalled();
      expect(reads.batches).not.toHaveBeenCalled();
    }));

  it("keeps signed corrections exact and separate from legacy payroll", () =>
    runInTenantScope(businessScope("tenant", "branch", "actor"), async () => {
      reads.runs.mockResolvedValueOnce({ runs: [{ status: "paid", lines: [{ overtimeRial: "9007199254740993" }] }] });
      reads.query.mockResolvedValueOnce({ rows: [{ period_key: "1404-05", hours: "-1.25", amount: "-101" }] });
      expect(await summary(null)).toMatchObject({ ok: true, data: {
        recentRuns: [{ overtime: { rial: "9007199254740993" } }],
        overtimeByPeriod: [{ hours: "-1.25", amount: { rial: "-101" } }],
      } });
      expect(reads.query).toHaveBeenCalledWith(expect.stringContaining("p.business_id = r.business_id"), ["tenant"]);
      expect(await summary(null)).toMatchObject({ ok: true, data: { recentRuns: [], overtimeByPeriod: [] } });
    }));
});
