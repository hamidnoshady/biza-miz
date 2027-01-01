/**
 * Issue #812 §8 — the ONE prompt resolver.
 *
 * Before this, the assistant's prompt came from two places that disagreed: a
 * monolithic `buildSystemPrompt` in `ai.ts` and a fragment engine in
 * `ai-prompts.ts` that nothing called. There is now one resolver, and it is the
 * live source of truth. Its layers, in order:
 *
 *   1. platform base policy        `base`
 *   2. runtime mode prompt         `mode:<auto|instant|thinking>` (the retired
 *                                  `mode:deep_research` scope is kept for
 *                                  historical versions only)
 *   3. system agent prompt         `agent:<agent_key>`
 *   4. business-type fragment      `business_type:<industry>`
 *   5. app-context fragment        `app:<app_key>`
 *   6. tenant durable memory       (`ai_memory`, scope = tenant)
 *   7. app durable memory          (`ai_memory`, scope = app)
 *   8. project context             (standing instruction + project memory)
 *   9. current task context        (what this turn is for)
 *  10. runtime tool/action catalogue (what this turn may actually call)
 *
 * The order is the security property. Anything above cannot be overridden by
 * anything below, so a tenant memory row or a project note can inform an
 * answer but can never widen what a user may do — and platform security policy
 * is composed above all of it and cannot be overridden by it (§24).
 *
 * Two rules make a platform prompt override safe:
 *
 *  - **A published row replaces its layer's TEXT, never its existence.** If
 *    `mode:instant` has no published row, the code default is used; if it has
 *    one, only that layer's text changes. There is no way to publish away the
 *    base policy, the tool catalogue, or the memory framing.
 *  - **An unknown scope fails to the default, never to empty.** A typo in
 *    `scope_key`, or a row still in `draft`, is invisible to the runtime.
 */
import {
  appContextLines,
  businessTypeLines,
  platformBaseLines,
  projectContextLines,
  runtimeModeLines,
  systemAgentLines,
  toolCatalogueLines,
  type PromptContext,
} from "./ai";
import {
  memoryLayersForTurn,
  renderMemoryForPrompt,
  type MemoryScope,
} from "./ai-memory";
import { query } from "./db";
import type { AppKey } from "./apps";
import type { AiRuntimeMode } from "./ai-runtime-modes";
import type { Industry } from "./industries";

export const BASE_PROMPT_SCOPE = "base";

export function modePromptScope(mode: AiRuntimeMode): string {
  return `mode:${mode}`;
}

export function agentPromptScope(agentKey: string): string {
  return `agent:${agentKey}`;
}

export function businessTypePromptScope(businessType: string): string {
  return `business_type:${businessType}`;
}

export function appPromptScope(appKey: string): string {
  return `app:${appKey}`;
}

export interface PublishedPromptRow {
  id: string;
  scopeKey: string;
  version: number;
  text: string;
  notes: string;
  publishedAt: string | null;
}

/**
 * The published row for one scope, or null. `draft` and `retired` rows are
 * never returned: the runtime sees a scope only once somebody has published it.
 */
export async function getPublishedPrompt(scopeKey: string): Promise<PublishedPromptRow | null> {
  const { rows } = await query<Record<string, unknown>>(
    `SELECT id, scope_key, version, text, notes, published_at
       FROM ai_prompt_versions
      WHERE scope_key = $1 AND state = 'published'
      LIMIT 1`,
    [scopeKey],
  );
  return rows.length === 0 ? null : toPromptRow(rows[0]);
}

/** Every published row, keyed by scope — one round trip per resolved prompt. */
export async function listPublishedPrompts(): Promise<Map<string, PublishedPromptRow>> {
  const { rows } = await query<Record<string, unknown>>(
    `SELECT id, scope_key, version, text, notes, published_at
       FROM ai_prompt_versions
      WHERE state = 'published'`,
  );
  const map = new Map<string, PublishedPromptRow>();
  for (const row of rows) map.set(String(row.scope_key), toPromptRow(row));
  return map;
}

function toPromptRow(row: Record<string, unknown>): PublishedPromptRow {
  return {
    id: String(row.id),
    scopeKey: String(row.scope_key),
    version: Number(row.version ?? 1),
    text: String(row.text ?? ""),
    notes: String(row.notes ?? ""),
    publishedAt: row.published_at ? String(row.published_at) : null,
  };
}

/** Which scope keys actually produced a layer, for attribution (§21). */
export interface ResolvedPromptLayers {
  base: { version: number | null; scopeKey: string };
  mode: { version: number | null; scopeKey: string };
  agent: { version: number | null; scopeKey: string } | null;
  businessType: { version: number | null; scopeKey: string } | null;
  app: { version: number | null; scopeKey: string } | null;
  /** Memory scopes that actually contributed rows. */
  memoryScopes: MemoryScope[];
  toolCatalogue: boolean;
}

/**
 * The layers that actually composed this prompt, in composition order, as the
 * short scope keys a usage row can carry.
 *
 * The order is the resolver's order and is the point: it is the sequence the
 * issue specifies, and reading a settlement's `prompt_layers` tells you which
 * layer was responsible for what the model was told — including which layer was
 * absent. A `null` layer is skipped rather than recorded as `null`, so the list
 * holds only layers that contributed.
 */
export function promptLayerKeys(layers: ResolvedPromptLayers): string[] {
  const keys: string[] = [layers.base.scopeKey, layers.mode.scopeKey];
  if (layers.agent) keys.push(layers.agent.scopeKey);
  if (layers.businessType) keys.push(layers.businessType.scopeKey);
  if (layers.app) keys.push(layers.app.scopeKey);
  for (const scope of layers.memoryScopes) keys.push(`memory:${scope}`);
  if (layers.toolCatalogue) keys.push("tool_catalogue");
  return keys;
}

/**
 * The layers that actually composed this prompt, with the version of each that
 * was live. `promptLayerKeys` above gives the order a usage row can carry; this
 * gives the same order with the text's version attached, which is what makes
 * «چرا این‌طور جواب داد» answerable after the fact.
 *
 * A layer with no published override contributes `null`, which is the truth —
 * it came from the code default — and is recorded rather than skipped so a
 * reader can tell "no override existed" from "this layer was not consulted".
 */
export function promptLayerVersions(
  layers: ResolvedPromptLayers,
): { scope: string; version: number | null }[] {
  const records: { scope: string; version: number | null }[] = [
    { scope: layers.base.scopeKey, version: layers.base.version },
    { scope: layers.mode.scopeKey, version: layers.mode.version },
  ];
  if (layers.agent) records.push({ scope: layers.agent.scopeKey, version: layers.agent.version });
  if (layers.businessType) {
    records.push({ scope: layers.businessType.scopeKey, version: layers.businessType.version });
  }
  if (layers.app) records.push({ scope: layers.app.scopeKey, version: layers.app.version });
  for (const scope of layers.memoryScopes) records.push({ scope: `memory:${scope}`, version: null });
  if (layers.toolCatalogue) records.push({ scope: "tool_catalogue", version: null });
  return records;
}

export interface ResolveSystemPromptInput extends PromptContext {
  /** The tenant. Required: memory and the business-type fragment need it. */
  businessId: string;
  /** The invoked system agent's stable key, when one is invoked. */
  agentKey?: string | null;
  /** The business's industry, used for the business-type fragment. */
  businessType?: string | null;
  /** The app this turn is scoped to, used for the app fragment. */
  appKey?: AppKey | null;
  /** The project this turn is scoped to, for its memory layer. */
  projectId?: string | null;
  /** What this turn is for — a suggestion card's prompt, a task label, etc. */
  taskContext?: string | null;
  /** Set false for turns that must not read durable memory, such as scheduled jobs. */
  loadMemory?: boolean;
  /** Latest user text, used only to rank the current turn's authorized memory. */
  memoryQuery?: string;
}

export interface ResolvedSystemPrompt {
  systemPrompt: string;
  layers: ResolvedPromptLayers;
}

/**
 * The effective text of the ONE scope being previewed: a published override,
 * a saved draft substituted in memory, or the resolver's own built-in default.
 * Used by the editor's diff/confirmation so a first publish is never compared
 * against a fabricated empty string.
 */
export interface PreviewLayer {
  scopeKey: string;
  text: string;
  source: "published" | "built_in" | "draft";
}

export interface PreviewSystemPromptResult extends ResolvedSystemPrompt {
  previewLayer: PreviewLayer;
}

interface ComposeFocus {
  scopeKey: string;
  draftApplied: boolean;
}

/** Carry only scope and version, never prompt text, into turn settlement. */
export function promptAttribution(layers?: ResolvedPromptLayers) {
  return {
    promptLayers: layers ? promptLayerKeys(layers) : [],
    promptVersions: layers ? promptLayerVersions(layers) : [],
  };
}

/**
 * Resolves the system prompt for one turn.
 *
 * The default layer texts come from the layer builders in `ai.ts`, which are
 * the same code that produced every prompt before this existed — so a
 * deployment that has published nothing behaves exactly as it did. Publishing
 * a row changes one layer, and only that layer.
 */
export async function resolveSystemPrompt(input: ResolveSystemPromptInput): Promise<ResolvedSystemPrompt> {
  return composeSystemPrompt(input, await listPublishedPrompts());
}

/** Compose a representative dashboard prompt with no business, member or memory reads. */
export async function previewSystemPrompt(
  scopeKey: string,
  runtimeMode: AiRuntimeMode,
  draft?: Pick<PublishedPromptRow, "scopeKey" | "version" | "text">,
): Promise<PreviewSystemPromptResult> {
  const [kind, key] = scopeKey.split(":");
  const published = await listPublishedPrompts();
  const draftApplied = draft?.scopeKey === scopeKey;
  if (draft && draftApplied) {
    const previous = published.get(scopeKey);
    published.set(scopeKey, { id: previous?.id ?? "", notes: "", publishedAt: null, ...draft });
  }
  const resolved = await composeSystemPrompt({
    mode: "dashboard",
    businessId: "",
    runtimeMode,
    loadMemory: false,
    appKey: kind === "app" ? key as AppKey : null,
    businessType: kind === "business_type" ? key : null,
    industry: kind === "business_type" ? key as Industry : null,
    agentKey: kind === "agent" ? key : null,
    agent: kind === "agent" ? { name: key, instructions: "", actionTypes: [] } : undefined,
  }, published, { scopeKey, draftApplied });
  const previewLayer = resolved.previewLayer;
  if (!previewLayer) throw new Error(`No preview layer resolved for scope ${scopeKey}`);
  return { ...resolved, previewLayer };
}

async function composeSystemPrompt(
  input: ResolveSystemPromptInput,
  published: ReadonlyMap<string, PublishedPromptRow>,
  focus?: ComposeFocus,
): Promise<ResolvedSystemPrompt & { previewLayer?: PreviewLayer }> {
  const ctx: PromptContext = input;
  const mode = input.runtimeMode ?? "auto";

  const baseKey = BASE_PROMPT_SCOPE;
  const modeKey = modePromptScope(mode);
  const agentKey = input.agentKey ? agentPromptScope(input.agentKey) : "";
  const businessTypeKey = input.businessType ? businessTypePromptScope(input.businessType) : "";
  const appKey = input.appKey ? appPromptScope(input.appKey) : "";

  const baseOverride = published.get(baseKey);
  const modeOverride = published.get(modeKey);
  const agentOverride = agentKey ? published.get(agentKey) : undefined;
  const businessTypeOverride = businessTypeKey ? published.get(businessTypeKey) : undefined;
  const appOverride = appKey ? published.get(appKey) : undefined;

  // Layers 6/7 — durable memory. Loaded as data and rendered inside a framing
  // that says, in as many words, that it cannot change the rules above it.
  let memoryBlock = "";
  const memoryScopes: MemoryScope[] = [];
  if (input.loadMemory !== false && input.businessId) {
    const layers = await memoryLayersForTurn({
      businessId: input.businessId,
      appKey: input.appKey ?? null,
      projectId: input.projectId ?? null,
    });
    memoryBlock = renderMemoryForPrompt(layers, input.memoryQuery);
    for (const scope of ["platform", "tenant", "app", "project"] as const) {
      if (layers[scope].length > 0) memoryScopes.push(scope);
    }
  }

  const sections: string[] = [];
  const push = (text: string | null | undefined) => {
    const trimmed = (text ?? "").trim();
    if (trimmed) sections.push(trimmed);
  };

  const baseDefault = platformBaseLines(ctx).join("\n");
  const modeDefault = runtimeModeLines(ctx).join("\n");
  const agentDefault = input.agentKey ? systemAgentLines(ctx).join("\n") : "";
  const businessTypeDefault = input.businessType ? businessTypeLines(ctx).join("\n") : "";
  const appDefault = appContextLines(ctx).join("\n");
  const baseText = baseOverride?.text ?? baseDefault;
  const modeText = modeOverride?.text ?? modeDefault;
  const agentText = agentOverride?.text ?? agentDefault;
  const businessTypeText = businessTypeOverride?.text ?? businessTypeDefault;
  const appText = appOverride?.text ?? appDefault;

  // 1. platform base policy. A published row may reword it, but the identity
  //    lines it emits are re-appended: the model must always know which
  //    business and which member it is speaking for.
  const baseLines = platformBaseLines(ctx);
  push(baseText);
  if (baseOverride) {
    for (const line of baseLines) {
      if (line.startsWith("نام کسب‌وکار:") || line.startsWith("کاربر:")) push(line);
    }
  }

  // 2. runtime mode
  push(modeText);

  // 3. system agent
  if (input.agentKey) push(agentText);

  // 4. business type
  if (input.businessType) push(businessTypeText);

  // 5. app context (mode behaviour, grounding rules, retrieval pointer)
  push(appText);

  // 6/7. durable memory
  push(memoryBlock);

  // 8. project context
  push(projectContextLines(ctx).join("\n"));

  // 9. current task
  push(input.taskContext);

  // 10. runtime tool/action catalogue
  push(toolCatalogueLines(ctx).join("\n"));

  const layerSource = (override: PublishedPromptRow | undefined): PreviewLayer["source"] =>
    focus?.draftApplied ? "draft" : override ? "published" : "built_in";
  let previewLayer: PreviewLayer | undefined;
  if (focus) {
    if (focus.scopeKey === baseKey) {
      previewLayer = { scopeKey: baseKey, text: baseText, source: layerSource(baseOverride) };
    } else if (focus.scopeKey === modeKey) {
      previewLayer = { scopeKey: modeKey, text: modeText, source: layerSource(modeOverride) };
    } else if (input.agentKey && focus.scopeKey === agentKey) {
      previewLayer = { scopeKey: agentKey, text: agentText, source: layerSource(agentOverride) };
    } else if (input.businessType && focus.scopeKey === businessTypeKey) {
      previewLayer = { scopeKey: businessTypeKey, text: businessTypeText, source: layerSource(businessTypeOverride) };
    } else if (input.appKey && focus.scopeKey === appKey) {
      previewLayer = { scopeKey: appKey, text: appText, source: layerSource(appOverride) };
    }
  }

  return {
    systemPrompt: sections.join("\n"),
    layers: {
      base: { version: baseOverride?.version ?? null, scopeKey: baseKey },
      mode: { version: modeOverride?.version ?? null, scopeKey: modeKey },
      agent: input.agentKey ? { version: agentOverride?.version ?? null, scopeKey: agentKey } : null,
      businessType: input.businessType && businessTypeKey
        ? { version: businessTypeOverride?.version ?? null, scopeKey: businessTypeKey }
        : null,
      app: input.appKey && appKey ? { version: appOverride?.version ?? null, scopeKey: appKey } : null,
      memoryScopes,
      toolCatalogue: toolCatalogueLines(ctx).length > 0,
    },
    ...(previewLayer ? { previewLayer } : {}),
  };
}

/** Convenience for the memory manager UI: what a scope currently holds. */
export async function countMemoryByScope(businessId: string): Promise<Record<MemoryScope, number>> {
  const { rows } = await query<Record<string, unknown>>(
    `SELECT scope, count(*)::int AS n FROM ai_memory
      WHERE business_id = $1 AND deleted_at IS NULL GROUP BY scope`,
    [businessId],
  );
  const counts: Record<MemoryScope, number> = { platform: 0, tenant: 0, app: 0, project: 0 };
  for (const row of rows) {
    const scope = String(row.scope) as MemoryScope;
    if (scope in counts) counts[scope] = Number(row.n ?? 0);
  }
  return counts;
}
