/**
 * Per-device AI writing rules for the Products V20 studio
 * (`docs/design/bizamiz-products-new-v20.html` — «تنظیمات نوشتن با هوش مصنوعی»).
 *
 * The settings live in `localStorage`, isolated per business/branch like the
 * product drafts, and only shape the `instruction` the existing
 * `/api/products/items/describe` endpoint receives. Nothing is saved to the
 * product until the owner submits the form.
 */

export interface AiWritingSettings {
  instruction: string;
  tone: string;
  audience: string;
  length: string;
  language: string;
  emoji: string;
  cta: string;
  rules: string;
}

export const AI_SETTINGS_STORAGE_PREFIX = "products-add-ai-settings:v1";
/** Sidebar action + studio hand-off for the writing-rules offcanvas. */
export const PRODUCTS_AI_SETTINGS_EVENT = "biza:products-v20:ai-settings";

export const DEFAULT_AI_WRITING_SETTINGS: AiWritingSettings = {
  instruction: "",
  tone: "دوستانه و صمیمی",
  audience: "خریدار خرد",
  length: "متوسط (حدود ۳ تا ۴ پاراگراف)",
  language: "فارسی روان",
  emoji: "بدون ایموجی، متن ساده",
  cta: "خودت تصمیم بگیر",
  rules: "",
};

export const AI_TONE_OPTIONS = [
  "رسمی و معتبر",
  "دوستانه و صمیمی",
  "کوتاه و مستقیم",
  "پرانرژی و تبلیغاتی",
  "تخصصی و فنی",
  "لوکس و ظریف",
] as const;

export const AI_AUDIENCE_OPTIONS = [
  "خریدار خرد",
  "خریدار عمده و فروشندگان",
  "مشتریان وفادار",
  "شرکت‌ها و کسب‌وکارها",
  "جوانان و بازار مد",
] as const;

export const AI_LENGTH_OPTIONS = [
  "کوتاه (حدود ۲ پاراگراف)",
  "متوسط (حدود ۳ تا ۴ پاراگراف)",
  "بلند و کامل (۵ پاراگراف یا بیشتر)",
] as const;

export const AI_LANGUAGE_OPTIONS = ["فارسی روان", "انگلیسی", "دوزبانه (فارسی و انگلیسی)"] as const;
export const AI_EMOJI_OPTIONS = ["بدون ایموجی، متن ساده", "با ایموجی‌های کم و مرتب"] as const;
export const AI_CTA_OPTIONS = [
  "خودت تصمیم بگیر",
  "پایان با دعوت به خرید یا سفارش",
  "بدون دعوت به خرید",
] as const;

export function aiSettingsStorageKey(draftScope: string): string {
  return `${AI_SETTINGS_STORAGE_PREFIX}:${draftScope}`;
}

function bounded(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/** Tolerate absent/corrupt storage instead of crashing the studio. */
export function parseAiWritingSettings(raw: unknown): AiWritingSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_AI_WRITING_SETTINGS };
  }
  const source = raw as Record<string, unknown>;
  const pick = (key: keyof AiWritingSettings, max: number, fallback: string) => {
    const value = bounded(source[key], max).trim();
    return value || fallback;
  };
  return {
    instruction: bounded(source.instruction, 200).trim(),
    tone: pick("tone", 80, DEFAULT_AI_WRITING_SETTINGS.tone),
    audience: pick("audience", 80, DEFAULT_AI_WRITING_SETTINGS.audience),
    length: pick("length", 120, DEFAULT_AI_WRITING_SETTINGS.length),
    language: pick("language", 80, DEFAULT_AI_WRITING_SETTINGS.language),
    emoji: pick("emoji", 80, DEFAULT_AI_WRITING_SETTINGS.emoji),
    cta: pick("cta", 120, DEFAULT_AI_WRITING_SETTINGS.cta),
    rules: bounded(source.rules, 400).trim(),
  };
}

export function readAiWritingSettings(draftScope: string): {
  settings: AiWritingSettings;
  saved: boolean;
} {
  try {
    const raw = window.localStorage.getItem(aiSettingsStorageKey(draftScope));
    if (!raw) return { settings: { ...DEFAULT_AI_WRITING_SETTINGS }, saved: false };
    return { settings: parseAiWritingSettings(JSON.parse(raw)), saved: true };
  } catch {
    return { settings: { ...DEFAULT_AI_WRITING_SETTINGS }, saved: false };
  }
}

/** Returns whether the value reached localStorage; the drawer keeps it in memory either way. */
export function writeAiWritingSettings(draftScope: string, settings: AiWritingSettings): boolean {
  try {
    window.localStorage.setItem(aiSettingsStorageKey(draftScope), JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** Compact Persian description for the drawer header: «لحن … · مخاطب …». */
export function describeAiWritingSettings(settings: AiWritingSettings): string {
  const parts: string[] = [];
  if (settings.instruction.trim()) parts.push(`دستور «${settings.instruction.trim()}»`);
  if (settings.tone) parts.push(`لحن ${settings.tone}`);
  if (settings.audience) parts.push(`مخاطب ${settings.audience}`);
  if (settings.length) parts.push(`طول ${settings.length}`);
  parts.push(`زبان ${settings.language}`);
  parts.push(settings.emoji);
  if (settings.cta && settings.cta !== DEFAULT_AI_WRITING_SETTINGS.cta) parts.push(settings.cta);
  if (settings.rules.trim()) parts.push("قواعد برند ثبت شده");
  return parts.join(" · ");
}

/** Short summary shown under the AI button in step 04. */
export function summarizeAiWritingSettings(settings: AiWritingSettings): string {
  const parts: string[] = [];
  const instruction = settings.instruction.trim();
  if (instruction) parts.push(`دستور «${instruction.length > 40 ? `${instruction.slice(0, 40)}…` : instruction}»`);
  if (settings.tone && settings.tone !== DEFAULT_AI_WRITING_SETTINGS.tone) parts.push(`لحن ${settings.tone}`);
  if (settings.audience && settings.audience !== DEFAULT_AI_WRITING_SETTINGS.audience) parts.push(`مخاطب ${settings.audience}`);
  if (settings.rules.trim()) parts.push("قواعد برند");
  return parts.length ? `با تنظیمات: ${parts.join(" · ")}` : "با تنظیمات پیش‌فرض نوشته می‌شود";
}

/** The single `instruction` string the existing describe endpoint accepts (max 200 chars). */
export function buildProductDescriptionInstruction(settings: AiWritingSettings): string {
  const parts: string[] = [];
  const custom = settings.instruction.trim();
  if (custom) parts.push(custom);
  if (settings.tone && settings.tone !== DEFAULT_AI_WRITING_SETTINGS.tone) parts.push(`لحن: ${settings.tone}`);
  if (settings.audience && settings.audience !== DEFAULT_AI_WRITING_SETTINGS.audience) parts.push(`مخاطب: ${settings.audience}`);
  if (settings.length && settings.length !== DEFAULT_AI_WRITING_SETTINGS.length) parts.push(`طول: ${settings.length}`);
  if (settings.language && settings.language !== DEFAULT_AI_WRITING_SETTINGS.language) parts.push(`زبان: ${settings.language}`);
  if (settings.emoji && settings.emoji !== DEFAULT_AI_WRITING_SETTINGS.emoji) parts.push(settings.emoji);
  if (settings.cta && settings.cta !== DEFAULT_AI_WRITING_SETTINGS.cta) parts.push(settings.cta);
  if (settings.rules.trim()) parts.push(`قواعد: ${settings.rules.trim()}`);
  return parts.join("؛ ").slice(0, 200);
}
