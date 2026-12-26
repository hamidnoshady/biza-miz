"use client";

/**
 * «افزودن محصول» — the V20 full-bleed Product studio
 * (`docs/design/bizamiz-products-new-v20.html`).
 *
 * Drafts are isolated by business/branch in this browser. The same pure input
 * parser runs here and in the API, while the server commits the parent,
 * variants, barcodes and opening values atomically. The seven-step rail, the
 * dark telemetry cockpit, the drafts side panel, the media studio, the AI
 * writing-rules offcanvas and the barcode scanner drawer all read and write
 * the real endpoints the V18 form used; nothing is a fixture.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  BoxIcon,
  CheckCircle2Icon,
  CheckIcon,
  InfoIcon,
  Layers3Icon,
  RotateCcwIcon,
  SaveIcon,
  ScanBarcodeIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import type { ParsedPriceRecommendation } from "@/lib/product-input";
import { accountingProductsHref } from "@/lib/app-routes";
import { toPersianDigits } from "@/lib/digits";
import {
  parseProductCreateInput,
  type ProductFormSection,
  type ProductValidationIssue,
} from "@/lib/product-input";
import type { Industry } from "@/lib/industries";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import {
  snapshotAttributeDefinitions,
  type DraftAttributeReconciliationIssue,
} from "@/lib/product-attribute-drafts";
import type { MatrixDraftSeed } from "@/lib/variant-matrix-draft";
import { api } from "../../ui";
import { LoadingSkeleton } from "../../page-chrome";
import { JalaliDatePicker } from "../../jalali-date-picker";
import { ProductContentFields } from "../product-content-fields";
import { RetailPriceAdvisor } from "../retail-price-advisor";
import { ProductPublicationPanel } from "../product-publication-panel";
import { ProductMediaField, MediaStudioDrawer } from "./media-field";
import { VariantPanel } from "./variant-panel";
import { AiSettingsDrawer } from "./ai-settings-drawer";
import { BarcodeScanDrawer, type ScannerTarget } from "./barcode-scan-drawer";
import {
  buildProductDescriptionInstruction,
  DEFAULT_AI_WRITING_SETTINGS,
  PRODUCTS_AI_SETTINGS_EVENT,
  readAiWritingSettings,
  summarizeAiWritingSettings,
  writeAiWritingSettings,
  type AiWritingSettings,
} from "./ai-settings";
import {
  draftDate,
  DRAFTS_KEY_PREFIX,
  EMPTY_FORM,
  formatFaNumber,
  generatedBarcode,
  generatedSku,
  hasContent,
  MAX_DRAFTS,
  MAX_VARIANTS,
  isoToday,
  parseDisplayNumber,
  readDrafts,
  reconciliationIssueText,
  reconciliationIssuesFor,
  restoreDraftForm,
  safeForm,
  uniqueId,
  type DraftId,
  type FormState,
  type StoredDraft,
} from "./studio-model";
import styles from "./products-v20.module.css";

const STEPS = [
  {
    key: "identity",
    label: "مشخصات اصلی",
    short: "مشخصات",
    title: "مشخصات اصلی",
    description: "نام محصول الزامی است. کد کالا و بارکد را دستی وارد کنید یا بسازید.",
    next: "قیمت‌گذاری",
  },
  {
    key: "pricing",
    label: "قیمت‌گذاری",
    short: "قیمت",
    title: "قیمت و موجودی اولیه",
    description: "مبلغ و موجودی آغازین همین محصول را وارد کنید.",
    next: "واحدها",
  },
  {
    key: "general",
    label: "واحدها",
    short: "واحدها",
    title: "واحدهای محصول",
    description: "اگر واحد فرعی دارید، هر سه مقدار واحد اصلی، واحد فرعی و ضریب تبدیل را کامل کنید.",
    next: "توضیحات و انتشار",
  },
  {
    key: "content",
    label: "توضیحات و انتشار",
    short: "توضیحات",
    title: "توضیحات و انتشار",
    description: "متنی که فروشگاه اینترنتی و وب‌سایت نشان می‌دهند. هوش مصنوعی فقط پیش‌نویس می‌نویسد و تا ذخیرهٔ محصول چیزی ثبت نمی‌شود.",
    next: "سفارش",
  },
  {
    key: "order",
    label: "سفارش",
    short: "سفارش",
    title: "تنظیمات سفارش",
    description: "نقطهٔ سفارش، محل نگهداری و تاریخ ورود به انبار را برای برنامه‌ریزی خرید ثبت کنید.",
    next: "مالیات",
  },
  {
    key: "tax",
    label: "مالیات",
    short: "مالیات",
    title: "مالیات",
    description: "درصد را بین صفر تا صد وارد کنید؛ مبلغ مالیات در قیمت‌های بالا وارد نمی‌شود.",
    next: "تنوع‌ها",
  },
  {
    key: "attributes",
    label: "تنوع‌ها",
    short: "تنوع‌ها",
    title: "تنوع‌های محصول",
    description: "هر تنوع یک کالای قابل فروش مستقل با ویژگی، کد، بارکد، قیمت و موجودی خودش است.",
    next: null,
  },
] as const;
type StepKey = (typeof STEPS)[number]["key"];

const SECTION_TO_STEP: Record<ProductFormSection, StepKey> = {
  base: "identity",
  pricing: "pricing",
  general: "general",
  content: "content",
  order: "order",
  tax: "tax",
  attributes: "attributes",
};

function stepNumber(index: number): string {
  return toPersianDigits(String(index + 1).padStart(2, "0"));
}

function formUnit(form: FormState): string {
  return form.unit.trim() || "عدد";
}

export function ProductAddSection({ draftScope, industry, apiBase }: { draftScope: string; industry: string; apiBase: string }) {
  const money = useMoney();
  const storageKey = `${DRAFTS_KEY_PREFIX}:${draftScope}`;
  const nameRef = useRef<HTMLInputElement | null>(null);
  const definitionLoadSequence = useRef(0);
  const definitionLoadAbort = useRef<AbortController | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const supportsVariantAttributes = isProductWorkspaceIndustry(industry as Industry);
  const isWatchSpecialist = industry === "watch";
  const steps = useMemo(
    () =>
      isWatchSpecialist
        ? STEPS.map((entry) =>
            entry.key === "attributes"
              ? { ...entry, label: "مشخصات محصول ساده", short: "مشخصات" }
              : entry,
          )
        : STEPS,
    [isWatchSpecialist],
  );
  const [step, setStep] = useState<StepKey>("identity");
  const [definitions, setDefinitions] = useState<AttributeDefinition[] | null>(() =>
    supportsVariantAttributes ? null : [],
  );
  const [loadError, setLoadError] = useState("");
  const [drafts, setDrafts] = useState<StoredDraft[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<DraftId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [createdProductId, setCreatedProductId] = useState<string | null>(null);
  const [issues, setIssues] = useState<ProductValidationIssue[]>([]);
  const [appliedRecommendation, setAppliedRecommendation] = useState<ParsedPriceRecommendation | null>(null);
  const [replacementTargets, setReplacementTargets] = useState<Record<string, string>>({});
  const [guideOpen, setGuideOpen] = useState(false);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiState, setAiState] = useState<{ settings: AiWritingSettings; saved: boolean }>({
    settings: { ...DEFAULT_AI_WRITING_SETTINGS },
    saved: false,
  });
  const [scanTarget, setScanTarget] = useState<ScannerTarget | null>(null);
  const [toast, setToast] = useState("");
  const [matrixOpen, setMatrixOpen] = useState(false);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3600);
  }, []);

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  useEffect(() => {
    setDrafts(readDrafts(storageKey));
    setActiveDraftId(null);
    setAiState(readAiWritingSettings(draftScope));
    if (typeof window !== "undefined") {
      if (window.location.hash === "#ai-description-settings") setAiOpen(true);
      else if (window.location.hash === "#variations") setStep("attributes");
    }
    // `storageKey` and `draftScope` change together; the AI settings read uses
    // the scope helper while the drafts read uses the prefixed storage key.
  }, [storageKey, draftScope]);

  useEffect(() => {
    const onOpenAi = () => setAiOpen(true);
    window.addEventListener(PRODUCTS_AI_SETTINGS_EVENT, onOpenAi);
    return () => window.removeEventListener(PRODUCTS_AI_SETTINGS_EVENT, onOpenAi);
  }, []);

  const loadDefinitions = useCallback(async () => {
    // Branch attribute definitions belong to the six variant-workspace trades.
    // Skipping the shared GET for specialists and service trades avoids 403
    // `industry_mismatch` / `module_unavailable` responses surfacing as a false
    // load error when the studio opens.
    if (!supportsVariantAttributes) {
      definitionLoadAbort.current?.abort();
      definitionLoadAbort.current = null;
      setLoadError("");
      setDefinitions([]);
      return true;
    }
    const sequence = ++definitionLoadSequence.current;
    definitionLoadAbort.current?.abort();
    const controller = new AbortController();
    definitionLoadAbort.current = controller;
    setLoadError("");
    const result = await api<{ definitions: AttributeDefinition[]; error?: string }>(
      "/api/products/attributes",
      { signal: controller.signal },
    );
    if (result.aborted || sequence !== definitionLoadSequence.current) return false;
    definitionLoadAbort.current = null;
    if (result.ok && Array.isArray(result.data.definitions)) {
      const nextDefinitions = result.data.definitions;
      setDefinitions(nextDefinitions);
      setForm((current) => {
        if (Object.keys(current.definitionSnapshot).length > 0 || current.variants.length > 0) return current;
        return { ...current, definitionSnapshot: snapshotAttributeDefinitions(nextDefinitions) };
      });
      return true;
    }
    if (result.data.error === "industry_mismatch" || result.data.error === "module_unavailable") {
      setDefinitions((current) => current ?? []);
      setLoadError("");
      return false;
    }
    setDefinitions((current) => current ?? []);
    setLoadError(
      result.data.error === "forbidden"
        ? "برای ساخت تنوع، اجازهٔ مشاهدهٔ ویژگی‌های محصول لازم است."
        : "ویژگی‌های محصول بارگیری نشد. اطلاعات پیش‌نویس حفظ شده است؛ دوباره تلاش کنید.",
    );
    return false;
  }, [supportsVariantAttributes]);

  useEffect(() => {
    if (!supportsVariantAttributes) return;
    void loadDefinitions();
    return () => {
      definitionLoadSequence.current += 1;
      definitionLoadAbort.current?.abort();
    };
  }, [loadDefinitions, supportsVariantAttributes]);

  const fieldErrors = useMemo(() => {
    const result = new Map<string, string>();
    issues.forEach((entry) => {
      if (!result.has(entry.field)) result.set(entry.field, entry.message);
    });
    return result;
  }, [issues]);

  const activeDefinitions = useMemo(
    () => (definitions ?? []).filter((definition) => definition.isActive),
    [definitions],
  );
  const reconciliationIssues = useMemo(
    () => reconciliationIssuesFor(form, definitions),
    [definitions, form],
  );
  const requiresSchemaReview = reconciliationIssues.some((entry) => entry.reason === "schema_changed");
  const aiInstruction = useMemo(() => buildProductDescriptionInstruction(aiState.settings), [aiState.settings]);
  const aiSummary = useMemo(() => summarizeAiWritingSettings(aiState.settings), [aiState.settings]);

  function clearFeedback() {
    setError("");
    setNotice("");
    setIssues([]);
  }

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    clearFeedback();
    setForm((current) => ({ ...current, [key]: value }));
  };

  function setVariant(variantId: DraftId, patch: Partial<FormState["variants"][number]>) {
    clearFeedback();
    setForm((current) => ({
      ...current,
      variants: current.variants.map((variant) =>
        variant.id === variantId ? { ...variant, ...patch } : variant,
      ),
    }));
  }

  function persistDrafts(next: StoredDraft[]) {
    const limited = next.slice(0, MAX_DRAFTS);
    setDrafts(limited);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(limited));
    } catch {
      // Private browsing/storage quota: keep drafts for this mounted session.
    }
  }

  function upsertCurrentDraft(source: StoredDraft[]): { drafts: StoredDraft[]; id: DraftId } {
    const now = Date.now();
    const id = activeDraftId ?? uniqueId("draft");
    const snapshot: StoredDraft = { id, savedAt: now, form };
    return {
      id,
      drafts: [snapshot, ...source.filter((draft) => draft.id !== id)].slice(0, MAX_DRAFTS),
    };
  }

  function resetForm(message?: string) {
    setForm({ ...EMPTY_FORM, definitionSnapshot: snapshotAttributeDefinitions(definitions ?? []) });
    setReplacementTargets({});
    setActiveDraftId(null);
    setStep("identity");
    setError("");
    setIssues([]);
    if (message) setNotice(message);
    requestAnimationFrame(() => nameRef.current?.focus());
  }

  function stashDraft() {
    if (!hasContent(form)) {
      setError("فرم خالی است؛ ابتدا بخشی از اطلاعات محصول را وارد کنید.");
      return;
    }
    const result = upsertCurrentDraft(drafts);
    persistDrafts(result.drafts);
    showToast("پیش‌نویس ذخیره شد و فرم تازه آماده است.");
    resetForm(activeDraftId === null ? "پیش‌نویس ذخیره شد و فرم تازه آماده است." : "تغییرات پیش‌نویس ذخیره شد.");
  }

  function openDraft(draft: StoredDraft) {
    if (activeDraftId === draft.id) return;
    let next = drafts;
    if (hasContent(form)) next = upsertCurrentDraft(next).drafts;
    // Keep the requested draft even when auto-saving a tenth current draft.
    if (!next.some((entry) => entry.id === draft.id)) next = [draft, ...next].slice(0, MAX_DRAFTS);
    persistDrafts(next);
    setForm(restoreDraftForm(draft, definitions));
    setReplacementTargets({});
    setActiveDraftId(draft.id);
    setStep("identity");
    setError("");
    setNotice(hasContent(form) ? "فرم قبلی خودکار به‌صورت پیش‌نویس ذخیره شد." : "پیش‌نویس برای ویرایش باز شد.");
    setIssues([]);
  }

  function removeDraft(draftId: DraftId) {
    persistDrafts(drafts.filter((draft) => draft.id !== draftId));
    if (activeDraftId === draftId) setActiveDraftId(null);
  }

  function removeVariantRow(variantId: DraftId) {
    const removed = form.variants.find((variant) => variant.id === variantId);
    const finalVariant = form.variants.length === 1 ? removed : undefined;
    clearFeedback();
    setForm((current) => ({
      ...current,
      barcode: finalVariant?.barcode || current.barcode,
      autoBarcode: finalVariant?.barcode ? finalVariant.autoBarcode : current.autoBarcode,
      variants: current.variants.filter((variant) => variant.id !== variantId),
    }));
    if (finalVariant?.barcode) {
      setNotice("بارکد آخرین تنوع به محصول ساده برگردانده شد.");
    }
  }

  function addVariantRow() {
    const firstVariant = form.variants.length === 0;
    const movedBarcode = firstVariant ? form.barcode : "";
    setForm((current) => ({
      ...current,
      barcode: firstVariant ? "" : current.barcode,
      autoBarcode: firstVariant ? false : current.autoBarcode,
      variants: [
        ...current.variants,
        {
          id: uniqueId("variant"),
          values: {},
          unresolvedValues: {},
          sku: "",
          barcode: movedBarcode,
          autoBarcode: firstVariant ? current.autoBarcode : false,
          imageMediaId: null,
          sellPrice: "",
          purchasePrice: "",
          quantity: "",
        },
      ],
    }));
    clearFeedback();
    if (movedBarcode) setNotice("بارکد محصول به تنوع اول منتقل شد؛ هر تنوع باید بارکد خودش را داشته باشد.");
  }

  /**
   * Appends the size × colour grid (#1567 P0 2.5). Same first-row barcode
   * hand-off as `addVariantRow`: when the product was still simple, its
   * barcode moves to the first generated row, never to all of them.
   */
  function generateMatrixRows(seeds: MatrixDraftSeed[], meta: { duplicates: number; truncated: number }) {
    if (seeds.length === 0) return;
    const wasSimple = form.variants.length === 0;
    const movedBarcode = wasSimple ? form.barcode : "";
    setForm((current) => ({
      ...current,
      barcode: wasSimple ? "" : current.barcode,
      autoBarcode: wasSimple ? false : current.autoBarcode,
      variants: [
        ...current.variants,
        ...seeds.map((seed, index) => ({
          id: uniqueId("variant"),
          values: { ...seed.values },
          unresolvedValues: {},
          sku: "",
          barcode: wasSimple && index === 0 ? movedBarcode : "",
          autoBarcode: wasSimple && index === 0 ? current.autoBarcode : false,
          imageMediaId: null,
          sellPrice: "",
          purchasePrice: "",
          quantity: "",
        })),
      ],
    }));
    clearFeedback();
    const parts = [`${toPersianDigits(seeds.length)} تنوع ساخته شد`];
    if (meta.duplicates > 0) parts.push(`${toPersianDigits(meta.duplicates)} تکراری رد شد`);
    if (meta.truncated > 0) parts.push(`${toPersianDigits(meta.truncated)} مورد به خاطر سقف ۱۰۰ ردیف ساخته نشد`);
    setNotice(`${parts.join("؛ ")}.`);
    showToast(`${toPersianDigits(seeds.length)} تنوع ساخته شد. قیمت و موجودی هر تنوع را جدا وارد کنید یا از «اعمال یک‌جا» استفاده کنید.`);
  }

  function acknowledgeDefinitionChanges() {
    setForm((current) => ({
      ...current,
      definitionSnapshot: snapshotAttributeDefinitions(definitions ?? []),
    }));
    setError("");
    setNotice("ساختار تازهٔ ویژگی‌ها ثبت شد؛ مقدارهای پیش‌نویس حفظ شدند و گزینه‌های نامعتبر هنوز نیاز به اصلاح دارند.");
  }

  function replacementKey(variantId: DraftId, source: string, sourceKey: string): string {
    return JSON.stringify([String(variantId), source, sourceKey]);
  }

  function repairDraftValue(
    issue: DraftAttributeReconciliationIssue,
    action: "replace" | "remove",
  ) {
    const variant = form.variants.find((entry) => entry.id === issue.variantId);
    if (!variant) return;
    if (action === "replace") {
      const targetId = replacementTargets[replacementKey(issue.variantId, issue.source, issue.sourceKey)];
      const target = activeDefinitions.find((entry) => entry.id === targetId);
      if (!target) {
        setError("برای جایگزینی، یک ویژگی فعال انتخاب کنید.");
        return;
      }
      if (variant.values[target.id]?.trim()) {
        setError(`ویژگی «${target.name}» همین حالا برای این تنوع مقدار دارد؛ آن مقدار را جداگانه تغییر دهید.`);
        return;
      }
      setForm((current) => ({
        ...current,
        variants: current.variants.map((entry) => {
          if (entry.id !== issue.variantId) return entry;
          const values = { ...entry.values, [target.id]: issue.value };
          const unresolvedValues = { ...entry.unresolvedValues };
          if (issue.source === "values") delete values[issue.sourceKey];
          else delete unresolvedValues[issue.sourceKey];
          return { ...entry, values, unresolvedValues };
        }),
      }));
      setNotice(`مقدار قدیمی «${issue.previousName}» با ویژگی فعال «${target.name}» تطبیق داده شد.`);
    } else {
      setForm((current) => ({
        ...current,
        variants: current.variants.map((entry) => {
          if (entry.id !== issue.variantId) return entry;
          const values = { ...entry.values };
          const unresolvedValues = { ...entry.unresolvedValues };
          if (issue.source === "values") delete values[issue.sourceKey];
          else delete unresolvedValues[issue.sourceKey];
          return { ...entry, values, unresolvedValues };
        }),
      }));
      setNotice(`مقدار قدیمی «${issue.previousName}» از پیش‌نویس حذف شد.`);
    }
    setReplacementTargets((current) => {
      const next = { ...current };
      delete next[replacementKey(issue.variantId, issue.source, issue.sourceKey)];
      return next;
    });
    setError("");
    setIssues([]);
  }

  function priceToRial(value: string): string | null {
    if (!value.trim()) return null;
    try {
      return money.parseText(value);
    } catch {
      return value;
    }
  }

  function requestPayload() {
    const definitionsById = new Map((definitions ?? []).map((definition) => [definition.id, definition]));
    return {
      name: form.name,
      sku: form.sku || null,
      barcode: form.barcode || null,
      coverMediaId: form.coverMediaId || null,
      galleryMediaIds: form.galleryMediaIds,
      isSellable: !form.notSellable,
      publishStatus: form.publishStatus,
      shortDescription: form.shortDescription || null,
      longDescription: form.longDescription || null,
      unit: form.unit || null,
      subUnit: form.subUnit || null,
      conversionFactor: form.conversionFactor || null,
      minOrderQty: form.minOrder || null,
      reorderReminderQty: form.reorderReminder || null,
      leadTimeDays: form.leadTimeDays || null,
      storageLocation: form.storageLocation || null,
      arrivalDate: form.arrivalDate || null,
      taxSalePercent: form.taxSalePercent || null,
      taxPurchasePercent: form.taxPurchasePercent || null,
      sellPrice: priceToRial(form.sellPrice),
      // Provenance for the audit: the advisor's suggestion and inputs are sent
      // with the product, and the server records `source: "recommendation"`
      // only when the saved price still equals the suggestion (review item 3).
      priceRecommendation: appliedRecommendation,
      purchasePrice: priceToRial(form.purchasePrice),
      quantity: form.quantity || null,
      variants: form.variants.map((variant) => ({
        sku: variant.sku || null,
        barcode: variant.barcode || null,
        imageMediaId: variant.imageMediaId || null,
        sellPrice: priceToRial(variant.sellPrice),
        purchasePrice: priceToRial(variant.purchasePrice),
        quantity: variant.quantity || null,
        attributes: Object.entries(variant.values)
          .filter(([, value]) => value.trim())
          .map(([definitionId, value]) => ({
            definitionId,
            name:
              definitionsById.get(definitionId)?.name ??
              form.definitionSnapshot[definitionId]?.name ??
              definitionId,
            value,
          })),
      })),
    };
  }

  function showIssues(nextIssues: ProductValidationIssue[]) {
    setIssues(nextIssues);
    const first = nextIssues[0];
    const remaining = nextIssues.length - 1;
    setError(
      first
        ? `${first.message}${remaining > 0 ? ` (${toPersianDigits(remaining)} مورد دیگر را هم بررسی کنید.)` : ""}`
        : "اطلاعات محصول معتبر نیست.",
    );
    const targetStep = first ? SECTION_TO_STEP[first.section] : undefined;
    if (targetStep) setStep(targetStep);
    if (first?.section === "base") requestAnimationFrame(() => nameRef.current?.focus());
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (form.variants.length > 0 && loadError) {
      setStep("attributes");
      setError("تعریف‌های ویژگی هنوز بارگیری نشده‌اند. اتصال را تازه کنید تا مقدارهای تنوع بدون حذف یا تغییر ناخواسته بررسی شوند.");
      return;
    }
    if (reconciliationIssues.length > 0) {
      setStep("attributes");
      setError("ویژگی‌های پیش‌نویس با ساختار فعلی شعبه نیاز به بازبینی دارند؛ مقدارها حفظ شده‌اند و تا اصلاح، ثبت انجام نمی‌شود.");
      return;
    }

    const parsed = parseProductCreateInput(requestPayload());
    if (!parsed.ok) {
      setNotice("");
      showIssues(parsed.issues);
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
    setIssues([]);
    const createEndpoint = supportsVariantAttributes
      ? "/api/products/items"
      : apiBase.endsWith("/items") || apiBase.endsWith("/vehicles")
        ? apiBase
        : industry === "automotive"
          ? `${apiBase}/vehicles`
          : `${apiBase}/items`;
    const result = await api<{
      item?: { id: string };
      openingStockDocumentId?: string | null;
      error?: string;
      message?: string;
      issues?: ProductValidationIssue[];
    }>(createEndpoint, {
      method: "POST",
      body: JSON.stringify(parsed.data),
    });
    setBusy(false);

    if (!result.ok) {
      if (Array.isArray(result.data.issues) && result.data.issues.length > 0) {
        const attributeSchemaChanged = result.data.issues.some((entry) =>
          [
            "unknown_attribute_definition",
            "inactive_attribute_definition",
            "invalid_attribute_value",
            "ambiguous_attribute",
          ].includes(entry.code),
        );
        if (attributeSchemaChanged) {
          await loadDefinitions();
          setStep("attributes");
          setNotice("ساختار ویژگی‌ها از زمان بارگیری فرم تغییر کرده است؛ مقدارهای این پیش‌نویس حفظ شده‌اند و اکنون می‌توانید آن‌ها را بازبینی کنید.");
        }
        showIssues(result.data.issues);
      } else if (result.data.error === "duplicate_barcode") {
        setStep(form.variants.length > 0 ? "attributes" : step);
        setError(result.data.message ?? "این بارکد قبلاً برای محصول دیگری ثبت شده است.");
      } else if (result.data.error === "no_location") {
        setError("برای ثبت محصول باید یک شعبهٔ فعال داشته باشید.");
      } else if (result.data.error === "network_error") {
        setError("ارتباط با سرور برقرار نشد. اطلاعات فرم حفظ شده است؛ دوباره تلاش کنید.");
      } else {
        setError(result.data.message ?? "محصول ذخیره نشد. اطلاعات فرم حفظ شده است؛ دوباره تلاش کنید.");
      }
      return;
    }

    if (activeDraftId !== null) {
      persistDrafts(drafts.filter((draft) => draft.id !== activeDraftId));
    }
    // GH #1567 F2 — an opening quantity is a draft opening-stock document,
    // not stock: it reaches the shelf (and the ledger) only once reviewed.
    resetForm(
      result.data.openingStockDocumentId
        ? "محصول ذخیره شد. موجودی اولیه به‌صورت پیش‌نویس سند موجودی افتتاحیه ثبت شد و پس از بازبینی و تأیید مدیر مالی به انبار و دفاتر وارد می‌شود."
        : "محصول با موفقیت ذخیره شد. می‌توانید محصول بعدی را ثبت کنید.",
    );
    setCreatedProductId(result.data.item?.id ?? null);
    showToast("محصول ثبت شد.");
  }

  function goToStep(key: StepKey) {
    setStep(key);
    setError("");
    // The panel for the new step mounts on the next render; scroll it into
    // view and move focus to its heading after that commit.
    window.requestAnimationFrame(() => {
      const panel = document.getElementById(`products-panel-${key}`);
      if (panel && typeof panel.scrollIntoView === "function") {
        panel.scrollIntoView({ block: "start", behavior: "smooth" });
      }
      document.getElementById(`products-heading-${key}`)?.focus({ preventScroll: true });
    });
  }

  function handleStepKeyDown(event: React.KeyboardEvent, index: number) {
    let target: number | null = null;
    if (event.key === "ArrowLeft") target = (index + 1) % steps.length;
    else if (event.key === "ArrowRight") target = (index - 1 + steps.length) % steps.length;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = steps.length - 1;
    if (target === null) return;
    event.preventDefault();
    const nextKey = steps[target].key;
    setStep(nextKey);
    document.getElementById(`products-tab-${nextKey}`)?.focus();
  }

  function clearAllMedia() {
    clearFeedback();
    setForm((current) => ({ ...current, coverMediaId: null, galleryMediaIds: [] }));
    showToast("همهٔ تصاویر محصول حذف شد. هر وقت خواستید دوباره اضافه کنید.");
  }

  function applyScanCode(code: string) {
    if (!scanTarget) return;
    if (scanTarget.kind === "variant") {
      setVariant(scanTarget.id as DraftId, { barcode: code, autoBarcode: false });
      showToast(`بارکد ${toPersianDigits(code)} برای تنوع ثبت شد.`);
    } else {
      clearFeedback();
      setForm((current) => ({ ...current, barcode: code, autoBarcode: false }));
      showToast(`بارکد ${toPersianDigits(code)} برای محصول ثبت شد.`);
    }
  }

  function saveAiSettings(next: AiWritingSettings) {
    const persisted = writeAiWritingSettings(draftScope, next);
    setAiState({ settings: next, saved: true });
    setAiOpen(false);
    showToast(
      persisted
        ? "تنظیمات نوشتن با هوش مصنوعی ذخیره شد و برای محصول‌های بعدی هم می‌ماند."
        : "تنظیمات برای همین نشست اعمال شد اما ذخیره‌سازی مرورگر ممکن نشد.",
    );
  }

  const sellNum = parseDisplayNumber(form.sellPrice);
  const buyNum = parseDisplayNumber(form.purchasePrice);
  const qtyNum = parseDisplayNumber(form.quantity);
  const unitLabel = formUnit(form);

  const variantSellOk =
    form.variants.length > 0 &&
    form.variants.every((variant) => {
      const value = parseDisplayNumber(variant.sellPrice) ?? sellNum;
      return value !== null && value > 0;
    });
  const variantBuyOk =
    form.variants.length > 0 &&
    form.variants.every((variant) => {
      const value = parseDisplayNumber(variant.purchasePrice) ?? buyNum;
      return value !== null && value > 0;
    });
  const variantStockOk =
    form.variants.length > 0 && form.variants.every((variant) => variant.quantity.trim() !== "");

  const checks = [
    { key: "name", label: "نام محصول", step: "identity" as const, done: form.name.trim().length > 0 },
    { key: "image", label: "تصویر اصلی محصول", step: "identity" as const, done: Boolean(form.coverMediaId) },
    { key: "price", label: "قیمت فروش", step: "pricing" as const, done: (sellNum !== null && sellNum > 0) || variantSellOk },
    { key: "buy", label: "قیمت خرید", step: "pricing" as const, done: (buyNum !== null && buyNum > 0) || variantBuyOk },
    { key: "stock", label: "موجودی اولیه", step: "pricing" as const, done: form.quantity.trim() !== "" || variantStockOk },
    { key: "short", label: "توضیح کوتاه", step: "content" as const, done: form.shortDescription.trim().length > 0 },
    { key: "long", label: "توضیح کامل", step: "content" as const, done: form.longDescription.trim().length > 0 },
    { key: "arrival", label: "تاریخ ورود به انبار", step: "order" as const, done: form.arrivalDate.trim().length > 0 },
  ];
  const doneCount = checks.filter((check) => check.done).length;
  const readinessPct = Math.round((doneCount / checks.length) * 100);

  const doneMap: Record<StepKey, boolean> = {
    identity: Boolean(form.name.trim()),
    pricing: (sellNum !== null && sellNum > 0) || variantSellOk,
    general: Boolean(form.unit.trim() && form.subUnit.trim() && form.conversionFactor.trim()),
    content: Boolean(form.shortDescription.trim() || form.longDescription.trim()),
    order: Boolean(
      form.reorderReminder.trim() ||
        form.minOrder.trim() ||
        form.leadTimeDays.trim() ||
        form.storageLocation.trim() ||
        form.arrivalDate.trim(),
    ),
    tax: Boolean(form.taxSalePercent.trim() || form.taxPurchasePercent.trim()),
    attributes: form.variants.length > 0,
  };

  let priceText = "—";
  let priceSub = "قیمت فروش را در گام ۰۲ وارد کنید.";
  let priceState: "clear" | "alert" | "" = "";
  if (sellNum !== null && sellNum > 0) {
    priceText = formatFaNumber(sellNum);
    if (buyNum !== null && buyNum > 0) {
      const profit = sellNum - buyNum;
      const profitPct = Math.round((profit / buyNum) * 100);
      if (profit >= 0) {
        priceSub = `سود هر واحد: ${formatFaNumber(profit)} ${money.unitLabel} (${toPersianDigits(profitPct)}٪ روی خرید)`;
        priceState = "clear";
      } else {
        priceSub = `زیان هر واحد: ${formatFaNumber(profit)} ${money.unitLabel} — قیمت فروش کمتر از خرید است.`;
        priceState = "alert";
      }
    } else {
      priceSub = "قیمت خرید را وارد کنید تا سود هر واحد محاسبه شود.";
    }
  }

  let stockText = "—";
  let stockSub = "موجودی اولیه را در گام ۰۲ وارد کنید.";
  if (form.quantity.trim() !== "" && qtyNum !== null) {
    stockText = formatFaNumber(qtyNum, 3);
    stockSub =
      buyNum !== null && buyNum > 0
        ? `ارزش موجودی به قیمت خرید: ${formatFaNumber(qtyNum * buyNum)} ${money.unitLabel}`
        : "برای محاسبهٔ ارزش موجودی، قیمت خرید را وارد کنید.";
  }

  const variantNames = activeDefinitions.map((definition) => definition.name).filter(Boolean);
  const variantSub =
    form.variants.length === 0
      ? "محصول ساده؛ بدون تنوع"
      : variantNames.length
        ? `${variantNames.join(" و ")} — ${toPersianDigits(form.variants.length)} ترکیب ساخته شده است.`
        : `${toPersianDigits(form.variants.length)} تنوع ساخته شده است.`;

  const submitLabel = busy
    ? "در حال ثبت…"
    : form.variants.length > 0
      ? "ثبت محصول و تنوع‌ها"
      : "ثبت محصول";

  if (definitions === null) {
    return (
      <div className={styles.root}>
        <section className={styles.panel}>
          <div className={styles.panelBody}>
            <LoadingSkeleton rows={6} label="در حال آماده‌سازی فرم محصول" />
          </div>
        </section>
      </div>
    );
  }

  const baseStep = steps.find((entry) => entry.key === step) ?? steps[0];
  const currentStep =
    step === "attributes" && isWatchSpecialist
      ? {
          ...baseStep,
          title: "مشخصات محصول ساده",
          description:
            "برای این نوع کسب‌وکار، ویژگی‌های رنگ/سایز و ماتریس تنوع در دسترس نیستند؛ این گام فقط ثبت یک محصول ساده را کامل می‌کند و مدل یا دستگاه سریال‌دار ساعت در «عملیات ساعت» ثبت می‌شود.",
        }
      : baseStep;
  const currentStepIndex = steps.findIndex((entry) => entry.key === step);
  const previousStepKey = currentStepIndex > 0 ? steps[currentStepIndex - 1].key : null;

  return (
    <div className={styles.root}>
      <header className={styles.commandHeader}>
        <div className={styles.commandRow1}>
          <div className={styles.commandTitleWrap}>
            <div className={styles.commandTitleGroup}>
              <h1 className={styles.title}>افزودن محصول</h1>
              <span className={`${styles.pill} ${activeDraftId !== null ? styles.pillWarn : ""}`}>
                {activeDraftId !== null
                  ? "در حال ویرایش پیش‌نویس"
                  : isWatchSpecialist
                    ? "محصول ساده"
                    : "محصول جدید"}
              </span>
            </div>
            <p className={styles.commandSubtitle}>
              {isWatchSpecialist
                ? "ثبت محصول ساده (بدون تنوع) با قیمت، موجودی اولیه، واحد، سفارش، مالیات و بارکد — مدل و دستگاه سریال‌دار ساعت در «عملیات ساعت» ثبت می‌شود. پیش‌نویس‌ها فقط روی همین دستگاه می‌مانند."
                : "ثبت محصول ساده یا خانوادهٔ چندتنوعی با قیمت، موجودی اولیه، واحد، سفارش، مالیات و بارکد — پیش‌نویس‌ها فقط روی همین دستگاه می‌مانند."}
            </p>
          </div>
          <div className={styles.commandActions}>
            {step !== "attributes" ? (
              <button
                type="submit"
                form="product-add-form"
                className={`${styles.btn} ${styles.btnPrimary} ${styles.topSubmit}`}
                disabled={busy}
              >
                <CheckIcon size={15} aria-hidden="true" />
                <span>{submitLabel}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={styles.btn}
              disabled={busy || !hasContent(form)}
              onClick={stashDraft}
            >
              <SaveIcon size={15} aria-hidden="true" />
              ذخیره پیش‌نویس
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnGhost}`}
              aria-expanded={guideOpen}
              aria-controls="products-guide"
              onClick={() => setGuideOpen((open) => !open)}
            >
              <BookOpenIcon size={15} aria-hidden="true" />
              راهنما
            </button>
          </div>
        </div>
        {guideOpen ? (
          <div
            className={`${styles.helperPopover} ${styles.helperPopoverOpen}`}
            id="products-guide"
            role="region"
            aria-label="راهنمای افزودن محصول"
          >
            <span>
              ابتدا نام محصول را در گام «مشخصات اصلی» وارد کنید. قیمت و موجودی را در گام «قیمت‌گذاری» بگذارید و اگر محصول رنگ یا سایز دارد، در گام «تنوع‌ها» برایش تنوع بسازید. تا وقتی «ثبت محصول» را نزنید چیزی به حساب‌ها و انبار نمی‌رود؛ می‌توانید فرم را نیمه‌کاره به‌عنوان پیش‌نویس ذخیره کنید و بعداً از کارت «پیش‌نویس‌ها» ادامه دهید.
            </span>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnGhost} ${styles.btnSm}`}
              aria-label="بستن راهنما"
              onClick={() => {
                setGuideOpen(false);
                nameRef.current?.focus();
              }}
            >
              <XIcon size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}
        <div className={styles.commandRow2}>
          <div className={styles.row2Group}>
            <span className={styles.row2Label}>گام فعلی:</span>
            <span className={`${styles.pill} ${styles.pillLive}`}>
              <span className={styles.liveDot} aria-hidden="true" />
              <span>
                {stepNumber(currentStepIndex)} · {currentStep.label}
              </span>
            </span>
            <span className={styles.pill}>واحد پول: {money.unitLabel}</span>
          </div>
          <div className={styles.row2Group}>
            <span className={styles.pill}>پیش‌نویس‌ها روی همین دستگاه می‌مانند</span>
          </div>
        </div>
      </header>

      <div className={styles.alerts} id="products-form-alerts" aria-live="polite">
        {error ? (
          <div className={`${styles.alert} ${styles.alertDanger}`} role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <div className={styles.alertBody}>{error}</div>
          </div>
        ) : null}
        {notice ? (
          <div className={`${styles.alert} ${styles.alertSuccess}`} role="status">
            <CheckCircle2Icon aria-hidden="true" />
            <div className={styles.alertBody}>
              {notice}
              {notice.startsWith("محصول با موفقیت") ? (
                <>
                  {" "}
                  <Link href={accountingProductsHref()} className={styles.link}>
                    مشاهدهٔ فهرست محصولات
                  </Link>
                </>
              ) : null}
            </div>
          </div>
        ) : null}
        {loadError ? (
          <div className={`${styles.alert} ${styles.alertDanger}`} role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <div className={styles.alertBody}>{loadError}</div>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnSm}`}
              disabled={busy}
              onClick={() => void loadDefinitions()}
            >
              تلاش دوباره
            </button>
          </div>
        ) : null}
        {reconciliationIssues.length > 0 ? (
          <section className={`${styles.alert} ${styles.alertWarn}`} role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <div className={styles.alertBody}>
              <strong>مقدارهای تنوع این پیش‌نویس تغییر نکرده‌اند؛ پیش از ثبت باید تعریف‌های شعبه را بازبینی کنید.</strong>
              <ul className={styles.alertList}>
                {reconciliationIssues.slice(0, 5).map((entry, index) => (
                  <li key={`${entry.variantId}-${entry.source}-${entry.sourceKey}-${entry.reason}-${index}`}>
                    تنوع {toPersianDigits(form.variants.findIndex((variant) => variant.id === entry.variantId) + 1)} ·{" "}
                    {reconciliationIssueText(entry)}
                  </li>
                ))}
                {reconciliationIssues.length > 5 ? (
                  <li>و {toPersianDigits(reconciliationIssues.length - 5)} مورد دیگر</li>
                ) : null}
              </ul>
            </div>
            {requiresSchemaReview ? (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnSm}`}
                disabled={busy}
                onClick={acknowledgeDefinitionChanges}
              >
                ساختار تازه را بررسی کردم؛ مقدارها را حفظ کن
              </button>
            ) : null}
          </section>
        ) : null}
        {createdProductId && supportsVariantAttributes ? (
          <section className={styles.panel}>
            <div className={styles.panelBody}>
              <ProductPublicationPanel
                localId={createdProductId}
                links={[]}
                duplicate={false}
                open
                onQueued={() => {}}
              />
            </div>
          </section>
        ) : null}
      </div>

      <section className={styles.cockpit} aria-label="وضعیت زندهٔ محصول">
        <span className={`${styles.crosshair} ${styles.crosshairTr}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.crosshairTl}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.crosshairBr}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.crosshairBl}`} aria-hidden="true">+</span>
        <div className={styles.cockpitGrid}>
          <div
            className={`${styles.cockpitCell} ${doneCount === checks.length ? styles.cockpitClear : doneCount > 0 ? styles.cockpitAlert : ""}`}
          >
            <div className={styles.cockpitLabel}>
              <span>آمادگی انتشار</span>
              <span className={styles.cockpitIco} aria-hidden="true">
                <ShieldCheckIcon size={13} />
              </span>
            </div>
            <div className={`${styles.cockpitValue} ${styles.num}`}>{toPersianDigits(readinessPct)}٪</div>
            <div
              className={styles.readinessBar}
              role="progressbar"
              aria-label="آمادگی انتشار"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={readinessPct}
            >
              <span style={{ width: `${readinessPct}%` }} />
            </div>
            <div className={styles.cockpitSub}>
              {toPersianDigits(doneCount)} از {toPersianDigits(checks.length)} مورد کامل است
            </div>
          </div>
          <div
            className={`${styles.cockpitCell} ${priceState === "clear" ? styles.cockpitClear : priceState === "alert" ? styles.cockpitAlert : ""}`}
          >
            <div className={styles.cockpitLabel}>
              <span>قیمت فروش</span>
              <span className={styles.cockpitIco} aria-hidden="true">
                <WalletIcon size={13} />
              </span>
            </div>
            <div className={`${styles.cockpitValue} ${styles.num}`}>
              {priceText}
              {priceText !== "—" ? <small>{money.unitLabel}</small> : null}
            </div>
            <div className={styles.cockpitSub}>{priceSub}</div>
          </div>
          <div className={styles.cockpitCell}>
            <div className={styles.cockpitLabel}>
              <span>موجودی اولیه</span>
              <span className={styles.cockpitIco} aria-hidden="true">
                <BoxIcon size={13} />
              </span>
            </div>
            <div className={`${styles.cockpitValue} ${styles.num}`}>
              {stockText}
              {stockText !== "—" ? <small>{unitLabel}</small> : null}
            </div>
            <div className={styles.cockpitSub}>{stockSub}</div>
          </div>
          <div className={styles.cockpitCell}>
            <div className={styles.cockpitLabel}>
              <span>تنوع‌ها</span>
              <span className={styles.cockpitIco} aria-hidden="true">
                <Layers3Icon size={13} />
              </span>
            </div>
            <div className={`${styles.cockpitValue} ${styles.num}`}>
              {toPersianDigits(form.variants.length)} <small>تنوع</small>
            </div>
            <div className={styles.cockpitSub}>{variantSub}</div>
          </div>
        </div>
      </section>

      <div className={styles.studioLayout}>
        <form id="product-add-form" className={styles.studioMain} noValidate onSubmit={save}>
          <div data-tour-id="product-new.tabs">
            <div className={styles.stepRail} role="tablist" aria-label="گام‌های ثبت محصول">
              {steps.map((entry, index) => {
                const active = entry.key === step;
                const done = doneMap[entry.key];
                return (
                  <button
                    key={entry.key}
                    type="button"
                    role="tab"
                    id={`products-tab-${entry.key}`}
                    aria-controls={`products-panel-${entry.key}`}
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    aria-label={entry.label}
                    className={`${styles.stepTab} ${done ? styles.stepDone : ""}`}
                    onClick={() => {
                      setStep(entry.key);
                      setError("");
                    }}
                    onKeyDown={(event) => handleStepKeyDown(event, index)}
                  >
                    <span className={`${styles.stepNum} ${styles.num}`} aria-hidden="true">
                      <span className={styles.numTxt}>{stepNumber(index)}</span>
                      <CheckIcon size={13} />
                    </span>
                    <span className={styles.stepCopy}>
                      <strong>{entry.label}</strong>
                      <span className={styles.stepShort}>{entry.short}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <fieldset disabled={busy} className={styles.fieldset}>
            <section
              className={`${styles.panel} ${styles.tabPanel}`}
              id={`products-panel-${step}`}
              role="tabpanel"
              aria-labelledby={`products-tab-${step}`}
              tabIndex={0}
            >
              <div className={styles.panelHeading}>
                <div className={styles.stepHeadingMain} id={`products-heading-${step}`} tabIndex={-1}>
                  <span className={styles.stepOverline}>
                    گام {stepNumber(currentStepIndex)} از ۰۷
                  </span>
                  <h2>{currentStep.title}</h2>
                  <p>{currentStep.description}</p>
                </div>
                <span
                  className={`${styles.pill} ${
                    doneMap[step]
                      ? styles.pillSuccess
                      : step === "identity" || step === "pricing"
                        ? styles.pillWarn
                        : ""
                  }`}
                >
                  {doneMap[step]
                    ? "تکمیل شد"
                    : step === "identity" || step === "pricing"
                      ? "نیاز به توجه"
                      : "اختیاری"}
                </span>
              </div>

              <div className={styles.panelBody}>
                {step === "identity" ? (
                  <div className={styles.grid2} data-tour-id="product-new.identity">
                    <label className={`${styles.field} ${styles.span2}`}>
                      <span className={styles.fieldLabel}>
                        نام محصول <span className={styles.req} aria-hidden="true">*</span>
                      </span>
                      <input
                        ref={nameRef}
                        className={styles.input}
                        value={form.name}
                        onChange={(event) => set("name", event.target.value)}
                        maxLength={200}
                        autoComplete="off"
                        aria-required="true"
                        aria-invalid={fieldErrors.has("name") || undefined}
                        placeholder="مثلاً پیراهن مردانه"
                      />
                      {fieldErrors.get("name") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("name")}</span>
                      ) : null}
                    </label>

                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor="products-barcode">
                        {form.variants.length > 0 ? "بارکد خانواده" : "بارکد"}
                      </label>
                      <div className={styles.barcodeRow}>
                        <input
                          id="products-barcode"
                          className={`${styles.input} ${styles.ltr}`}
                          dir="ltr"
                          value={form.barcode}
                          onChange={(event) => set("barcode", event.target.value)}
                          disabled={form.autoBarcode || form.variants.length > 0}
                          maxLength={256}
                          autoComplete="off"
                          aria-invalid={fieldErrors.has("barcode") || undefined}
                          placeholder={
                            form.variants.length > 0 ? "برای خانواده استفاده نمی‌شود" : "اسکن یا ورود بارکد"
                          }
                        />
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnSoft} ${styles.scanTrigger}`}
                          disabled={form.variants.length > 0}
                          onClick={() => setScanTarget({ kind: "product" })}
                          aria-label="اسکن بارکد محصول با دوربین گوشی یا بارکدخوان"
                        >
                          <ScanBarcodeIcon size={16} aria-hidden="true" />
                          اسکن بارکد
                        </button>
                      </div>
                      <p className={styles.fieldHint}>
                        {form.variants.length > 0
                          ? "برای محصول چندتنوعی، بارکد را داخل کارت هر تنوع وارد کنید."
                          : "بارکد را با دوربین گوشی یا بارکدخوان اسکن کنید یا دستی وارد کنید؛ EAN-۱۳، UPC یا کد داخلی پذیرفته می‌شود."}
                      </p>
                      {form.variants.length === 0 ? (
                        <label className={styles.checkRow}>
                          <input
                            type="checkbox"
                            checked={form.autoBarcode}
                            onChange={(event) => {
                              const checked = event.target.checked;
                              set("autoBarcode", checked);
                              if (checked) set("barcode", generatedBarcode());
                            }}
                          />
                          ایجاد خودکار بارکد EAN-۱۳
                        </label>
                      ) : null}
                      {fieldErrors.get("barcode") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("barcode")}</span>
                      ) : null}
                    </div>

                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor="products-sku">
                        کد کالا
                      </label>
                      <input
                        id="products-sku"
                        className={`${styles.input} ${styles.ltr}`}
                        dir="ltr"
                        value={form.sku}
                        onChange={(event) => set("sku", event.target.value)}
                        disabled={form.autoSku}
                        maxLength={100}
                        autoComplete="off"
                        aria-invalid={fieldErrors.has("sku") || undefined}
                        placeholder="مثلاً SH-10"
                      />
                      <p className={styles.fieldHint}>کد کوتاه داخلی برای جستجو و گزارش‌ها</p>
                      <label className={styles.checkRow}>
                        <input
                          type="checkbox"
                          checked={form.autoSku}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            set("autoSku", checked);
                            if (checked) set("sku", generatedSku());
                          }}
                        />
                        ایجاد خودکار کد کالا
                      </label>
                      {fieldErrors.get("sku") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("sku")}</span>
                      ) : null}
                    </div>

                    <div className={styles.span2}>
                      <label className={styles.checkBand}>
                        <input
                          type="checkbox"
                          checked={form.notSellable}
                          onChange={(event) => set("notSellable", event.target.checked)}
                        />
                        این محصول فعلاً قابل فروش نیست
                      </label>
                    </div>

                    <ProductMediaField
                      coverMediaId={form.coverMediaId}
                      galleryMediaIds={form.galleryMediaIds}
                      onCoverChange={(id) => set("coverMediaId", id)}
                      onGalleryChange={(ids) => set("galleryMediaIds", ids)}
                      onClearAll={clearAllMedia}
                      onOpen={() => setMediaOpen(true)}
                      disabled={busy}
                      coverError={fieldErrors.get("coverMediaId")}
                      galleryError={fieldErrors.get("galleryMediaIds")}
                    />
                  </div>
                ) : null}

                {step === "pricing" ? (
                  <div>
                    <div className={styles.grid3}>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>قیمت فروش ({money.unitLabel})</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          value={form.sellPrice}
                          allowNegative={false}
                          onChange={(event) => {
                            set("sellPrice", event.target.value);
                            setAppliedRecommendation(null);
                          }}
                          aria-invalid={fieldErrors.has("sellPrice") || undefined}
                          placeholder="۰"
                        />
                        <span className={styles.fieldHint}>در صورت ورود، باید بیشتر از صفر باشد.</span>
                        {fieldErrors.get("sellPrice") ? (
                          <span className={styles.fieldError}>{fieldErrors.get("sellPrice")}</span>
                        ) : null}
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>قیمت خرید ({money.unitLabel})</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          value={form.purchasePrice}
                          allowNegative={false}
                          onChange={(event) => set("purchasePrice", event.target.value)}
                          aria-invalid={fieldErrors.has("purchasePrice") || undefined}
                          placeholder="۰"
                        />
                        <span className={styles.fieldHint}>می‌تواند بدون موجودی اولیه ثبت شود.</span>
                        {fieldErrors.get("purchasePrice") ? (
                          <span className={styles.fieldError}>{fieldErrors.get("purchasePrice")}</span>
                        ) : null}
                      </label>
                      <label className={styles.field}>
                        <span className={styles.fieldLabel}>موجودی اولیه</span>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          inputMode="decimal"
                          allowDecimal
                          allowNegative={false}
                          value={form.quantity}
                          onChange={(event) => set("quantity", event.target.value)}
                          aria-invalid={fieldErrors.has("quantity") || undefined}
                          placeholder="۰"
                        />
                        <span className={styles.fieldHint}>
                          به‌صورت پیش‌نویس سند موجودی افتتاحیه ثبت می‌شود و پس از بازبینی به انبار و دفاتر می‌رسد. مقدار اعشاری هم پذیرفته می‌شود.
                        </span>
                        {fieldErrors.get("quantity") ? (
                          <span className={styles.fieldError}>{fieldErrors.get("quantity")}</span>
                        ) : null}
                      </label>
                    </div>
                    {supportsVariantAttributes ? (
                      <RetailPriceAdvisor
                        purchasePrice={form.purchasePrice}
                        sellPrice={form.sellPrice}
                        taxSalePercent={form.taxSalePercent}
                        onApply={(price, recommendation) => {
                          set("sellPrice", price);
                          setAppliedRecommendation(recommendation);
                        }}
                      />
                    ) : null}
                  </div>
                ) : null}

                {step === "general" ? (
                  <div className={styles.grid3}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>واحد اصلی</span>
                      <input
                        className={styles.input}
                        value={form.unit}
                        onChange={(event) => set("unit", event.target.value)}
                        maxLength={50}
                        aria-invalid={fieldErrors.has("unit") || undefined}
                        placeholder="عدد"
                      />
                      {fieldErrors.get("unit") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("unit")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>واحد فرعی</span>
                      <input
                        className={styles.input}
                        value={form.subUnit}
                        onChange={(event) => set("subUnit", event.target.value)}
                        maxLength={50}
                        aria-invalid={fieldErrors.has("subUnit") || undefined}
                        placeholder="کارتن"
                      />
                      {fieldErrors.get("subUnit") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("subUnit")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>ضریب تبدیل</span>
                      <PersianNumberInput
                        className={`${styles.input} ${styles.ltr} ${styles.num}`}
                        dir="ltr"
                        inputMode="decimal"
                        allowDecimal
                        allowNegative={false}
                        value={form.conversionFactor}
                        onChange={(event) => set("conversionFactor", event.target.value)}
                        aria-invalid={fieldErrors.has("conversionFactor") || undefined}
                        placeholder="۲۴"
                      />
                      <span className={styles.fieldHint}>مثلاً هر کارتن شامل ۲۴ عدد است.</span>
                      {fieldErrors.get("conversionFactor") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("conversionFactor")}</span>
                      ) : null}
                    </label>
                  </div>
                ) : null}

                {step === "content" ? (
                  <ProductContentFields
                    variant="v20"
                    value={{
                      publishStatus: form.publishStatus,
                      shortDescription: form.shortDescription,
                      longDescription: form.longDescription,
                    }}
                    onChange={(patch) => {
                      clearFeedback();
                      setForm((current) => ({ ...current, ...patch }));
                    }}
                    facts={{ name: form.name, sku: form.sku, unit: form.unit }}
                    disabled={busy}
                    errors={{
                      publishStatus: fieldErrors.get("publishStatus"),
                      shortDescription: fieldErrors.get("shortDescription"),
                      longDescription: fieldErrors.get("longDescription"),
                    }}
                    instruction={aiInstruction}
                    settingsSummary={aiSummary}
                    onOpenSettings={() => setAiOpen(true)}
                  />
                ) : null}

                {step === "order" ? (
                  <div className={styles.grid2}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>نقطهٔ یادآوری سفارش</span>
                      <PersianNumberInput
                        className={`${styles.input} ${styles.ltr} ${styles.num}`}
                        dir="ltr"
                        inputMode="decimal"
                        allowDecimal
                        allowNegative={false}
                        value={form.reorderReminder}
                        onChange={(event) => set("reorderReminder", event.target.value)}
                        aria-invalid={fieldErrors.has("reorderReminderQty") || undefined}
                        placeholder="۵"
                      />
                      <span className={styles.fieldHint}>وقتی موجودی به این مقدار رسید، یادآوری شود.</span>
                      {fieldErrors.get("reorderReminderQty") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("reorderReminderQty")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>حداقل مقدار سفارش</span>
                      <PersianNumberInput
                        className={`${styles.input} ${styles.ltr} ${styles.num}`}
                        dir="ltr"
                        inputMode="decimal"
                        allowDecimal
                        allowNegative={false}
                        value={form.minOrder}
                        onChange={(event) => set("minOrder", event.target.value)}
                        aria-invalid={fieldErrors.has("minOrderQty") || undefined}
                        placeholder="۱۰"
                      />
                      {fieldErrors.get("minOrderQty") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("minOrderQty")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>زمان تحویل (روز)</span>
                      <PersianNumberInput
                        className={`${styles.input} ${styles.ltr} ${styles.num}`}
                        dir="ltr"
                        allowDecimal={false}
                        allowNegative={false}
                        value={form.leadTimeDays}
                        onChange={(event) => set("leadTimeDays", event.target.value)}
                        aria-invalid={fieldErrors.has("leadTimeDays") || undefined}
                        placeholder="۳"
                      />
                      {fieldErrors.get("leadTimeDays") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("leadTimeDays")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>محل نگهداری کالا</span>
                      <input
                        className={styles.input}
                        value={form.storageLocation}
                        onChange={(event) => set("storageLocation", event.target.value)}
                        maxLength={200}
                        aria-invalid={fieldErrors.has("storageLocation") || undefined}
                        placeholder="راهرو ۱، قفسه ۲، طبقه ۳"
                      />
                      {fieldErrors.get("storageLocation") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("storageLocation")}</span>
                      ) : null}
                    </label>
                    <div className={`${styles.field} ${styles.span2}`}>
                      <label className={styles.fieldLabel} htmlFor="products-arrival-date">
                        تاریخ ورود به انبار (اختیاری)
                      </label>
                      <div className={styles.dateRow}>
                        <JalaliDatePicker
                          id="products-arrival-date"
                          value={form.arrivalDate}
                          onChange={(iso) => {
                            clearFeedback();
                            setForm((current) => ({ ...current, arrivalDate: iso }));
                          }}
                          className={styles.input}
                          clearable={false}
                          placeholder="۱۴۰۵/۰۹/۲۵"
                        />
                        <button
                          type="button"
                          className={styles.btn}
                          onClick={() => {
                            clearFeedback();
                            setForm((current) => ({ ...current, arrivalDate: isoToday() }));
                          }}
                        >
                          امروز
                        </button>
                        <button
                          type="button"
                          className={`${styles.btn} ${styles.btnGhost}`}
                          onClick={() => {
                            clearFeedback();
                            setForm((current) => ({ ...current, arrivalDate: "" }));
                          }}
                        >
                          پاک کردن
                        </button>
                      </div>
                      <span className={styles.fieldHint}>
                        تاریخ را به شمسی انتخاب کنید (مثلاً ۱۴۰۵/۰۹/۲۵). خالی یعنی تاریخ ثبت محصول.
                      </span>
                      {fieldErrors.get("arrivalDate") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("arrivalDate")}</span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {step === "tax" ? (
                  <div className={styles.grid2}>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>مالیات فروش (درصد)</span>
                      <div className={styles.inputWrap}>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          inputMode="decimal"
                          allowDecimal
                          allowNegative={false}
                          grouping={false}
                          value={form.taxSalePercent}
                          onChange={(event) => set("taxSalePercent", event.target.value)}
                          aria-invalid={fieldErrors.has("taxSalePercent") || undefined}
                          placeholder="۱۰"
                        />
                        <span className={styles.inputSuffix} aria-hidden="true">
                          ٪
                        </span>
                      </div>
                      {fieldErrors.get("taxSalePercent") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("taxSalePercent")}</span>
                      ) : null}
                    </label>
                    <label className={styles.field}>
                      <span className={styles.fieldLabel}>مالیات خرید (درصد)</span>
                      <div className={styles.inputWrap}>
                        <PersianNumberInput
                          className={`${styles.input} ${styles.ltr} ${styles.num}`}
                          dir="ltr"
                          inputMode="decimal"
                          allowDecimal
                          allowNegative={false}
                          grouping={false}
                          value={form.taxPurchasePercent}
                          onChange={(event) => set("taxPurchasePercent", event.target.value)}
                          aria-invalid={fieldErrors.has("taxPurchasePercent") || undefined}
                          placeholder="۱۰"
                        />
                        <span className={styles.inputSuffix} aria-hidden="true">
                          ٪
                        </span>
                      </div>
                      {fieldErrors.get("taxPurchasePercent") ? (
                        <span className={styles.fieldError}>{fieldErrors.get("taxPurchasePercent")}</span>
                      ) : null}
                    </label>
                  </div>
                ) : null}

                {step === "attributes" && isWatchSpecialist ? (
                  <div className={styles.specialistGate}>
                    <div className={styles.specialistGateHead}>
                      <Layers3Icon size={18} aria-hidden="true" />
                      <strong>محصول ساده (بدون تنوع ویژگی‌محور)</strong>
                    </div>
                    <p>
                      تنوع‌های ویژگی‌محور (رنگ، سایز یا ماتریس) برای این نوع کسب‌وکار در دسترس نیستند؛
                      این فرم یک محصول ساده با قیمت و موجودی ثبت می‌کند. برای ثبت ساعت با مشخصات فنی،
                      مدل و سریال دستگاه را در عملیات ساعت وارد کنید.
                    </p>
                    <div className={styles.specialistGateActions}>
                      <Link href="/accounting/watch" className={`${styles.btn} ${styles.btnPrimary}`}>
                        عملیات ساعت · افزودن مدل ساعت
                      </Link>
                      <span className={styles.specialistGateHint}>
                        سپس در همان صفحه «ثبت دستگاه» را برای شمارهٔ سریال و گارانتی بزنید.
                      </span>
                    </div>
                  </div>
                ) : step === "attributes" ? (
                  <VariantPanel
                    form={form}
                    activeDefinitions={activeDefinitions}
                    definitions={definitions}
                    fieldErrors={fieldErrors}
                    issues={issues}
                    reconciliationIssues={reconciliationIssues}
                    replacementTargets={replacementTargets}
                    setReplacementTargets={setReplacementTargets}
                    busy={busy}
                    moneyUnitLabel={money.unitLabel}
                    onSetVariant={setVariant}
                    onAddVariant={addVariantRow}
                    onRemoveVariant={removeVariantRow}
                    onGenerateMatrix={generateMatrixRows}
                    onRepair={repairDraftValue}
                    onOpenScanner={setScanTarget}
                    onNotice={setNotice}
                    onError={setError}
                    matrixOpen={matrixOpen}
                    onMatrixOpenChange={setMatrixOpen}
                    supportsVariants={supportsVariantAttributes}
                  />
                ) : null}
              </div>

              <div className={styles.panelFoot}>
                {previousStepKey ? (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnGhost}`}
                    onClick={() => goToStep(previousStepKey)}
                  >
                    <ArrowRightIcon size={15} aria-hidden="true" />
                    مرحله قبل
                  </button>
                ) : (
                  <span />
                )}
                <span className={`${styles.stepFootCount} ${styles.num}`}>
                  {stepNumber(currentStepIndex)} / ۰۷
                </span>
                {currentStep.next ? (
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    onClick={() => goToStep(steps[currentStepIndex + 1].key)}
                  >
                    {`مرحله بعد: ${currentStep.next}`}
                    <ArrowLeftIcon size={15} aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    className={`${styles.btn} ${styles.btnPrimary} ${styles.footSubmit}`}
                    disabled={busy}
                  >
                    <CheckIcon size={15} aria-hidden="true" />
                    {submitLabel}
                  </button>
                )}
              </div>
            </section>
          </fieldset>

          <div className={styles.mobileSave} aria-label="ثبت محصول" data-tour-id="product-new.save">
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary} ${styles.btnLg}`} disabled={busy}>
              <CheckIcon size={15} aria-hidden="true" />
              {submitLabel}
            </button>
            <button
              type="button"
              className={styles.btn}
              disabled={busy || !hasContent(form)}
              onClick={stashDraft}
            >
              <RotateCcwIcon size={15} aria-hidden="true" />
              ذخیره پیش‌نویس و فرم جدید
            </button>
          </div>
        </form>

        <aside className={styles.studioSide} aria-label="پیش‌نویس‌ها و آمادگی انتشار">
          <section
            className={styles.panel}
            data-tour-id="product-new.drafts"
            aria-labelledby="products-drafts-title"
          >
            <div className={`${styles.panelHeading} ${styles.sideHeading}`}>
              <div className={styles.sideHeadingTitle}>
                <span className={styles.sideIco} aria-hidden="true">
                  <SaveIcon size={14} />
                </span>
                <h2 id="products-drafts-title">پیش‌نویس‌ها</h2>
              </div>
              <span className={`${styles.pill} ${styles.num}`} aria-label="تعداد پیش‌نویس‌ها">
                {toPersianDigits(drafts.length)}
              </span>
            </div>
            <div className={styles.sideBody}>
              <p className={styles.sideDesc}>فقط روی همین دستگاه و برای همین شعبه نگهداری می‌شوند.</p>
              <div
                className={`${styles.statusStrip} ${doneCount > 0 && doneCount < checks.length ? styles.statusStripAlert : ""}`}
                aria-live="polite"
              >
                <span>
                  آمادگی انتشار:{" "}
                  <b>
                    {toPersianDigits(doneCount)} از {toPersianDigits(checks.length)} مورد
                  </b>
                </span>
                <span className={styles.statusMeter} aria-hidden="true">
                  <span style={{ width: `${readinessPct}%` }} />
                </span>
              </div>
              {drafts.length > 0 ? (
                <ul className={styles.draftsList}>
                  {drafts.map((draft) => {
                    const active = activeDraftId === draft.id;
                    const label = draft.form.name.trim() || "محصول بدون نام";
                    return (
                      <li
                        key={String(draft.id)}
                        className={`${styles.draftItem} ${active ? styles.draftItemActive : ""}`}
                      >
                        <button
                          type="button"
                          className={styles.draftOpen}
                          onClick={() => openDraft(draft)}
                          aria-current={active ? "true" : undefined}
                        >
                          <strong>{label}</strong>
                          <small>
                            {active ? "در حال ویرایش · " : ""}
                            {draftDate(draft.savedAt)}
                          </small>
                        </button>
                        <button
                          type="button"
                          className={styles.draftDel}
                          aria-label={`حذف پیش‌نویس ${label}`}
                          onClick={() => removeDraft(draft.id)}
                        >
                          <Trash2Icon size={15} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className={styles.draftEmpty}>پیش‌نویسی ذخیره نشده است.</p>
              )}
            </div>
          </section>
          <section
            className={`${styles.panel} ${styles.sideNoteCard}`}
            aria-label="یادآوری ثبت محصول"
          >
            <div className={styles.sideNoteBody}>
              <p className={styles.sideNote}>
                <ShieldCheckIcon size={14} aria-hidden="true" />
                <span>تا وقتی «ثبت محصول» را نزنید چیزی به حساب‌ها و انبار نمی‌رود.</span>
              </p>
            </div>
          </section>
        </aside>
      </div>

      <MediaStudioDrawer
        open={mediaOpen}
        onClose={() => setMediaOpen(false)}
        coverMediaId={form.coverMediaId}
        galleryMediaIds={form.galleryMediaIds}
        onCoverChange={(id) => set("coverMediaId", id)}
        onGalleryChange={(ids) => set("galleryMediaIds", ids)}
        disabled={busy}
      />
      <AiSettingsDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        settings={aiState.settings}
        saved={aiState.saved}
        onSave={saveAiSettings}
      />
      <BarcodeScanDrawer
        open={scanTarget !== null}
        target={scanTarget ?? { kind: "product" }}
        onClose={() => setScanTarget(null)}
        onApply={applyScanCode}
      />
      {toast ? (
        <div className={styles.toast} aria-live="polite">
          <InfoIcon size={15} aria-hidden="true" />
          <span>{toast}</span>
        </div>
      ) : null}
    </div>
  );
}
