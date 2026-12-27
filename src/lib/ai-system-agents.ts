/**
 * Issue #812 §9 — system agents: built and versioned only by Superadmin.
 *
 * There is no tenant Agent Builder. A tenant meets a system agent through a
 * suggestion card a platform admin has assigned to it, and the card names the
 * permissions, apps and features it requires. `eligibleAgentCards` is the whole
 * of that intersection, evaluated server-side on every read:
 *
 *     agent is published
 *   ∩ assignment enabled
 *   ∩ assignment targets this business (by id, or by business type)
 *   ∩ the invoking member holds every required permission
 *   ∩ the business has every required app enabled
 *   ∩ the business has every required feature enabled
 *
 * Nothing in that list is a preference. If a card stops being eligible — a
 * permission is revoked, an app is switched off, an assignment is disabled — it
 * disappears from the picker on the next read, and a card that was already
 * opened cannot widen a turn, because the tool intersection is re-evaluated
 * per turn in `agentToolsForTurn`.
 *
 * The capability invariant is structural. An agent's `allowed_tools` /
 * `allowed_actions` are the SECOND term of
 *
 *     platform tool catalogue
 *   ∩ agent allowlist
 *   ∩ current tenant/app availability
 *   ∩ current user's effective permissions
 *   ∩ current location/project scope
 *
 * and the user's own permission set is the LAST term. So the worst a badly
 * configured agent can do is be useless; it cannot grant anything. An unknown
 * tool or action id in an allowlist is dropped, never honoured.
 *
 * External MCP credentials (`pospmcp_`, issue #1126) are NOT agent inputs:
 * minting one exposes Bizamiz's server endpoint to third-party AI clients; it does
 * not attach any MCP server as a tool provider to these agents. Wiring an
 * external MCP provider into an agent is a separate, explicitly-approved
 * feature (issue #1126 §B) — there is no implicit path from a token to a tool.
 */
import { randomUUID } from "node:crypto";
import { getPool, pinToClient, query, type PoolClient } from "./db";
import type { ActionType } from "./ai";
import type { AppKey } from "./apps";
import type { AiRuntimeMode } from "./ai-runtime-modes";
import {
  AGENT_VERSION_POLICY_KEY,
  AgentAdminError,
  assertAgentAssignment,
  assertAgentInput,
  isAgentId,
  normalizeAgentKey,
  readAgentPatch,
  type AgentDraftPatch,
} from "./ai-agent-admin-validation";
import { agentVersionRows, transitionAgentVersion, type AgentVersionAction, type AgentVersionState } from "./ai-agent-versioning";

export { isValidAgentKey, normalizeAgentKey } from "./ai-agent-admin-validation";

export type SystemAgentState = "draft" | "published" | "retired";

export interface SystemAgent {
  id: string;
  agentKey: string;
  name: string;
  description: string;
  icon: string;
  instructions: string;
  state: SystemAgentState;
  version: number;
  relevantApps: string[];
  businessTypes: string[];
  requiredFeatures: string[];
  requiredPermissions: string[];
  allowedTools: string[];
  allowedActions: string[];
  allowedModes: AiRuntimeMode[];
  defaultMode: AiRuntimeMode | null;
  suggestionCards: AgentSuggestionCard[];
  memoryScopes: string[];
  confirmationPolicy: Record<string, unknown>;
  updatedAt?: string;
  updatedBy?: string;
  publishedAt?: string | null;
  publishedBy?: string | null;
  stableId?: string;
  draftVersion?: number | null;
  previousVersion?: number | null;
}

export interface AgentSuggestionCard {
  id: string;
  prompt: string;
  appFocus?: string;
  requiredPermissions?: string[];
  requiredApps?: string[];
  requiredFeatures?: string[];
  preferredMode?: AiRuntimeMode;
}

export interface AgentAssignment {
  id: string;
  agentId: string;
  businessId: string | null;
  businessType: string | null;
  prompt: string;
  appFocus: string;
  requiredPermissions: string[];
  requiredApps: string[];
  requiredFeatures: string[];
  preferredMode: AiRuntimeMode | null;
  enabled: boolean;
}

/** A card a member is allowed to see right now, with its agent resolved. */
export interface EligibleAgentCard {
  assignmentId: string;
  agentId: string;
  agentKey: string;
  agentName: string;
  agentIcon: string;
  prompt: string;
  appFocus: string;
  preferredMode: AiRuntimeMode | null;
  /** The agent's own narrowing allowlists, for the turn's tool intersection. */
  allowedTools: string[];
  allowedActions: string[];
  memoryScopes: string[];
}

export interface CreateAgentInput {
  agentKey: string;
  name: string;
  description?: string;
  icon?: string;
  instructions?: string;
  relevantApps?: string[];
  businessTypes?: string[];
  requiredFeatures?: string[];
  requiredPermissions?: string[];
  allowedTools?: string[];
  allowedActions?: string[];
  allowedModes?: AiRuntimeMode[];
  defaultMode?: AiRuntimeMode | null;
  suggestionCards?: AgentSuggestionCard[];
  memoryScopes?: string[];
  confirmationPolicy?: Record<string, unknown>;
  createdBy: string;
}

/** Validates an agent write. Returns the Persian message for the first fault. */
export function validateAgentInput(input: CreateAgentInput): string | null {
  try {
    assertAgentInput(input);
    return null;
  } catch (error) {
    if (error instanceof AgentAdminError) return error.message;
    throw error;
  }
}

export async function listSystemAgents(state?: SystemAgentState): Promise<SystemAgent[]> {
  const params: unknown[] = [];
  let sql = `SELECT * FROM ai_system_agents`;
  if (state) {
    sql += ` WHERE state = $1`;
    params.push(state);
  }
  sql += ` ORDER BY updated_at DESC`;
  const { rows } = await query<Record<string, unknown>>(sql, params);
  return rows.map(toAgent);
}

export async function listAdminSystemAgents(): Promise<SystemAgent[]> {
  const { rows } = await query<Record<string, unknown>>(`SELECT * FROM ai_system_agents ORDER BY updated_at DESC`);
  return rows.flatMap((row) => agentVersionRows(readAgentVersions(row)));
}

export async function getSystemAgent(id: string): Promise<SystemAgent | null> {
  const { rows } = await query<Record<string, unknown>>(`SELECT * FROM ai_system_agents WHERE id = $1`, [id]);
  return rows.length === 0 ? null : toAgent(rows[0]);
}

export async function getSystemAgentByKey(agentKey: string): Promise<SystemAgent | null> {
  const { rows } = await query<Record<string, unknown>>(
    `SELECT * FROM ai_system_agents WHERE agent_key = $1`,
    [normalizeAgentKey(agentKey)],
  );
  return rows.length === 0 ? null : toAgent(rows[0]);
}

type AgentAudit = (agent: SystemAgent, client: PoolClient, sourceVersion?: number) => Promise<void>;

async function agentTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const result = await pinToClient(client, () => work(client));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function createSystemAgent(input: CreateAgentInput, audit?: AgentAudit): Promise<SystemAgent> {
  const { suggestionCards, confirmationPolicy } = assertAgentInput(input);
  return agentTransaction(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `INSERT INTO ai_system_agents (
         agent_key, name, description, icon, instructions, state, version,
         relevant_apps, business_types, required_features, required_permissions,
         allowed_tools, allowed_actions, allowed_modes, default_mode,
         suggestion_cards, memory_scopes, confirmation_policy, created_by, updated_by
       ) VALUES ($1,$2,$3,$4,$5,'draft',1,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17)
       ON CONFLICT (agent_key) DO NOTHING RETURNING *`,
      [
        normalizeAgentKey(input.agentKey), input.name.trim(), input.description ?? "", input.icon ?? "",
        input.instructions ?? "", input.relevantApps ?? [], input.businessTypes ?? [], input.requiredFeatures ?? [],
        input.requiredPermissions ?? [], input.allowedTools ?? [], input.allowedActions ?? [],
        input.allowedModes?.length ? input.allowedModes : ["auto"], input.defaultMode ?? null,
        JSON.stringify(suggestionCards ?? []), input.memoryScopes ?? ["tenant"],
        JSON.stringify(confirmationPolicy ?? {}), input.createdBy,
      ],
    );
    if (!rows[0]) throw new AgentAdminError("agent_key_taken", 409, "agentKey", "این کلید قبلاً ثبت شده است.");
    const agent = toAgent(rows[0]);
    await audit?.(agent, client);
    return agent;
  });
}

/**
 * The row's stable ID/key and live columns keep existing assignments and
 * runtime readers intact. The agent-owned JSON policy holds a private,
 * versioned envelope for the pending draft and one rollback snapshot. It is not
 * exposed as policy, and is never writable through the public policy field.
 */
export async function changeSystemAgentVersion(input: {
  id: string;
  action: AgentVersionAction;
  actor: string;
  patch?: AgentDraftPatch;
  expectedVersion?: number;
  expectedUpdatedAt?: string;
  audit?: AgentAudit;
}): Promise<SystemAgent | null> {
  if (!isAgentId(input.id)) throw new AgentAdminError("id_required", 400);
  const id = input.id.toLowerCase();
  const patch = input.patch && readAgentPatch({ ...input.patch });
  return agentTransaction(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `SELECT * FROM ai_system_agents
        WHERE id = $1::uuid OR confirmation_policy #>> '{${AGENT_VERSION_POLICY_KEY},draft,id}' = $1::uuid::text
        FOR UPDATE`,
      [id],
    );
    if (!rows[0]) return null;
    const versions = readAgentVersions(rows[0]);
    const now = new Date(Math.max(Date.now(), Date.parse(versions.current.updatedAt ?? "") + 1 || 0,
      Date.parse(versions.draft?.updatedAt ?? "") + 1 || 0)).toISOString();
    const result = transitionAgentVersion({ ...input, id, patch, versions, now, newDraftId: randomUUID });
    const { current, draft, previous } = result.versions;
    const policy = { ...current.confirmationPolicy };
    if (draft || previous) policy[AGENT_VERSION_POLICY_KEY] = { schema: 1, draft, previous };
    if (current === versions.current) {
      await client.query(`UPDATE ai_system_agents SET confirmation_policy=$2 WHERE id=$1`, [current.id, JSON.stringify(policy)]);
    } else {
      await client.query(
        `UPDATE ai_system_agents SET name=$2,description=$3,icon=$4,instructions=$5,state=$6,version=$7,
           relevant_apps=$8,business_types=$9,required_features=$10,required_permissions=$11,
           allowed_tools=$12,allowed_actions=$13,allowed_modes=$14,default_mode=$15,suggestion_cards=$16,
           memory_scopes=$17,confirmation_policy=$18,updated_by=$19,updated_at=$20,published_by=$21,published_at=$22
         WHERE id=$1`,
        [current.id, current.name, current.description, current.icon, current.instructions, current.state, current.version,
          current.relevantApps, current.businessTypes, current.requiredFeatures, current.requiredPermissions,
          current.allowedTools, current.allowedActions, current.allowedModes, current.defaultMode,
          JSON.stringify(current.suggestionCards), current.memoryScopes, JSON.stringify(policy), current.updatedBy,
          current.updatedAt, current.publishedBy, current.publishedAt],
      );
    }
    await input.audit?.(result.selected, client, result.sourceVersion);
    return result.selected;
  });
}

export async function updateSystemAgent(input: { id: string; patch: AgentDraftPatch; updatedBy: string }): Promise<SystemAgent | null> {
  return changeSystemAgentVersion({ ...input, action: "update", actor: input.updatedBy });
}

export async function publishSystemAgent(input: { id: string; publishedBy: string }): Promise<SystemAgent | null> {
  return changeSystemAgentVersion({ id: input.id, action: "publish", actor: input.publishedBy });
}

export async function retireSystemAgent(id: string, updatedBy: string): Promise<SystemAgent | null> {
  return changeSystemAgentVersion({ id, action: "retire", actor: updatedBy });
}

// ---------------------------------------------------------------------------
// assignments
// ---------------------------------------------------------------------------

export async function listAgentAssignments(agentId?: string): Promise<AgentAssignment[]> {
  const params: unknown[] = [];
  let sql = `SELECT * FROM ai_agent_assignments`;
  if (agentId) {
    sql += ` WHERE agent_id = $1`;
    params.push(agentId);
  }
  sql += ` ORDER BY created_at DESC`;
  const { rows } = await query<Record<string, unknown>>(sql, params);
  return rows.map(toAssignment);
}

export async function createAgentAssignment(input: {
  agentId: string;
  businessId?: string | null;
  businessType?: string | null;
  prompt: string;
  appFocus?: string;
  requiredPermissions?: string[];
  requiredApps?: string[];
  requiredFeatures?: string[];
  preferredMode?: AiRuntimeMode | null;
  createdBy: string;
}, audit?: (assignment: AgentAssignment, client: PoolClient) => Promise<void>): Promise<AgentAssignment> {
  assertAgentAssignment(input);
  return agentTransaction(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `INSERT INTO ai_agent_assignments (
         agent_id, business_id, business_type, prompt, app_focus,
         required_permissions, required_apps, required_features, preferred_mode, created_by
       ) SELECT id,$2::uuid,$3,$4,$5,$6::text[],$7::text[],$8::text[],$9,$10
           FROM ai_system_agents WHERE id=$1 RETURNING *`,
      [input.agentId, input.businessId ?? null, input.businessType ?? null, input.prompt.trim(), input.appFocus ?? "all",
        input.requiredPermissions ?? [], input.requiredApps ?? [], input.requiredFeatures ?? [], input.preferredMode ?? null,
        input.createdBy],
    );
    if (!rows[0]) throw new AgentAdminError("agent_not_found", 404, "agentId");
    const assignment = toAssignment(rows[0]);
    await audit?.(assignment, client);
    return assignment;
  });
}

export async function setAgentAssignmentEnabled(input: {
  id: string;
  enabled: boolean;
}, audit?: (assignment: AgentAssignment, client: PoolClient) => Promise<void>): Promise<AgentAssignment | null> {
  if (!isAgentId(input.id) || typeof input.enabled !== "boolean") throw new AgentAdminError("assignment_invalid", 400);
  return agentTransaction(async (client) => {
    const { rows } = await client.query<Record<string, unknown>>(
      `UPDATE ai_agent_assignments SET enabled = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [input.id, input.enabled],
    );
    if (!rows[0]) return null;
    const assignment = toAssignment(rows[0]);
    await audit?.(assignment, client);
    return assignment;
  });
}

export interface EligibleCardsInput {
  businessId: string;
  businessType: string | null;
  /** The member's effective permission keys. */
  permissions: string[];
  /** The apps this business has enabled. */
  enabledApps: AppKey[];
  /** The features this business has enabled. */
  enabledFeatures: string[];
}

/**
 * The suggestion cards this member may see right now.
 *
 * Deliberately fails closed and deliberately evaluates every term on every
 * read: a card whose permission was revoked a minute ago must not still be
 * offered, and a card that was never eligible must not appear because a cached
 * list said so.
 */
export async function eligibleAgentCards(input: EligibleCardsInput): Promise<EligibleAgentCard[]> {
  const { rows } = await query<Record<string, unknown>>(
    `SELECT a.*, g.agent_key, g.name AS agent_name, g.icon AS agent_icon,
            g.allowed_tools, g.allowed_actions, g.memory_scopes, g.relevant_apps, g.business_types,
            g.required_permissions AS agent_permissions, g.required_features AS agent_features
       FROM ai_agent_assignments a
       JOIN ai_system_agents g ON g.id = a.agent_id
      WHERE g.state = 'published'
        AND a.enabled
        AND (a.business_id = $1 OR (a.business_id IS NULL AND a.business_type = $2))
      ORDER BY a.created_at DESC`,
    [input.businessId, input.businessType],
  );

  const permissions = new Set(input.permissions);
  const apps = new Set(input.enabledApps);
  const features = new Set(input.enabledFeatures);
  const cards: EligibleAgentCard[] = [];

  for (const row of rows) {
    const industries = asStringArray(row.business_types);
    if (industries.length && (!input.businessType || !industries.includes(input.businessType))) continue;
    const relevantApps = asStringArray(row.relevant_apps);
    if (relevantApps.length && !relevantApps.some((app) => apps.has(app as AppKey))) continue;
    if (!hasAll(permissions, [...asStringArray(row.required_permissions), ...asStringArray(row.agent_permissions)])) continue;
    if (!hasAll(apps, asStringArray(row.required_apps))) continue;
    if (!hasAll(features, [...asStringArray(row.required_features), ...asStringArray(row.agent_features)])) continue;
    cards.push({
      assignmentId: String(row.id),
      agentId: String(row.agent_id),
      agentKey: String(row.agent_key),
      agentName: String(row.agent_name),
      agentIcon: String(row.agent_icon ?? ""),
      prompt: String(row.prompt),
      appFocus: String(row.app_focus ?? "all"),
      preferredMode: (row.preferred_mode as AiRuntimeMode | null) ?? null,
      allowedTools: asStringArray(row.allowed_tools),
      allowedActions: asStringArray(row.allowed_actions),
      memoryScopes: asStringArray(row.memory_scopes),
    });
  }
  return cards;
}

/**
 * The turn's tool and action intersection (§12's invariant), given the agent's
 * allowlists and what the platform actually offers this member.
 *
 * `platformTools` and `platformActions` are already narrowed by the caller to
 * what the tenant/app/member/location/project scope permits. This function only
 * applies the agent term — and drops anything it does not recognise, so an
 * unknown id fails closed instead of being passed through.
 */
export function agentToolsForTurn(input: {
  agent: Pick<SystemAgent, "allowedTools" | "allowedActions"> | null;
  platformTools: string[];
  platformActions: ActionType[];
}): { tools: string[]; actions: ActionType[] } {
  if (!input.agent) return { tools: input.platformTools, actions: input.platformActions };
  const tools = new Set(input.agent.allowedTools);
  const actions = new Set(input.agent.allowedActions);
  return {
    // An empty agent allowlist means "all platform tools this member may
    // already use" — an agent that names no tool is a persona, not a
    // restriction, and silently stripping every tool would make it useless.
    tools: tools.size === 0 ? input.platformTools : input.platformTools.filter((name) => tools.has(name)),
    actions:
      actions.size === 0
        ? input.platformActions
        : input.platformActions.filter((type) => actions.has(type as string)),
  };
}

function hasAll(have: Set<string>, required: string[]): boolean {
  return required.every((value) => have.has(value));
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : [];
}

function toAgent(row: Record<string, unknown>): SystemAgent {
  const cards = Array.isArray(row.suggestion_cards) ? (row.suggestion_cards as AgentSuggestionCard[]) : [];
  return {
    id: String(row.id),
    agentKey: String(row.agent_key),
    name: String(row.name),
    description: String(row.description ?? ""),
    icon: String(row.icon ?? ""),
    instructions: String(row.instructions ?? ""),
    state: (row.state as SystemAgentState) ?? "draft",
    version: Number(row.version ?? 1),
    relevantApps: asStringArray(row.relevant_apps),
    businessTypes: asStringArray(row.business_types),
    requiredFeatures: asStringArray(row.required_features),
    requiredPermissions: asStringArray(row.required_permissions),
    allowedTools: asStringArray(row.allowed_tools),
    allowedActions: asStringArray(row.allowed_actions),
    allowedModes: (asStringArray(row.allowed_modes) as AiRuntimeMode[]).filter(Boolean),
    defaultMode: (row.default_mode as AiRuntimeMode | null) ?? null,
    suggestionCards: cards,
    memoryScopes: asStringArray(row.memory_scopes),
    confirmationPolicy: publicAgentPolicy(row.confirmation_policy),
    updatedAt: isoDate(row.updated_at) ?? undefined,
    updatedBy: typeof row.updated_by === "string" ? row.updated_by : undefined,
    publishedAt: isoDate(row.published_at),
    publishedBy: typeof row.published_by === "string" ? row.published_by : null,
  };
}

function publicAgentPolicy(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const policy = { ...(value as Record<string, unknown>) };
  delete policy[AGENT_VERSION_POLICY_KEY];
  return policy;
}

function readAgentVersions(row: Record<string, unknown>): AgentVersionState {
  const current = toAgent(row);
  const metadata = (row.confirmation_policy as Record<string, unknown> | null)?.[AGENT_VERSION_POLICY_KEY];
  const state = metadata as { schema?: unknown; draft?: SystemAgent; previous?: SystemAgent } | null;
  const draft = state?.schema === 1 && state.draft?.agentKey === current.agentKey && state.draft.state === "draft" &&
    isAgentId(state.draft.id) && state.draft.id !== current.id && state.draft.version === current.version + 1
    ? { ...state.draft, confirmationPolicy: publicAgentPolicy(state.draft.confirmationPolicy) } : null;
  const previous = state?.schema === 1 && state.previous?.agentKey === current.agentKey &&
    state.previous.state === "published" && state.previous.id === current.id && state.previous.publishedAt && state.previous.version < current.version
    ? { ...state.previous, confirmationPolicy: publicAgentPolicy(state.previous.confirmationPolicy) } : null;
  return { current, draft, previous };
}

function isoDate(value: unknown): string | null {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toAssignment(row: Record<string, unknown>): AgentAssignment {
  return {
    id: String(row.id),
    agentId: String(row.agent_id),
    businessId: (row.business_id as string | null) ?? null,
    businessType: (row.business_type as string | null) ?? null,
    prompt: String(row.prompt),
    appFocus: String(row.app_focus ?? "all"),
    requiredPermissions: asStringArray(row.required_permissions),
    requiredApps: asStringArray(row.required_apps),
    requiredFeatures: asStringArray(row.required_features),
    preferredMode: (row.preferred_mode as AiRuntimeMode | null) ?? null,
    enabled: Boolean(row.enabled),
  };
}
