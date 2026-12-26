"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { UnsavedChangesDialog, useUnsavedChangesGuard } from "@/components/navigation/unsaved-changes-guard";
import { CatalogueTabs } from "@/app/dashboard/catalogue/catalogue-ui";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { MediaImageField } from "@/app/dashboard/media/media-picker";
import { ProductContentFields } from "@/app/dashboard/products/product-content-fields";
import { MediaStudioDrawer, ProductMediaField } from "@/app/dashboard/products/v20/media-field";
import { EMPTY_FORM, type FormState } from "@/app/dashboard/products/v20/studio-model";
import { useResourceIdentityGeneration } from "@/app/dashboard/resource-identity";
import { V18Alert, V18Button, V18Field, V18Modal, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { V18FormPageSkeleton, V18PageHeader } from "@/app/dashboard/v18/v18-page";
import { api, errorMessage } from "@/app/dashboard/ui";
import { toLatinDigits } from "@/lib/digits";
import type { Industry } from "@/lib/industries";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";
import type { Item, ItemMetaPatch } from "@/lib/items-service";

const tabs = [
  { key: "identity", label: "مشخصات و تصاویر" },
  { key: "content", label: "توضیحات و انتشار" },
  { key: "order", label: "واحد و سفارش" },
  { key: "tax", label: "مالیات" },
  { key: "variants", label: "تنوع‌ها" },
] as const;
type Section = (typeof tabs)[number]["key"];

type Variant = {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  imageMediaId: string | null;
  isActive: boolean;
};
type VariantPatch = Pick<Variant, "id"> & Partial<Omit<Variant, "id" | "name">>;

type EditResponse = {
  item: Item;
  galleryMediaIds: string[];
  variants: Item[];
};
type Failure = { error?: string; message?: string };

const numericFields = [
  { form: "conversionFactor", key: "conversionFactor", section: "order", label: "ضریب تبدیل" },
  { form: "minOrder", key: "minOrderQty", section: "order", label: "حداقل تعداد سفارش" },
  { form: "reorderReminder", key: "reorderReminderQty", section: "order", label: "آستانهٔ یادآوری سفارش" },
  { form: "leadTimeDays", key: "leadTimeDays", section: "order", label: "زمان تأمین (روز)" },
  { form: "taxSalePercent", key: "taxSalePercent", section: "tax", label: "مالیات فروش (درصد)" },
  { form: "taxPurchasePercent", key: "taxPurchasePercent", section: "tax", label: "مالیات خرید (درصد)" },
] as const;

const orderTextFields = [
  { key: "unit", label: "واحد اصلی" },
  { key: "subUnit", label: "واحد فرعی" },
  { key: "storageLocation", label: "محل نگهداری" },
] as const;

const contentTextFields = ["sku", "shortDescription", "longDescription"] as const;

type EditForm = Omit<FormState, "variants"> & { variants: Variant[]; isActive: boolean };

function makeForm(data: EditResponse): EditForm {
  const { item } = data;
  return {
    ...EMPTY_FORM,
    name: item.name,
    sku: item.sku ?? "",
    barcode: item.barcode ?? "",
    shortDescription: item.shortDescription ?? "",
    longDescription: item.longDescription ?? "",
    unit: item.unit ?? "",
    subUnit: item.subUnit ?? "",
    storageLocation: item.storageLocation ?? "",
    arrivalDate: item.arrivalDate ?? "",
    ...Object.fromEntries(numericFields.map(({ form, key }) => [form, String(item[key] ?? "")])),
    publishStatus: item.publishStatus ?? EMPTY_FORM.publishStatus,
    notSellable: item.isSellable === false,
    isActive: item.isActive,
    coverMediaId: item.imageMediaId ?? null,
    galleryMediaIds: data.galleryMediaIds,
    variants: data.variants.map(({ id, name, sku, barcode, imageMediaId, isActive }) => ({
      id, name, sku, barcode: barcode ?? null, imageMediaId: imageMediaId ?? null, isActive,
    })),
  };
}

const productsHref = "/accounting/products";
const idPrefix = "product-edit";
const textOrNull = (value: string) => value.trim() || null;

export function ProductEditor({ id, industry }: { id: string; industry: Industry }) {
  const generation = useResourceIdentityGeneration();
  return <ProductEditorLoader key={`${id}:${generation}`} id={id} industry={industry} />;
}

function ProductEditorLoader({ id, industry }: { id: string; industry: Industry }) {
  const endpoint = `/api/products/items/${encodeURIComponent(id)}`;
  const [data, setData] = useState<EditResponse | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<EditResponse & Failure>(endpoint, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (!result.ok || !result.data?.item || !Array.isArray(result.data.galleryMediaIds) || !Array.isArray(result.data.variants)) {
        setError(result.data?.message || (result.ok ? "اطلاعات محصول کامل نیست." : errorMessage(result.data?.error)));
      } else {
        setData(result.data);
      }
    }).catch(() => { if (!controller.signal.aborted) setError("بارگیری محصول انجام نشد."); });
    return () => controller.abort();
  }, [attempt, endpoint]);

  if (data) return <EditFields initial={data} endpoint={endpoint} industry={industry} />;
  if (!error) return <V18FormPageSkeleton />;
  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <V18PageHeader title="ویرایش محصول" />
        <V18Panel>
          <div className="space-y-4">
            <V18Alert tone="danger" title={error} />
            <div className="flex flex-wrap gap-2">
              <V18Button onClick={() => { setError(""); setAttempt((value) => value + 1); }}>تلاش دوباره</V18Button>
              <Link className="v18-btn" href={productsHref}>بازگشت به محصولات</Link>
            </div>
          </div>
        </V18Panel>
      </div>
    </div>
  );
}

function EditFields({ initial, endpoint, industry }: { initial: EditResponse; endpoint: string; industry: Industry }) {
  const fieldId = useId();
  const [saved, setSaved] = useState(() => makeForm(initial));
  const [form, setForm] = useState(saved);
  const [section, setSection] = useState<Section>("identity");
  const [mediaOpen, setMediaOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [feedback, setFeedback] = useState<{ error?: string; success?: string }>({});
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const retail = isProductWorkspaceIndustry(industry);
  const hasBarcode = retail && initial.item.kind !== "variant_parent";
  const tradeHref = industry === "automotive" ? "/accounting/automotive"
    : industry === "jewelry" ? "/accounting/jewelry"
      : industry === "watch" ? "/accounting/watch" : productsHref;
  const visibleTabs = tabs.filter(({ key }) => key === "order" ? retail : key === "variants" ? retail && form.variants.length > 0 : true);

  const guard = useUnsavedChangesGuard(dirty || busy);

  function set<K extends keyof EditForm>(key: K, value: EditForm[K]) {
    setFeedback({});
    setForm((current) => ({ ...current, [key]: value }));
  }

  function setVariant(id: string, change: Partial<Variant>) {
    setFeedback({});
    setForm((current) => ({ ...current, variants: current.variants.map((variant) => variant.id === id ? { ...variant, ...change } : variant) }));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving.current || !dirty) return;
    if (!form.name.trim()) {
      setSection("identity");
      setFeedback({ error: "نام محصول نمی‌تواند خالی باشد." });
      return;
    }
    const patch: ItemMetaPatch = {};
    if (form.name !== saved.name) patch.name = form.name.trim();
    if (form.notSellable !== saved.notSellable) patch.isSellable = !form.notSellable;
    if (initial.item.kind === "variant_child" && form.isActive !== saved.isActive) patch.isActive = form.isActive;
    if (form.publishStatus !== saved.publishStatus) patch.publishStatus = form.publishStatus;
    for (const field of [...contentTextFields, ...(hasBarcode ? ["barcode"] as const : []), ...(retail ? orderTextFields.map(({ key }) => key) : [])]) {
      if (form[field] !== saved[field]) patch[field] = textOrNull(form[field]);
    }
    if (retail && form.arrivalDate !== saved.arrivalDate) patch.arrivalDate = textOrNull(form.arrivalDate);
    for (const { form: field, key, section: fieldSection, label } of numericFields) {
      if ((!retail && fieldSection === "order") || form[field] === saved[field]) continue;
      const normalized = toLatinDigits(form[field]).trim().replace(/٫/g, ".");
      const number = normalized ? Number(normalized) : null;
      if (number !== null && (!/^\d+(?:\.\d+)?$/.test(normalized) || !Number.isFinite(number) ||
        (fieldSection === "tax" && number > 100) || (field === "leadTimeDays" && !Number.isInteger(number)))) {
        setSection(fieldSection);
        setFeedback({ error: `مقدار «${label}» معتبر نیست.` });
        return;
      }
      patch[key] = number;
    }
    const variants: VariantPatch[] = form.variants.flatMap((variant) => {
      const before = saved.variants.find(({ id }) => id === variant.id);
      if (!retail || !before) return [];
      const change: VariantPatch = { id: variant.id };
      for (const key of ["sku", "barcode", "imageMediaId"] as const) {
        if (variant[key] !== before[key]) change[key] = textOrNull(variant[key] ?? "");
      }
      if (variant.isActive !== before.isActive) change.isActive = variant.isActive;
      return Object.keys(change).length > 1 ? [change] : [];
    });
    const mediaDirty = form.coverMediaId !== saved.coverMediaId || JSON.stringify(form.galleryMediaIds) !== JSON.stringify(saved.galleryMediaIds);
    saving.current = true;
    setBusy(true);
    setFeedback({});
    let partiallySaved = false;
    try {
      if (Object.keys(patch).length || variants.length) {
        const result = await api<Failure>(`${endpoint}/meta`, {
          method: "PATCH",
          body: JSON.stringify(variants.length ? { ...patch, variants } : patch),
        });
        if (!result.ok) throw new Error(result.data?.message || errorMessage(result.data?.error));
        partiallySaved = true;
        setSaved({ ...form, coverMediaId: saved.coverMediaId, galleryMediaIds: saved.galleryMediaIds });
      }
      if (mediaDirty) {
        const result = await api<Failure>(`${endpoint}/media`, {
          method: "PUT",
          body: JSON.stringify({ coverMediaId: form.coverMediaId, galleryMediaIds: form.galleryMediaIds }),
        });
        if (!result.ok) {
          setSection("identity");
          throw new Error(result.data?.message || errorMessage(result.data?.error));
        }
      }
      setSaved(form);
      setFeedback({ success: "تغییرات ذخیره شد." });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "ذخیره انجام نشد.";
      setFeedback({ error: partiallySaved ? `بخشی از تغییرات ذخیره شد. برای ذخیرهٔ بقیه دوباره تلاش کنید. ${message}` : message });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const textField = (key: "name" | "sku" | "barcode" | "unit" | "subUnit" | "storageLocation", label: string, technical = false) => (
    <V18Field key={key} label={label} htmlFor={`${fieldId}-${key}`}>
      <input id={`${fieldId}-${key}`} className="v18-input" dir={technical ? "ltr" : undefined} value={form[key]} required={key === "name"} disabled={busy} onChange={(event) => set(key, event.target.value)} />
    </V18Field>
  );
  const numberFields = (fieldSection: "order" | "tax") => numericFields.filter(({ section: fieldTab }) => fieldTab === fieldSection).map(({ form: key, label }) => (
    <V18Field key={key} label={label} htmlFor={`${fieldId}-${key}`}>
      <input id={`${fieldId}-${key}`} className="v18-input" dir="ltr" inputMode={key === "leadTimeDays" ? "numeric" : "decimal"} value={form[key]} disabled={busy} onChange={(event) => set(key, event.target.value)} />
    </V18Field>
  ));

  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <V18PageHeader
          title="ویرایش محصول"
          description={saved.name}
          actions={<Link className="v18-btn" href={productsHref}>بازگشت به محصولات</Link>}
        />
        <form onSubmit={save} className="space-y-4" aria-busy={busy}>
          <CatalogueTabs
            idPrefix={idPrefix}
            panelId={`${idPrefix}-tabpanel`}
            label="بخش‌های ویرایش محصول"
            tabs={visibleTabs}
            active={section}
            onChange={setSection}
          />
          <div role="tabpanel" id={`${idPrefix}-tabpanel`} aria-labelledby={`${idPrefix}-tab-${section}`}>
            {section === "identity" && (
              <V18Panel title="مشخصات و تصاویر">
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    {textField("name", "نام محصول")}
                    {textField("sku", "کد محصول (SKU)", true)}
                    {hasBarcode && textField("barcode", "بارکد", true)}
                    {initial.item.kind === "variant_child" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={form.isActive} disabled={busy} onChange={(event) => set("isActive", event.target.checked)} /> تنوع فعال</label>}
                    {retail && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={!form.notSellable} disabled={busy} onChange={(event) => set("notSellable", !event.target.checked)} /> قابل فروش</label>}
                  </div>
                  {initial.item.kind === "variant_child" ? (
                    <MediaImageField label="تصویر تنوع" value={form.coverMediaId} onChange={(id) => set("coverMediaId", id)} disabled={busy} allowEdit />
                  ) : <ProductMediaField coverMediaId={form.coverMediaId} galleryMediaIds={form.galleryMediaIds} onCoverChange={(id) => set("coverMediaId", id)} onGalleryChange={(ids) => set("galleryMediaIds", ids)} onClearAll={() => {
                    setFeedback({});
                    setForm((current) => ({ ...current, coverMediaId: null, galleryMediaIds: [] }));
                  }} onOpen={() => setMediaOpen(true)} disabled={busy} />}
                  <p className="v18-muted text-sm">این فرم قیمت فروش یا موجودی را تغییر نمی‌دهد.</p>
                  <Link className="v18-btn" href={tradeHref}>مدیریت قیمت و اطلاعات تخصصی</Link>
                </div>
              </V18Panel>
            )}
            {section === "content" && (
              <V18Panel title="توضیحات و انتشار">
                <ProductContentFields value={form} facts={{ name: form.name, sku: form.sku, unit: form.unit }} disabled={busy} onChange={(patch) => {
                  setFeedback({});
                  setForm((current) => ({ ...current, ...patch }));
                }} />
              </V18Panel>
            )}
            {section === "order" && (
              <V18Panel title="واحد و سفارش">
                <div className="grid gap-4 sm:grid-cols-2">
                  {orderTextFields.map(({ key, label }) => textField(key, label))}
                  {numberFields("order")}
                  <V18Field label="تاریخ ورود به انبار" htmlFor={`${fieldId}-arrivalDate`}>
                    <JalaliDatePicker id={`${fieldId}-arrivalDate`} value={form.arrivalDate} disabled={busy} ariaLabel="تاریخ ورود به انبار" onChange={(value) => set("arrivalDate", value)} />
                  </V18Field>
                </div>
              </V18Panel>
            )}
            {section === "tax" && (
              <V18Panel title="مالیات">
                <div className="grid gap-4 sm:grid-cols-2">{numberFields("tax")}</div>
              </V18Panel>
            )}
            {section === "variants" && (
              <div className="grid gap-4 lg:grid-cols-2">
                {form.variants.map((variant) => (
                  <V18Panel key={variant.id} title={variant.name}>
                    <div className="space-y-4">
                      <V18Field label="کد تنوع (SKU)" htmlFor={`${fieldId}-variant-${variant.id}-sku`}>
                        <input id={`${fieldId}-variant-${variant.id}-sku`} className="v18-input" dir="ltr" value={variant.sku ?? ""} disabled={busy} onChange={(event) => setVariant(variant.id, { sku: event.target.value })} />
                      </V18Field>
                      <V18Field label="بارکد تنوع" htmlFor={`${fieldId}-variant-${variant.id}-barcode`}>
                        <input id={`${fieldId}-variant-${variant.id}-barcode`} className="v18-input" dir="ltr" value={variant.barcode ?? ""} disabled={busy} onChange={(event) => setVariant(variant.id, { barcode: event.target.value })} />
                      </V18Field>
                      <MediaImageField label="تصویر تنوع" value={variant.imageMediaId} disabled={busy} allowEdit onChange={(id) => setVariant(variant.id, { imageMediaId: id })} />
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={variant.isActive} disabled={busy} onChange={(event) => setVariant(variant.id, { isActive: event.target.checked })} /> تنوع فعال</label>
                    </div>
                  </V18Panel>
                ))}
              </div>
            )}
          </div>
          <div className="sticky bottom-0 z-10">
            <V18Panel>
              <div className="flex flex-wrap items-center gap-3">
                <V18Button type="submit" variant="primary" busy={busy} busyLabel="در حال ذخیره…" disabled={busy || !dirty}>ذخیرهٔ تغییرات</V18Button>
                <V18Button type="button" disabled={busy || !dirty} onClick={() => setDiscardOpen(true)}>لغو تغییرات</V18Button>
                <div className="min-w-0" aria-live="polite">
                  {feedback.error ? <V18Alert tone="danger" title={feedback.error} /> : <span className="v18-muted text-sm">{feedback.success || (dirty ? "تغییرات ذخیره نشده‌اند." : "")}</span>}
                </div>
              </div>
            </V18Panel>
          </div>
        </form>
        <V18Modal
          open={discardOpen}
          onClose={() => setDiscardOpen(false)}
          title="کنار گذاشتن تغییرات؟"
          description="تغییرات ذخیره‌نشدهٔ این محصول از دست می‌روند."
          size="sm"
          footer={
            <>
              <V18Button type="button" onClick={() => setDiscardOpen(false)}>بازگشت</V18Button>
              <V18Button
                type="button"
                variant="danger"
                onClick={() => {
                  setForm(saved);
                  setFeedback({});
                  setDiscardOpen(false);
                }}
              >
                کنار گذاشتن تغییرات
              </V18Button>
            </>
          }
        >
          این کار تغییرات ذخیره‌نشده را بدون ذخیره حذف می‌کند.
        </V18Modal>
        <UnsavedChangesDialog guard={guard}>
          {busy ? "ذخیره هنوز کامل نشده است. برای اطمینان از ثبت تغییرات در صفحه بمانید." : "تغییرات ذخیره‌نشدهٔ این محصول با خروج از صفحه از دست می‌روند."}
        </UnsavedChangesDialog>
        <MediaStudioDrawer open={mediaOpen} onClose={() => setMediaOpen(false)} coverMediaId={form.coverMediaId} galleryMediaIds={form.galleryMediaIds} onCoverChange={(id) => set("coverMediaId", id)} onGalleryChange={(ids) => set("galleryMediaIds", ids)} disabled={busy} />
      </div>
    </div>
  );
}
