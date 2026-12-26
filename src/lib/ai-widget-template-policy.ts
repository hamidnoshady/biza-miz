import { APPS, appForModule, isAppKey, type AppKey } from "./apps";
import { INDUSTRIES, INDUSTRY_LABELS, isIndustry, type Industry } from "./industries";
import { PERMISSION_METADATA } from "./permission-registry";
import type { Permission } from "./permissions";

export const AI_WIDGET_OUTPUT_FORMATS = ["summary", "bullets", "metric"] as const;
export type AiWidgetOutputFormat = (typeof AI_WIDGET_OUTPUT_FORMATS)[number];

// business-industry.ts reads one tenant's Industry from the DB. The admin
// picker and simulator need its vocabulary, not a read of any tenant.
export const WIDGET_TEMPLATE_INDUSTRIES = ["all", ...INDUSTRIES] as const;
export type WidgetTemplateIndustry = (typeof WIDGET_TEMPLATE_INDUSTRIES)[number];

// Workspace is a shared feature used by existing recommendations, not an app.
// `all` is the absence of an app requirement. All actual apps come from APPS.
export type WidgetTemplateSource = AppKey | "all" | "workspace";
export const WIDGET_APP_OPTIONS = [
  { value: "all", label: "بدون برنامهٔ اختصاصی" },
  ...APPS.map((app) => ({ value: app.key, label: app.label })),
];
export const WORKSPACE_SOURCE_OPTION = { value: "workspace", label: "میز کار من (قابلیت مشترک)" } as const;

export const WIDGET_FORMAT_LABELS: Record<AiWidgetOutputFormat, string> = {
  summary: "خلاصه",
  bullets: "فهرست نکته‌ها",
  metric: "شاخص عددی",
};

export const WIDGET_LAYOUT_PRESETS = {
  width: [{ value: 1, label: "یک ستون" }, { value: 2, label: "دو ستون" }],
  height: [{ value: 1, label: "یک ردیف" }, { value: 2, label: "دو ردیف" }],
} as const;

export const WIDGET_TEXT_LIMITS = { name: 100, description: 300, prompt: 2_000 } as const;

export function isWidgetIndustry(value: string): value is WidgetTemplateIndustry {
  return value === "all" || isIndustry(value);
}

export function widgetIndustryLabel(value: string): string {
  return value === "all" ? "همهٔ کسب‌وکارها" : isIndustry(value) ? INDUSTRY_LABELS[value] : `نوع ناشناخته (${value})`;
}

export function widgetTemplateIndustryOptions(): { value: "all" | Industry; label: string }[] {
  return WIDGET_TEMPLATE_INDUSTRIES.map((value) => ({ value, label: widgetIndustryLabel(value) }));
}

export function isWidgetSource(value: string): value is WidgetTemplateSource {
  return value === "all" || value === "workspace" || isAppKey(value);
}

/** Read compatibility only for the two Accounting work-area keys seeded by 0188. */
export function cataloguedWidgetSource(value: string): string {
  if (value === "reports" || value === "inventory") return appForModule(value) ?? value;
  return value;
}

export function widgetSourceLabel(value: string): string {
  const source = cataloguedWidgetSource(value);
  return source === "workspace" ? WORKSPACE_SOURCE_OPTION.label
    : WIDGET_APP_OPTIONS.find((option) => option.value === source)?.label ?? `برنامهٔ ناشناخته (${value})`;
}

export function isWidgetPermission(value: unknown): value is Permission {
  return typeof value === "string" && Object.hasOwn(PERMISSION_METADATA, value);
}

export function widgetPermissionLabel(value: string): string {
  return isWidgetPermission(value) ? PERMISSION_METADATA[value].label : value;
}

export interface WidgetTemplateInput {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  industry?: unknown;
  sourceApp?: unknown;
  prompt?: unknown;
  outputFormat?: unknown;
  requiredPermissions?: unknown;
  width?: unknown;
  height?: unknown;
  enabled?: unknown;
}

interface ValidWidgetTemplateInput {
  id: string | null;
  name: string;
  description: string;
  industry: WidgetTemplateIndustry;
  sourceApp: WidgetTemplateSource;
  prompt: string;
  outputFormat: AiWidgetOutputFormat;
  requiredPermissions: Permission[];
  width: number;
  height: number;
  enabled: boolean | undefined;
}

type Field = Exclude<keyof WidgetTemplateInput, "id">;
export type WidgetFieldErrors = Partial<Record<Field, string>>;
export type WidgetInputError = "invalid_request" | "invalid_widget" | "unknown_industry" | "unknown_app"
  | "unknown_permission" | "template_not_found";

type Validation = { ok: true; input: ValidWidgetTemplateInput }
  | { ok: false; error: WidgetInputError; fields: WidgetFieldErrors };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isWidgetTemplateId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function validFormat(value: unknown): value is AiWidgetOutputFormat {
  return typeof value === "string" && Object.hasOwn(WIDGET_FORMAT_LABELS, value);
}

/** Validate before any normalization can silently drop an eligibility constraint. */
export function validateWidgetTemplateInput(input: WidgetTemplateInput): Validation {
  if (input.id != null && !isWidgetTemplateId(input.id)) {
    return { ok: false, error: "template_not_found", fields: {} };
  }
  const fields: WidgetFieldErrors = {};
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const industry = input.industry === undefined ? "all" : input.industry;
  const sourceApp = input.sourceApp === undefined ? "all" : input.sourceApp;
  const outputFormat = input.outputFormat === undefined ? "summary" : input.outputFormat;
  const requiredPermissions = input.requiredPermissions === undefined ? [] : input.requiredPermissions;
  const width = input.width === undefined ? 1 : input.width;
  const height = input.height === undefined ? 1 : input.height;
  const enabled = input.enabled;

  if (!name || name.length > WIDGET_TEXT_LIMITS.name || name.includes("\0")) fields.name = "نام را با حداکثر ۱۰۰ نویسهٔ معتبر وارد کنید.";
  if (!prompt || prompt.length > WIDGET_TEXT_LIMITS.prompt || prompt.includes("\0")) fields.prompt = "متن پرسش را با حداکثر ۲٬۰۰۰ نویسهٔ معتبر وارد کنید.";
  if ((input.description !== undefined && typeof input.description !== "string") || description.length > WIDGET_TEXT_LIMITS.description || description.includes("\0")) {
    fields.description = "توضیح باید حداکثر ۳۰۰ نویسهٔ معتبر باشد.";
  }
  if (!validFormat(outputFormat)) fields.outputFormat = "یکی از قالب‌های فهرست را انتخاب کنید.";
  if (width !== 1 && width !== 2) fields.width = "عرض را از بین اندازه‌های پیشنهادی انتخاب کنید.";
  if (height !== 1 && height !== 2) fields.height = "ارتفاع را از بین اندازه‌های پیشنهادی انتخاب کنید.";
  if (enabled !== undefined && typeof enabled !== "boolean") fields.enabled = "وضعیت ویجت معتبر نیست.";

  let eligibilityError: WidgetInputError | undefined;
  if (typeof industry !== "string" || !isWidgetIndustry(industry)) {
    fields.industry = "نوع کسب‌وکار را از فهرست انتخاب کنید.";
    eligibilityError = "unknown_industry";
  }
  if (typeof sourceApp !== "string" || !isWidgetSource(sourceApp)) {
    fields.sourceApp = "برنامه یا قابلیت مشترک را از فهرست انتخاب کنید.";
    eligibilityError ??= "unknown_app";
  }
  if (!Array.isArray(requiredPermissions) || !Array.from(requiredPermissions).every(isWidgetPermission)) {
    fields.requiredPermissions = "فقط مجوزهای ثبت‌شده قابل انتخاب‌اند؛ موارد ناشناخته را بردارید.";
    eligibilityError ??= "unknown_permission";
  }

  if (Object.keys(fields).length) return { ok: false, error: eligibilityError ?? "invalid_widget", fields };
  return { ok: true, input: {
    id: input.id ?? null,
    name, description, prompt,
    industry: industry as WidgetTemplateIndustry,
    sourceApp: sourceApp as WidgetTemplateSource,
    outputFormat: outputFormat as AiWidgetOutputFormat,
    requiredPermissions: [...new Set(requiredPermissions as Permission[])],
    width: width as number,
    height: height as number,
    enabled: enabled as boolean | undefined,
  } };
}
