import { EMBEDDED_MEDIA_MESSAGE, findEmbeddedMedia } from "./embedded-media-guard";

export const SERVICE_TEMPLATE_KINDS = ["service", "package", "retainer"] as const;
export type ServiceTemplateKind = (typeof SERVICE_TEMPLATE_KINDS)[number];

export const SERVICE_TEMPLATE_KIND_LABELS: Record<ServiceTemplateKind, string> = {
  service: "خدمت",
  package: "بسته",
  retainer: "قرارداد مستمر",
};

export interface ServiceTemplateInput {
  name: string;
  kind: ServiceTemplateKind;
  description: string | null;
  /** Decimal integer Rial; never round-trip through a JS number. */
  priceRial: string | null;
  isActive: boolean;
}

export interface ServiceTemplate extends ServiceTemplateInput {
  id: string;
}

export function isServiceTemplateId(value: string): boolean {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

export function parseServiceTemplateInput(value: unknown):
  | { ok: true; data: ServiceTemplateInput }
  | { ok: false; message: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, message: "اطلاعات الگو معتبر نیست." };
  }
  const { name, kind, description, priceRial, isActive } = value as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 160 || name.includes("\0")) {
    return { ok: false, message: "نام الگو الزامی است و باید حداکثر ۱۶۰ نویسه باشد." };
  }
  if (findEmbeddedMedia(name)) return { ok: false, message: EMBEDDED_MEDIA_MESSAGE };
  if (!SERVICE_TEMPLATE_KINDS.some((candidate) => candidate === kind)) {
    return { ok: false, message: "نوع الگو را انتخاب کنید." };
  }
  if (description != null && (typeof description !== "string" || description.trim().length > 2000 || description.includes("\0"))) {
    return { ok: false, message: "شرح الگو باید حداکثر ۲۰۰۰ نویسه باشد." };
  }
  if (typeof description === "string" && findEmbeddedMedia(description)) {
    return { ok: false, message: EMBEDDED_MEDIA_MESSAGE };
  }
  if (priceRial != null && (typeof priceRial !== "string" || !/^\d{1,19}$/.test(priceRial) || BigInt(priceRial) > 9223372036854775807n)) {
    return { ok: false, message: "مبلغ پیشنهادی باید یک عدد صحیح نامنفی و در محدودهٔ مجاز باشد." };
  }
  if (typeof isActive !== "boolean") return { ok: false, message: "وضعیت الگو معتبر نیست." };
  return {
    ok: true,
    data: {
      name: name.trim(),
      kind: kind as ServiceTemplateKind,
      description: typeof description === "string" ? description.trim() || null : null,
      priceRial: typeof priceRial === "string" ? BigInt(priceRial).toString() : null,
      isActive,
    },
  };
}
