/**
 * The add-product studio's draft model: types, the safe localStorage reader
 * (migrating the older `v2` key), id generators and small display helpers.
 *
 * Kept framework-free so it is unit-testable and the studio component only
 * holds React state. Drafts stay per business/branch in this browser; nothing
 * here talks to the server until the form is submitted.
 */
import { internalBarcodeForPayload } from "@/lib/barcode";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { formatJalali, jalaliToIsoDate, todayJalali } from "@/lib/jalali";
import {
  draftAttributeReconciliationIssues,
  migrateDraftAttributeValues,
  snapshotAttributeDefinitions,
  type AttributeDefinitionSnapshot,
  type DraftAttributeReconciliationIssue,
} from "@/lib/product-attribute-drafts";
import type { ProductPublishStatus } from "@/lib/product-content";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import type { ProductFormSection } from "@/lib/product-input";

export const DRAFTS_KEY_PREFIX = "products-add-drafts:v3";
export const LEGACY_DRAFTS_KEY_PREFIX = "products-add-drafts:v2";
export const MAX_DRAFTS = 10;
export const MAX_VARIANTS = 100;

export type DraftId = string | number;

export interface VariantDraft {
  id: DraftId;
  /** Values are keyed by immutable attribute-definition ID, never by its label. */
  values: Record<string, string>;
  /** Values that could not be safely matched while migrating an older draft. */
  unresolvedValues: Record<string, string>;
  sku: string;
  barcode: string;
  autoBarcode: boolean;
  imageMediaId: string | null;
  sellPrice: string;
  purchasePrice: string;
  quantity: string;
}

export interface FormState {
  name: string;
  barcode: string;
  autoBarcode: boolean;
  sku: string;
  autoSku: boolean;
  coverMediaId: string | null;
  galleryMediaIds: string[];
  notSellable: boolean;
  publishStatus: ProductPublishStatus;
  shortDescription: string;
  longDescription: string;
  sellPrice: string;
  purchasePrice: string;
  quantity: string;
  unit: string;
  subUnit: string;
  conversionFactor: string;
  reorderReminder: string;
  minOrder: string;
  leadTimeDays: string;
  storageLocation: string;
  /** ISO calendar date (YYYY-MM-DD) shown and picked as Shamsi. */
  arrivalDate: string;
  taxSalePercent: string;
  taxPurchasePercent: string;
  variants: VariantDraft[];
  definitionSnapshot: Record<string, AttributeDefinitionSnapshot>;
}

export const EMPTY_FORM: FormState = {
  name: "",
  barcode: "",
  autoBarcode: false,
  sku: "",
  autoSku: false,
  coverMediaId: null,
  galleryMediaIds: [],
  notSellable: false,
  publishStatus: "published",
  shortDescription: "",
  longDescription: "",
  sellPrice: "",
  purchasePrice: "",
  quantity: "",
  unit: "",
  subUnit: "",
  conversionFactor: "",
  reorderReminder: "",
  minOrder: "",
  leadTimeDays: "",
  storageLocation: "",
  arrivalDate: "",
  taxSalePercent: "",
  taxPurchasePercent: "",
  variants: [],
  definitionSnapshot: {},
};

export interface StoredDraft {
  id: DraftId;
  savedAt: number;
  form: FormState;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function isProductPublishStatusValue(value: unknown): value is ProductPublishStatus {
  return value === "published" || value === "draft" || value === "private";
}

/** Tolerate stale/corrupt localStorage instead of crashing the whole page. */
export function safeForm(value: unknown): FormState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...EMPTY_FORM };
  const raw = value as Record<string, unknown>;
  const variants = Array.isArray(raw.variants)
    ? raw.variants.slice(0, MAX_VARIANTS).flatMap((entry, index): VariantDraft[] => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
        const variant = entry as Record<string, unknown>;
        const rawValues =
          variant.values && typeof variant.values === "object" && !Array.isArray(variant.values)
            ? (variant.values as Record<string, unknown>)
            : {};
        const values = Object.fromEntries(
          Object.entries(rawValues)
            .filter(([, option]) => typeof option === "string")
            .map(([definitionId, option]) => [definitionId, String(option)]),
        );
        const rawUnresolved =
          variant.unresolvedValues && typeof variant.unresolvedValues === "object" && !Array.isArray(variant.unresolvedValues)
            ? (variant.unresolvedValues as Record<string, unknown>)
            : {};
        const unresolvedValues = Object.fromEntries(
          Object.entries(rawUnresolved)
            .filter(([, option]) => typeof option === "string")
            .map(([oldName, option]) => [oldName, String(option)]),
        );
        return [
          {
            id:
              typeof variant.id === "string" || typeof variant.id === "number"
                ? variant.id
                : `restored-${index}`,
            values,
            unresolvedValues,
            sku: text(variant.sku),
            barcode: text(variant.barcode),
            autoBarcode: variant.autoBarcode === true,
            imageMediaId:
              typeof variant.imageMediaId === "string" && variant.imageMediaId.trim()
                ? variant.imageMediaId.trim()
                : null,
            sellPrice: text(variant.sellPrice),
            purchasePrice: text(variant.purchasePrice),
            quantity: text(variant.quantity),
          },
        ];
      })
    : [];
  const rawSnapshot =
    raw.definitionSnapshot && typeof raw.definitionSnapshot === "object" && !Array.isArray(raw.definitionSnapshot)
      ? (raw.definitionSnapshot as Record<string, unknown>)
      : {};
  const definitionSnapshot = Object.fromEntries(
    Object.entries(rawSnapshot).slice(0, 100).flatMap(([id, snapshot]) => {
      if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return [];
      const entry = snapshot as Record<string, unknown>;
      if (typeof entry.name !== "string" || !Array.isArray(entry.options)) return [];
      return [
        [
          id,
          {
            name: entry.name.slice(0, 200),
            options: entry.options
              .filter((option): option is string => typeof option === "string")
              .slice(0, 50)
              .map((option) => option.slice(0, 200)),
            isActive: entry.isActive === true,
          } satisfies AttributeDefinitionSnapshot,
        ],
      ];
    }),
  );

  const coverMediaId =
    typeof raw.coverMediaId === "string" && raw.coverMediaId.trim() ? raw.coverMediaId.trim() : null;
  const galleryMediaIds = Array.isArray(raw.galleryMediaIds)
    ? raw.galleryMediaIds
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .slice(0, 24)
        .map((entry) => entry.trim())
    : [];

  return {
    name: text(raw.name),
    barcode: text(raw.barcode),
    autoBarcode: raw.autoBarcode === true,
    sku: text(raw.sku),
    autoSku: raw.autoSku === true,
    coverMediaId,
    galleryMediaIds,
    notSellable: raw.notSellable === true,
    publishStatus: isProductPublishStatusValue(raw.publishStatus) ? raw.publishStatus : "published",
    shortDescription: text(raw.shortDescription),
    longDescription: text(raw.longDescription),
    sellPrice: text(raw.sellPrice),
    purchasePrice: text(raw.purchasePrice),
    quantity: text(raw.quantity),
    unit: text(raw.unit),
    subUnit: text(raw.subUnit),
    conversionFactor: text(raw.conversionFactor),
    reorderReminder: text(raw.reorderReminder),
    minOrder: text(raw.minOrder),
    leadTimeDays: text(raw.leadTimeDays),
    storageLocation: text(raw.storageLocation),
    arrivalDate: /^\d{4}-\d{2}-\d{2}$/.test(text(raw.arrivalDate)) ? text(raw.arrivalDate) : "",
    taxSalePercent: text(raw.taxSalePercent),
    taxPurchasePercent: text(raw.taxPurchasePercent),
    variants,
    definitionSnapshot,
  };
}

export function readDrafts(storageKey: string): StoredDraft[] {
  try {
    const legacyKey = storageKey.replace(DRAFTS_KEY_PREFIX, LEGACY_DRAFTS_KEY_PREFIX);
    const current = window.localStorage.getItem(storageKey);
    const legacy = current ? null : window.localStorage.getItem(legacyKey);
    const raw = JSON.parse(current ?? legacy ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_DRAFTS).flatMap((entry): StoredDraft[] => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const draft = entry as Record<string, unknown>;
      if (
        (typeof draft.id !== "string" && typeof draft.id !== "number") ||
        typeof draft.savedAt !== "number" ||
        !Number.isFinite(draft.savedAt)
      ) {
        return [];
      }
      return [{ id: draft.id, savedAt: draft.savedAt, form: safeForm(draft.form) }];
    });
  } catch {
    return [];
  }
}

/** The fields that make a form worth stashing; `publishStatus` keeps its
 * default ("published") on an untouched form, so it is not content. */
const CONTENT_FIELDS = [
  "name",
  "barcode",
  "sku",
  "shortDescription",
  "longDescription",
  "sellPrice",
  "purchasePrice",
  "quantity",
  "unit",
  "subUnit",
  "conversionFactor",
  "reorderReminder",
  "minOrder",
  "leadTimeDays",
  "storageLocation",
  "arrivalDate",
  "taxSalePercent",
  "taxPurchasePercent",
] as const;

export function hasContent(form: FormState): boolean {
  return (
    form.notSellable ||
    Boolean(form.coverMediaId) ||
    form.galleryMediaIds.length > 0 ||
    form.variants.length > 0 ||
    CONTENT_FIELDS.some((key) => form[key].trim() !== "")
  );
}

export function uniqueId(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function generatedSku(): string {
  if (typeof crypto !== "undefined" && "getRandomValues" in crypto) {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return `K-${values[0].toString(36).toUpperCase().padStart(7, "0").slice(-7)}`;
  }
  return `K-${Date.now().toString(36).slice(-7).toUpperCase()}`;
}

export function generatedBarcode(): string {
  let seed: bigint;
  if (typeof crypto !== "undefined" && "getRandomValues" in crypto) {
    const values = new Uint32Array(2);
    crypto.getRandomValues(values);
    seed = (BigInt(values[0]) << 32n) | BigInt(values[1]);
  } else {
    seed = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
  }
  const payload = (seed % 100_000_000_000n).toString().padStart(11, "0");
  return internalBarcodeForPayload(payload);
}

export function draftDate(savedAt: number): string {
  try {
    return toPersianDigits(formatJalali(new Date(savedAt), { withTime: true }));
  } catch {
    return "زمان نامشخص";
  }
}

export function reconciliationIssueText(issue: DraftAttributeReconciliationIssue): string {
  const description = {
    definition_removed: "ویژگی از شعبه حذف شده است",
    definition_inactive: "ویژگی غیرفعال شده است",
    schema_changed: "ساختار ویژگی تغییر کرده است؛ مقدار حفظ شده است",
    option_removed: "مقدار دیگر در گزینه‌های مجاز نیست",
    unmapped_legacy_value: "نام ویژگی قدیمی با اطمینان تطبیق نیافت",
  }[issue.reason];
  return `«${issue.previousName}»: ${description}`;
}

/** Parse a business-unit decimal input (Toman/Rial/qty) to a JS number. */
export function parseDisplayNumber(raw: string): number | null {
  const cleaned = toLatinDigits(raw ?? "").replace(/[٬,\s]/g, "");
  if (!cleaned) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

const faNumber = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: 2 });

/** Persian grouped number for the studio's live telemetry and summaries. */
export function formatFaNumber(value: number, maxDecimals?: number): string {
  if (maxDecimals !== undefined) {
    return new Intl.NumberFormat("fa-IR", { maximumFractionDigits: maxDecimals }).format(value);
  }
  return faNumber.format(value);
}

export function isoToday(): string {
  const today = todayJalali();
  return jalaliToIsoDate(today.jy, today.jm, today.jd);
}

/** Normalise a stored draft's attribute values against the current branch definitions. */
export function restoreDraftForm(
  draft: StoredDraft,
  definitions: readonly AttributeDefinition[] | null,
): FormState {
  const restored = safeForm(draft.form);
  restored.variants = migrateDraftAttributeValues(restored.variants, definitions ?? []);
  if (Object.keys(restored.definitionSnapshot).length === 0) {
    restored.definitionSnapshot = snapshotAttributeDefinitions(definitions ?? []);
  }
  return restored;
}

export function reconciliationIssuesFor(
  form: FormState,
  definitions: readonly AttributeDefinition[] | null,
) {
  return draftAttributeReconciliationIssues(form.variants, form.definitionSnapshot, definitions ?? []);
}

export function isKnownSection(section: ProductFormSection): boolean {
  return ["base", "pricing", "general", "content", "order", "tax", "attributes"].includes(section);
}
