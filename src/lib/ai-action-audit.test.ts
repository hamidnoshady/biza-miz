import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundPlanProposal, boundProposal, claimAiActionAudit, claimAiPlanActionAudit,
  consumeAiPlanHumanApproval, createAiActionAudit, finishAiActionAudit,
} from "./ai-action-audit";
import { aiApprovalPayloadHash } from "./ai-approval-hash";
import { AI_APPROVAL_EXECUTION_WINDOW_SECONDS, AI_APPROVAL_TTL_HOURS, aiApprovalClass } from "./ai-approval-policy";
import type { ProposedAction } from "./ai";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./db", () => ({ query }));

const planId = "11111111-1111-4111-8111-111111111111";
const conversationId = "22222222-2222-4222-8222-222222222222";
const first = "33333333-3333-4333-8333-333333333333";
const second = "44444444-4444-4444-8444-444444444444";
const third = "55555555-5555-4555-8555-555555555555";
const scope = { businessId: "business", actorUserId: "actor" };
const proposal: ProposedAction = {
  type: "task.status", title: "وظیفه", summary: "به‌روزرسانی", payload: { taskId: first, status: "done" },
};
const hash = aiApprovalPayloadHash(proposal.type, proposal.payload);
const claimInput = { ...scope, id: third, payloadHash: hash, automaticApproval: false };
const marker = (priorAuditIds: string[], dependencyAuditIds: string[] = []) => ({
  version: 1, planId, stepId: priorAuditIds.length + 1, priorAuditIds, dependencyAuditIds,
});
const predecessor = (id: string, status: string, prior: string[] = []) => ({ id, status, plan_step: marker(prior) });
function proposed(step: unknown = marker([first, second], [first])) {
  return {
    action_type: proposal.type, action_title: proposal.title, action_summary: proposal.summary,
    proposal_payload: proposal.payload, proposal_payload_hash: hash, source: "manual", status: "proposed",
    conversation_id: conversationId, plan_step: step,
  };
}

beforeEach(() => { query.mockReset(); });

describe("audit binding at creation", () => {
  it.each(["task.status", "menu.item.priceUpdate", "ar.receipt.record"] as const)("persists the displayed bytes and real policy of %s", async (type) => {
    const raw = { ...proposal, type, payload: { note: "x".repeat(600), nested: { a: { b: { c: "truncated" } } } } };
    const bound = boundPlanProposal(raw);
    expect(bound.payload).toEqual({ note: "x".repeat(500), nested: { a: { b: "[truncated]" } } });
    expect(bound.payloadHash).toBe(aiApprovalPayloadHash(type, bound.payload));
    query.mockResolvedValueOnce({ rows: [{ id: first }] });
    await createAiActionAudit({ ...scope, conversationId, proposal: raw, actorName: null, prompt: "", planStep: marker([]) });
    const [sql, args] = query.mock.calls[0];
    expect(sql).toContain("CASE WHEN $10::text IS NULL THEN NULL ELSE now() + make_interval(hours => $12::int) END");
    expect(JSON.parse(args[7])).toEqual(bound.payload);
    expect(args.slice(9, 12)).toEqual([aiApprovalClass(type), bound.payloadHash, AI_APPROVAL_TTL_HOURS]);
    expect(JSON.parse(args[12])).toEqual({ planStep: marker([]) });
  });

  it("keeps a standalone ungated proposal unstamped and unmarked", async () => {
    query.mockResolvedValueOnce({ rows: [{ id: first }] });
    expect(boundProposal(proposal).payloadHash).toBeNull();
    await createAiActionAudit({ ...scope, proposal, actorName: null, prompt: "" });
    expect(query.mock.calls[0][1].slice(9)).toEqual([null, null, AI_APPROVAL_TTL_HOURS, null]);
  });

  it("rejects invalid metadata before inserting even the first partial row", async () => {
    await expect(createAiActionAudit({ ...scope, conversationId, proposal, actorName: null, prompt: "",
      planStep: marker([first], [second]),
    })).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("one-shot server-owned plan ordering", () => {
  it("keeps legacy manager and five-minute retry policy off every marked row", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await claimAiActionAudit({ ...scope, id: third, canManage: true })).toBeNull();
    const [sql] = query.mock.calls[0];
    expect(sql).toContain("NOT COALESCE(result ? 'planStep', false)");
    expect(sql).toContain("interval '5 minutes'");
  });

  it("does not elevate a plan claim to manager access when the actor or tenant differs", async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await claimAiPlanActionAudit(claimInput)).toEqual({ kind: "not_plan" });
    const [sql, args] = query.mock.calls[0];
    expect(sql).toContain("id = $1 AND business_id = $2 AND actor_user_id = $3 AND result ? 'planStep'");
    expect(args).toEqual([third, scope.businessId, scope.actorUserId]);
  });

  it.each(["processing", "applied", "failed", "dismissed", "reverted"])("never reclaims %s even if a worker timed out", async (status) => {
    query.mockResolvedValueOnce({ rows: [{ ...proposed(), status }] });
    expect(await claimAiPlanActionAudit(claimInput)).toEqual({ kind: "refused", error: "proposal_terminal", status });
    expect(query).toHaveBeenCalledOnce();
  });

  it.each([
    null, {}, { ...marker([]), version: 2 }, { ...marker([]), stepId: 2 }, { ...marker([]), stepId: 0 },
    marker([first, first]), marker([third]), marker([first], [second]), marker([first], [first, first]),
    { ...marker([]), planId: "model" }, marker(["invalid"]),
  ])("fails closed on malformed server metadata: %j", async (bad) => {
    query.mockResolvedValueOnce({ rows: [proposed(bad)] });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "plan_metadata_invalid" });
    expect(query).toHaveBeenCalledOnce();
  });

  it("fails closed if the conversation was deleted", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...proposed(), conversation_id: null }] });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "plan_metadata_invalid" });
    expect(query).toHaveBeenCalledOnce();
  });

  it.each([
    { automaticApproval: true, payloadHash: hash, error: "plan_individual_approval_required" },
    { automaticApproval: false, payloadHash: null, error: "approval_binding_required" },
    { automaticApproval: false, payloadHash: "0".repeat(64), error: "approval_stale" },
  ])("blocks $error even for an ordinary ungated write before any CAS", async ({ automaticApproval, payloadHash, error }) => {
    query.mockResolvedValueOnce({ rows: [proposed()] });
    expect(await claimAiPlanActionAudit({ ...claimInput, automaticApproval, payloadHash })).toMatchObject({ kind: "refused", error, status: "proposed" });
    expect(query).toHaveBeenCalledOnce();
  });

  it("recomputes the stamp from the stored action and payload, not just the presented hash", async () => {
    query.mockResolvedValueOnce({ rows: [{ ...proposed(), proposal_payload: { ...proposal.payload, status: "todo" } }] });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "approval_payload_mismatch" });
    expect(query).toHaveBeenCalledOnce();
  });

  it.each(["proposed", "processing", "reverted"])("does not jump over %s even when the immediate predecessor was dismissed", async (status) => {
    query.mockResolvedValueOnce({ rows: [proposed(marker([first, second]))] })
      .mockResolvedValueOnce({ rows: [predecessor(first, status), predecessor(second, "dismissed", [first])] });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "plan_order_blocked", status: "proposed" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each(["proposed", "processing", "dismissed", "failed", "reverted"])("requires applied for an explicit dependency, not %s", async (status) => {
    query.mockResolvedValueOnce({ rows: [proposed()] })
      .mockResolvedValueOnce({ rows: [predecessor(first, status), predecessor(second, "applied", [first])] });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "plan_dependency_blocked" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([
    { reason: "missing", rows: [predecessor(first, "applied")] },
    { reason: "wrong ordinal", rows: [predecessor(first, "applied"), predecessor(second, "applied")] },
    { reason: "wrong prefix", rows: [predecessor(first, "applied"), predecessor(second, "applied", [third])] },
    { reason: "wrong plan", rows: [predecessor(first, "applied"), { id: second, status: "applied", plan_step: { ...marker([first]), planId: third } }] },
  ])("blocks $reason predecessor even if visible rows say applied", async ({ rows }) => {
    query.mockResolvedValueOnce({ rows: [proposed()] }).mockResolvedValueOnce({ rows });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "refused", error: "plan_metadata_invalid" });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each(["applied", "dismissed", "failed"])("can resume after an independent %s predecessor with its explicit dependency applied", async (status) => {
    query.mockResolvedValueOnce({ rows: [proposed()] })
      .mockResolvedValueOnce({ rows: [predecessor(second, status, [first]), predecessor(first, "applied")] })
      .mockResolvedValueOnce({ rowCount: 1 });
    expect(await claimAiPlanActionAudit(claimInput)).toMatchObject({ kind: "claimed", payloadHash: hash, claim: { id: third, payload: proposal.payload } });
    const [read, bindings] = query.mock.calls[1];
    expect(read).toContain("business_id = $1 AND actor_user_id = $2 AND conversation_id = $3");
    expect(bindings).toEqual([scope.businessId, scope.actorUserId, conversationId, [first, second]]);
    const [cas, params] = query.mock.calls[2];
    expect(cas).toContain("status = 'proposed' AND approval_consumed_at IS NULL");
    expect(cas).toContain("result->'planStep' = $5::jsonb AND proposal_payload_hash = $6");
    expect(cas).not.toContain("interval '5 minutes'");
    expect(params.slice(0, 4)).toEqual([third, scope.businessId, scope.actorUserId, conversationId]);
    expect(params[5]).toBe(hash);
  });

  it("reports the competing caller's actual status when the atomic claim loses", async () => {
    query.mockResolvedValueOnce({ rows: [proposed(marker([]))] })
      .mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rows: [{ status: "processing" }] });
    expect(await claimAiPlanActionAudit(claimInput)).toEqual({ kind: "refused", error: "proposal_terminal", status: "processing" });
  });

  it("keeps the marker through server completion and spends F7 approval only once", async () => {
    const approval = { ...scope, id: third, actionType: "ar.receipt.record", payloadHash: hash };
    query.mockResolvedValueOnce({ rowCount: 1 }).mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({ rowCount: 1 });
    expect(await consumeAiPlanHumanApproval(approval)).toBe(true);
    expect(await consumeAiPlanHumanApproval(approval)).toBe(false);
    const [spend, args] = query.mock.calls[0];
    expect(spend).toContain("approved_by = $3 AND action_type = $4");
    expect(spend).toContain("proposal_payload_hash = $5 AND approved_payload_hash = $5 AND approval_consumed_at IS NULL");
    expect(spend).toContain("approved_at > now() - make_interval(secs => $6::int)");
    expect(args).toEqual([third, scope.businessId, scope.actorUserId, approval.actionType, hash, AI_APPROVAL_EXECUTION_WINDOW_SECONDS]);
    expect(await finishAiActionAudit({ businessId: scope.businessId, id: third, status: "applied", result: { status: 200 } })).toBe(true);
    const [finish, values] = query.mock.calls[2];
    expect(finish).toContain("jsonb_build_object('planStep', result->'planStep')");
    expect(values[6]).toBeNull();
  });
});
