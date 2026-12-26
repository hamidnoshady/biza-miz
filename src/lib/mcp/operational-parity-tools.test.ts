import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "../permissions";
import { AI_TOOL_PERMISSION_MAP } from "../ai-capabilities";
import { parseMcpGrants } from "./grants";
import { mcpReadRegistryEntry, mcpModuleForReadTool, mcpTenantEnabledModules } from "./registry";
import { MCP_READ_TOOL_SUMMARIES, mcpToolCatalogue } from "./tools";

const PARITY_TOOLS = [
  "list_products",
  "get_product",
  "get_catalogue_summary",
  "list_stock_levels",
  "get_stock_item",
  "get_stock_summary",
  "list_stock_movements",
] as const;

const appGrants = (app: "pos" | "accounting" | "crm", branches: "all" | string[] = "all") =>
  parseMcpGrants({ apps: { [app]: { read: true } }, branches });

const inventoryPermissions = new Set([PERMISSIONS.inventoryView]);

describe("ESH-249 MCP operational parity tools", () => {
  it("registers every tool as a branch-pinned operational read with an English summary", () => {
    for (const name of PARITY_TOOLS) {
      const entry = mcpReadRegistryEntry(name);
      expect(entry, name).toMatchObject({ kind: "read", app: "pos", branchPolicy: "pinned" });
      expect(MCP_READ_TOOL_SUMMARIES[name], name).toMatch(/stock|catalogue|product/i);
      expect(AI_TOOL_PERMISSION_MAP[name]).toBe(PERMISSIONS.inventoryView);
    }
  });

  it("offers the tools to a pos.read connection with inventory.view for retail and watch trades", () => {
    for (const industry of ["watch", "jewelry", "accessories", "fashion_apparel"] as const) {
      const names = mcpToolCatalogue(
        ["pos.read"],
        inventoryPermissions,
        appGrants("pos"),
        { industry },
      ).map((tool) => tool.descriptor.name);
      for (const name of PARITY_TOOLS) expect(names, `${industry}:${name}`).toContain(name);
    }
  });

  it("keeps food-service parity reads available through the inventory module", () => {
    const names = mcpToolCatalogue(
      ["pos.read"],
      inventoryPermissions,
      appGrants("pos"),
      { industry: "food_service" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(names, name).toContain(name);
  });

  it("requires inventory.view rather than orders.view for catalogue reads on non-service industries", () => {
    for (const industry of ["accessories", "watch", "jewelry", "food_service"] as const) {
      const names = mcpToolCatalogue(
        ["pos.read"],
        new Set([PERMISSIONS.ordersView]),
        appGrants("pos"),
        { industry },
      ).map((tool) => tool.descriptor.name);
      for (const name of PARITY_TOOLS.slice(0, 3)) expect(names, `${industry}:${name}`).not.toContain(name);
    }
    for (const industry of ["service_saas", "architecture_construction", "advertising_agency"] as const) {
      const names = mcpToolCatalogue(
        ["pos.read"],
        new Set([PERMISSIONS.ordersView]),
        appGrants("pos"),
        { industry },
      ).map((tool) => tool.descriptor.name);
      for (const name of PARITY_TOOLS.slice(0, 3)) expect(names, `${industry}:${name}`).toContain(name);
    }
  });

  it("keeps list_products callable with inventory.view on service industries but hides service detail reads", () => {
    for (const industry of ["service_saas", "architecture_construction", "advertising_agency"] as const) {
      const names = mcpToolCatalogue(
        ["pos.read"],
        inventoryPermissions,
        appGrants("pos"),
        { industry },
      ).map((tool) => tool.descriptor.name);
      expect(names, industry).toContain("list_products");
      expect(names, industry).not.toContain("get_product");
      expect(names, industry).not.toContain("get_catalogue_summary");
    }
  });

  it("hides every parity read without inventory.view", () => {
    const names = mcpToolCatalogue(
      ["pos.read"],
      new Set([PERMISSIONS.reportsView]),
      appGrants("pos"),
      { industry: "accessories" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(names, name).not.toContain(name);
  });

  it("hides every parity read when the connection has no read grant for the app", () => {
    const names = mcpToolCatalogue(
      ["pos.read"],
      inventoryPermissions,
      appGrants("crm"),
      { industry: "accessories" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(names, name).not.toContain(name);
  });

  it.each(["service_saas", "architecture_construction", "advertising_agency"] as const)("offers templates, not stock tools, for %s", (industry) => {
    const enabled = new Set(mcpTenantEnabledModules(industry));
    expect(enabled.has("stock")).toBe(false);
    expect(enabled.has("inventory")).toBe(false);
    const names = mcpToolCatalogue(
      ["pos.read"],
      new Set([PERMISSIONS.ordersView]),
      appGrants("pos"),
      { industry },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS.slice(0, 3)) expect(names, name).toContain(name);
    for (const name of PARITY_TOOLS.slice(3)) expect(names, name).not.toContain(name);
    expect(mcpModuleForReadTool("list_stock_levels")).toBe("pos");
  });

  it("hides every parity read when Accounting is unavailable, without hiding setup state", () => {
    const names = mcpToolCatalogue(
      ["pos.read"],
      new Set([PERMISSIONS.inventoryView, PERMISSIONS.settingsManage]),
      appGrants("pos"),
      { industry: "watch", unavailableApps: new Set(["pos", "accounting"]) },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(names, name).not.toContain(name);
    expect(names).toContain("get_setup_state");
  });

  it("keeps parity reads available when the connection consents to a single branch", () => {
    const names = mcpToolCatalogue(
      ["pos.read"],
      inventoryPermissions,
      appGrants("pos", ["branch-1"]),
      { industry: "watch" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(names, name).toContain(name);
  });

  it("offers the automotive adapter only with vehicles.view in addition to inventory.view", () => {
    const allowed = mcpToolCatalogue(
      ["pos.read"],
      new Set([PERMISSIONS.inventoryView, PERMISSIONS.vehiclesView]),
      appGrants("pos"),
      { industry: "automotive" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(allowed, name).toContain(name);

    const missingVehiclesView = mcpToolCatalogue(
      ["pos.read"],
      inventoryPermissions,
      appGrants("pos"),
      { industry: "automotive" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(missingVehiclesView, name).not.toContain(name);
    // The extra vehicle permission is automotive-only: retail keeps its tools.
    const retail = mcpToolCatalogue(
      ["pos.read"],
      inventoryPermissions,
      appGrants("pos"),
      { industry: "accessories" },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(retail, name).toContain(name);

    const automotiveDisabled = mcpToolCatalogue(
      ["pos.read"],
      new Set([PERMISSIONS.inventoryView, PERMISSIONS.vehiclesView]),
      appGrants("pos"),
      { industry: "automotive", unavailableApps: new Set(["pos", "accounting"]) },
    ).map((tool) => tool.descriptor.name);
    for (const name of PARITY_TOOLS) expect(automotiveDisabled, name).not.toContain(name);
  });
});
