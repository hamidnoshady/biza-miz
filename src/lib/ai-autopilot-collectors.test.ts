import { beforeEach, describe, expect, it, vi } from "vitest";
import { collectMessagingFacts, collectWebsiteFacts, runBusinessAutopilot } from "./ai-autopilot-service";
import type { PlatformAiConfig } from "./ai-config";
import { PERMISSIONS } from "./permissions";
import { businessScope, getTenantBusinessId, runInTenantScope } from "./tenant-context";

const mocks = vi.hoisted(() => ({
  query: vi.fn<(sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>>(),
  loadMembership: vi.fn(),
  isAppAvailable: vi.fn(),
  isAppServiceOperational: vi.fn(),
  isModuleEnabled: vi.fn(),
  isFeatureEnabled: vi.fn(),
  readDeploymentProfile: vi.fn(),
  deploymentRole: vi.fn(),
  listWebsitePostsTool: vi.fn(),
  summarizeWebsiteQueue: vi.fn(),
  wpQueueSummary: vi.fn(),
  runAgentTurn: vi.fn(),
  resolveSystemPrompt: vi.fn(),
  gateAiTurn: vi.fn(),
  settleAiTurn: vi.fn(),
}));

vi.mock("./db", async (original) => ({ ...await original<typeof import("./db")>(), query: mocks.query }));
vi.mock("./authorize", async (original) => ({ ...await original<typeof import("./authorize")>(), loadMembership: mocks.loadMembership }));
vi.mock("./app-availability-service", async (original) => ({ ...await original<typeof import("./app-availability-service")>(), isAppAvailable: mocks.isAppAvailable }));
vi.mock("./service-activation/app-gate-service", async (original) => ({ ...await original<typeof import("./service-activation/app-gate-service")>(), isAppServiceOperational: mocks.isAppServiceOperational }));
vi.mock("./industry-guard", async (original) => ({ ...await original<typeof import("./industry-guard")>(), isModuleEnabled: mocks.isModuleEnabled }));
vi.mock("./features", async (original) => ({ ...await original<typeof import("./features")>(), isFeatureEnabled: mocks.isFeatureEnabled }));
vi.mock("./deployment-mode", async (original) => ({ ...await original<typeof import("./deployment-mode")>(), readDeploymentProfile: mocks.readDeploymentProfile }));
vi.mock("./deployment-role", async (original) => ({ ...await original<typeof import("./deployment-role")>(), deploymentRole: mocks.deploymentRole }));
vi.mock("./website/content-service", async (original) => ({ ...await original<typeof import("./website/content-service")>(), listWebsitePostsTool: mocks.listWebsitePostsTool }));
vi.mock("./website/catalog-service", async (original) => ({ ...await original<typeof import("./website/catalog-service")>(), summarizeWebsiteQueue: mocks.summarizeWebsiteQueue }));
vi.mock("./integrations/wp-manager-service", async (original) => ({ ...await original<typeof import("./integrations/wp-manager-service")>(), wpQueueSummary: mocks.wpQueueSummary }));
vi.mock("./ai-service", async (original) => ({ ...await original<typeof import("./ai-service")>(), runAgentTurn: mocks.runAgentTurn }));
vi.mock("./ai-prompt-resolver", async (original) => ({ ...await original<typeof import("./ai-prompt-resolver")>(), resolveSystemPrompt: mocks.resolveSystemPrompt }));
vi.mock("./ai-wallet-billing", async (original) => ({
  ...await original<typeof import("./ai-wallet-billing")>(),
  gateAiTurn: mocks.gateAiTurn,
  settleAiTurn: mocks.settleAiTurn,
}));

const ALPHA = "alpha";
const BETA = "beta";
const quiet = { facts: {}, interesting: false };
const scopes = {
  website: collectWebsiteFacts,
  messaging: collectMessagingFacts,
};
const permissions = new Set([
  PERMISSIONS.aiManage, PERMISSIONS.aiUse, PERMISSIONS.cmsView, PERMISSIONS.cmsContentManage,
  PERMISSIONS.woocommerceView, PERMISSIONS.campaignsView, PERMISSIONS.crmView,
]);
const member = { isActive: true, businessStatus: "active", locationScope: "all", permissions };

function collect(category: keyof typeof scopes, businessId = ALPHA) {
  return runInTenantScope(businessScope(businessId), () => scopes[category](businessId));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockImplementation(async (sql, params) => {
    // Explicit tenant predicates augment the ambient RLS scope. No collector
    // may ask for data under a different tenant, even for a summary.
    expect(params[0]).toBe(getTenantBusinessId());
    if (sql.includes("FROM ai_autopilot_settings")) {
      return { rows: [{ authorized_by: `owner-${params[0]}` }] };
    }
    if (params[0] !== ALPHA) return { rows: [] };
    if (sql.includes("FROM cms_store_order_inbox")) return { rows: [{ id: "alpha-cms-order" }] };
    if (sql.includes("FROM integration_connections")) return { rows: [{ id: "alpha-woo", mismatch: true }] };
    if (sql.includes("FROM message_outbox")) return { rows: [{ queued: 2, failed: 1, drafts: 3 }] };
    if (sql.includes("FROM crm_conversations")) return { rows: [{ id: "alpha-inquiry" }] };
    throw new Error(`Unexpected collector query: ${sql}`);
  });
  mocks.loadMembership.mockResolvedValue(member);
  mocks.isAppAvailable.mockResolvedValue(true);
  mocks.isAppServiceOperational.mockResolvedValue(true);
  mocks.isModuleEnabled.mockResolvedValue(true);
  mocks.isFeatureEnabled.mockResolvedValue(true);
  mocks.resolveSystemPrompt.mockResolvedValue({
    systemPrompt: "published prompt",
    layers: { base: { scopeKey: "base", version: null }, mode: { scopeKey: "mode:autopilot", version: null }, memoryScopes: [] },
  });
  mocks.gateAiTurn.mockResolvedValue(undefined);
  mocks.settleAiTurn.mockResolvedValue(undefined);
  mocks.readDeploymentProfile.mockResolvedValue({ profile: "cloud" });
  mocks.deploymentRole.mockReturnValue("central");
  mocks.summarizeWebsiteQueue.mockImplementation(async (businessId) => ({ failed: businessId === ALPHA ? 1 : 0, dead: 0 }));
  mocks.wpQueueSummary.mockResolvedValue({ failed: 1, dead: 0, needsReview: 1 });
  mocks.listWebsitePostsTool.mockImplementation(async (businessId) => businessId === ALPHA ? {
    ok: true,
    data: {
      posts: [
        { id: "alpha-draft", status: "draft", title: "private title", body: "private body" },
        { id: "alpha-published", status: "published" },
      ],
    },
  } : { ok: false, error: "not_connected" });
});

describe("Autopilot website and messaging collectors", () => {
  it("uses the separate CMS and Woo read paths, emitting only bounded operational metadata", async () => {
    await expect(collect("website")).resolves.toMatchObject({
      interesting: true,
      facts: {
        cmsSync: { failed: 1, dead: 0 },
        failedCmsImports: ["alpha-cms-order"],
        unpublishedDraftIds: ["alpha-draft"],
        woo: [{ connectionId: "alpha-woo", failed: 1, dead: 0, needsReview: 1, mismatch: true }],
      },
    });
    expect(mocks.listWebsitePostsTool).toHaveBeenCalledWith(ALPHA, { status: "draft", limit: 10 });
    expect(mocks.wpQueueSummary).toHaveBeenCalledWith(ALPHA, "alpha-woo");
  });

  it("collects outbound/campaign samples and unanswered CRM inquiries", async () => {
    await expect(collect("messaging")).resolves.toMatchObject({
      interesting: true,
      facts: { campaignSample: { queued: 2, failed: 1, drafts: 3 }, unansweredInquiryIds: ["alpha-inquiry"] },
    });
    expect(mocks.loadMembership).toHaveBeenCalledWith({ sub: "owner-alpha", businessId: ALPHA });
  });

  it("returns quiet for a correctly scoped tenant with no actionable signals, even alongside a noisy tenant", async () => {
    const [websiteA, messagingA, websiteB, messagingB] = await Promise.all([
      collect("website"), collect("messaging"), collect("website", BETA), collect("messaging", BETA),
    ]);
    expect(websiteA.interesting).toBe(true);
    expect(messagingA.interesting).toBe(true);
    expect(websiteB).toEqual(quiet);
    expect(messagingB).toEqual(quiet);
  });

  it("rejects missing, bypassed, mismatched and branch-pinned scopes before reading even the delegation", async () => {
    await expect(collectWebsiteFacts(ALPHA)).resolves.toEqual(quiet);
    await expect(runInTenantScope({ kind: "bypass", reason: "test" }, () => collectMessagingFacts(ALPHA))).resolves.toEqual(quiet);
    await expect(runInTenantScope(businessScope(BETA), () => collectMessagingFacts(ALPHA))).resolves.toEqual(quiet);
    await expect(runInTenantScope(businessScope(ALPHA, "branch-a"), () => collectWebsiteFacts(ALPHA))).resolves.toEqual(quiet);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.loadMembership).not.toHaveBeenCalled();
    expect(mocks.listWebsitePostsTool).not.toHaveBeenCalled();
  });

  it("does not read the domain when Website or Growth is unavailable", async () => {
    mocks.isAppAvailable.mockImplementation(async (_businessId, app) => app !== "website" && app !== "growth");
    await expect(collect("website")).resolves.toEqual(quiet);
    await expect(collect("messaging")).resolves.toEqual(quiet);
    expect(mocks.isAppAvailable).toHaveBeenCalledWith(ALPHA, "website");
    expect(mocks.isAppAvailable).toHaveBeenCalledWith(ALPHA, "growth");
    expect(mocks.query.mock.calls.every(([sql]) => sql.includes("FROM ai_autopilot_settings"))).toBe(true);
    expect(mocks.listWebsitePostsTool).not.toHaveBeenCalled();
    expect(mocks.wpQueueSummary).not.toHaveBeenCalled();
  });

  it("honors a customer-disabled Growth activation without reading campaign or CRM tables", async () => {
    mocks.isAppServiceOperational.mockResolvedValue(false);
    await expect(collect("messaging")).resolves.toEqual(quiet);
    expect(mocks.isAppServiceOperational).toHaveBeenCalledWith(ALPHA, "growth");
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it("does not let a missing integrations entitlement block CMS, or an unavailable CRM leak into messaging", async () => {
    mocks.isFeatureEnabled.mockImplementation(async (_businessId, key) => key !== "integrations");
    mocks.isAppAvailable.mockImplementation(async (_businessId, app) => app !== "crm");
    const website = await collect("website");
    expect(website.facts).toHaveProperty("unpublishedDraftIds", ["alpha-draft"]);
    expect(website.facts).not.toHaveProperty("woo");
    expect(mocks.wpQueueSummary).not.toHaveBeenCalled();
    expect((await collect("messaging")).facts).toEqual({ campaignSample: { queued: 2, failed: 1, drafts: 3 } });
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("FROM crm_conversations"))).toBe(false);
  });

  it("refuses a narrowed delegation and uses its current read permissions, not a system grant", async () => {
    mocks.loadMembership.mockResolvedValueOnce({ ...member, locationScope: "selected" });
    await expect(collect("website")).resolves.toEqual(quiet);
    mocks.loadMembership.mockResolvedValueOnce({ ...member, permissions: new Set([PERMISSIONS.aiManage, PERMISSIONS.aiUse, PERMISSIONS.crmView]) });
    await expect(collect("messaging")).resolves.toEqual(quiet);
    expect(mocks.query).toHaveBeenCalledTimes(2);
    expect(mocks.listWebsitePostsTool).not.toHaveBeenCalled();
  });
});

function runEnabled(category: keyof typeof scopes) {
  const domainQuery = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql, params) => {
    if (sql.includes("FROM ai_autopilot_settings") && params.length === 1) {
      return { rows: [{ category, enabled: true, max_amount_rial: null, max_percent: null, max_items_per_run: 1, daily_action_limit: 1 }] };
    }
    if (sql.includes("INSERT INTO ai_proactive_runs")) return { rows: [{ id: "run-1" }] };
    if (sql.includes("UPDATE ai_proactive_runs")) return { rows: [] };
    return domainQuery(sql, params);
  });
  return runInTenantScope(businessScope(ALPHA), () => runBusinessAutopilot(
    ALPHA,
    { dateKey: "2026-12-26", hour: 8, weekday: 6 },
    { model: "test" } as PlatformAiConfig,
  ));
}

describe("Website and messaging scheduled turns", () => {
  it.each([
    { category: "messaging", expectedActions: [], forbiddenAction: "messaging.campaign.trigger" },
    { category: "website", expectedActions: ["website.post.draft"], forbiddenAction: "website.product.upsert" },
    { category: "website", expectedActions: ["website.post.draft"], forbiddenAction: "website.post.update" },
    { category: "website", expectedActions: ["website.post.draft"], forbiddenAction: "website.post.publish" },
  ] as const)("runs $category with the exact allowed list and ignores $forbiddenAction even if returned", async ({ category, expectedActions, forbiddenAction }) => {
    mocks.runAgentTurn.mockResolvedValue({ content: "report", proposedAction: { type: forbiddenAction }, usage: {} });
    await expect(runEnabled(category)).resolves.toBe(1);
    expect(mocks.resolveSystemPrompt).toHaveBeenCalledWith(expect.objectContaining({
      businessId: ALPHA, loadMemory: false, allowedActionTypes: expectedActions,
      taskContext: expectedActions.length === 0 ? expect.stringContaining("گزارش خصوصی") : undefined,
    }));
    expect(mocks.runAgentTurn).toHaveBeenCalledTimes(1);
    expect(mocks.runAgentTurn).toHaveBeenCalledWith(expect.objectContaining({
      mode: "autopilot", actionTypes: expectedActions, allowActions: expectedActions.length > 0,
      systemPrompt: "published prompt",
    }));
    expect(mocks.query.mock.calls.some(([sql]) => sql.includes("ai_action_audit"))).toBe(false);
  });

  it("keeps Woo-only signals report-only even when the member can draft in CMS", async () => {
    mocks.isModuleEnabled.mockImplementation(async (_businessId, module) => module !== "website");
    mocks.runAgentTurn.mockResolvedValue({ content: "report", proposedAction: null, usage: {} });
    await expect(runEnabled("website")).resolves.toBe(1);
    expect(mocks.runAgentTurn).toHaveBeenCalledWith(expect.objectContaining({ actionTypes: [], allowActions: false }));
    expect(mocks.listWebsitePostsTool).not.toHaveBeenCalled();
  });

  it("does not disclose collected facts when delegation is revoked before the model turn", async () => {
    mocks.loadMembership.mockResolvedValueOnce(member).mockResolvedValueOnce({ ...member, isActive: false });
    await expect(runEnabled("messaging")).resolves.toBe(0);
    expect(mocks.loadMembership).toHaveBeenCalledTimes(2);
    expect(mocks.runAgentTurn).not.toHaveBeenCalled();
    expect(mocks.settleAiTurn).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("UPDATE ai_proactive_runs"), [
      "run-1", ALPHA, "skipped", null, null, null, "authority_denied",
    ]);
  });
});
