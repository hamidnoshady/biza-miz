import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "../permissions";
import { AI_ACTION_PERMISSION_MAP, AI_TOOL_PERMISSION_MAP } from "../ai-capabilities";
import { requiresHumanApproval } from "../ai-approval-policy";
import { LEGACY_GRANTS, parseMcpGrants } from "./grants";
import {
  mcpModuleForReadTool,
  mcpModuleForWriteAction,
  mcpReadRegistryEntry,
  mcpWriteRegistryEntry,
} from "./registry";
import { MCP_READ_TOOL_SUMMARIES, mcpReadTools, mcpToolCatalogue, mcpWriteTools } from "./tools";

const ACCOUNTING_READS = [
  "get_ar_details",
  "list_recurring_vouchers",
  "list_currencies",
  "get_accounting_registers",
] as const;

const AGENCY_READS = [
  "get_client_briefs",
  "get_client_proposals",
  "get_client_campaigns",
  "get_reimbursable_costs",
  "get_vendor_purchases",
  "get_agency_commercial",
] as const;

const AUTOMOTIVE_READS = ["get_automotive_overview", "get_vehicle_detail"] as const;

const GATED_WRITES = [
  "ar.receipt.reverse",
  "currency.rate.manage",
  "multicurrency.manage",
] as const;

const MODE_WRITES = [
  "recurring_voucher.manage",
  "opening_balance.manage",
  "dimension.manage",
  "crm.client_brief.save",
  "crm.client_proposal.save",
  "crm.client_campaign.save",
  "crm.client_campaign.lifecycle",
] as const;

const allPermissions = new Set(Object.values(PERMISSIONS));

describe("#1673 tenant MCP parity — registry and permissions", () => {
  it("registers every new read tool with an English summary and a permission mapping", () => {
    for (const name of [...ACCOUNTING_READS, ...AGENCY_READS, ...AUTOMOTIVE_READS]) {
      const entry = mcpReadRegistryEntry(name);
      expect(entry, name).toMatchObject({ kind: "read" });
      expect(MCP_READ_TOOL_SUMMARIES[name], name).toBeTruthy();
      expect(AI_TOOL_PERMISSION_MAP[name], name).toBeTruthy();
    }
    expect(AI_TOOL_PERMISSION_MAP.get_ar_details).toBe(PERMISSIONS.ledgerView);
    expect(AI_TOOL_PERMISSION_MAP.get_accounting_registers).toBe(PERMISSIONS.ledgerView);
    expect(AI_TOOL_PERMISSION_MAP.get_client_briefs).toBe(PERMISSIONS.crmView);
    expect(AI_TOOL_PERMISSION_MAP.get_reimbursable_costs).toBe(PERMISSIONS.ledgerView);
    expect(AI_TOOL_PERMISSION_MAP.get_vendor_purchases).toBe(PERMISSIONS.workspaceView);
    expect(AI_TOOL_PERMISSION_MAP.get_agency_commercial).toBe(PERMISSIONS.workspaceView);
    expect(AI_TOOL_PERMISSION_MAP.get_automotive_overview).toBe(PERMISSIONS.vehiclesView);
    expect(AI_TOOL_PERMISSION_MAP.get_vehicle_detail).toBe(PERMISSIONS.vehiclesView);
  });

  it("registers write verbs with the route's permission, risk and step-up policy", () => {
    for (const action of [...GATED_WRITES, ...MODE_WRITES]) {
      expect(mcpWriteRegistryEntry(action), action).toBeTruthy();
      expect(AI_ACTION_PERMISSION_MAP[action as keyof typeof AI_ACTION_PERMISSION_MAP], action).toBeTruthy();
    }
    for (const action of GATED_WRITES) {
      expect(mcpWriteRegistryEntry(action), action).toMatchObject({ risk: "high", approval: "always_approve" });
      expect(requiresHumanApproval(action), action).toBe(true);
    }
    for (const action of MODE_WRITES) {
      expect(mcpWriteRegistryEntry(action), action).toMatchObject({ risk: "low", approval: "mode" });
      expect(requiresHumanApproval(action), action).toBe(false);
    }
    expect(AI_ACTION_PERMISSION_MAP["ar.receipt.reverse"]).toBe(PERMISSIONS.ledgerApprove);
    expect(AI_ACTION_PERMISSION_MAP["currency.rate.manage"]).toBe(PERMISSIONS.ledgerPost);
    expect(AI_ACTION_PERMISSION_MAP["multicurrency.manage"]).toBe(PERMISSIONS.ledgerPost);
    expect(AI_ACTION_PERMISSION_MAP["recurring_voucher.manage"]).toBe(PERMISSIONS.ledgerPropose);
    expect(AI_ACTION_PERMISSION_MAP["opening_balance.manage"]).toBe(PERMISSIONS.ledgerPost);
    expect(AI_ACTION_PERMISSION_MAP["dimension.manage"]).toBe(PERMISSIONS.accountsEdit);
    expect(AI_ACTION_PERMISSION_MAP["crm.client_brief.save"]).toBe(PERMISSIONS.crmManage);
  });

  it("module-gates agency and automotive tools out of unrelated trades", () => {
    for (const name of [...AGENCY_READS, ...AUTOMOTIVE_READS]) {
      expect(["agency", "automotive"]).toContain(mcpModuleForReadTool(name));
    }
    for (const action of [
      "crm.client_brief.save",
      "crm.client_proposal.save",
      "crm.client_campaign.save",
      "crm.client_campaign.lifecycle",
    ]) {
      expect(mcpModuleForWriteAction(action)).toBe("agency");
    }
    const food = mcpToolCatalogue(["pos.read", "pos.write"], allPermissions, LEGACY_GRANTS, {
      industry: "food_service",
    }).map((tool) => tool.descriptor.name);
    for (const name of [...AGENCY_READS, ...AUTOMOTIVE_READS]) {
      expect(food, `food_service:${name}`).not.toContain(name);
    }
    const agency = mcpToolCatalogue(["pos.read", "pos.write"], allPermissions, LEGACY_GRANTS, {
      industry: "advertising_agency",
    }).map((tool) => tool.descriptor.name);
    for (const name of AGENCY_READS) expect(agency, `agency:${name}`).toContain(name);
    expect(agency).not.toContain("get_automotive_overview");

    const automotive = mcpToolCatalogue(["pos.read"], allPermissions, LEGACY_GRANTS, {
      industry: "automotive",
    }).map((tool) => tool.descriptor.name);
    for (const name of AUTOMOTIVE_READS) expect(automotive, `automotive:${name}`).toContain(name);
    expect(automotive).not.toContain("get_client_briefs");
  });

  it("hides every new tool without the permission it mirrors", () => {
    const empty = mcpToolCatalogue(["pos.read", "pos.write"], new Set(), LEGACY_GRANTS, {
      industry: "advertising_agency",
    }).map((tool) => tool.descriptor.name);
    for (const name of [...ACCOUNTING_READS, ...AGENCY_READS, "write_multicurrency_manage"]) {
      expect(empty).not.toContain(name);
    }
    const noVehicles = mcpToolCatalogue(["pos.read"], new Set([PERMISSIONS.inventoryView]), LEGACY_GRANTS, {
      industry: "automotive",
    }).map((tool) => tool.descriptor.name);
    for (const name of AUTOMOTIVE_READS) expect(noVehicles).not.toContain(name);
  });

  it("keeps business-wide accounting reads out of single-branch consent", () => {
    const single = parseMcpGrants({
      apps: { accounting: { read: true, write: false }, pos: { read: true, write: false } },
      branches: ["loc-a"],
    });
    const names = mcpToolCatalogue(["pos.read"], allPermissions, single, {
      industry: "advertising_agency",
    }).map((tool) => tool.descriptor.name);
    expect(names).not.toContain("get_ar_details");
    expect(names).not.toContain("get_accounting_registers");
    expect(names).toContain("list_currencies");

    const automotive = mcpToolCatalogue(["pos.read"], allPermissions, single, {
      industry: "automotive",
    }).map((tool) => tool.descriptor.name);
    expect(automotive).toContain("get_automotive_overview");
    expect(automotive).toContain("get_vehicle_detail");
  });

  it("keeps the required write schemas and single-line descriptions", () => {
    const writes = mcpWriteTools("approve").filter((tool) => tool.binding.kind === "write");
    const required: Record<string, string[]> = {
      "write_recurring_voucher_manage": ["action"],
      "write_multicurrency_manage": ["action"],
      "write_opening_balance_manage": ["action"],
      "write_dimension_manage": ["action"],
      "write_currency_rate_manage": ["action"],
      "write_crm_client_brief_save": ["record"],
      "write_crm_client_proposal_save": ["record"],
      "write_crm_client_campaign_save": ["record"],
      "write_crm_client_campaign_lifecycle": ["campaignId", "action"],
    };
    for (const [name, fields] of Object.entries(required)) {
      const tool = writes.find((candidate) => candidate.descriptor.name === name);
      expect(tool, name).toBeTruthy();
      expect(tool!.descriptor.inputSchema, name).toMatchObject({ required: fields });
      expect(tool!.descriptor.description.includes("\n"), name).toBe(false);
    }
    const reads = mcpReadTools();
    expect(reads.find((tool) => tool.descriptor.name === "get_accounting_registers")?.descriptor.inputSchema)
      .toMatchObject({
        required: ["register"],
        properties: { register: { enum: ["multicurrency", "opening_balances", "vouchers", "dimensions", "tax_invoices"] } },
      });
  });
});
