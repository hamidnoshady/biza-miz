import { ACTION_CATALOG, type ProposedAction } from "./ai";
import { AI_APPROVAL_FINANCIAL_PERMISSIONS, requiresHumanApproval } from "./ai-approval-policy";
import { aiActionPermission } from "./ai-capabilities";
import type { DraftPlanStep } from "./ai-plan-shared";
import { canGrantStandingConsent } from "./ai-session-consent-shared";

/** Plan review is stricter than existing F7 execution: financial drafts and pricing
 * also get the high-risk label. All plan steps require an explicit click regardless. */
export function aiPlanStepRisk({ type, payload }: Pick<ProposedAction, "type" | "payload">): Pick<DraftPlanStep, "riskTier" | "requiresIndividualApproval"> {
  const meta = ACTION_CATALOG[type];
  const permission = aiActionPermission(type);
  const requiresIndividualApproval =
    requiresHumanApproval(type) ||
    (permission !== null && AI_APPROVAL_FINANCIAL_PERMISSIONS.has(permission)) ||
    meta.autopilotCategory === "pricing" || meta.alwaysConfirm === true ||
    // Outside the reviewed type *and payload* allowlist, fail closed. A
    // registry-level low risk rating doesn't rule out a price change.
    !canGrantStandingConsent(type, payload);
  return { riskTier: requiresIndividualApproval ? "high" : "standard", requiresIndividualApproval };
}
