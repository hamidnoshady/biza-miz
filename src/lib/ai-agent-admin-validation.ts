import { agentRegistryKeys } from "./ai-agent-admin-registry";
import { firstRetiredAiRuntimeMode, isAiChatMode } from "./ai-runtime-modes-shared";
import type { AgentSuggestionCard, CreateAgentInput } from "./ai-system-agents";

export const AGENT_VERSION_POLICY_KEY = "_systemAgentVersions";
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MEMORY_SCOPES = new Set(["platform", "tenant", "app", "project"]);
const APP_FOCUSES = new Set(["all", "workspace", ...agentRegistryKeys.apps]);
const TEXT_LIMITS = { name: 120, description: 2_000, icon: 128, instructions: 40_000 } as const;
const MAX_SUGGESTION_CARDS = 16;
const MAX_SUGGESTION_BYTES = 64 * 1024;
const MAX_POLICY_BYTES = 4 * 1024;
const RESERVED_POLICY_KEYS = new Set([AGENT_VERSION_POLICY_KEY, "__proto__", "constructor", "prototype"]);

export type AgentDraftPatch = Partial<Omit<CreateAgentInput, "agentKey" | "createdBy">>;

export class AgentAdminError extends Error {
  constructor(public code: string, public status: number, public field?: string, message?: string) {
    super(message ?? "");
  }
}

export function isAgentId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function normalizeAgentKey(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidAgentKey(value: string): boolean {
  return KEY_PATTERN.test(normalizeAgentKey(value));
}

function invalid(field: string, message: string): never {
  throw new AgentAdminError("agent_invalid", 400, field, message);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateList(value: unknown, field: string, allowed?: ReadonlySet<string>) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    invalid(field, "این فیلد باید فهرستی از کلیدهای معتبر باشد.");
  }
  if (allowed && value.some((entry) => !allowed.has(entry))) {
    invalid(field, "یک یا چند کلید در فهرست ثبت‌شدهٔ سکو وجود ندارد.");
  }
}

function validateMode(value: unknown, field: string) {
  if (value === undefined || value === null) return;
  if (firstRetiredAiRuntimeMode([value])) {
    throw new AgentAdminError("mode_retired", 400, field, "پژوهش عمیق بازنشسته شده است؛ حالت خودکار، سریع یا تفکر عمیق را انتخاب کنید.");
  }
  if (!isAiChatMode(value)) invalid(field, "حالت انتخاب‌شده معتبر نیست.");
}

function validateCard(value: unknown, field?: string): asserts value is Record<string, unknown> & { prompt: string } {
  if (!record(value) || typeof value.prompt !== "string" || !value.prompt.trim() || value.prompt.includes("\0")) {
    invalid(field ?? "prompt", "متن کارت پیشنهاد لازم است.");
  }
  if (value.appFocus !== undefined && (typeof value.appFocus !== "string" || !APP_FOCUSES.has(value.appFocus))) {
    invalid(field ?? "appFocus", "تمرکز برنامهٔ کارت پیشنهاد معتبر نیست.");
  }
  validateList(value.requiredPermissions, field ?? "requiredPermissions", agentRegistryKeys.permissions);
  validateList(value.requiredApps, field ?? "requiredApps", agentRegistryKeys.apps);
  validateList(value.requiredFeatures, field ?? "requiredFeatures", agentRegistryKeys.features);
  validateMode(value.preferredMode, field ?? "preferredMode");
}

function readSuggestionCard(value: unknown): AgentSuggestionCard {
  const field = "suggestionCards";
  if (record(value)) {
    for (const [key, allowed] of Object.entries({
      requiredPermissions: agentRegistryKeys.permissions,
      requiredApps: agentRegistryKeys.apps,
      requiredFeatures: agentRegistryKeys.features,
    })) {
      const entries = value[key];
      if (Array.isArray(entries) && entries.length > allowed.size) invalid(field, "فهرست کلیدهای کارت بیش از حد بزرگ است.");
    }
  }
  validateCard(value, field);
  const { id, prompt, appFocus, preferredMode } = value;
  if (typeof id !== "string" || !id.trim() || id.length > 128 || id.includes("\0")) {
    invalid(field, "شناسهٔ کارت پیشنهاد معتبر نیست.");
  }
  if (prompt.length > 2_000) invalid(field, "متن کارت پیشنهاد بیش از حد طولانی است.");

  // Copy only declared fields. Validation above checks the type and registry of each list.
  const result: AgentSuggestionCard = { id, prompt };
  if (typeof appFocus === "string") result.appFocus = appFocus;
  if (isAiChatMode(preferredMode)) result.preferredMode = preferredMode;
  for (const key of ["requiredPermissions", "requiredApps", "requiredFeatures"] as const) {
    if (value[key] !== undefined) result[key] = [...new Set(value[key] as string[])];
  }
  return result;
}

function validateConfirmationPolicy(policy: unknown): asserts policy is Record<string, unknown> {
  const badPolicy = () => invalid("confirmationPolicy", "اندازه یا ساختار سیاست تأیید معتبر نیست.");
  let keys = 0;
  let nodes = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++nodes > 64 || depth > 3) badPolicy();
    if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
    if (typeof value === "string" && value.length <= MAX_POLICY_BYTES && !value.includes("\0")) return;
    if (Array.isArray(value)) {
      if (value.length > 16) badPolicy();
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    if (record(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      for (const key of Object.keys(value)) {
        if (++keys > 16 || !key.trim() || key.length > 64 || key.includes("\0") || RESERVED_POLICY_KEYS.has(key)) badPolicy();
        visit(value[key], depth + 1);
      }
      return;
    }
    badPolicy();
  };
  if (!record(policy)) badPolicy();
  visit(policy, 0);
  if (Buffer.byteLength(JSON.stringify(policy), "utf8") > MAX_POLICY_BYTES) badPolicy();
}

/** Validate types before narrowing the request; never coerce malformed lists to empty allowlists. */
export function readAgentPatch(body: Record<string, unknown>): AgentDraftPatch {
  const patch: AgentDraftPatch = {};
  for (const field of ["name", "description", "icon", "instructions"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.length > TEXT_LIMITS[field] || value.includes("\0")) {
      invalid(field, "متن این فیلد معتبر نیست یا بیش از حد طولانی است.");
    }
    patch[field] = value;
  }
  if (patch.name !== undefined && !patch.name.trim()) invalid("name", "نام ایجنت لازم است.");
  const lists = {
    relevantApps: agentRegistryKeys.apps,
    businessTypes: agentRegistryKeys.industries,
    requiredPermissions: agentRegistryKeys.permissions,
    allowedTools: agentRegistryKeys.tools,
    allowedActions: agentRegistryKeys.actions,
    requiredFeatures: agentRegistryKeys.features,
    memoryScopes: MEMORY_SCOPES,
  } as const;
  for (const [field, allowed] of Object.entries(lists) as [keyof typeof lists, ReadonlySet<string> | undefined][]) {
    const value = body[field];
    if (value === undefined) continue;
    validateList(value, field, allowed);
    patch[field] = [...new Set(value as string[])];
  }
  if (body.allowedModes !== undefined) {
    validateList(body.allowedModes, "allowedModes");
    const modes = body.allowedModes as string[];
    for (const mode of modes) validateMode(mode, "allowedModes");
    if (!modes.every(isAiChatMode)) invalid("allowedModes", "حالت انتخاب‌شده معتبر نیست.");
    patch.allowedModes = [...new Set(modes)];
  }
  if (body.defaultMode !== undefined) {
    validateMode(body.defaultMode, "defaultMode");
    if (body.defaultMode !== null && !isAiChatMode(body.defaultMode)) invalid("defaultMode", "حالت انتخاب‌شده معتبر نیست.");
    patch.defaultMode = body.defaultMode;
  }
  if (body.suggestionCards !== undefined) {
    if (!Array.isArray(body.suggestionCards) || body.suggestionCards.length > MAX_SUGGESTION_CARDS) {
      invalid("suggestionCards", "حداکثر ۱۶ کارت پیشنهاد قابل ثبت است.");
    }
    const cards = Array.from(body.suggestionCards, readSuggestionCard);
    if (Buffer.byteLength(JSON.stringify(cards), "utf8") > MAX_SUGGESTION_BYTES) {
      invalid("suggestionCards", "اندازهٔ کارت‌های پیشنهاد بیش از حد مجاز است.");
    }
    patch.suggestionCards = cards;
  }
  if (body.confirmationPolicy !== undefined) {
    validateConfirmationPolicy(body.confirmationPolicy);
    patch.confirmationPolicy = body.confirmationPolicy;
  }
  return patch;
}

/** Also runs in the store, including on publish and rollback of older configurations. */
export function assertAgentInput(input: CreateAgentInput): AgentDraftPatch {
  if (typeof input.agentKey !== "string" || !isValidAgentKey(input.agentKey)) {
    invalid("agentKey", "کلید ایجنت باید انگلیسی، ۲ تا ۶۴ نویسه و با حرف یا عدد شروع شود.");
  }
  if (typeof input.name !== "string" || !input.name.trim()) invalid("name", "نام ایجنت لازم است.");
  const patch = readAgentPatch({ ...input });
  if (patch.allowedActions?.length && !patch.instructions?.trim()) {
    invalid("instructions", "ایجنتی که اجازهٔ عملیات اجرایی دارد باید دستورالعمل داشته باشد.");
  }
  const modes = patch.allowedModes?.length ? patch.allowedModes : ["auto"];
  if (patch.defaultMode && !modes.includes(patch.defaultMode)) {
    invalid("defaultMode", "حالت پیش‌فرض باید یکی از حالت‌های مجاز باشد.");
  }
  return patch;
}

export function assertAgentAssignment(input: Record<string, unknown>): void {
  if (!isAgentId(input.agentId)) invalid("agentId", "یک ایجنت معتبر انتخاب کنید.");
  if (input.businessId != null && !isAgentId(input.businessId)) invalid("businessId", "شناسهٔ کسب‌وکار معتبر نیست.");
  if (input.businessType != null && (typeof input.businessType !== "string" || !agentRegistryKeys.industries.has(input.businessType))) {
    invalid("businessType", "نوع کسب‌وکار را از فهرست انتخاب کنید.");
  }
  if (!input.businessId && !input.businessType) invalid("businessType", "مخاطبِ پیشنهاد را مشخص کنید.");
  validateCard(input);
}
