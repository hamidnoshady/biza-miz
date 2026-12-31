import { randomUUID } from "node:crypto";
import { boundPlanProposal, createAiActionAudit } from "./ai-action-audit";
import { ACTION_CATALOG } from "./ai";
import { appendMessage } from "./ai-conversations";
import { withTenantTransaction } from "./db";
import type { DraftPlan, ProposedPlan, ProposedPlanStep } from "./ai-plan-shared";

/** Store the complete review card and every executable row together, or none. */
export async function persistAiPlan(input: {
  plan: DraftPlan;
  businessId: string;
  actorUserId: string;
  actorName?: string | null;
  locationId?: string | null;
  conversationId: string;
  projectId: string | null;
  prompt: string;
  content: string;
}): Promise<ProposedPlan> {
  return withTenantTransaction(input.businessId, async () => {
    const planId = randomUUID();
    const steps: ProposedPlanStep[] = [];
    for (const step of input.plan.steps) {
      let proposal = step.proposedAction;
      if (ACTION_CATALOG[proposal.type].projectScoped) {
        if (!input.projectId) throw new Error("ai_plan_project_required");
        proposal = { ...proposal, payload: { ...proposal.payload, projectId: input.projectId, source: "ai" } };
      }
      const priorAuditIds = steps.map((previous) => previous.auditId);
      const dependencyAuditIds = step.dependsOn?.map((id) => {
        const previous = steps[id - 1];
        if (!previous) throw new Error("ai_plan_dependency_invalid");
        return previous.auditId;
      }) ?? [];
      const bound = boundPlanProposal(proposal);
      const auditId = await createAiActionAudit({
        businessId: input.businessId,
        actorUserId: input.actorUserId,
        actorName: input.actorName,
        prompt: input.prompt,
        conversationId: input.conversationId,
        proposal,
        planStep: { planId, stepId: step.id, priorAuditIds, dependencyAuditIds },
      });
      steps.push({ ...step, proposedAction: { ...proposal, payload: bound.payload }, auditId, payloadHash: bound.payloadHash, status: "proposed" });
    }
    const { title, summary } = input.plan;
    await appendMessage({
      conversationId: input.conversationId,
      role: "assistant",
      content: input.content,
      toolCalls: {
        proposedPlan: {
          version: 1, planId, title, summary,
          steps: steps.map(({ id, auditId, dependsOn, evidence }) => ({ id, auditId, dependsOn, evidence })),
        },
      },
    });
    return { title, summary, steps };
  }, { userId: input.actorUserId, locationId: input.locationId });
}
