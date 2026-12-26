/**
 * Tenant-scoped audit records for human-confirmed proposals. Creation and
 * execution are server-owned; the audit PATCH also handles dismissal and
 * legacy terminal updates.
 */
import { query } from "./db";
import type { ProposedAction } from "./ai";
import {
  AI_APPROVAL_EXECUTION_WINDOW_SECONDS,
  AI_APPROVAL_TTL_HOURS,
  aiApprovalClass,
} from "./ai-approval-policy";
import { aiApprovalPayloadHash } from "./ai-approval-hash";

export type AiActionAuditStatus =
  | "proposed"
  | "processing"
  | "applied"
  | "failed"
  | "dismissed"
  | "reverted";
export type AiActionAuditTerminalStatus = Exclude<AiActionAuditStatus, "proposed" | "processing">;

export interface AiActionAuditPlanStep {
  planId: string;
  stepId: number;
  priorAuditIds: string[];
  dependencyAuditIds: string[];
}

type StoredPlanStep = AiActionAuditPlanStep & { version: 1 };
const PLAN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_AUDIT_PLAN_STEPS = 6;

function isPlanAuditIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length < MAX_AUDIT_PLAN_STEPS && new Set(value).size === value.length
    && value.every((id) => typeof id === "string" && PLAN_UUID.test(id));
}

function readPlanStep(value: unknown): StoredPlanStep | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { version, planId, stepId, priorAuditIds, dependencyAuditIds } = value as Record<string, unknown>;
  if (version !== 1 || typeof planId !== "string" || !PLAN_UUID.test(planId)
    || typeof stepId !== "number" || !Number.isInteger(stepId) || stepId < 1 || stepId > MAX_AUDIT_PLAN_STEPS
    || !isPlanAuditIdList(priorAuditIds) || priorAuditIds.length !== stepId - 1
    || !isPlanAuditIdList(dependencyAuditIds) || !dependencyAuditIds.every((id) => priorAuditIds.includes(id))) return null;
  return { version, planId, stepId, priorAuditIds, dependencyAuditIds };
}

export interface AiActionAuditEntry extends Record<string, unknown> {
  id: string;
  actorUserId: string;
  actorName: string;
  promptExcerpt: string;
  actionType: string;
  actionTitle: string;
  actionSummary: string;
  payload: Record<string, unknown>;
  status: AiActionAuditStatus;
  /** Phase 31 — whether a human clicked apply or autopilot ran it unattended. */
  source: "manual" | "autopilot";
  result: Record<string, unknown> | null;
  createdAt: string;
  appliedAt: string | null;
  conversationId?: string | null;
  /** Hash a human must present for a plan step or an F7-gated standalone proposal. */
  payloadHash?: string | null;
}

function compactAuditValue(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.slice(0, 500);
  if (depth >= 3) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => compactAuditValue(item, depth + 1));
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .slice(0, 30)
        .map(([key, item]) => [key.slice(0, 100), compactAuditValue(item, depth + 1)]),
    );
  }
  return String(value).slice(0, 500);
}

function jsonValue(value: unknown): string {
  return JSON.stringify(compactAuditValue(value));
}

/**
 * GH #1567 F7 — a proposal exactly as its audit row stores it (the compacted
 * payload the apply path will run) and, for a gated financial/stock action,
 * the hash a human approval must present. Every surface that shows a gated
 * proposal for approval shows THIS payload and sends back THIS hash, so what
 * the person saw, what they approved and what runs are one byte string.
 */
export function boundProposal(proposal: Pick<ProposedAction, "type" | "payload">): {
  payload: Record<string, unknown>;
  payloadHash: string | null;
} {
  const payload = JSON.parse(jsonValue(proposal.payload ?? {})) as Record<string, unknown>;
  return {
    payload,
    payloadHash: aiApprovalClass(proposal.type) ? aiApprovalPayloadHash(proposal.type, payload) : null,
  };
}

/** Every plan step, including an otherwise ungated action, binds the payload shown. */
export function boundPlanProposal(proposal: Pick<ProposedAction, "type" | "payload">): {
  payload: Record<string, unknown>;
  payloadHash: string;
} {
  const payload = JSON.parse(jsonValue(proposal.payload ?? {})) as Record<string, unknown>;
  return { payload, payloadHash: aiApprovalPayloadHash(proposal.type, payload) };
}

export async function createAiActionAudit(input: {
  businessId: string;
  actorUserId: string;
  actorName: string | null | undefined;
  prompt: string;
  proposal: ProposedAction;
  conversationId?: string | null;
  planStep?: AiActionAuditPlanStep;
}): Promise<string> {
  // GH #1567 F7 — preserve the existing class and expiry policy. The plan
  // marker is structure, never part of the bound business payload.
  const planStep = input.planStep && readPlanStep({ ...input.planStep, version: 1 });
  if (input.planStep && (!planStep || !input.conversationId || !PLAN_UUID.test(input.conversationId))) {
    throw new Error("invalid_ai_action_audit_plan_step");
  }
  const bound = planStep ? boundPlanProposal(input.proposal) : boundProposal(input.proposal);
  const storedPayload = JSON.stringify(bound.payload);
  const approvalClass = aiApprovalClass(input.proposal.type);
  const payloadHash = bound.payloadHash;
  const { rows } = await query<{ id: string }>(
    `INSERT INTO ai_action_audit
       (business_id, actor_user_id, actor_name, prompt_excerpt, action_type, action_title, action_summary, proposal_payload, conversation_id,
        approval_class, proposal_payload_hash, approval_expires_at, result)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11,
             CASE WHEN $10::text IS NULL THEN NULL ELSE now() + make_interval(hours => $12::int) END, $13::jsonb)
     RETURNING id`,
    [
      input.businessId,
      input.actorUserId,
      input.actorName?.trim().slice(0, 200) ?? "",
      input.prompt.trim().slice(0, 1_500),
      input.proposal.type,
      input.proposal.title.trim().slice(0, 500),
      input.proposal.summary.trim().slice(0, 2_000),
      storedPayload,
      input.conversationId ?? null,
      approvalClass,
      payloadHash,
      AI_APPROVAL_TTL_HOURS,
      planStep ? JSON.stringify({ planStep }) : null,
    ],
  );
  if (!rows[0]) throw new Error("ai_action_audit_create_failed");
  return rows[0].id;
}

export async function listAiActionAudit(
  businessId: string,
  limit = 30,
  actorUserId?: string,
): Promise<AiActionAuditEntry[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const { rows } = await query<AiActionAuditEntry>(
    `SELECT id,
            actor_user_id AS "actorUserId",
            actor_name AS "actorName",
            prompt_excerpt AS "promptExcerpt",
            action_type AS "actionType",
            action_title AS "actionTitle",
            action_summary AS "actionSummary",
            proposal_payload AS payload,
            status,
            source,
            CASE WHEN result ? 'planStep' THEN NULLIF(result - 'planStep', '{}'::jsonb) ELSE result END AS result,
            created_at AS "createdAt",
            applied_at AS "appliedAt",
            conversation_id AS "conversationId",
            proposal_payload_hash AS "payloadHash"
       FROM ai_action_audit
      WHERE business_id = $1
        AND ($2::text IS NULL OR actor_user_id = $2::text)
      ORDER BY created_at DESC
      LIMIT $3`,
    [businessId, actorUserId ?? null, safeLimit],
  );
  // A gated row from before the stamp existed is bound to its stored payload
  // (ai-human-approval.ts), so its approval hash is that payload's hash.
  return rows.map((row) => ({
    ...row,
    payloadHash: row.payloadHash
      ?? (aiApprovalClass(row.actionType) ? aiApprovalPayloadHash(row.actionType, row.payload ?? {}) : null),
  }));
}

export async function finishAiActionAudit(input: {
  businessId: string;
  id: string;
  status: AiActionAuditTerminalStatus;
  result?: Record<string, unknown>;
  actorUserId?: string;
  /** Always the authenticated actor when called by the public audit PATCH. */
  clientActorUserId?: string;
}): Promise<boolean> {
  const allowedPrevious = input.status === "dismissed" ? ["proposed"] : ["proposed", "processing"];
  const { rowCount } = await query(
    `UPDATE ai_action_audit
        SET status = $3,
            result = ($4::jsonb - 'planStep') ||
              CASE WHEN result ? 'planStep' THEN jsonb_build_object('planStep', result->'planStep') ELSE '{}'::jsonb END,
            applied_at = CASE WHEN $3 = 'applied' THEN now() ELSE applied_at END,
            processing_started_at = NULL
      WHERE id = $1 AND business_id = $2 AND status = ANY($6::text[])
        AND ($5::text IS NULL OR actor_user_id = $5)
        AND (NOT COALESCE(result ? 'planStep', false)
          OR ($3 = 'dismissed' AND actor_user_id = $7::text)
          OR ($7::text IS NULL AND status = 'processing' AND $3 IN ('applied', 'failed')))`,
    [input.id, input.businessId, input.status, jsonValue(input.result ?? {}), input.actorUserId ?? null,
      allowedPrevious, input.clientActorUserId ?? null],
  );
  return (rowCount ?? 0) > 0;
}

export interface ClaimedAiActionAudit {
  id: string;
  actorUserId: string;
  source: string;
  actionType: string;
  actionTitle: string;
  actionSummary: string;
  payload: Record<string, unknown>;
  conversationId: string | null;
}

/**
 * Atomically claims a proposed action before its business endpoint is called.
 * A crashed request can be reclaimed after five minutes; an active claim is
 * never re-entered, so double-clicks remain safe while a dead worker does not
 * strand a proposal forever.
 */
export async function claimAiActionAudit(input: {
  businessId: string;
  id: string;
  actorUserId: string;
  canManage: boolean;
}): Promise<ClaimedAiActionAudit | null> {
  const { rows } = await query<{
    id: string;
    actor_user_id: string;
    source: string;
    action_type: string;
    action_title: string;
    action_summary: string;
    proposal_payload: Record<string, unknown>;
    conversation_id: string | null;
  }>(
    `UPDATE ai_action_audit
        SET status = 'processing', processing_started_at = now()
      WHERE id = $1 AND business_id = $2
        AND NOT COALESCE(result ? 'planStep', false)
        AND (
          status = 'proposed'
          OR (status = 'processing' AND processing_started_at < now() - interval '5 minutes')
        )
        AND (actor_user_id = $3 OR $4 = true)
      RETURNING id, actor_user_id, source, action_type, action_title, action_summary,
                proposal_payload, conversation_id`,
    [input.id, input.businessId, input.actorUserId, input.canManage],
  );
  const row = rows[0];
  return row
    ? {
        id: row.id,
        actorUserId: row.actor_user_id,
        source: row.source,
        actionType: row.action_type,
        actionTitle: row.action_title,
        actionSummary: row.action_summary,
        payload: row.proposal_payload,
        conversationId: row.conversation_id,
      }
    : null;
}

type PlanClaimError =
  | "proposal_terminal"
  | "plan_order_blocked"
  | "plan_dependency_blocked"
  | "plan_metadata_invalid"
  | "plan_individual_approval_required"
  | "approval_binding_required"
  | "approval_stale"
  | "approval_payload_mismatch";

type PlanClaimResult =
  | { kind: "not_plan" }
  | { kind: "refused"; error: PlanClaimError; status?: AiActionAuditStatus }
  | { kind: "claimed"; claim: ClaimedAiActionAudit; payloadHash: string };

/** Only canonical dashboard apply can claim a plan row. The legacy claim never sees it. */
export async function claimAiPlanActionAudit(input: {
  businessId: string;
  id: string;
  actorUserId: string;
  payloadHash: string | null;
  automaticApproval: boolean;
}): Promise<PlanClaimResult> {
  const { rows } = await query<{
    source: string;
    action_type: string;
    action_title: string;
    action_summary: string;
    proposal_payload: Record<string, unknown>;
    proposal_payload_hash: string | null;
    conversation_id: string | null;
    status: AiActionAuditStatus;
    plan_step: unknown;
  }>(
    `SELECT source, action_type, action_title, action_summary, proposal_payload, proposal_payload_hash,
            conversation_id, status, result->'planStep' AS plan_step
       FROM ai_action_audit
      WHERE id = $1 AND business_id = $2 AND actor_user_id = $3 AND result ? 'planStep'`,
    [input.id, input.businessId, input.actorUserId],
  );
  const row = rows[0];
  if (!row) return { kind: "not_plan" };
  if (row.status !== "proposed") return { kind: "refused", error: "proposal_terminal", status: row.status };
  if (input.automaticApproval) return { kind: "refused", error: "plan_individual_approval_required", status: row.status };

  const step = readPlanStep(row.plan_step);
  if (!step || row.source !== "manual" || !row.conversation_id || step.priorAuditIds.includes(input.id)) {
    return { kind: "refused", error: "plan_metadata_invalid", status: row.status };
  }
  const hash = row.proposal_payload_hash;
  if (!hash || hash !== aiApprovalPayloadHash(row.action_type, row.proposal_payload)) {
    return { kind: "refused", error: "approval_payload_mismatch", status: row.status };
  }
  if (!input.payloadHash || input.payloadHash !== hash) {
    return { kind: "refused", error: input.payloadHash ? "approval_stale" : "approval_binding_required", status: row.status };
  }

  if (step.priorAuditIds.length) {
    const { rows: predecessors } = await query<{ id: string; status: AiActionAuditStatus; plan_step: unknown }>(
      `SELECT id, status, result->'planStep' AS plan_step FROM ai_action_audit
        WHERE business_id = $1 AND actor_user_id = $2 AND conversation_id = $3
          AND id = ANY($4::uuid[]) AND source = 'manual'`,
      [input.businessId, input.actorUserId, row.conversation_id, step.priorAuditIds],
    );
    for (const [index, id] of step.priorAuditIds.entries()) {
      const predecessor = predecessors.find((candidate) => candidate.id === id);
      const marker = predecessor && readPlanStep(predecessor.plan_step);
      if (!predecessor || !marker || marker.planId !== step.planId || marker.stepId !== index + 1
        || !marker.priorAuditIds.every((priorId, position) => step.priorAuditIds[position] === priorId)) {
        return { kind: "refused", error: "plan_metadata_invalid", status: row.status };
      }
      if (step.dependencyAuditIds.includes(id) && predecessor.status !== "applied") {
        return { kind: "refused", error: "plan_dependency_blocked", status: row.status };
      }
      if (predecessor.status !== "applied" && predecessor.status !== "dismissed" && predecessor.status !== "failed") {
        return { kind: "refused", error: "plan_order_blocked", status: row.status };
      }
    }
  }

  // Accepted predecessor states are terminal and immutable for manual plan
  // rows: public PATCH can only dismiss a proposed row, and undo is scoped to
  // autopilot. Conversation deletion clears this row's FK too. The CAS below
  // therefore only needs to compare this target after predecessor validation.
  const { rowCount } = await query(
    `UPDATE ai_action_audit SET status = 'processing', processing_started_at = now()
      WHERE id = $1 AND business_id = $2 AND actor_user_id = $3 AND source = 'manual'
        AND conversation_id = $4 AND result->'planStep' = $5::jsonb AND proposal_payload_hash = $6
        AND proposal_payload = $7::jsonb AND action_type = $8 AND status = 'proposed' AND approval_consumed_at IS NULL`,
    [input.id, input.businessId, input.actorUserId, row.conversation_id,
      JSON.stringify(row.plan_step), hash, JSON.stringify(row.proposal_payload), row.action_type],
  );
  if (!(rowCount ?? 0)) {
    const { rows: current } = await query<{ status: AiActionAuditStatus }>(
      `SELECT status FROM ai_action_audit
        WHERE id = $1 AND business_id = $2 AND actor_user_id = $3 AND result ? 'planStep'`,
      [input.id, input.businessId, input.actorUserId],
    );
    const status = current[0]?.status;
    return { kind: "refused", error: status && status !== "proposed" ? "proposal_terminal" : "plan_metadata_invalid", status };
  }
  return {
    kind: "claimed",
    payloadHash: hash,
    claim: {
      id: input.id,
      actorUserId: input.actorUserId,
      source: row.source,
      actionType: row.action_type,
      actionTitle: row.action_title,
      actionSummary: row.action_summary,
      payload: row.proposal_payload,
      conversationId: row.conversation_id,
    },
  };
}

/** Spend a plan's recorded F7 approval before the guarded HTTP destination. */
export async function consumeAiPlanHumanApproval(input: {
  businessId: string;
  id: string;
  actorUserId: string;
  actionType: string;
  payloadHash: string;
}): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE ai_action_audit SET approval_consumed_at = now()
      WHERE id = $1 AND business_id = $2 AND actor_user_id = $3 AND approved_by = $3 AND action_type = $4
        AND proposal_payload_hash = $5 AND approved_payload_hash = $5 AND approval_consumed_at IS NULL
        AND approved_at > now() - make_interval(secs => $6::int)
        AND source = 'manual' AND result ? 'planStep' AND status = 'processing'`,
    [input.id, input.businessId, input.actorUserId, input.actionType, input.payloadHash, AI_APPROVAL_EXECUTION_WINDOW_SECONDS],
  );
  return (rowCount ?? 0) > 0;
}

export async function getAiActionAuditStatus(
  businessId: string,
  id: string,
  actorUserId?: string,
  canManage = false,
): Promise<AiActionAuditStatus | null> {
  const { rows } = await query<{ status: AiActionAuditStatus }>(
    `SELECT status FROM ai_action_audit
      WHERE id = $1 AND business_id = $2
        AND (actor_user_id = $3 OR ($4 = true AND NOT COALESCE(result ? 'planStep', false)))`,
    [id, businessId, actorUserId ?? null, canManage],
  );
  return rows[0]?.status ?? null;
}

/**
 * GH #1567 F7 — return a claimed row to the queue untouched (the approval
 * screen was stale); the CAS only moves a row this caller still holds.
 */
export async function releaseAiActionAudit(businessId: string, id: string): Promise<boolean> {
  const { rowCount } = await query(
    `UPDATE ai_action_audit SET status = 'proposed', processing_started_at = NULL
      WHERE id = $1 AND business_id = $2 AND status = 'processing'
        AND (NOT COALESCE(result ? 'planStep', false) OR approval_consumed_at IS NULL)`,
    [id, businessId],
  );
  return (rowCount ?? 0) > 0;
}
