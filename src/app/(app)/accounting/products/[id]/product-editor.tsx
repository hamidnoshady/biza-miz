"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { UnsavedChangesDialog, useUnsavedChangesGuard } from "@/components/navigation/unsaved-changes-guard";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { MediaImageField } from "@/app/dashboard/media/media-picker";
import { FormPageSkeleton, PageHeader, PageShell, SectionCard, TabBar, TabPanel } from "@/app/dashboard/page-chrome";
import { ProductContentFields } from "@/app/dashboard/products/product-content-fields";
import { MediaStudioDrawer, ProductMediaField } from "@/app/dashboard/products/v20/media-field";
import { EMPTY_FORM, type FormState } from "@/app/dashboard/products/v20/studio-model";
import { useResourceIdentityGeneration } from "@/app/dashboard/resource-identity";
import { api, ErrorBox, errorMessage, Field, inputClass } from "@/app/dashboard/ui";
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
  if (!error) return <FormPageSkeleton />;
  return (
    <PageShell>
      <PageHeader title="ویرایش محصول" />
      <SectionCard>
        <ErrorBox>{error}</ErrorBox>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" onClick={() => { setError(""); setAttempt((value) => value + 1); }}>تلاش دوباره</Button>
          <Button asChild variant="outline"><Link href={productsHref}>بازگشت به محصولات</Link></Button>
        </div>
      </SectionCard>
    </PageShell>
  );
}

function EditFields({ initial, endpoint, industry }: { initial: EditResponse; endpoint: string; industry: Industry }) {
  const [saved, setSaved] = useState(() => makeForm(initial));
  const [form, setForm] = useState(saved);
  const [section, setSection] = useState<Section>("identity");
  const [mediaOpen, setMediaOpen] = useState(false);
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
    <Field key={key} label={label}>
      <input className={inputClass} dir={technical ? "ltr" : undefined} value={form[key]} required={key === "name"} disabled={busy} onChange={(event) => set(key, event.target.value)} />
    </Field>
  );
  const numberFields = (fieldSection: "order" | "tax") => numericFields.filter(({ section }) => section === fieldSection).map(({ form: key, label }) => (
    <Field key={key} label={label}>
      <input className={inputClass} dir="ltr" inputMode={key === "leadTimeDays" ? "numeric" : "decimal"} value={form[key]} disabled={busy} onChange={(event) => set(key, event.target.value)} />
    </Field>
  ));

  return (
    <PageShell className="px-4 pb-4 pt-4 sm:px-6">
      <PageHeader title="ویرایش محصول" description={saved.name} actions={
        <Button asChild variant="outline"><Link href={productsHref}>بازگشت به محصولات</Link></Button>
      } />
      <form onSubmit={save} className="space-y-4" aria-busy={busy}>
        <TabBar idPrefix={idPrefix} label="بخش‌های ویرایش محصول" tabs={visibleTabs} active={section} onChange={setSection} />
        <TabPanel idPrefix={idPrefix} active={section}>
          {section === "identity" && (
            <SectionCard title="مشخصات و تصاویر" bodyClassName="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                {textField("name", "نام محصول")}
                {textField("sku", "کد محصول (SKU)", true)}
                {hasBarcode && textField("barcode", "بارکد", true)}
                {initial.item.kind === "variant_child" && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isActive} disabled={busy} onChange={(event) => set("isActive", event.target.checked)} /> تنوع فعال</label>}
                {retail && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!form.notSellable} disabled={busy} onChange={(event) => set("notSellable", !event.target.checked)} /> قابل فروش</label>}
              </div>
              {initial.item.kind === "variant_child" ? (
                <MediaImageField label="تصویر تنوع" value={form.coverMediaId} onChange={(id) => set("coverMediaId", id)} disabled={busy} allowEdit />
              ) : <ProductMediaField coverMediaId={form.coverMediaId} galleryMediaIds={form.galleryMediaIds} onCoverChange={(id) => set("coverMediaId", id)} onGalleryChange={(ids) => set("galleryMediaIds", ids)} onClearAll={() => {
                setFeedback({});
                setForm((current) => ({ ...current, coverMediaId: null, galleryMediaIds: [] }));
              }} onOpen={() => setMediaOpen(true)} disabled={busy} />}
              <p className="text-sm text-muted-foreground">این فرم قیمت فروش یا موجودی را تغییر نمی‌دهد.</p>
              <Button asChild variant="outline"><Link href={tradeHref}>مدیریت قیمت و اطلاعات تخصصی</Link></Button>
            </SectionCard>
          )}
          {section === "content" && <SectionCard title="توضیحات و انتشار"><ProductContentFields value={form} facts={{ name: form.name, sku: form.sku, unit: form.unit }} disabled={busy} onChange={(patch) => {
            setFeedback({});
            setForm((current) => ({ ...current, ...patch }));
          }} /></SectionCard>}
          {section === "order" && <SectionCard title="واحد و سفارش" bodyClassName="grid gap-4 sm:grid-cols-2">
            {orderTextFields.map(({ key, label }) => textField(key, label))}
            {numberFields("order")}
            <Field label="تاریخ ورود به انبار" as="div"><JalaliDatePicker value={form.arrivalDate} disabled={busy} ariaLabel="تاریخ ورود به انبار" onChange={(value) => set("arrivalDate", value)} /></Field>
          </SectionCard>}
          {section === "tax" && <SectionCard title="مالیات" bodyClassName="grid gap-4 sm:grid-cols-2">{numberFields("tax")}</SectionCard>}
          {section === "variants" && (
            <div className="grid gap-4 lg:grid-cols-2">
              {form.variants.map((variant) => (
                <SectionCard key={variant.id} title={variant.name} bodyClassName="space-y-4">
                  <Field label="کد تنوع (SKU)"><input className={inputClass} dir="ltr" value={variant.sku ?? ""} disabled={busy} onChange={(event) => setVariant(variant.id, { sku: event.target.value })} /></Field>
                  <Field label="بارکد تنوع"><input className={inputClass} dir="ltr" value={variant.barcode ?? ""} disabled={busy} onChange={(event) => setVariant(variant.id, { barcode: event.target.value })} /></Field>
                  <MediaImageField label="تصویر تنوع" value={variant.imageMediaId} disabled={busy} allowEdit onChange={(id) => setVariant(variant.id, { imageMediaId: id })} />
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={variant.isActive} disabled={busy} onChange={(event) => setVariant(variant.id, { isActive: event.target.checked })} /> تنوع فعال</label>
                </SectionCard>
              ))}
            </div>
          )}
        </TabPanel>
        <div className="sticky bottom-0 z-10">
          <SectionCard bodyClassName="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={busy || !dirty}>{busy ? "در حال ذخیره…" : "ذخیرهٔ تغییرات"}</Button>
            <Button type="button" variant="outline" disabled={busy || !dirty} onClick={() => {
              if (window.confirm("تغییرات ذخیره‌نشده کنار گذاشته شوند؟")) { setForm(saved); setFeedback({}); }
            }}>لغو تغییرات</Button>
            <div className="min-w-0" aria-live="polite">
              {feedback.error ? <ErrorBox>{feedback.error}</ErrorBox> : <span className="text-sm text-muted-foreground">{feedback.success || (dirty ? "تغییرات ذخیره نشده‌اند." : "")}</span>}
            </div>
          </SectionCard>
        </div>
      </form>
      <UnsavedChangesDialog guard={guard}>
        {busy ? "ذخیره هنوز کامل نشده است. برای اطمینان از ثبت تغییرات در صفحه بمانید." : "تغییرات ذخیره‌نشدهٔ این محصول با خروج از صفحه از دست می‌روند."}
      </UnsavedChangesDialog>
      <MediaStudioDrawer open={mediaOpen} onClose={() => setMediaOpen(false)} coverMediaId={form.coverMediaId} galleryMediaIds={form.galleryMediaIds} onCoverChange={(id) => set("coverMediaId", id)} onGalleryChange={(ids) => set("galleryMediaIds", ids)} disabled={busy} />
    </PageShell>
  );
}
