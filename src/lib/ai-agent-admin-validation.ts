import { agentRegistryKeys } from "./ai-agent-admin-registry";
import { firstRetiredAiRuntimeMode, isAiChatMode } from "./ai-runtime-modes-shared";
import type { CreateAgentInput } from "./ai-system-agents";

export const AGENT_VERSION_POLICY_KEY = "_systemAgentVersions";
const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MEMORY_SCOPES = new Set(["platform", "tenant", "app", "project"]);
const APP_FOCUSES = new Set(["all", "workspace", ...agentRegistryKeys.apps]);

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

function validateCard(value: unknown, field?: string) {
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

/** Validate types before narrowing the request; never coerce malformed lists to empty allowlists. */
export function readAgentPatch(body: Record<string, unknown>): AgentDraftPatch {
  const patch: AgentDraftPatch = {};
  for (const field of ["name", "description", "icon", "instructions"] as const) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.includes("\0")) invalid(field, "متن این فیلد معتبر نیست.");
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
    if (!Array.isArray(body.suggestionCards)) invalid("suggestionCards", "فهرست کارت‌های پیشنهاد معتبر نیست.");
    for (const card of body.suggestionCards) {
      validateCard(card, "suggestionCards");
      if (!record(card) || typeof card.id !== "string" || !card.id.trim()) {
        invalid("suggestionCards", "شناسهٔ کارت پیشنهاد لازم است.");
      }
    }
    patch.suggestionCards = body.suggestionCards;
  }
  if (body.confirmationPolicy !== undefined) {
    if (!record(body.confirmationPolicy) || Object.hasOwn(body.confirmationPolicy, AGENT_VERSION_POLICY_KEY)) {
      invalid("confirmationPolicy", "سیاست تأیید معتبر نیست.");
    }
    patch.confirmationPolicy = body.confirmationPolicy;
  }
  return patch;
}

/** Also runs in the store, including on publish and rollback of older configurations. */
export function assertAgentInput(input: CreateAgentInput): void {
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
