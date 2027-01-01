import { AI_CHAT_MODES, AI_MODE_HINTS, AI_MODE_LABELS, isAiChatMode, isAiRuntimeMode } from "@/lib/ai-runtime-modes-shared";
import { platformErrorText } from "@/lib/platform-errors";
import { isBusinessId } from "./agent-business-options";
// Type-only: the registry and persistence modules themselves stay on the server.
import type { AgentRegistryOption as RegistryOption, agentAdminRegistry } from "@/lib/ai-agent-admin-registry";
import type { AgentAssignment as Assignment, SystemAgent } from "@/lib/ai-system-agents";

export type { RegistryOption, SystemAgent, Assignment };
export type AgentRegistry = typeof agentAdminRegistry;
export type AgentDraft = Pick<SystemAgent,
  "agentKey" | "name" | "description" | "instructions" | "relevantApps" | "businessTypes" |
  "requiredFeatures" | "requiredPermissions" | "allowedTools" | "allowedActions"
> & { allowedModes: string[]; defaultMode: string | null };

export interface AssignmentDraft {
  agentId: string;
  audience: "industry" | "business";
  businessType: string;
  businessId: string;
  prompt: string;
  appFocus: string;
  requiredPermissions: string[];
  requiredApps: string[];
  requiredFeatures: string[];
  preferredMode: string;
}

export interface Catalogue {
  agents: SystemAgent[];
  assignments: Assignment[];
  registry: AgentRegistry;
}

export interface ApiFailure {
  error?: string;
  message?: string;
  field?: string;
}

export type FieldErrors<T> = Partial<Record<keyof T, string>>;
export type LifecycleAction = "publish" | "retire" | "rollback";

export const ENDPOINT = "/api/platform/ai/agents";
export const STATE_LABELS = { draft: "پیش‌نویس", published: "منتشرشده", retired: "بایگانی" } as const;
export const LIFECYCLE_LABELS = { publish: "انتشار", retire: "بایگانی", rollback: "بازگردانی" } as const;

export const MODE_OPTIONS: RegistryOption[] = AI_CHAT_MODES.map((key) => ({
  key,
  label: AI_MODE_LABELS[key],
  description: AI_MODE_HINTS[key],
  group: "حالت‌های گفتگو",
}));

export const EMPTY_ASSIGNMENT: AssignmentDraft = {
  agentId: "", audience: "industry", businessType: "", businessId: "", prompt: "", appFocus: "all",
  requiredPermissions: [], requiredApps: [], requiredFeatures: [], preferredMode: "",
};

const ERROR_LABELS: Record<string, string> = {
  agent_invalid: "اطلاعات ایجنت معتبر نیست. فیلدها را بررسی کنید.",
  agent_not_found: "این نسخه از ایجنت پیدا نشد. فهرست را دوباره بررسی کنید.",
  agent_key_taken: "ایجنتی با این کلید وجود دارد. همان ایجنت را ویرایش کنید یا کلید دیگری وارد کنید.",
  agent_draft_exists: "این ایجنت پیش‌نویس دارد. برای ادامه، پیش‌نویس موجود را باز کنید.",
  agent_conflict: "این نسخه تغییر کرده است. آخرین نسخه را از فهرست باز و دوباره بررسی کنید.",
  agent_state_conflict: "وضعیت نسخه تغییر کرده است. فهرست را دوباره بررسی کنید.",
  agent_rollback_unavailable: "بازگردانی در حال حاضر ممکن نیست. برای بازگردانی، ایجنت باید نسخهٔ منتشرشدهٔ قبلی داشته باشد.",
  mode_retired: "حالت بازنشسته را حذف کنید و یکی از حالت‌های گفتگو را انتخاب کنید.",
  mode_unknown: "حالت انتخاب‌شده شناخته نشد.",
  assignment_invalid: "اطلاعات تخصیص معتبر نیست.",
  assignment_not_found: "این تخصیص پیدا نشد.",
  id_required: "نسخهٔ ایجنت برای این عملیات مشخص نشده است.",
  action_unknown: "این عملیات شناخته نشد.",
};

export function failureText({ error, message }: ApiFailure): string {
  if (typeof message === "string" && /[\u0600-\u06ff]/u.test(message)) return message;
  return platformErrorText(error, ERROR_LABELS);
}

export function agentDraft(agent: SystemAgent | null): AgentDraft {
  return {
    agentKey: agent?.agentKey ?? "",
    name: agent?.name ?? "",
    description: agent?.description ?? "",
    instructions: agent?.instructions ?? "",
    relevantApps: agent?.relevantApps ?? [],
    businessTypes: agent?.businessTypes ?? [],
    requiredFeatures: agent?.requiredFeatures ?? [],
    requiredPermissions: agent?.requiredPermissions ?? [],
    allowedTools: agent?.allowedTools ?? [],
    allowedActions: agent?.allowedActions ?? [],
    allowedModes: agent?.allowedModes ?? ["auto"],
    defaultMode: agent?.defaultMode ?? null,
  };
}

export function validateAgent(draft: AgentDraft): FieldErrors<AgentDraft> {
  const errors: FieldErrors<AgentDraft> = {};
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/i.test(draft.agentKey.trim())) {
    errors.agentKey = "۲ تا ۶۴ نویسهٔ لاتین وارد کنید. کلید با حرف یا عدد شروع شود و فقط حروف لاتین، عدد، خط تیره و زیرخط داشته باشد.";
  }
  if (!draft.name.trim()) errors.name = "نام ایجنت را وارد کنید.";
  if (draft.allowedActions.length && !draft.instructions.trim()) {
    errors.instructions = "برای ایجنتی با عملیات اجرایی، دستورالعمل لازم است.";
  }
  if (!draft.allowedModes.length) {
    errors.allowedModes = "دست‌کم یک حالت گفتگو را انتخاب کنید.";
  } else if (draft.allowedModes.some((mode) => !isAiChatMode(mode))) {
    errors.allowedModes = "حالت‌های بازنشسته یا ناشناس را از فهرست مجاز حذف کنید.";
  }
  if (draft.defaultMode && !isAiChatMode(draft.defaultMode)) {
    errors.defaultMode = "یک حالت معتبر انتخاب کنید یا حالت پیش‌فرض را پاک کنید.";
  } else if (draft.defaultMode && !draft.allowedModes.includes(draft.defaultMode)) {
    errors.defaultMode = "حالت پیش‌فرض باید در فهرست حالت‌های مجاز باشد.";
  }
  return errors;
}

export function validateAssignment(draft: AssignmentDraft): FieldErrors<AssignmentDraft> {
  const errors: FieldErrors<AssignmentDraft> = {};
  if (!draft.agentId) errors.agentId = "یک ایجنت انتخاب کنید.";
  if (draft.audience === "industry" && !draft.businessType) errors.businessType = "نوع کسب‌وکار را انتخاب کنید.";
  if (draft.audience === "business" && !isBusinessId(draft.businessId.trim())) {
    errors.businessId = "یک کسب‌وکار از فهرست انتخاب کنید.";
  }
  if (!draft.prompt.trim()) errors.prompt = "متن پرسش پیشنهادی را وارد کنید.";
  return errors;
}

export function sameDraft<T extends object>(left: T, right: T): boolean {
  return (Object.keys(left) as (keyof T)[]).every((key) => {
    const a = left[key];
    const b = right[key];
    return Array.isArray(a) && Array.isArray(b)
      ? a.length === b.length && a.every((value) => b.includes(value))
      : a === b;
  });
}

export function stableId(agent: SystemAgent): string {
  return agent.stableId ?? agent.id;
}

export function expectation(agent: SystemAgent) {
  return { id: agent.id, expectedVersion: agent.version, expectedUpdatedAt: agent.updatedAt ?? undefined };
}

export function optionLabel(options: RegistryOption[], key: string) {
  return options.find((option) => option.key === key)?.label ?? key;
}

export function historicalModeLabel(key: string) {
  return isAiRuntimeMode(key) ? AI_MODE_LABELS[key] : `${key} (ناشناس)`;
}
