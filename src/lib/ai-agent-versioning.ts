import { AgentAdminError, assertAgentInput, type AgentDraftPatch } from "./ai-agent-admin-validation";
import type { SystemAgent } from "./ai-system-agents";

/** A stable agent ID remains the assignment/usage foreign key across versions. */
export interface AgentVersionState {
  current: SystemAgent;
  draft: SystemAgent | null;
  previous: SystemAgent | null;
}

export type AgentVersionAction = "update" | "publish" | "retire" | "rollback";

export function agentVersionRows({ current, draft, previous }: AgentVersionState): SystemAgent[] {
  return [
    { ...current, stableId: current.id, draftVersion: draft?.version ?? null, previousVersion: previous?.version ?? null },
    ...(draft ? [{ ...draft, stableId: current.id, draftVersion: null, previousVersion: null }] : []),
  ];
}

export function transitionAgentVersion(input: {
  versions: AgentVersionState;
  id: string;
  action: AgentVersionAction;
  actor: string;
  now: string;
  newDraftId: () => string;
  patch?: AgentDraftPatch;
  expectedVersion?: number;
  expectedUpdatedAt?: string;
}): { versions: AgentVersionState; selected: SystemAgent; sourceVersion: number } {
  const { versions, id, action, actor, now, newDraftId, patch, expectedVersion, expectedUpdatedAt } = input;
  const { current, draft, previous } = versions;
  const target = id === current.id ? current : draft?.id === id ? draft : null;
  if (!target) throw new AgentAdminError("agent_not_found", 404);
  if ((expectedVersion !== undefined && expectedVersion !== target.version) ||
      (expectedUpdatedAt !== undefined && expectedUpdatedAt !== target.updatedAt)) {
    throw new AgentAdminError("agent_conflict", 409);
  }
  const audit = { updatedBy: actor, updatedAt: now };
  let next: AgentVersionState;
  let selectDraft = false;

  switch (action) {
    case "update": {
      if (target === current && draft) throw new AgentAdminError("agent_draft_exists", 409);
      const config = { ...target, ...patch, ...audit };
      config.name = config.name.trim();
      if (!config.allowedModes.length) config.allowedModes = ["auto"];
      const { suggestionCards } = assertAgentInput({ ...config, createdBy: actor });
      config.suggestionCards = suggestionCards ?? [];
      if (target === current && current.state === "draft") {
        next = { ...versions, current: config };
      } else {
        next = {
          ...versions,
          draft: {
            ...config,
            id: target === draft ? target.id : newDraftId(),
            state: "draft",
            version: current.version + 1,
            publishedAt: null,
            publishedBy: null,
          },
        };
        selectDraft = true;
      }
      break;
    }
    case "publish": {
      if (target.state !== "draft") throw new AgentAdminError("agent_state_conflict", 409);
      assertAgentInput({ ...target, createdBy: actor });
      next = {
        current: { ...target, ...audit, id: current.id, state: "published", publishedAt: now, publishedBy: actor },
        draft: null,
        previous: current.state === "published" ? current : previous,
      };
      break;
    }
    case "retire": {
      if (target !== current || current.state !== "published") throw new AgentAdminError("agent_state_conflict", 409);
      next = { ...versions, current: { ...current, ...audit, state: "retired" } };
      break;
    }
    case "rollback": {
      if (target !== current || previous?.state !== "published" || current.state === "draft") {
        throw new AgentAdminError("agent_rollback_unavailable", 409);
      }
      assertAgentInput({ ...previous, createdBy: actor });
      next = {
        current: {
          ...previous, ...audit, id: current.id, version: current.version + 1,
          state: "published", publishedAt: now, publishedBy: actor,
        },
        previous: current.state === "published" ? current : null,
        draft: draft ? { ...draft, version: current.version + 2 } : null,
      };
      break;
    }
  }
  const [head, pending] = agentVersionRows(next);
  return { versions: next, selected: selectDraft ? pending : head, sourceVersion: action === "rollback" ? previous!.version : target.version };
}
