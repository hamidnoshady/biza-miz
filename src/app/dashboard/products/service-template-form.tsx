"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { UnsavedChangesDialog, useUnsavedChangesGuard } from "@/components/navigation/unsaved-changes-guard";
import { useMoney } from "@/components/money/money-context";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  parseServiceTemplateInput,
  SERVICE_TEMPLATE_KIND_LABELS,
  SERVICE_TEMPLATE_KINDS,
  type ServiceTemplate,
  type ServiceTemplateKind,
} from "@/lib/product-service-template-input";
import { toPersianDigits } from "@/lib/digits";
import { accountingProductsHref } from "@/lib/app-routes";
import { PageHeader, PageShell, SectionCard, StatusBadge, cardClass } from "../page-chrome";
import { api, ErrorBox, Field, inputClass } from "../ui";

const LIST = accountingProductsHref();
const ENDPOINT = "/api/sales/service-templates";

export function ServiceTemplateForm({
  template,
  canEdit,
  locationId,
  locationName,
}: {
  template?: ServiceTemplate;
  canEdit: boolean;
  locationId: string;
  locationName: string;
}) {
  const router = useRouter();
  const money = useMoney();
  const [saved, setSaved] = useState(template);
  const [name, setName] = useState(template?.name ?? "");
  const [kind, setKind] = useState<ServiceTemplateKind>(template?.kind ?? "service");
  const [description, setDescription] = useState(template?.description ?? "");
  const [amount, setAmount] = useState<string | null>(null);
  const [isActive, setIsActive] = useState(template?.isActive ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const savedRial = saved?.priceRial ?? null;
  // Preserve the exact Rial value when the amount is unchanged, even if the
  // business's selected input unit only displays integer Toman.
  const initialAmount = savedRial === null ? "" : toPersianDigits(money.toInputText(savedRial));
  const dirty = name !== (saved?.name ?? "") || kind !== (saved?.kind ?? "service")
    || description !== (saved?.description ?? "") || (amount !== null && amount !== initialAmount)
    || isActive !== (saved?.isActive ?? true);

  const guard = useUnsavedChangesGuard(dirty || busy);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || busy || !dirty) return;
    setError("");
    setNotice("");
    let priceRial = savedRial;
    if (amount !== null && amount !== initialAmount) {
      try {
        priceRial = amount.trim() ? money.parseText(amount) : null;
      } catch {
        setError("مبلغ پیشنهادی باید عدد صحیح نامنفی باشد.");
        return;
      }
    }
    const parsed = parseServiceTemplateInput({ name, kind, description, priceRial, isActive });
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }

    setBusy(true);
    const result = await api<{ template?: ServiceTemplate; error?: string; message?: string }>(
      saved ? `${ENDPOINT}/${saved.id}` : ENDPOINT,
      {
        method: saved ? "PUT" : "POST",
        headers: { "content-type": "application/json", "x-product-location-id": locationId },
        body: JSON.stringify(parsed.data),
      },
    );
    if (!result.ok || !result.data.template) {
      setError(result.data.error === "branch_changed"
        ? "شعبه تغییر کرده است. صفحه را دوباره باز کنید."
        : result.data.message ?? "الگو ذخیره نشد. دسترسی و اتصال را بررسی کنید.");
      setBusy(false);
      return;
    }
    const next = result.data.template;
    setSaved(next);
    setName(next.name);
    setKind(next.kind);
    setDescription(next.description ?? "");
    setAmount(null);
    setIsActive(next.isActive);
    setNotice("الگو ذخیره شد.");
    if (!saved) router.replace(accountingProductsHref(next.id));
    setBusy(false);
  }

  return (
    <PageShell>
      <PageHeader
        title={saved ? saved.name : "افزودن الگوی خدمت"}
        description={`شعبه: ${locationName} — الگو فقط در کاتالوگ این شعبه ثبت می‌شود.`}
        actions={<Link className={buttonVariants({ variant: "outline" })} href={LIST}>بازگشت به فهرست</Link>}
      />
      {canEdit ? (
        <form onSubmit={submit} className="space-y-4">
          <SectionCard title="مشخصات الگو" description="خدمت، بسته یا قرارداد مستمر؛ بدون موجودی، ارسال یا صدور صورتحساب خودکار.">
            <fieldset disabled={busy}>
              <div className="grid gap-x-4 sm:grid-cols-2">
                <Field label="نام الگو"><input className={inputClass} value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required /></Field>
                <Field label="نوع الگو">
                  <select className={inputClass} value={kind} onChange={(event) => setKind(event.target.value as ServiceTemplateKind)}>
                    {SERVICE_TEMPLATE_KINDS.map((value) => <option key={value} value={value}>{SERVICE_TEMPLATE_KIND_LABELS[value]}</option>)}
                  </select>
                </Field>
                <Field label={`مبلغ پیشنهادی (${money.unitLabel})`} hint="خالی یعنی مبلغ توافقی؛ صفر یعنی رایگان.">
                  <input className={inputClass} inputMode="numeric" value={amount ?? initialAmount} onChange={(event) => setAmount(toPersianDigits(event.target.value))} maxLength={32} />
                </Field>
                <Field label="وضعیت">
                  <select className={inputClass} value={isActive ? "active" : "inactive"} onChange={(event) => setIsActive(event.target.value === "active")}>
                    <option value="active">فعال</option>
                    <option value="inactive">غیرفعال</option>
                  </select>
                </Field>
              </div>
              <Field label="شرح خدمت و محدودهٔ کار">
                <Textarea value={description} rows={4} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
              </Field>
            </fieldset>
          </SectionCard>
          <div className={`${cardClass} sticky bottom-0 z-10 p-3`}>
            <ErrorBox>{error}</ErrorBox>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm text-muted-foreground">{dirty ? "تغییرات ذخیره نشده‌اند." : notice}</p>
              <Button type="submit" disabled={busy || !dirty}>{busy ? "در حال ذخیره…" : "ذخیرهٔ الگو"}</Button>
            </div>
          </div>
        </form>
      ) : saved ? (
        <SectionCard title="مشخصات الگو">
          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <div><dt>نوع الگو</dt><dd>{SERVICE_TEMPLATE_KIND_LABELS[saved.kind]}</dd></div>
            <div><dt>مبلغ پیشنهادی</dt><dd>{savedRial === null ? "توافقی" : money.formatText(savedRial)}</dd></div>
            <div><dt>وضعیت</dt><dd><StatusBadge tone={saved.isActive ? "positive" : "neutral"}>{saved.isActive ? "فعال" : "غیرفعال"}</StatusBadge></dd></div>
            <div className="sm:col-span-3"><dt>شرح</dt><dd className="whitespace-pre-wrap break-words">{saved.description || "—"}</dd></div>
          </dl>
        </SectionCard>
      ) : null}
      <UnsavedChangesDialog guard={guard}>
        {busy ? "ذخیره هنوز کامل نشده است." : "تغییرات ذخیره‌نشدهٔ این الگو با خروج از صفحه از دست می‌روند."}
      </UnsavedChangesDialog>
    </PageShell>
  );
}
