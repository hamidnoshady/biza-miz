/**
 * GitHub #1586 — the one typed field schema the `/setup` wizard forms and the
 * inline setup assistant share.
 *
 * Framework-free and client-safe on purpose: forms import it to render/validate
 * inputs, the draft API imports it to sanitize manual/AI writes, and the
 * assistant's prompt/tool schema is generated from it. The model never invents
 * a field id, option, endpoint or permission — only ids present here survive
 * `sanitizeSetupFieldPatch`.
 */
import { toLatinDigits } from "./digits";
import { AEC_OPERATING_PROFILES, AEC_OPERATING_PROFILE_DEFS, AEC_SPECIALTIES, AEC_SPECIALTY_LABELS } from "./aec";
import { SETUP_CREATABLE_ROLES, isPasswordRole } from "./roles";
import type { Role } from "./auth-edge";
import { roleLabel } from "./role-labels";
import { isValidPin } from "./pin-policy";
import type { WizardStep } from "./wizard-steps";

export type SetupFieldKind =
  | "text"
  | "email"
  | "phone"
  | "number"
  | "select"
  | "multiselect"
  | "boolean"
  | "time";

export type SetupFieldSource = "manual" | "ai" | "upload";

export interface SetupFieldMeta {
  source: SetupFieldSource;
  updatedAt: string;
  updatedBy?: string | null;
  sensitive?: boolean;
  needsReview?: boolean;
}

export interface SetupFieldOption {
  value: string;
  label: string;
}

export interface SetupFieldDef {
  id: string;
  label: string;
  /** The single Persian question the assistant asks when this field is missing. */
  question: string;
  kind: SetupFieldKind;
  required?: boolean;
  requiredWhen?: (values: Record<string, unknown>, context: SetupSchemaContext) => boolean;
  /** Whether the assistant may ask this question (default: required fields only). */
  ask?: boolean;
  askWhen?: (values: Record<string, unknown>, context: SetupSchemaContext) => boolean;
  /** Sensitive fields are masked in model context and flagged for review. */
  sensitive?: boolean;
  /** False for credentials that are never persisted or AI-filled. */
  persist?: boolean;
  /** Defaults to true except for non-persisted credentials. */
  aiFillable?: boolean;
  maxLength?: number;
  min?: number;
  max?: number;
  integer?: boolean;
  options?: readonly SetupFieldOption[];
  /** Runtime options (e.g. selectable apps read from the catalog). */
  optionsKey?: string;
  /** Empty multiselect is a valid explicit choice (e.g. zero apps). */
  allowEmptyList?: boolean;
}

export interface SetupSchemaContext {
  industry?: string | null;
  /** Runtime allow-lists supplied by the server/route, keyed by field optionsKey. */
  optionOverrides?: Record<string, readonly SetupFieldOption[]>;
}

export interface SetupFieldSchema {
  step: string;
  title: string;
  fields: readonly SetupFieldDef[];
  /** Optional cross-field validation returning field → Persian error code. */
  validate?: (
    values: Record<string, unknown>,
    context: SetupSchemaContext,
  ) => Record<string, string>;
}

export interface SetupFieldError {
  field: string;
  code: string;
}

export interface SanitizedSetupPatch {
  accepted: Record<string, unknown>;
  rejected: SetupFieldError[];
  needsReview: string[];
}

const APP_OPTIONS: readonly SetupFieldOption[] = [
  { value: "accounting", label: "حسابداری" },
  { value: "growth", label: "رشد و بازاریابی" },
  { value: "crm", label: "مدیریت مشتریان" },
  { value: "website", label: "مدیریت وب‌سایت" },
];

const BUSINESS_SCHEMA: SetupFieldSchema = {
  step: "business",
  title: "اطلاعات کسب‌وکار",
  fields: [
    {
      id: "businessName",
      label: "نام کسب‌وکار",
      question: "نام کسب‌وکار شما چیست؟",
      kind: "text",
      required: true,
      maxLength: 200,
    },
    {
      id: "locationName",
      label: "نام شعبهٔ اول",
      question: "نام شعبهٔ اول چه باشد؟",
      kind: "text",
      required: true,
      maxLength: 200,
    },
    {
      id: "address",
      label: "نشانی",
      question: "نشانی اصلی کسب‌وکار چیست؟",
      kind: "text",
      sensitive: true,
      maxLength: 500,
    },
    {
      id: "phone",
      label: "تلفن",
      question: "شمارهٔ تلفن تماس چیست؟",
      kind: "phone",
      sensitive: true,
      maxLength: 32,
    },
    {
      id: "legalName",
      label: "نام حقوقی",
      question: "نام حقوقی کسب‌وکار (اگر با نام نمایشی متفاوت است) چیست؟",
      kind: "text",
      maxLength: 200,
    },
    {
      id: "taxId",
      label: "شناسهٔ مالیاتی",
      question: "شناسهٔ مالیاتی کسب‌وکار چیست؟",
      kind: "text",
      sensitive: true,
      maxLength: 50,
    },
    {
      id: "email",
      label: "ایمیل",
      question: "ایمیل تماس کسب‌وکار چیست؟",
      kind: "email",
      sensitive: true,
      maxLength: 200,
    },
    {
      id: "website",
      label: "وب‌سایت",
      question: "نشانی وب‌سایت کسب‌وکار چیست؟",
      kind: "text",
      maxLength: 300,
    },
    {
      id: "currencyDisplay",
      label: "نمایش مبالغ",
      question: "مبالغ به تومان نمایش داده شوند یا ریال؟",
      kind: "select",
      required: true,
      options: [
        { value: "toman", label: "تومان" },
        { value: "rial", label: "ریال" },
      ],
    },
  ],
};

const COSTING_SCHEMA: SetupFieldSchema = {
  step: "costing",
  title: "روش قیمت‌گذاری موجودی",
  fields: [
    {
      id: "system",
      label: "سیستم نگهداری موجودی",
      question: "سیستم نگهداری موجودی دائمی باشد یا ادواری؟",
      kind: "select",
      required: true,
      options: [
        { value: "perpetual", label: "دائمی (Perpetual)" },
        { value: "periodic", label: "ادواری (Periodic)" },
      ],
    },
    {
      id: "method",
      label: "روش قیمت‌گذاری",
      question: "روش قیمت‌گذاری موجودی کدام باشد: FIFO، LIFO یا میانگین موزون؟",
      kind: "select",
      required: true,
      options: [
        { value: "fifo", label: "اولین صادره از اولین وارده (FIFO)" },
        { value: "lifo", label: "اولین صادره از آخرین وارده (LIFO)" },
        { value: "weighted_average", label: "میانگین موزون" },
      ],
    },
  ],
};

const TAX_SCHEMA: SetupFieldSchema = {
  step: "tax",
  title: "تنظیم مالیات",
  fields: [
    {
      id: "defaultRate",
      label: "نرخ پیش‌فرض مالیات (٪)",
      question: "نرخ پیش‌فرض مالیات بر ارزش افزوده چند درصد است؟ (اگر مشمول نیستید ۰)",
      kind: "number",
      required: true,
      min: 0,
      max: 100,
    },
  ],
};

const APPS_SCHEMA: SetupFieldSchema = {
  step: "apps",
  title: "انتخاب برنامه‌های کسب‌وکار",
  fields: [
    {
      id: "selectedApps",
      label: "برنامه‌های انتخاب‌شده",
      question: "کدام برنامه‌های بیزامیز را برای این کسب‌وکار لازم دارید؟",
      kind: "multiselect",
      required: true,
      options: APP_OPTIONS,
      optionsKey: "apps",
      allowEmptyList: true,
    },
  ],
};

const USERS_SCHEMA: SetupFieldSchema = {
  step: "users",
  title: "نقش‌ها و کاربران",
  fields: [
    {
      id: "role",
      label: "نقش",
      question: "نقش این کاربر چیست؟ (مدیر، حسابدار، صندوق‌دار، گارسون یا آشپزخانه)",
      kind: "select",
      required: true,
      options: SETUP_CREATABLE_ROLES.map((role) => ({ value: role, label: roleLabel(role) })),
    },
    {
      id: "fullName",
      label: "نام و نام خانوادگی",
      question: "نام و نام خانوادگی این کاربر چیست؟",
      kind: "text",
      required: true,
      maxLength: 200,
    },
    {
      id: "phone",
      label: "شمارهٔ موبایل",
      question: "شمارهٔ موبایل این کاربر (اختیاری) چیست؟",
      kind: "phone",
      sensitive: true,
      maxLength: 32,
      ask: true,
    },
    {
      id: "email",
      label: "ایمیل",
      question: "ایمیل ورود این کاربر چیست؟",
      kind: "email",
      sensitive: true,
      maxLength: 200,
      requiredWhen: (values) => {
        const role = typeof values.role === "string" ? (values.role as Role) : null;
        return role ? isPasswordRole(role) : false;
      },
    },
    {
      id: "password",
      label: "گذرواژه",
      question: "گذرواژه را خودتان در فرم وارد کنید؛ دستیار آن را نمی‌پرسد و ذخیره نمی‌کند.",
      kind: "text",
      requiredWhen: (values) => {
        const role = typeof values.role === "string" ? (values.role as Role) : null;
        return role ? isPasswordRole(role) : false;
      },
      sensitive: true,
      persist: false,
      aiFillable: false,
      ask: false,
    },
    {
      id: "pin",
      label: "پین",
      question: "پین را خودتان در فرم وارد کنید؛ دستیار آن را نمی‌پرسد و ذخیره نمی‌کند.",
      kind: "text",
      requiredWhen: (values) => {
        const role = typeof values.role === "string" ? (values.role as Role) : null;
        return role ? !isPasswordRole(role) : false;
      },
      sensitive: true,
      persist: false,
      aiFillable: false,
      ask: false,
    },
  ],
  validate: (values) => {
    const errors: Record<string, string> = {};
    const role = typeof values.role === "string" ? (values.role as Role) : null;
    if (!role || !SETUP_CREATABLE_ROLES.includes(role)) {
      errors.role = "invalid_role";
      return errors;
    }
    const email = typeof values.email === "string" ? values.email : "";
    const password = typeof values.password === "string" ? values.password : "";
    if (isPasswordRole(role)) {
      if (!email) errors.email = "required";
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = "invalid_email";
      if (password.length < 8) errors.password = "weak_password";
      // A PIN left over from a previous role choice must not silently persist.
      if (values.pin !== undefined) errors.pin = "not_applicable";
    } else {
      const pin = toLatinDigits(typeof values.pin === "string" ? values.pin : "");
      if (!isValidPin(pin)) errors.pin = "invalid_pin";
      if (email) errors.email = "not_applicable";
      if (password) errors.password = "not_applicable";
    }
    return errors;
  },
};

const BACKUP_SCHEMA: SetupFieldSchema = {
  step: "backup",
  title: "مقصد پشتیبان‌گیری",
  fields: [
    {
      id: "enabled",
      label: "پشتیبان‌گیری خودکار شبانه فعال باشد",
      question: "پشتیبان‌گیری خودکار شبانه فعال باشد؟",
      kind: "boolean",
      required: true,
    },
    {
      id: "directory",
      label: "پوشهٔ مقصد",
      question: "پوشهٔ مقصد نسخه‌های پشتیبان کجا باشد؟",
      kind: "text",
      maxLength: 500,
      ask: true,
      askWhen: (values) => values.enabled !== false,
    },
    {
      id: "secondaryDirectory",
      label: "پوشهٔ دوم (اختیاری)",
      question: "پوشهٔ دوم روی درایو دیگر چیست؟ (اختیاری)",
      kind: "text",
      maxLength: 500,
    },
    {
      id: "anchorTime",
      label: "ساعت اجرا",
      question: "پشتیبان‌گیری هر شب چه ساعتی اجرا شود؟",
      kind: "time",
      required: true,
    },
    {
      id: "localRetention",
      label: "تعداد نسخه‌های نگهداری‌شده",
      question: "چند نسخهٔ پشتیبان نگه داشته شود؟",
      kind: "number",
      required: true,
      integer: true,
      min: 1,
      max: 365,
    },
  ],
};

const AEC_PROFILE_SCHEMA: SetupFieldSchema = {
  step: "aec_profile",
  title: "پروفایل کسب‌وکار",
  fields: [
    {
      id: "operatingProfile",
      label: "پروفایل کسب‌وکار",
      question: "شکل کسب‌وکار شما کدام است؟ (دفتر معماری، پیمانکار، مشاور و ناظر، …)",
      kind: "select",
      required: true,
      options: AEC_OPERATING_PROFILES.map((profile) => ({
        value: profile,
        label: AEC_OPERATING_PROFILE_DEFS[profile].label,
      })),
    },
    {
      id: "specialties",
      label: "تخصص‌ها (اختیاری)",
      question: "چه تخصص‌هایی دارید؟ (اختیاری)",
      kind: "multiselect",
      options: AEC_SPECIALTIES.map((key) => ({
        value: key,
        label: AEC_SPECIALTY_LABELS[key] ?? key,
      })),
      allowEmptyList: true,
    },
  ],
};

const SCHEMAS: Partial<Record<WizardStep, SetupFieldSchema>> = {
  business: BUSINESS_SCHEMA,
  costing: COSTING_SCHEMA,
  tax: TAX_SCHEMA,
  apps: APPS_SCHEMA,
  users: USERS_SCHEMA,
  backup: BACKUP_SCHEMA,
  aec_profile: AEC_PROFILE_SCHEMA,
};

export function getSetupFieldSchema(
  step: string | null | undefined,
): SetupFieldSchema | null {
  if (!step) return null;
  return SCHEMAS[step as WizardStep] ?? null;
}

export function setupFieldSchemaSteps(): WizardStep[] {
  return Object.keys(SCHEMAS) as WizardStep[];
}

export function schemaField(schema: SetupFieldSchema, id: string): SetupFieldDef | null {
  return schema.fields.find((field) => field.id === id) ?? null;
}

/** Options for a field under a context: runtime override, else static options. */
export function optionsForField(
  field: SetupFieldDef,
  context: SetupSchemaContext = {},
): readonly SetupFieldOption[] {
  if (field.optionsKey && context.optionOverrides?.[field.optionsKey]) {
    return context.optionOverrides[field.optionsKey]!;
  }
  return field.options ?? [];
}

export interface NormalizedFieldResult {
  ok: true;
  value: unknown;
}

export interface FieldErrorResult {
  ok: false;
  code: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(raw: string): string {
  return raw.trim();
}

function normalizeNumber(raw: unknown, field: SetupFieldDef): NormalizedFieldResult | FieldErrorResult {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, code: "invalid_number" };
    return checkNumberBounds(raw, field);
  }
  if (typeof raw !== "string") return { ok: false, code: "invalid_number" };
  const latin = toLatinDigits(raw)
    .replace(/[٫]/g, ".")
    .replace(/[,٬\s]/g, "")
    .trim();
  if (!latin) return { ok: false, code: "invalid_number" };
  if (!/^-?\d+(?:\.\d+)?$/.test(latin)) return { ok: false, code: "invalid_number" };
  const value = Number(latin);
  if (!Number.isFinite(value)) return { ok: false, code: "invalid_number" };
  return checkNumberBounds(value, field);
}

function checkNumberBounds(value: number, field: SetupFieldDef): NormalizedFieldResult | FieldErrorResult {
  if (field.integer && !Number.isInteger(value)) return { ok: false, code: "invalid_number" };
  if (field.min !== undefined && value < field.min) return { ok: false, code: "out_of_range" };
  if (field.max !== undefined && value > field.max) return { ok: false, code: "out_of_range" };
  return { ok: true, value };
}

function normalizePhone(raw: unknown): NormalizedFieldResult | FieldErrorResult {
  if (typeof raw !== "string" && typeof raw !== "number") return { ok: false, code: "invalid_phone" };
  const latin = toLatinDigits(String(raw)).replace(/[\s\-()]/g, "").trim();
  if (!latin) return { ok: true, value: undefined };
  if (!/^\+?\d{6,15}$/.test(latin)) return { ok: false, code: "invalid_phone" };
  return { ok: true, value: latin };
}

function normalizeBoolean(raw: unknown): NormalizedFieldResult | FieldErrorResult {
  if (typeof raw === "boolean") return { ok: true, value: raw };
  if (typeof raw === "number" && (raw === 0 || raw === 1)) return { ok: true, value: raw === 1 };
  if (typeof raw === "string") {
    const value = toLatinDigits(raw).trim().toLowerCase();
    if (["true", "1", "yes", "بله", "فعال", "روشن"].includes(value)) return { ok: true, value: true };
    if (["false", "0", "no", "خیر", "غیرفعال", "خاموش"].includes(value)) return { ok: true, value: false };
  }
  return { ok: false, code: "invalid_boolean" };
}

function normalizeTime(raw: unknown): NormalizedFieldResult | FieldErrorResult {
  if (typeof raw !== "string") return { ok: false, code: "invalid_time" };
  const value = toLatinDigits(raw).trim();
  const match = /^(\d{1,2}):(\d{1,2})$/.exec(value);
  if (!match) return { ok: false, code: "invalid_time" };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return { ok: false, code: "invalid_time" };
  return { ok: true, value: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}` };
}

/**
 * Normalizes one raw field value against its schema definition. This is the one
 * parser used by manual drafts, AI patches and tests — no caller hand-parses a
 * value into a different shape.
 */
export function normalizeSetupFieldValue(
  field: SetupFieldDef,
  raw: unknown,
  context: SetupSchemaContext = {},
): NormalizedFieldResult | FieldErrorResult {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };

  switch (field.kind) {
    case "boolean":
      return normalizeBoolean(raw);
    case "number":
      return normalizeNumber(raw, field);
    case "time":
      return normalizeTime(raw);
    case "phone":
      return normalizePhone(raw);
    case "email": {
      if (typeof raw !== "string") return { ok: false, code: "invalid_email" };
      const value = raw.trim().toLowerCase();
      if (!value) return { ok: true, value: undefined };
      if (value.length > (field.maxLength ?? 200) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        return { ok: false, code: "invalid_email" };
      }
      return { ok: true, value };
    }
    case "select": {
      if (typeof raw !== "string" && typeof raw !== "number") return { ok: false, code: "invalid_option" };
      const value = String(raw).trim();
      if (!value) return { ok: true, value: undefined };
      const options = optionsForField(field, context);
      if (options.length > 0 && !options.some((option) => option.value === value)) {
        return { ok: false, code: "invalid_option" };
      }
      return { ok: true, value };
    }
    case "multiselect": {
      const list = Array.isArray(raw) ? raw : typeof raw === "string" && raw.trim() ? [raw] : [];
      if (!Array.isArray(raw) && typeof raw !== "string") return { ok: false, code: "invalid_option" };
      const options = optionsForField(field, context);
      const values: string[] = [];
      for (const item of list) {
        if (typeof item !== "string") return { ok: false, code: "invalid_option" };
        const value = item.trim();
        if (!value) continue;
        if (options.length > 0 && !options.some((option) => option.value === value)) {
          return { ok: false, code: "invalid_option" };
        }
        if (!values.includes(value)) values.push(value);
      }
      if (!field.allowEmptyList && values.length === 0) return { ok: false, code: "required" };
      // Keep the option catalogue's order for a deterministic draft.
      if (options.length > 0) {
        values.sort(
          (a, b) =>
            options.findIndex((option) => option.value === a) -
            options.findIndex((option) => option.value === b),
        );
      }
      return { ok: true, value: values };
    }
    case "text":
    default: {
      if (typeof raw !== "string" && typeof raw !== "number") return { ok: false, code: "invalid_text" };
      const value = cleanText(String(raw));
      if (!value) return { ok: true, value: undefined };
      if (field.maxLength && value.length > field.maxLength) return { ok: false, code: "field_too_long" };
      return { ok: true, value };
    }
  }
}

export function isFieldRequired(
  field: SetupFieldDef,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): boolean {
  if (field.required) return true;
  return Boolean(field.requiredWhen?.(values, context));
}

/**
 * Validates a complete value set against every field plus the schema's
 * cross-field rule. Returns normalized values only when valid.
 */
export function validateSetupValues(
  schema: SetupFieldSchema,
  rawValues: Record<string, unknown>,
  context: SetupSchemaContext = {},
): {
  ok: boolean;
  values: Record<string, unknown>;
  errors: Record<string, string>;
} {
  const values: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of schema.fields) {
    const raw = rawValues[field.id];
    const normalized = normalizeSetupFieldValue(field, raw, context);
    if (!normalized.ok) {
      errors[field.id] = normalized.code;
      continue;
    }
    if (normalized.value === undefined) {
      if (isFieldRequired(field, rawValues, context)) errors[field.id] = "required";
      else continue;
    } else {
      values[field.id] = normalized.value;
    }
  }
  const cross = schema.validate?.(values, context) ?? {};
  for (const [field, code] of Object.entries(cross)) {
    if (!errors[field]) errors[field] = code;
  }
  return { ok: Object.keys(errors).length === 0, values, errors };
}

/** Fields whose value is missing or fails validation, in schema order. */
export function missingSetupFields(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): SetupFieldError[] {
  const result = validateSetupValues(schema, values, context);
  return Object.entries(result.errors).map(([field, code]) => ({ field, code }));
}

export function setupStepComplete(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): boolean {
  return validateSetupValues(schema, values, context).ok;
}

/**
 * The single next question for the inline assistant: the first missing field
 * that the assistant is allowed to ask about. Credentials (aiFillable:false)
 * are never asked conversationally — the form asks for them directly.
 */
export function nextSetupQuestion(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): { field: SetupFieldDef; question: string } | null {
  const errors = validateSetupValues(schema, values, context);
  for (const field of schema.fields) {
    if (field.aiFillable === false) continue;
    if (errors.errors[field.id] === undefined) continue;
    const ask =
      field.ask === true ||
      (field.ask === undefined && isFieldRequired(field, values, context)) ||
      Boolean(field.askWhen?.(values, context));
    if (!ask) continue;
    return { field, question: field.question };
  }
  return null;
}

export function hasAskableMissingField(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): SetupFieldDef | null {
  return nextSetupQuestion(schema, values, context)?.field ?? null;
}

/**
 * Server-side sanitizer for a model-proposed field patch. The model's output
 * is untrusted input: unknown ids, non-AI-fillable credentials, out-of-list
 * options and over-long values are all rejected individually while valid
 * fields still apply. Nothing here mutates the draft.
 */
export function sanitizeSetupFieldPatch(
  schema: SetupFieldSchema,
  rawPatch: unknown,
  context: SetupSchemaContext = {},
): SanitizedSetupPatch {
  const accepted: Record<string, unknown> = {};
  const rejected: SetupFieldError[] = [];
  const needsReview: string[] = [];
  if (!isPlainObject(rawPatch)) {
    return { accepted, rejected: [{ field: "*", code: "invalid_patch" }], needsReview };
  }
  const entries = Object.entries(rawPatch);
  if (entries.length > 24) {
    return { accepted, rejected: [{ field: "*", code: "patch_too_large" }], needsReview };
  }
  for (const [key, raw] of entries) {
    const field = schemaField(schema, key);
    if (!field) {
      rejected.push({ field: key, code: "unknown_field" });
      continue;
    }
    if (field.aiFillable === false) {
      rejected.push({ field: key, code: "ai_not_allowed" });
      continue;
    }
    if (field.persist === false) {
      rejected.push({ field: key, code: "not_persisted" });
      continue;
    }
    const normalized = normalizeSetupFieldValue(field, raw, context);
    if (!normalized.ok) {
      rejected.push({ field: key, code: normalized.code });
      continue;
    }
    if (normalized.value === undefined) {
      // Clearing an optional field is a valid patch; a required field is
      // refused rather than silently blanked.
      if (field.required) {
        rejected.push({ field: key, code: "required" });
        continue;
      }
      accepted[key] = null;
      continue;
    }
    accepted[key] = normalized.value;
    if (field.sensitive) needsReview.push(key);
  }
  return { accepted, rejected, needsReview };
}

/** Values safe to hand the model: secrets/credentials never leave the server. */
export function modelSafeSetupValues(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const field of schema.fields) {
    const raw = values[field.id];
    if (raw === undefined || raw === null || raw === "") continue;
    if (field.persist === false || field.aiFillable === false) continue;
    if (field.sensitive) {
      const normalized = normalizeSetupFieldValue(field, raw, context);
      if (normalized.ok && normalized.value !== undefined) safe[field.id] = "[ثبت شده]";
      continue;
    }
    safe[field.id] = raw;
  }
  return safe;
}

/** Prompt fragment describing the exact fields/options/current state. */
export function setupSchemaPromptLines(
  schema: SetupFieldSchema,
  values: Record<string, unknown>,
  context: SetupSchemaContext = {},
): string[] {
  const lines = [
    `فهرست فیلدهای مجاز مرحلهٔ «${schema.title}» (فقط از همین شناسه‌ها و گزینه‌ها استفاده کن؛ هیچ فیلد دیگری نساز):`,
  ];
  const safe = modelSafeSetupValues(schema, values, context);
  for (const field of schema.fields) {
    const options = optionsForField(field, context);
    const optionText = options.length
      ? ` گزینه‌ها: ${options.map((option) => `${option.value}=${option.label}`).join("، ")}`
      : "";
    const required = isFieldRequired(field, values, context) ? "الزامی" : "اختیاری";
    const aiFillable = field.aiFillable === false ? "｜فقط دستی؛ هرگز از کاربر نپرس و پیشنهاد نده" : "";
    const state =
      field.id in safe
        ? `｜مقدار کنونی: ${JSON.stringify(safe[field.id])}`
        : "｜خالی";
    lines.push(
      `- ${field.id}: ${field.label} (${field.kind}، ${required})${optionText}${aiFillable}${state}`,
    );
  }
  const next = nextSetupQuestion(schema, values, context);
  if (next) {
    lines.push(`پرسش بعدی پیشنهادی: «${next.question}»`);
  } else if (setupStepComplete(schema, values, context)) {
    lines.push("همهٔ اطلاعات الزامی این مرحله کامل است؛ از کاربر بخواه فرم را بررسی و با دکمهٔ تأیید ذخیره کند.");
  } else {
    lines.push("فیلدهای باقی‌مانده فقط باید دستی در فرم پر شوند؛ آن‌ها را از طریق ابزار پیشنهاد نده.");
  }
  return lines;
}

/** Merge an accepted patch into a draft with provenance; unchanged fields keep theirs. */
export function mergeSetupPatch(
  schema: SetupFieldSchema,
  currentValues: Record<string, unknown>,
  currentMeta: Record<string, SetupFieldMeta>,
  accepted: Record<string, unknown>,
  source: SetupFieldSource,
  actorUserId: string | null,
  now = new Date().toISOString(),
): {
  values: Record<string, unknown>;
  fieldMeta: Record<string, SetupFieldMeta>;
} {
  const values: Record<string, unknown> = { ...currentValues };
  const fieldMeta: Record<string, SetupFieldMeta> = { ...currentMeta };
  for (const [id, value] of Object.entries(accepted)) {
    const field = schemaField(schema, id);
    if (!field || field.persist === false) continue;
    if (value === null || value === undefined) delete values[id];
    else values[id] = value;
    fieldMeta[id] = {
      source,
      updatedAt: now,
      updatedBy: actorUserId,
      ...(field.sensitive ? { sensitive: true, needsReview: true } : {}),
    };
  }
  return { values, fieldMeta };
}

/** Only persistable schema fields may ever be written to a draft row. */
export function pickPersistableValues(
  schema: SetupFieldSchema,
  raw: Record<string, unknown>,
  context: SetupSchemaContext = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(raw)) {
    const field = schemaField(schema, id);
    if (!field || field.persist === false) continue;
    const normalized = normalizeSetupFieldValue(field, value, context);
    if (normalized.ok && normalized.value !== undefined) out[id] = normalized.value;
  }
  return out;
}

export function appOptionOverrides(
  cards: readonly { key: string; label: string; selectable?: boolean }[],
): Record<string, readonly SetupFieldOption[]> {
  return {
    apps: cards
      .filter((card) => card.selectable !== false)
      .map((card) => ({ value: card.key, label: card.label })),
  };
}

/**
 * Build the wizard-field schema for one service-activation wizard step
 * (`business_service_wizard_state`'s per-app questions). Keeps the AI/build
 * step aligned with the exact fields that screen renders rather than inventing
 * a second question list.
 */
export function schemaForServiceWizardStep(step: {
  key: string;
  title: string;
  description: string;
  fields: readonly {
    key: string;
    label: string;
    kind: "text" | "number" | "select";
    hint?: string;
    required?: boolean;
    maxLength?: number;
    options?: readonly { value: string; label: string }[];
  }[];
}): SetupFieldSchema {
  return {
    step: "app_setup",
    title: step.title,
    fields: step.fields.map((field) => ({
      id: field.key,
      label: field.label,
      question: `${field.label} چیست؟${field.hint ? ` (${field.hint})` : ""}`,
      kind: field.kind,
      required: field.required,
      maxLength: field.maxLength,
      options: field.options,
    })),
  };
}
