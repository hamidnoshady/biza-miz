"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { UnsavedChangesDialog, useUnsavedChangesGuard } from "@/components/navigation/unsaved-changes-guard";
import { useMoney } from "@/components/money/money-context";
import {
  parseServiceTemplateInput,
  SERVICE_TEMPLATE_KIND_LABELS,
  SERVICE_TEMPLATE_KINDS,
  type ServiceTemplate,
  type ServiceTemplateKind,
} from "@/lib/product-service-template-input";
import { toPersianDigits } from "@/lib/digits";
import { accountingProductsHref } from "@/lib/app-routes";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill } from "../v18/v18-ui";
import { V18PageHeader } from "../v18/v18-page";
import { api } from "../ui";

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
  const fieldId = useId();
  const footerRef = useRef<HTMLDivElement>(null);

  // The studio scrolls its main column, not the document. Include the V18
  // hint in the visible area even when validation wraps or the keyboard opens.
  useEffect(() => {
    const footer = footerRef.current;
    const owner = footer?.closest<HTMLElement>("#products-page-scroll");
    const form = footer?.closest("form");
    if (!footer || !owner || !form) return;
    const previous = owner.style.scrollPaddingBottom;
    const viewport = window.visualViewport;
    const reveal = () => {
      const bounds = owner.getBoundingClientRect();
      const bar = footer.getBoundingClientRect();
      const top = Math.max(bounds.top, viewport?.offsetTop ?? 0) + 8;
      const bottom = Math.min(bar.top, viewport ? viewport.offsetTop + viewport.height : bounds.bottom) - 8;
      owner.style.scrollPaddingBottom = `${Math.max(bar.height + 8, bounds.bottom - bottom)}px`;
      const field = document.activeElement?.closest(".v18-field");
      if (!field || !form.contains(field)) return;
      const rect = field.getBoundingClientRect();
      if (rect.bottom > bottom) owner.scrollTop += rect.bottom - bottom;
      else if (rect.top < top) owner.scrollTop += rect.top - top;
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(footer);
    observer.observe(owner);
    form.addEventListener("focusin", reveal);
    viewport?.addEventListener("resize", reveal);
    viewport?.addEventListener("scroll", reveal);
    return () => {
      observer.disconnect();
      form.removeEventListener("focusin", reveal);
      viewport?.removeEventListener("resize", reveal);
      viewport?.removeEventListener("scroll", reveal);
      owner.style.scrollPaddingBottom = previous;
    };
  }, [canEdit]);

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
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <V18PageHeader
          title={saved ? saved.name : "افزودن الگوی خدمت"}
          description={`شعبه: ${locationName} — الگو فقط در کاتالوگ این شعبه ثبت می‌شود.`}
          actions={<Link className="v18-btn" href={LIST}>بازگشت به فهرست</Link>}
        />
        {canEdit ? (
          <form onSubmit={submit} className="space-y-4" aria-busy={busy}>
            <V18Panel title="مشخصات الگو" description="خدمت، بسته یا قرارداد مستمر؛ بدون موجودی، ارسال یا صدور صورتحساب خودکار.">
              <fieldset disabled={busy} className="min-w-0 space-y-4">
                <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                  <V18Field label="نام الگو" htmlFor={`${fieldId}-name`}>
                    <input id={`${fieldId}-name`} className="v18-input" value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required />
                  </V18Field>
                  <V18Field label="نوع الگو" htmlFor={`${fieldId}-kind`}>
                    <select id={`${fieldId}-kind`} className="v18-select" value={kind} onChange={(event) => setKind(event.target.value as ServiceTemplateKind)}>
                      {SERVICE_TEMPLATE_KINDS.map((value) => <option key={value} value={value}>{SERVICE_TEMPLATE_KIND_LABELS[value]}</option>)}
                    </select>
                  </V18Field>
                  <V18Field label={`مبلغ پیشنهادی (${money.unitLabel})`} htmlFor={`${fieldId}-amount`} hint="خالی یعنی مبلغ توافقی؛ صفر یعنی رایگان.">
                    <input id={`${fieldId}-amount`} className="v18-input" inputMode="numeric" value={amount ?? initialAmount} onChange={(event) => setAmount(toPersianDigits(event.target.value))} maxLength={32} />
                  </V18Field>
                  <V18Field label="وضعیت" htmlFor={`${fieldId}-status`}>
                    <select id={`${fieldId}-status`} className="v18-select" value={isActive ? "active" : "inactive"} onChange={(event) => setIsActive(event.target.value === "active")}>
                      <option value="active">فعال</option>
                      <option value="inactive">غیرفعال</option>
                    </select>
                  </V18Field>
                </div>
                <V18Field label="شرح خدمت و محدودهٔ کار" htmlFor={`${fieldId}-description`}>
                  <textarea id={`${fieldId}-description`} className="v18-input" value={description} rows={4} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
                </V18Field>
              </fieldset>
            </V18Panel>
            <div ref={footerRef} className="sticky bottom-0 z-10">
              <V18Panel>
                {error ? <V18Alert tone="danger" title={error} /> : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p role="status" className="v18-muted text-sm">{dirty ? "تغییرات ذخیره نشده‌اند." : notice}</p>
                  <V18Button type="submit" variant="primary" busy={busy} busyLabel="در حال ذخیره…" disabled={busy || !dirty}>{busy ? "در حال ذخیره…" : "ذخیرهٔ الگو"}</V18Button>
                </div>
              </V18Panel>
            </div>
          </form>
        ) : saved ? (
          <V18Panel title="مشخصات الگو">
            <dl className="grid gap-4 text-sm sm:grid-cols-3">
              <div><dt className="v18-muted">نوع الگو</dt><dd>{SERVICE_TEMPLATE_KIND_LABELS[saved.kind]}</dd></div>
              <div><dt className="v18-muted">مبلغ پیشنهادی</dt><dd>{savedRial === null ? "توافقی" : money.formatText(savedRial)}</dd></div>
              <div><dt className="v18-muted">وضعیت</dt><dd><V18Pill tone={saved.isActive ? "positive" : "neutral"}>{saved.isActive ? "فعال" : "غیرفعال"}</V18Pill></dd></div>
              <div className="sm:col-span-3"><dt className="v18-muted">شرح</dt><dd className="whitespace-pre-wrap break-words">{saved.description || "—"}</dd></div>
            </dl>
          </V18Panel>
        ) : null}
        <UnsavedChangesDialog guard={guard}>
          {busy ? "ذخیره هنوز کامل نشده است." : "تغییرات ذخیره‌نشدهٔ این الگو با خروج از صفحه از دست می‌روند."}
        </UnsavedChangesDialog>
      </div>
    </div>
  );
}
