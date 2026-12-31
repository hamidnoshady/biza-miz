/**
 * Session-long consent is deliberately available to a small, reviewed set
 * of non-financial, non-destructive action types only.
 *
 * All other proposals retain per-operation approval, regardless of role.
 * A grant never changes aiActionPermission or the domain endpoint's policies.
 */
import { TASK_STATUSES } from "./workspace-shared";

export const AI_SESSION_CONSENT_ACTIONS = ["task.status"] as const;

export const AI_CONSENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Fail closed: adding an action here is a separate security decision from
 * adding it to the action catalog or exempting it from F7. */
export function canGrantStandingConsent(actionType: unknown, payload: unknown): actionType is "task.status" {
  if (actionType !== "task.status" || !payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const data = payload as Record<string, unknown>;
  // The destination is a general task PATCH endpoint. A type label alone
  // must never authorize edits to the assignee, scope or other fields.
  return Object.keys(data).length === 2 &&
    typeof data.taskId === "string" && AI_CONSENT_UUID.test(data.taskId) &&
    typeof data.status === "string" && (TASK_STATUSES as readonly string[]).includes(data.status);
}

export function canGrantAiSessionConsent(actionType: unknown): actionType is (typeof AI_SESSION_CONSENT_ACTIONS)[number] {
  return typeof actionType === "string" &&
    (AI_SESSION_CONSENT_ACTIONS as readonly string[]).includes(actionType);
}
