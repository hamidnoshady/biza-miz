import type { ProposedAction } from "./ai";
import type { AiActionAuditStatus } from "./ai-action-audit";

export const MAX_AI_PLAN_STEPS = 6;

export interface DraftPlanStep {
  /** One-based; assigned by the server, not the model. */
  id: number;
  proposedAction: ProposedAction;
  dependsOn?: number[];
  evidence?: { label: string }[];
  riskTier: "standard" | "high";
  requiresIndividualApproval: boolean;
}

export interface DraftPlan {
  title: string;
  summary?: string;
  steps: DraftPlanStep[];
}

export interface ProposedPlanStep extends DraftPlanStep {
  auditId: string;
  payloadHash: string;
  status?: AiActionAuditStatus | null;
}

export interface ProposedPlan extends Omit<DraftPlan, "steps"> {
  steps: ProposedPlanStep[];
}
