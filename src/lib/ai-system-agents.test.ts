import { describe, expect, it, vi } from "vitest";
import { agentAdminRegistry } from "./ai-agent-admin-registry";
import { AGENT_VERSION_POLICY_KEY, assertAgentAssignment, assertAgentInput, readAgentPatch } from "./ai-agent-admin-validation";
import { transitionAgentVersion, type AgentVersionState } from "./ai-agent-versioning";
import { changeSystemAgentVersion, createSystemAgent, eligibleAgentCards, listAdminSystemAgents, type CreateAgentInput, type SystemAgent } from "./ai-system-agents";

const database = vi.hoisted(() => ({ query: vi.fn(), getPool: vi.fn(), pinToClient: (_client: unknown, run: () => unknown) => run() }));
vi.mock("./db", () => database);

const ID = "725448f2-e2d8-468f-aa68-a3d2c12f462b";
const DRAFT_ID = "6c7d625a-95af-4e22-84d5-6862de4be07a";
const ACTOR = "admin@example.test";
const NOW = "2026-12-26T11:00:00.000Z";
const INPUT: CreateAgentInput = { agentKey: "sales-assistant", name: "فروش", createdBy: ACTOR };
const INITIAL: SystemAgent = {
  id: ID, agentKey: INPUT.agentKey, name: INPUT.name, description: "", icon: "", instructions: "",
  state: "draft", version: 1, relevantApps: [], businessTypes: [], requiredFeatures: [],
  requiredPermissions: [], allowedTools: [], allowedActions: [], allowedModes: ["auto"],
  defaultMode: null, suggestionCards: [], memoryScopes: ["tenant"], confirmationPolicy: {},
};

const step = (versions: AgentVersionState, input: Partial<Parameters<typeof transitionAgentVersion>[0]>) => transitionAgentVersion({
  versions, action: "publish", id: ID, actor: ACTOR, now: NOW, newDraftId: () => DRAFT_ID, ...input,
});

describe("agent catalogue and configuration", () => {
  it("exposes real dashboard tools and accepted canonical action and audience keys", () => {
    expect(agentAdminRegistry.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "run_report", description: expect.any(String), group: expect.any(String), risk: expect.any(String) }),
      expect.objectContaining({ key: "search_business_knowledge" }),
    ]));
    expect(agentAdminRegistry.actions).toEqual(expect.arrayContaining([expect.objectContaining({ key: "expense.categorize" })]));
    expect(() => assertAgentInput({
      ...INPUT, instructions: "گزارش فروش", allowedTools: ["run_report"], allowedActions: ["expense.categorize"],
      relevantApps: ["accounting"], businessTypes: ["food_service"], requiredPermissions: ["ai.use"],
      allowedModes: ["auto", "instant"], defaultMode: "instant",
    })).not.toThrow();
  });

  it.each([
    ["allowedTools", ["not-in-the-tool-registry"]], ["allowedActions", ["not.in.registry"]],
    ["requiredPermissions", ["not.in.registry"]], ["allowedModes", ["not-a-mode"]], ["defaultMode", "not-a-mode"],
    ["relevantApps", ["not-an-app"]], ["businessTypes", ["not-an-industry"]],
    ["allowedTools", "run_report"], ["requiredPermissions", null],
    ["suggestionCards", [{ id: "card", prompt: "پیشنهاد", requiredPermissions: ["unknown"] }]],
    ["confirmationPolicy", { [AGENT_VERSION_POLICY_KEY]: { schema: 1 } }],
  ])("rejects malformed or unknown %s instead of silently clearing restrictions", (field, value) => {
    expect(() => readAgentPatch({ [field]: value })).toThrow(expect.objectContaining({ code: "agent_invalid", field }));
  });

  it.each([["name", 120], ["description", 2_000], ["icon", 128], ["instructions", 40_000]] as const)(
    "accepts and enforces the %s length limit", (field, limit) => {
      expect(readAgentPatch({ [field]: "x".repeat(limit) })).toEqual({ [field]: "x".repeat(limit) });
      expect(() => readAgentPatch({ [field]: "x".repeat(limit + 1) }))
        .toThrow(expect.objectContaining({ code: "agent_invalid", field }));
    },
  );

  it("keeps only declared suggestion fields and deduplicates valid registry keys", () => {
    const suggestion = {
      id: "sales-card", prompt: "فروش", appFocus: "workspace", requiredPermissions: ["ai.use", "ai.use"],
      preferredMode: "instant", uiOnly: { ignored: true },
    };
    expect(readAgentPatch({ suggestionCards: [suggestion] }).suggestionCards).toEqual([{
      id: "sales-card", prompt: "فروش", appFocus: "workspace", requiredPermissions: ["ai.use"], preferredMode: "instant",
    }]);
  });

  it("caps suggestion count, card text and serialized UTF-8 size", () => {
    const card = { id: "card", prompt: "فروش" };
    for (const suggestionCards of [
      Array(17).fill(card), [{ ...card, id: "a".repeat(129) }], [{ ...card, prompt: "x".repeat(2_001) }],
      Array(16).fill({ ...card, prompt: "界".repeat(2_000) }),
    ]) {
      expect(() => readAgentPatch({ suggestionCards }))
        .toThrow(expect.objectContaining({ code: "agent_invalid", field: "suggestionCards" }));
    }
  });

  it("retains bounded public policy metadata and rejects oversized or reserved keys", () => {
    const confirmationPolicy = { requireConfirmationForWrites: true, maxToolRounds: 6, options: { labels: ["فروش"] } };
    expect(readAgentPatch({ confirmationPolicy })).toEqual({ confirmationPolicy });
    for (const policy of [
      { text: "界".repeat(1_500) }, { ["k".repeat(65)]: true }, Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`k${index}`, true])),
      { nested: { [AGENT_VERSION_POLICY_KEY]: true } }, { nested: { ["__proto__"]: {} } }, { a: { b: { c: { d: 1 } } } },
    ]) {
      expect(() => readAgentPatch({ confirmationPolicy: policy }))
        .toThrow(expect.objectContaining({ code: "agent_invalid", field: "confirmationPolicy" }));
    }
  });

  it("rejects retired modes, mismatched defaults and assignment requirements", () => {
    expect(() => readAgentPatch({ allowedModes: ["deep_research"] })).toThrow(expect.objectContaining({ code: "mode_retired" }));
    expect(() => assertAgentInput({ ...INPUT, allowedModes: ["auto"], defaultMode: "instant" }))
      .toThrow(expect.objectContaining({ field: "defaultMode" }));
    expect(() => assertAgentAssignment({ agentId: ID, businessType: "food_service", prompt: "فروش", requiredPermissions: ["unknown"] }))
      .toThrow(expect.objectContaining({ field: "requiredPermissions" }));
  });

  it("refuses an invalid lower-level write before accessing the database", async () => {
    await expect(createSystemAgent({ ...INPUT, allowedTools: ["not-in-the-tool-registry"] })).rejects.toMatchObject({ field: "allowedTools" });
    expect(database.getPool).not.toHaveBeenCalled();
  });
});

describe("agent lifecycle", () => {
  const initial: AgentVersionState = { current: INITIAL, draft: null, previous: null };

  it("keeps published behaviour and identity intact until a new draft is published, then rolls back as a new version", () => {
    const first = step(initial, {}).versions;
    const staged = step(first, { action: "update", patch: { name: "فروش جدید", defaultMode: null } });
    expect(staged.selected).toMatchObject({ stableId: ID, id: DRAFT_ID, version: 2, state: "draft", publishedAt: null });
    expect(staged.versions.current).toEqual(first.current);
    expect(() => step(staged.versions, { action: "update", patch: { name: "دیگر" } }))
      .toThrow(expect.objectContaining({ code: "agent_draft_exists" }));

    const second = step(staged.versions, { id: DRAFT_ID });
    expect(second.selected).toMatchObject({ id: ID, name: "فروش جدید", version: 2, state: "published", previousVersion: 1 });
    const retired = step(second.versions, { action: "retire" });
    expect(retired.selected).toMatchObject({ state: "retired", version: 2, updatedBy: ACTOR });
    const pending = step(retired.versions, { action: "update", patch: { name: "پیشنهاد تازه" } });
    const rollback = step(pending.versions, { action: "rollback" });
    expect(rollback.sourceVersion).toBe(1);
    expect(rollback.selected).toMatchObject({ id: ID, version: 3, state: "published", name: INPUT.name, publishedBy: ACTOR });
    expect(rollback.selected.previousVersion).toBeNull();
    expect(() => step(rollback.versions, { action: "rollback" }))
      .toThrow(expect.objectContaining({ code: "agent_rollback_unavailable" }));
    expect(rollback.versions.draft).toMatchObject({ version: 4, name: "پیشنهاد تازه" });
    expect(() => step(rollback.versions, { id: DRAFT_ID, expectedVersion: 3 }))
      .toThrow(expect.objectContaining({ code: "agent_conflict" }));
  });

  it("strips unknown suggestion fields from direct draft edits before publishing", () => {
    const card = { id: "sales", prompt: "فروش", unexpected: true };
    const first = step(initial, {}).versions;
    const staged = step(first, { action: "update", patch: { suggestionCards: [card] } });
    const expected = [{ id: card.id, prompt: card.prompt }];
    expect(staged.versions.draft?.suggestionCards).toEqual(expected);
    expect(step(staged.versions, { id: DRAFT_ID }).selected.suggestionCards).toEqual(expected);
  });

  it("rejects stale changes and refuses publication with a now-unavailable registry key", () => {
    const first = step(initial, {}).versions;
    expect(() => step(first, { action: "retire", expectedUpdatedAt: "2026-12-25T10:00:00.000Z" }))
      .toThrow(expect.objectContaining({ code: "agent_conflict" }));
    expect(() => step({ ...initial, current: { ...INITIAL, allowedTools: ["removed-tool"] } }, {}))
      .toThrow(expect.objectContaining({ code: "agent_invalid", field: "allowedTools" }));
    expect(() => step(first, { action: "rollback" })).toThrow(expect.objectContaining({ code: "agent_rollback_unavailable" }));
  });
});

it("writes the draft separately from live columns and rolls back if the audit write fails", async () => {
  const row = { id: ID, agent_key: INPUT.agentKey, name: INPUT.name, state: "published", version: 1,
    allowed_modes: ["auto"], updated_at: NOW, published_at: NOW, confirmation_policy: { requireConfirmationForWrites: true } };
  const client = {
    query: vi.fn(async (sql: string, _values?: unknown[]) => sql.includes("FOR UPDATE") ? { rows: [row] } : { rows: [] }),
    release: vi.fn(),
  };
  database.getPool.mockReturnValueOnce({ connect: async () => client });
  await expect(changeSystemAgentVersion({
    action: "update", id: ID, actor: ACTOR, patch: { name: "فروش تازه" },
    audit: async () => { throw new Error("audit write failed"); },
  })).rejects.toThrow("audit write failed");
  expect(client.query).toHaveBeenLastCalledWith("ROLLBACK");
  expect(client.release).toHaveBeenCalledOnce();
  const [sql, values] = client.query.mock.calls[2];
  expect(sql).toBe("UPDATE ai_system_agents SET confirmation_policy=$2 WHERE id=$1");
  expect(values?.[0]).toBe(ID);
  const policy = JSON.parse(String(values?.[1]));
  expect(policy[AGENT_VERSION_POLICY_KEY].draft).toMatchObject({ name: "فروش تازه", state: "draft", version: 2 });
  policy[AGENT_VERSION_POLICY_KEY].draft.confirmationPolicy[AGENT_VERSION_POLICY_KEY] = { schema: 1 };
  database.query.mockResolvedValueOnce({ rows: [{ ...row, confirmation_policy: policy }] });
  const [live, pending] = await listAdminSystemAgents();
  expect(live).toMatchObject({ state: "published", draftVersion: 2, confirmationPolicy: { requireConfirmationForWrites: true } });
  expect(live.confirmationPolicy).not.toHaveProperty(AGENT_VERSION_POLICY_KEY);
  expect(pending).toMatchObject({ stableId: live.id, state: "draft", name: "فروش تازه" });
  expect(pending.confirmationPolicy).not.toHaveProperty(AGENT_VERSION_POLICY_KEY);
});

it("intersects fresh agent and assignment requirements rather than granting permissions", async () => {
  database.query.mockResolvedValue({ rows: [{
    id: DRAFT_ID, agent_id: ID, agent_key: INPUT.agentKey, agent_name: INPUT.name, prompt: "فروش",
    required_permissions: ["ai.use"], agent_permissions: ["reports.view"], required_apps: ["accounting"],
    relevant_apps: ["crm", "accounting"], business_types: ["food_service"], agent_features: ["reporting"],
  }] });
  const context = {
    businessId: ID, businessType: "food_service", permissions: ["ai.use", "reports.view"],
    enabledApps: ["accounting" as const], enabledFeatures: ["reporting"],
  };
  expect(await eligibleAgentCards(context)).toHaveLength(1);
  expect(await eligibleAgentCards({ ...context, permissions: ["ai.use"] })).toEqual([]);
  expect(await eligibleAgentCards({ ...context, businessType: "jewelry" })).toEqual([]);
  expect(await eligibleAgentCards({ ...context, enabledFeatures: [] })).toEqual([]);
  expect(await eligibleAgentCards({ ...context, enabledApps: [] })).toEqual([]);
});
