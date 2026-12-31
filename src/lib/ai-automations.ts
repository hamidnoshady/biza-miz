/**
 * Phase D (unified entity model) — the pure core of the Automation engine.
 *
 * An automation is a free composition an owner assembles themselves:
 *     WHEN  <trigger>      (manual | schedule | event)
 *     IF    <conditions>   (a typed rule document over run-time facts)
 *     THEN  <action>       (one ACTION_CATALOG action + payload)
 *
 * The coworker (ai-coworker.ts) fills a fixed template; an automation lets the
 * owner pick the trigger, the condition and the action independently. What it
 * adds over everything before it is the CONDITION: a typed, deterministic rule
 * document evaluated against facts read from the database at fire time.
 *
 * Everything here is framework-free — no DB, no provider, no `next/*` — so the
 * validation and the evaluator can be unit-tested in isolation and reused by
 * both the HTTP route (on write) and, later, the tick (on fire). Persistence
 * and fact-gathering live in `ai-automations-service.ts`.
 *
 * Two safety properties, mirrored from the coworker and enforced here + in the
 * route:
 *   * `actionType` is validated against the LIVE `ACTION_CATALOG` (minus
 *     coworker-only actions), so an automation opens no new mutation path — it
 *     proposes exactly what the chat could, through the same guarded executor.
 *   * The condition document is validated field-by-field; an unknown field or
 *     operator is rejected, never ignored, so an automation that looks scoped
 *     cannot silently match everything.
 */
import { ACTION_CATALOG, isKnownAction, type ActionType } from "./ai";
import {
  COWORKER_EVENT_KINDS,
  COWORKER_TRIGGER_KINDS,
  isCoworkerEventKind,
  isCoworkerTriggerKind,
  type CoworkerApprovalMode,
  type CoworkerEventKind,
  type CoworkerTriggerKind,
} from "./ai-coworker";

export const MAX_AUTOMATION_NAME = 120;
export const MAX_AUTOMATION_CONDITIONS = 10;
export const MAX_AUTOMATION_CONDITION_VALUES = 20;
export const MAX_AUTOMATION_COOLDOWN_MINUTES = 1_440;
export const DEFAULT_AUTOMATION_EVENT_COOLDOWN_MINUTES = 5;

export function automationCooldownMinutes(value: unknown, triggerKind: unknown): number | null {
  if (value === undefined) {
    return triggerKind === "event" ? DEFAULT_AUTOMATION_EVENT_COOLDOWN_MINUTES : 0;
  }
  const min = triggerKind === "event" ? 1 : 0;
  const max = triggerKind === "manual" ? 0 : MAX_AUTOMATION_COOLDOWN_MINUTES;
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value : null;
}

// The trigger vocabulary is shared with the coworker on purpose (see the
// migration): one tick can drive both later without a schema change.
export const AUTOMATION_TRIGGER_KINDS = COWORKER_TRIGGER_KINDS;
export type AutomationTriggerKind = CoworkerTriggerKind;
export const AUTOMATION_EVENT_KINDS = COWORKER_EVENT_KINDS.filter((kind) =>
  ["shift_open", "shift_close", "day_close"].includes(kind),
) as readonly CoworkerEventKind[];
export type AutomationEventKind = "shift_open" | "shift_close" | "day_close";
export type AutomationApprovalMode = CoworkerApprovalMode;

// ---------------------------------------------------------------------------
// Conditions — a typed rule document over run-time facts
// ---------------------------------------------------------------------------

/**
 * The facts an automation can test. Each is a single non-negative integer Rial
 * amount or a small bounded number, read deterministically from the database at
 * fire time by the service. Kept deliberately small: a condition is a gate, not
 * a query language, and every field here maps to one existing report.
 */
export const AUTOMATION_FIELDS = [
  "receivableTotalRial", // total outstanding A/R (getArAging totals.total)
  "payableTotalRial", // total outstanding A/P (getApAging totals.total)
  "stockValuationRial", // current inventory valuation total
  "lowStockSkuCount", // active inventory items at or below reorder level
  "receivableAgedCustomerCount", // A/R aging: named customers with a 31+ day bucket
  "payableAgedSupplierCount", // A/P aging: named suppliers with a 31+ day bucket
  "openOrderCount", // open and held orders
  "unansweredInquiryCount", // unresolved CRM threads awaiting a delivered reply
  "failedWebsiteSyncCount", // failed and dead-letter website outbox rows
  "weekday", // 0..6, the business-clock weekday convention
  "hour", // 0..23, the business-clock hour at fire time
] as const;
export type AutomationField = (typeof AUTOMATION_FIELDS)[number];

export const AUTOMATION_FIELD_LABELS: Record<AutomationField, string> = {
  receivableTotalRial: "مجموع مطالبات از مشتریان",
  payableTotalRial: "مجموع بدهی به تأمین‌کنندگان",
  stockValuationRial: "ارزش کل موجودی انبار",
  lowStockSkuCount: "تعداد کالاها در آستانهٔ سفارش یا کمتر",
  receivableAgedCustomerCount: "تعداد مشتریان با مطالبات بیش از ۳۰ روز",
  payableAgedSupplierCount: "تعداد تأمین‌کنندگان با بدهی بیش از ۳۰ روز",
  openOrderCount: "تعداد سفارش‌های باز و نگه‌داشته‌شده",
  unansweredInquiryCount: "تعداد گفت‌وگوهای بی‌پاسخ",
  failedWebsiteSyncCount: "تعداد همگام‌سازی‌های ناموفق وب‌سایت",
  weekday: "روز هفته",
  hour: "ساعت",
};

export const AUTOMATION_OPERATORS = ["gte", "lte", "eq", "gt", "lt", "neq", "in", "between"] as const;
export type AutomationOperator = (typeof AUTOMATION_OPERATORS)[number];

type ScalarOperator = Exclude<AutomationOperator, "in" | "between">;
export type AutomationCondition = { field: AutomationField } & (
  | { op: ScalarOperator; value: number }
  | { op: "in"; value: number[] }
  | { op: "between"; value: [number, number] }
);

/** `all` is AND, `any` is OR; an empty document always matches. */
export interface AutomationConditionDoc {
  all?: AutomationCondition[];
  any?: AutomationCondition[];
}

/** Only facts referenced by the document need to be read. */
export type AutomationFacts = Partial<Record<AutomationField, number>>;

export function automationConditionFields(doc: AutomationConditionDoc): Set<AutomationField> {
  return new Set([...(doc.all ?? []), ...(doc.any ?? [])].map(({ field }) => field));
}

// A rule can probe a fact even when its output only exposes a boolean. Keep
// tenant-wide data rules on the owner's side of the cross-branch boundary.
export function isAutomationBusinessFact(field: AutomationField): boolean {
  return field !== "weekday" && field !== "hour";
}

export interface AutomationConditionEvaluation {
  condition: AutomationCondition;
  actual: number | null;
  matched: boolean;
}

export function isAutomationField(value: unknown): value is AutomationField {
  return typeof value === "string" && (AUTOMATION_FIELDS as readonly string[]).includes(value);
}

export function isAutomationOperator(value: unknown): value is AutomationOperator {
  return typeof value === "string" && (AUTOMATION_OPERATORS as readonly string[]).includes(value);
}

function evalOne(condition: AutomationCondition, actual: number | null): boolean {
  if (actual === null) return false;
  switch (condition.op) {
    case "gte":
      return actual >= condition.value;
    case "lte":
      return actual <= condition.value;
    case "eq":
      return actual === condition.value;
    case "gt":
      return actual > condition.value;
    case "lt":
      return actual < condition.value;
    case "neq":
      return actual !== condition.value;
    case "in":
      return condition.value.includes(actual);
    case "between":
      return actual >= condition.value[0] && actual <= condition.value[1];
  }
}

/**
 * Deterministically evaluate a condition document against facts. Empty ⇒ true
 * (the automation fires whenever its trigger does). `all` must all hold; `any`
 * needs at least one; a document with both needs all-of AND any-of.
 */
export function explainAutomationConditions(doc: AutomationConditionDoc, facts: AutomationFacts) {
  function explain(condition: AutomationCondition): AutomationConditionEvaluation {
    const fact = facts[condition.field];
    const actual = typeof fact === "number" && Number.isSafeInteger(fact) ? fact : null;
    return { condition, actual, matched: evalOne(condition, actual) };
  }
  const all = (doc.all ?? []).map(explain);
  const any = (doc.any ?? []).map(explain);
  // A condition whose fact was not read is never matched. OR still passes
  // when another branch holds, exactly as it did before selective reads.
  const conditionsMet = all.every((c) => c.matched) &&
    (any.length === 0 || any.some((c) => c.matched));
  return { all, any, conditionsMet };
}

export function evaluateConditions(doc: AutomationConditionDoc, facts: AutomationFacts): boolean {
  return explainAutomationConditions(doc, facts).conditionsMet;
}

// ---------------------------------------------------------------------------
// Automation definition + validation
// ---------------------------------------------------------------------------

export interface AutomationInput {
  name?: unknown;
  locationId?: unknown;
  projectId?: unknown;
  triggerKind?: unknown;
  eventKind?: unknown;
  scheduleHour?: unknown;
  scheduleWeekday?: unknown;
  conditions?: unknown;
  cooldownMinutes?: unknown;
  actionType?: unknown;
  actionPayload?: unknown;
  approvalMode?: unknown;
  enabled?: unknown;
}

export interface NormalizedAutomation {
  name: string;
  locationId: string | null;
  projectId: string | null;
  triggerKind: AutomationTriggerKind;
  eventKind: AutomationEventKind | null;
  scheduleHour: number | null;
  scheduleWeekday: number | null;
  conditions: AutomationConditionDoc;
  cooldownMinutes: number;
  actionType: ActionType;
  actionPayload: Record<string, unknown>;
  approvalMode: AutomationApprovalMode;
  enabled: boolean;
}

export type AutomationValidation =
  | { ok: true; value: NormalizedAutomation }
  | { ok: false; errors: string[] };

/** The actions an automation may propose — the same boundary a custom agent
 * and the MCP writes draw: the whole catalogue minus the coworker-only ones. */
export function selectableAutomationActions(): ActionType[] {
  return (Object.keys(ACTION_CATALOG) as ActionType[]).filter(
    (type) => !ACTION_CATALOG[type].coworkerOnly,
  );
}

function isConditionObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeConditionList(raw: unknown[], errors: string[]): AutomationCondition[] {
  const out: AutomationCondition[] = [];
  for (const obj of raw) {
    if (!isConditionObject(obj) || Object.keys(obj).length !== 3) {
      errors.push("conditions_invalid");
      continue;
    }
    const { field, op, value } = obj;
    if (!isAutomationField(field)) {
      errors.push(`unknown_field:${String(field)}`);
      continue;
    }
    if (!isAutomationOperator(op)) {
      errors.push(`unknown_operator:${String(op)}`);
      continue;
    }
    const max = field === "weekday" ? 6 : field === "hour" ? 23 : Number.MAX_SAFE_INTEGER;
    // Rial facts historically allowed negative valuation; counts and clock values cannot be negative.
    const min = field.endsWith("Rial") ? -Number.MAX_SAFE_INTEGER : 0;
    function valid(v: unknown): v is number {
      return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
    }
    if (op === "between") {
      if (Array.isArray(value) && value.length === 2 && valid(value[0]) && valid(value[1]) && value[0] <= value[1]) {
        out.push({ field, op, value: [value[0], value[1]] });
        continue;
      }
    } else if (op === "in") {
      if (Array.isArray(value) && value.length > 0 && value.length <= MAX_AUTOMATION_CONDITION_VALUES &&
          Array.from(value).every(valid)) {
        out.push({ field, op, value: [...new Set<number>(value)] });
        continue;
      }
    } else if (valid(value)) {
      out.push({ field, op, value });
      continue;
    }
    errors.push(`invalid_condition_value:${field}`);
  }
  return out;
}

/** Fixed depth: one all/any document, flat conditions and scalar operands or lists. */
export function validateAutomationConditions(raw: unknown):
  | { ok: true; conditions: AutomationConditionDoc }
  | { ok: false; errors: string[] } {
  const doc = raw === undefined ? {} : raw;
  if (!isConditionObject(doc) || Object.keys(doc).some((key) => key !== "all" && key !== "any")) {
    return { ok: false, errors: ["conditions_invalid"] };
  }
  const all = doc.all === undefined ? [] : doc.all;
  const any = doc.any === undefined ? [] : doc.any;
  if (!Array.isArray(all)) return { ok: false, errors: ["conditions_all_invalid"] };
  if (!Array.isArray(any)) return { ok: false, errors: ["conditions_any_invalid"] };
  if (all.length + any.length > MAX_AUTOMATION_CONDITIONS) {
    return { ok: false, errors: ["too_many_conditions"] };
  }
  const errors: string[] = [];
  const allConditions = normalizeConditionList(all, errors);
  const anyConditions = normalizeConditionList(any, errors);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, conditions: {
    ...(allConditions.length ? { all: allConditions } : {}),
    ...(anyConditions.length ? { any: anyConditions } : {}),
  } };
}

export function validateAutomation(input: AutomationInput): AutomationValidation {
  const errors: string[] = [];

  const name = String(input.name ?? "").trim();
  if (!name) errors.push("name_required");
  else if (name.length > MAX_AUTOMATION_NAME) errors.push("name_too_long");

  const triggerKind = input.triggerKind;
  if (!isCoworkerTriggerKind(triggerKind)) errors.push("invalid_trigger");

  let eventKind: AutomationEventKind | null = null;
  let scheduleHour: number | null = null;
  let scheduleWeekday: number | null = null;

  if (triggerKind === "event") {
    const raw = input.eventKind;
    if (!isCoworkerEventKind(raw) || !(AUTOMATION_EVENT_KINDS as readonly string[]).includes(raw)) {
      errors.push("invalid_event_kind");
    } else {
      eventKind = raw as AutomationEventKind;
    }
  } else if (triggerKind === "schedule") {
    const hour = Number(input.scheduleHour);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) errors.push("invalid_schedule_hour");
    else scheduleHour = hour;
    if (input.scheduleWeekday !== undefined && input.scheduleWeekday !== null) {
      const wd = Number(input.scheduleWeekday);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) errors.push("invalid_schedule_weekday");
      else scheduleWeekday = wd;
    }
  }

  const locationId =
    typeof input.locationId === "string" && input.locationId.trim() ? input.locationId.trim() : null;

  // The project this automation serves, if any. Shape-validated here (a string
  // id or nothing); that the id names a real project of THIS business is
  // checked against the DB in the service layer, where the tenant scope lives.
  const projectId =
    typeof input.projectId === "string" && input.projectId.trim() ? input.projectId.trim() : null;

  // Conditions
  const validated = validateAutomationConditions(input.conditions);
  if (!validated.ok) errors.push(...validated.errors);
  const cooldownMinutes = automationCooldownMinutes(input.cooldownMinutes, triggerKind);
  if (cooldownMinutes === null) errors.push("invalid_cooldown");

  // Action
  const actionType = input.actionType;
  const selectableActions = new Set<string>(selectableAutomationActions());
  if (!isKnownAction(actionType) || !selectableActions.has(actionType)) {
    errors.push(`unknown_action:${String(actionType)}`);
  }
  const actionPayload =
    input.actionPayload && typeof input.actionPayload === "object" && !Array.isArray(input.actionPayload)
      ? (input.actionPayload as Record<string, unknown>)
      : {};

  const approvalMode: AutomationApprovalMode = input.approvalMode === "auto" ? "auto" : "ask";
  const enabled = input.enabled === undefined ? true : input.enabled === true;

  if (errors.length > 0 || !validated.ok || cooldownMinutes === null) return { ok: false, errors };
  return {
    ok: true,
    value: {
      name,
      locationId,
      projectId,
      triggerKind: triggerKind as AutomationTriggerKind,
      eventKind,
      scheduleHour,
      scheduleWeekday,
      conditions: validated.conditions,
      cooldownMinutes,
      actionType: actionType as ActionType,
      actionPayload,
      approvalMode,
      enabled,
    },
  };
}

const AUTOMATION_ERROR_MESSAGES: Record<string, string> = {
  name_required: "نام اتوماسیون را وارد کنید.",
  name_too_long: "نام اتوماسیون بیش از حد بلند است.",
  invalid_trigger: "نوع رویداد شروع معتبر نیست.",
  invalid_event_kind: "رویداد کاری انتخاب‌شده معتبر نیست.",
  invalid_schedule_hour: "ساعت زمان‌بندی معتبر نیست.",
  invalid_schedule_weekday: "روز هفتهٔ زمان‌بندی معتبر نیست.",
  conditions_invalid: "ساختار شرط‌ها معتبر نیست.",
  fact_access_required: "ساخت شرط روی داده‌های مالی یا سراسری کسب‌وکار فقط با نقش مالک مجاز است.",
  location_not_found: "شعبهٔ انتخاب‌شده در این کسب‌وکار فعال نیست.",
  automation_changed: "این قاعده تغییر کرده یا دیگر فعال نیست؛ دوباره بارگذاری کنید.",
  invalid_cooldown: "فاصلهٔ اجرا باید بین صفر و ۱۴۴۰ دقیقه و برای رویداد دست‌کم یک دقیقه باشد.",
  cooldown_active: "فاصلهٔ لازم از اجرای قبلی هنوز نگذشته است.",
  too_many_conditions: "تعداد شرط‌ها بیش از حد مجاز است.",
  conditions_all_invalid: "ساختار شرط‌ها معتبر نیست.",
  conditions_any_invalid: "ساختار شرط‌ها معتبر نیست.",
  name_taken: "اتوماسیونی با این نام از قبل وجود دارد.",
  not_found: "اتوماسیون پیدا نشد.",
  project_not_found: "پروژهٔ انتخاب‌شده پیدا نشد.",
  owner_required: "فقط مالک می‌تواند اجرای خودکار را فعال کند.",
};

export function automationErrorMessage(code: string): string {
  if (code.startsWith("unknown_field:")) return "فیلد شرط انتخاب‌شده معتبر نیست.";
  if (code.startsWith("unknown_operator:")) return "عملگر شرط انتخاب‌شده معتبر نیست.";
  if (code.startsWith("invalid_condition_value:")) return "مقدار شرط معتبر نیست.";
  if (code.startsWith("unknown_action:")) return "نوع عملیات انتخاب‌شده معتبر نیست.";
  return AUTOMATION_ERROR_MESSAGES[code] ?? "درخواست نامعتبر است.";
}
