import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_CATALOG } from "../ai";
import { AUTOPILOT_EXECUTORS } from "../ai-autopilot-executors";
import { runReadTool } from "../ai-tools";
import { foreignTrialBalance } from "../multicurrency-reports-service";
import { previewFxRevaluation, runFxRevaluation } from "../multicurrency-service";
import { PERMISSIONS } from "../permissions";
import type { McpAuthentication } from "./auth";
import { mcpWriteTools } from "./tools";
import { decideMcpPendingAction, performMcpWrite } from "./write-service";

const mocks = vi.hoisted(() => ({ query: vi.fn(), audit: vi.fn() }));
vi.mock("../db", async (original) => ({ ...(await original<typeof import("../db")>()), query: mocks.query }));
vi.mock("../ai-action-audit", () => ({ createAiActionAudit: mocks.audit }));
vi.mock("../multicurrency-service", async (original) => ({
  ...(await original<typeof import("../multicurrency-service")>()),
  previewFxRevaluation: vi.fn(),
  runFxRevaluation: vi.fn(),
}));
vi.mock("../multicurrency-reports-service", async (original) => ({
  ...(await original<typeof import("../multicurrency-reports-service")>()),
  foreignTrialBalance: vi.fn(),
}));

const auth: McpAuthentication = {
  businessId: "tenant", authorizedByUserId: "actor", locationId: "branch",
  connectionId: "connection", connectionName: "Accounting", scopes: ["pos.read", "pos.write"],
  grants: { apps: { accounting: { read: true, write: true } }, branches: ["branch"] },
  writeMode: "approve", permissions: new Set([PERMISSIONS.ledgerView, PERMISSIONS.ledgerPost]),
};
const actionType = "multicurrency.manage";
const payload = { action: "revalue", record: { currencyCode: "USD", asOf: "2026-03-31" } };
const refusal = "revaluation_requires_app_confirmation";

beforeEach(() => { vi.clearAllMocks(); });

describe("FX revaluation requires the app review flow", () => {
  it("keeps supported FX types but offers no AI or MCP revaluation write", () => {
    expect(ACTION_CATALOG[actionType].payloadHint).not.toContain("revalue");
    const tool = mcpWriteTools().find(({ descriptor }) => descriptor.name === "write_multicurrency_manage");
    expect(tool?.descriptor.inputSchema).toMatchObject({
      properties: { action: { enum: ["post_entry", "reverse_entry", "settle"] } },
    });
  });

  it("refuses preview for AI, pinned MCP, and MCP regardless of consent", async () => {
    for (const scope of [undefined, { allowedBranchIds: [] }, { allowedBranchIds: ["branch"] }, { allowedBranchIds: null }]) {
      const result = await runReadTool(
        "get_accounting_registers",
        { register: "multicurrency", view: "preview", currency: "USD", extra: { asOf: "2026-03-31" } },
        auth.businessId, undefined, auth.authorizedByUserId, auth.permissions, scope && auth.locationId, scope,
      );
      expect(result.ok).toBe(false);
      if (!scope || scope.allowedBranchIds === null) expect(result.data).toMatchObject({ error: refusal });
    }
    expect(previewFxRevaluation).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("still routes permitted FX reports through the existing register", async () => {
    const result = await runReadTool(
      "get_accounting_registers", { register: "multicurrency", kind: "trial_balance" },
      auth.businessId, undefined, auth.authorizedByUserId, auth.permissions, auth.locationId,
      { allowedBranchIds: null },
    );
    expect(result.ok).toBe(true);
    expect(foreignTrialBalance).toHaveBeenCalledWith(auth.businessId, { dateFrom: undefined, dateTo: undefined });
  });

  it("fails closed when the AI executor receives a legacy proposal", async () => {
    const outcome = await AUTOPILOT_EXECUTORS.multicurrencyManage({
      businessId: auth.businessId, authorizedByUserId: auth.authorizedByUserId, payload,
    });
    expect(outcome).toMatchObject({ ok: false, errorCode: refusal });
    expect(runFxRevaluation).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it.each(["apply", "approve"] as const)("refuses MCP %s before audit or queue creation", async (writeMode) => {
    const outcome = await performMcpWrite({ auth: { ...auth, writeMode }, actionType, payload, summary: "FX" });
    expect(outcome).toMatchObject({ status: "failed", error: refusal, auditId: "" });
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("closes a legacy proposal as failed without recording approval", async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ action_type: actionType, proposal_payload: payload }] })
      .mockResolvedValueOnce({ rows: [] });
    const outcome = await decideMcpPendingAction({
      businessId: auth.businessId, auditId: "audit", decision: "approve", deciderUserId: "owner",
    });
    expect(outcome).toEqual({ ok: false, error: refusal });
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls[1][1]).toEqual(["audit", auth.businessId, "failed", JSON.stringify({ error: refusal }), null]);
  });
});
