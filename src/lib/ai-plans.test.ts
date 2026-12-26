import { beforeEach, describe, expect, it, vi } from "vitest";
import { aiApprovalPayloadHash } from "./ai-approval-hash";
import { persistAiPlan } from "./ai-plans";
import type { DraftPlan } from "./ai-plan-shared";

const { query, withTenantTransaction } = vi.hoisted(() => ({ query: vi.fn(), withTenantTransaction: vi.fn() }));
vi.mock("./db", () => ({ query, withTenantTransaction }));

const plan: DraftPlan = {
  title: "طرح نمونه",
  steps: [
    {
      id: 1, proposedAction: { type: "menu.item.priceUpdate", title: "قیمت", summary: "قیمت پیشنهادی", payload: { menuItemId: "item-1", price: 100 } },
      riskTier: "high", requiresIndividualApproval: true,
    },
    {
      id: 2, proposedAction: { type: "project.memory.add", title: "یادداشت", summary: "ثبت یادداشت", payload: { projectId: "wrong", source: "user", content: "یادداشت نمونه" } },
      riskTier: "standard", requiresIndividualApproval: false, dependsOn: [1],
    },
  ],
};
const firstId = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const input = {
  plan, businessId: "business", actorUserId: "actor", conversationId: "33333333-3333-4333-8333-333333333333",
  projectId: "project", prompt: "درخواست", content: "پاسخ", locationId: "location",
};

describe("durable AI plans", () => {
  let pending: { sql: string; values: unknown[] }[];
  let committed: { sql: string; values: unknown[] }[];

  beforeEach(() => {
    pending = [];
    committed = [];
    withTenantTransaction.mockReset().mockImplementation(async (_tenant, run) => {
      try {
        const outcome = await run();
        committed.push(...pending);
        return outcome;
      } finally {
        pending = [];
      }
    });
    query.mockReset().mockImplementation(async (sql: string, values: unknown[]) => {
      pending.push({ sql, values });
      return { rows: [{ id: pending.length === 1 ? firstId : secondId }] };
    });
  });

  it("binds one separate audit row per step and commits the message in the same transaction", async () => {
    const result = await persistAiPlan(input);
    expect(withTenantTransaction).toHaveBeenCalledWith("business", expect.any(Function), { userId: "actor", locationId: "location" });
    expect(result.steps.map((step) => step.auditId)).toEqual([firstId, secondId]);
    expect(result.steps[1].proposedAction.payload).toEqual({ projectId: "project", source: "ai", content: "یادداشت نمونه" });
    for (const [index, step] of result.steps.entries()) {
      const { payload, type } = step.proposedAction;
      expect(step.payloadHash).toBe(aiApprovalPayloadHash(type, payload));
      expect(committed[index].sql).toContain("INSERT INTO ai_action_audit");
      expect(committed[index].values).toEqual(expect.arrayContaining([type, JSON.stringify(payload), step.payloadHash]));
    }
    const storedMarker = committed[1].values.find((value) => typeof value === "string" && value.includes("dependencyAuditIds"));
    expect(JSON.parse(String(storedMarker))).toMatchObject({ planStep: { stepId: 2, priorAuditIds: [firstId], dependencyAuditIds: [firstId] } });
    expect(committed[2].sql).toContain("INSERT INTO ai_messages");
    expect(JSON.parse(String(committed[2].values[3]))).toMatchObject({
      proposedPlan: { version: 1, title: plan.title, steps: [{ id: 1, auditId: firstId }, { id: 2, auditId: secondId, dependsOn: [1] }] },
    });
  });

  it.each(["ai_action_audit", "ai_messages"])("publishes nothing when the transaction cannot store %s", async (table) => {
    query.mockImplementation(async (sql: string, values: unknown[]) => {
      if (pending.length > 0 && sql.includes(`INSERT INTO ${table}`)) throw new Error("write failed");
      pending.push({ sql, values });
      return { rows: [{ id: pending.length === 1 ? firstId : secondId }] };
    });
    await expect(persistAiPlan(input)).rejects.toThrow("write failed");
    expect(committed).toEqual([]);
    expect(pending).toEqual([]);
  });

  it("cannot persist a project-scoped action without a server project", async () => {
    await expect(persistAiPlan({ ...input, projectId: null })).rejects.toThrow("ai_plan_project_required");
    expect(committed).toEqual([]);
  });
});
