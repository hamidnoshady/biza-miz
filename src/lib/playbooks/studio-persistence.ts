/**
 * Persisted Superadmin Template Studio contracts (issue #1590 / ESH-233,
 * migration 0352).
 *
 * Framework-free validation and shape helpers shared by the platform API and
 * the Studio UI. The canonical catalogue in `catalog.ts` remains the seed and
 * the allow-list of template keys: this wave governs existing templates and
 * cannot invent a new automation binding. No arbitrary code, SQL or extra
 * fields are accepted — the definition is whitelisted, size-capped and
 * validated by the same `validatePlaybook` the catalogue uses.
 */
import { PLAYBOOK_CATALOG } from "./catalog";
import { validatePlaybook, type PlaybookTemplate } from "./types";
import { simulateTemplate, simulationProblems, validateForPublish, type SimulationRow, type StudioProblem } from "./studio";

export type StudioTemplateStatus = "draft" | "published" | "archived";

export interface StudioTemplateRecord {
  id: string;
  templateKey: string;
  template: PlaybookTemplate;
  status: StudioTemplateStatus;
  /** Working copy revision (DB revision number, not semantic version). */
  version: number;
  publishedVersion: number | null;
  updatedBy: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface StudioTemplateRevision {
  version: number;
  template: PlaybookTemplate;
  createdBy: string;
  createdAt: string;
  publishedAt: string | null;
  live: boolean;
}

export interface ParsedStudioTemplateInput {
  templateKey: string;
  template: PlaybookTemplate;
}

export type ParseStudioTemplateResult =
  | { ok: true; input: ParsedStudioTemplateInput }
  | { ok: false; error: string; detail: string };

export const STUDIO_TEMPLATE_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const MAX_DEFINITION_BYTES = 64 * 1024;

const ALLOWED_TOP_LEVEL = new Set([
  "key", "version", "schemaVersion", "owningApp", "publicationState",
  "availability", "localized", "businessGoals", "tags", "category",
  "supportedIndustries", "sizeDefaults", "industryBoost",
  "requiredCapabilities", "requiredPermissions", "launchPermission",
  "resultsPermission", "requiredData", "quickInputSchema", "stepsFa",
  "setupMinutes", "costClass", "channels", "trigger", "executionBinding",
  "measurement", "safetyNoteFa",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Structural checks beyond `validatePlaybook` so malformed JSON cannot crash
 * eligibility/simulation or smuggle executable-looking nested objects.
 */
export function structuralTemplateProblems(value: unknown): StudioProblem[] {
  const problems: StudioProblem[] = [];
  if (!isRecord(value)) return [{ key: "template", messageFa: "تعریف قالب باید یک شیء باشد." }];
  for (const key of Object.keys(value)) {
    if (!ALLOWED_TOP_LEVEL.has(key)) {
      problems.push({ key, messageFa: `فیلد «${key}» در تعریف قالب مجاز نیست.` });
    }
  }
  if (typeof value.key !== "string") problems.push({ key: "key", messageFa: "شناسهٔ قالب الزامی است." });
  if (typeof value.version !== "string") problems.push({ key: "version", messageFa: "نسخهٔ قالب الزامی است." });
  if (!isRecord(value.localized)) problems.push({ key: "localized", messageFa: "متن‌های قالب الزامی است." });
  if (!isStringArray(value.businessGoals)) problems.push({ key: "businessGoals", messageFa: "اهداف کسب‌وکار معتبر نیست." });
  if (!isStringArray(value.tags)) problems.push({ key: "tags", messageFa: "برچسب‌ها معتبر نیستند." });
  if (!isStringArray(value.supportedIndustries)) problems.push({ key: "supportedIndustries", messageFa: "فهرست صنایع معتبر نیست." });
  if (!isStringArray(value.sizeDefaults)) problems.push({ key: "sizeDefaults", messageFa: "اندازه‌های پیش‌فرض معتبر نیستند." });
  if (!isStringArray(value.requiredPermissions)) problems.push({ key: "requiredPermissions", messageFa: "فهرست دسترسی‌ها معتبر نیست." });
  if (!isStringArray(value.stepsFa) || value.stepsFa.length < 2 || value.stepsFa.length > 3) {
    problems.push({ key: "stepsFa", messageFa: "قالب باید ۲ تا ۳ گام فارسی داشته باشد." });
  }
  if (!isStringArray(value.channels)) problems.push({ key: "channels", messageFa: "کانال‌ها معتبر نیستند." });
  if (!isRecord(value.requiredCapabilities)) problems.push({ key: "requiredCapabilities", messageFa: "قابلیت‌های لازم معتبر نیستند." });
  if (!isRecord(value.executionBinding)) problems.push({ key: "executionBinding", messageFa: "اتصال اجرا معتبر نیست." });
  if (!isRecord(value.quickInputSchema) || !Array.isArray(value.quickInputSchema.fields)) {
    problems.push({ key: "quickInputSchema", messageFa: "ورودی‌های سریع معتبر نیستند." });
  }
  if (!Array.isArray(value.measurement) || value.measurement.length === 0) {
    problems.push({ key: "measurement", messageFa: "حداقل یک سنجه لازم است." });
  }
  if (value.safetyNoteFa !== undefined && typeof value.safetyNoteFa !== "string") {
    problems.push({ key: "safetyNoteFa", messageFa: "یادداشت ایمنی معتبر نیست." });
  }
  return problems;
}

/** Validates a Studio save/preview payload. Never trusts client-side validation. */
export function parseStudioTemplateInput(body: unknown): ParseStudioTemplateResult {
  if (!isRecord(body) || !isRecord(body.template)) {
    return { ok: false, error: "invalid_template", detail: "template object is required" };
  }
  const template = body.template;
  let serialized = "";
  try {
    serialized = JSON.stringify(template);
  } catch {
    return { ok: false, error: "invalid_template", detail: "template is not JSON-serializable" };
  }
  if (serialized.length > MAX_DEFINITION_BYTES) {
    return { ok: false, error: "template_too_large", detail: `definition exceeds ${MAX_DEFINITION_BYTES} bytes` };
  }
  const structural = structuralTemplateProblems(template);
  if (structural.length > 0) {
    return { ok: false, error: "invalid_template", detail: structural.map((p) => p.messageFa).join("; ") };
  }
  const key = template.key as string;
  if (!STUDIO_TEMPLATE_KEY.test(key)) {
    return { ok: false, error: "invalid_key", detail: "template key must be `app.snake_case`" };
  }
  if (!PLAYBOOK_CATALOG.some((entry) => entry.key === key)) {
    return { ok: false, error: "unknown_template_key", detail: "template key is not in the canonical catalogue" };
  }
  let catalogProblems: StudioProblem[] = [];
  try {
    catalogProblems = validatePlaybook(template as unknown as PlaybookTemplate).map((p) => ({ key: p.key, messageFa: p.message }));
  } catch {
    return { ok: false, error: "invalid_template", detail: "template failed structural validation" };
  }
  if (catalogProblems.length > 0) {
    return { ok: false, error: "invalid_template", detail: catalogProblems.map((p) => p.messageFa).join("; ") };
  }
  // Exercise the same synthetic simulation runtime before accepting the row so
  // a malformed nested shape cannot be stored and fail later at publish/read.
  try {
    simulateTemplate(template as unknown as PlaybookTemplate);
  } catch {
    return { ok: false, error: "invalid_template", detail: "template failed simulation validation" };
  }
  return {
    ok: true,
    input: { templateKey: key, template: template as unknown as PlaybookTemplate },
  };
}

export interface StudioPreview {
  publishable: boolean;
  problems: StudioProblem[];
  rows: SimulationRow[];
}

/** Server-side preview: validation + synthetic scenarios, zero writes/sends. */
export function previewStudioTemplate(template: PlaybookTemplate): StudioPreview {
  const problems = [...validateForPublish(template)];
  let rows: SimulationRow[] = [];
  try {
    rows = simulateTemplate(template);
    problems.push(...simulationProblems(rows));
  } catch {
    problems.push({ key: "simulation", messageFa: "شبیه‌سازی این تعریف را نتوانست ارزیابی کند." });
  }
  return { publishable: problems.length === 0, problems, rows };
}

/** True when an authored definition binds to the same canonical executor as its seed. */
export function sameCanonicalBinding(
  canonical: PlaybookTemplate,
  authored: PlaybookTemplate,
): boolean {
  return (
    canonical.key === authored.key &&
    canonical.owningApp === authored.owningApp &&
    canonical.executionBinding.executor === authored.executionBinding.executor &&
    canonical.executionBinding.action === authored.executionBinding.action &&
    canonical.executionBinding.canonicalService === authored.executionBinding.canonicalService
  );
}

/** Merge validated published overrides over the typed seed catalogue. */
export function applyPublishedOverrides(
  canonical: readonly PlaybookTemplate[],
  overrides: readonly PlaybookTemplate[],
): PlaybookTemplate[] {
  const byKey = new Map(overrides.map((entry) => [entry.key, entry]));
  return canonical.map((seed) => {
    const override = byKey.get(seed.key);
    if (!override) return seed;
    if (!sameCanonicalBinding(seed, override)) return seed;
    if (override.publicationState !== "published") return seed;
    if (validateForPublish(override).length > 0) return seed;
    const rows = simulateTemplate(override);
    if (simulationProblems(rows).length > 0) return seed;
    return override;
  });
}
