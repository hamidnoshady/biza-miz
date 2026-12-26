import { describe, expect, it } from "vitest";
import { ACTION_CATALOG, ACTION_TYPES, buildSystemPrompt, isKnownAction, toolDefinitions, type ActionType } from "./ai";
import { requiresHumanApproval } from "./ai-approval-policy";
import { selectableAutomationActions } from "./ai-automations";
import { AUTOPILOT_EXECUTORS } from "./ai-autopilot-executors";
import { CONFIRMED_EXECUTORS } from "./ai-confirmed-executors";
import { canGrantAiSessionConsent } from "./ai-session-consent-shared";
import { mcpWriteRegistryEntry } from "./mcp/registry";

// #1724 / #1586 — replaced by propose_setup_fields, which drafts editable
// form fields and leaves saving to the human. Historic audit ids stay readable
// as strings but are no longer legal proposals or automation targets.
const RETIRED_SETUP_ACTIONS = [
  "setup.business", "setup.accounts", "setup.costing", "setup.tax", "setup.menu.category", "setup.menu.item",
];

// #1724 — these writes preserve the approving user's canonical route guards.
// Public publishing in particular must never become an unattended or MCP write.
const CONFIRMED_ONLY_ACTIONS = [
  "reservation.reschedule", "table.merge", "courier.assign", "messaging.campaign.create",
  "project.memory.add", "project.task.add", "website.post.publish",
];

describe("#1724 action catalog parity", () => {
  it("maps every active action to exactly one registered executor, with no orphaned confirmed executors", () => {
    const confirmed: string[] = [];
    for (const [type, meta] of Object.entries(ACTION_CATALOG)) {
      expect(meta.type).toBe(type);
      if (meta.confirmedExecutor) {
        expect(meta.executor, type).toBeUndefined();
        expect(meta.confirmedExecutor).toBe(type);
        expect(typeof CONFIRMED_EXECUTORS[meta.confirmedExecutor], type).toBe("function");
        expect(meta.autopilotCategory, type).toBeUndefined();
        expect(mcpWriteRegistryEntry(type), type).toBeNull();
        expect(canGrantAiSessionConsent(type), type).toBe(false);
        // Rescheduling, floor seating, courier allocation, draft creation,
        // project context and CMS publication do not move money or stock.
        // A change to F7 classification must stop this path until migrated.
        expect(requiresHumanApproval(type), `${type}: F7 writes need a payload-bound executor, not a session adapter`).toBe(false);
        confirmed.push(type);
      } else {
        expect(meta.executor && typeof AUTOPILOT_EXECUTORS[meta.executor], type).toBe("function");
      }
    }
    expect(confirmed.sort()).toEqual([...CONFIRMED_ONLY_ACTIONS].sort());
    expect(confirmed).toEqual(Object.keys(CONFIRMED_EXECUTORS).sort());
    expect(ACTION_CATALOG["website.post.publish"].alwaysConfirm).toBe(true);
  });

  it("does not offer retired setup actions, even when requested by a stored agent allowlist", () => {
    const staleAllowlist = RETIRED_SETUP_ACTIONS as ActionType[];
    const defaultTools = toolDefinitions("dashboard");
    const propose = defaultTools.find(({ function: tool }) => tool.name === "propose_action");
    expect(propose).toBeDefined();
    const replayOptions = { actionTypes: staleAllowlist, toolAllowlist: ["propose_action"] };
    const mixed = toolDefinitions("dashboard", { actionTypes: [...staleAllowlist, "reservation.reschedule"] });
    const mixedProposal = mixed.find(({ function: tool }) => tool.name === "propose_action");
    expect(mixedProposal).toBeDefined();
    expect(toolDefinitions("dashboard", replayOptions).map(({ function: tool }) => tool.name)).not.toContain("propose_action");
    expect(toolDefinitions("dashboard", { actionTypes: staleAllowlist }).map(({ function: tool }) => tool.name)).not.toContain("propose_action");
    expect(toolDefinitions("autopilot", { actionTypes: staleAllowlist })).toEqual([]);
    const prompt = buildSystemPrompt({ mode: "dashboard" });
    for (const type of RETIRED_SETUP_ACTIONS) {
      expect(isKnownAction(type), type).toBe(false);
      expect(ACTION_TYPES).not.toContain(type);
      expect(selectableAutomationActions()).not.toContain(type);
      expect(mcpWriteRegistryEntry(type)).toBeNull();
      expect(prompt).not.toContain(type);
      expect(JSON.stringify(propose)).not.toContain(type);
      expect(JSON.stringify(mixedProposal)).not.toContain(type);
    }
  });
});
