import { useState } from "react";
import { formatPersianNumber } from "@/lib/digits";
import { PERMISSION_GROUP_ORDER, permissionGroupLabel, searchPermissions } from "@/lib/permission-registry";
import {
  WIDGET_APP_OPTIONS, WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, WIDGET_TEXT_LIMITS, WORKSPACE_SOURCE_OPTION,
  isWidgetIndustry, isWidgetPermission, isWidgetSource, widgetIndustryLabel, widgetPermissionLabel,
  widgetSourceLabel, widgetTemplateIndustryOptions, type WidgetFieldErrors,
} from "@/lib/ai-widget-template-policy";
import { Button, Card, ErrorBox, Field, inputClass } from "../../ui";
import { WidgetPreview } from "./widget-preview";
import type { PreviewTemplate } from "./widget-preview-model";

export interface WidgetDraft extends PreviewTemplate {
  id: string | null;
  description: string;
  prompt: string;
  requiredPermissions: string[];
}

const INDUSTRY_OPTIONS = widgetTemplateIndustryOptions();

export function WidgetSourceOptions({ current }: { current?: string }) {
  return <>
    {current && !isWidgetSource(current) && <option value={current} disabled>{widgetSourceLabel(current)}</option>}
    {WIDGET_APP_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    <optgroup label="قابلیت مشترک">
      <option value={WORKSPACE_SOURCE_OPTION.value}>{WORKSPACE_SOURCE_OPTION.label}</option>
    </optgroup>
  </>;
}

function PermissionPicker({ selected, error, onChange }: { selected: string[]; error?: string; onChange: (permissions: string[]) => void }) {
  const [query, setQuery] = useState("");
  const matching = searchPermissions(query);
  const unknown = selected.filter((item) => !isWidgetPermission(item));
  const toggle = (key: string, checked: boolean) => onChange(checked ? [...selected, key] : selected.filter((item) => item !== key));

  return (
    <fieldset className="space-y-2" aria-invalid={Boolean(error)} aria-describedby={error ? "widget-permission-error" : undefined}>
      <legend className="mb-1 text-sm font-medium">مجوزهای لازم</legend>
      <p className="text-xs text-muted-foreground">
        {selected.length ? `${formatPersianNumber(selected.length)} مجوز انتخاب شده است. کاربر باید همهٔ این مجوزها را داشته باشد.` : "مجوز اضافه‌ای لازم نیست؛ دسترسی‌های خود کاربر همچنان اعمال می‌شود."}
      </p>
      <Field label="جست‌وجوی مجوز">
        <input type="search" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder="نام یا کلید مجوز" />
      </Field>
      {error && <p id="widget-permission-error" className="text-sm text-destructive">{error}</p>}
      {selected.length > 0 && <div className="space-y-2">
        <p className="text-xs font-medium">مجوزهای انتخاب‌شده:</p>
        <div className="flex flex-wrap gap-1">
          {selected.map((key) => <Button key={key} variant="ghost" className="h-auto max-w-full whitespace-normal text-start" onClick={() => toggle(key, false)}>
            {unknown.includes(key) ? <>برداشتن مجوز ناشناختهٔ <bdi className="min-w-0 wrap-anywhere">{key}</bdi></> : `برداشتن «${widgetPermissionLabel(key)}»`}
          </Button>)}
        </div>
      </div>}
      <div className="max-h-60 space-y-3 overflow-y-auto rounded-lg border border-border p-3">
        {matching.length === 0 && <p className="text-sm text-muted-foreground">مجوزی مطابق جست‌وجو پیدا نشد.</p>}
        {PERMISSION_GROUP_ORDER.map((group) => {
          const items = matching.filter((item) => item.group === group);
          if (!items.length) return null;
          return <fieldset key={group}>
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{permissionGroupLabel(group)}</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {items.map((item) => <label key={item.key} className="flex min-w-0 items-start gap-2 rounded-lg px-2 py-1 text-sm hover:bg-muted">
                <input type="checkbox" className="mt-1 shrink-0" checked={selected.includes(item.key)} onChange={(e) => toggle(item.key, e.target.checked)} />
                <span className="min-w-0 wrap-anywhere">{item.label} <bdi className="text-xs text-muted-foreground">{item.key}</bdi></span>
              </label>)}
            </div>
          </fieldset>;
        })}
      </div>
    </fieldset>
  );
}

export function WidgetEditor({ draft, errors, saveError, dirty, saving, onChange, onSave, onCancel }: {
  draft: WidgetDraft;
  errors: WidgetFieldErrors;
  saveError: string;
  dirty: boolean;
  saving: boolean;
  onChange: (patch: Partial<WidgetDraft>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-3">
      <Card title={draft.id ? "ویرایش ویجت پیشنهادی" : "پیش‌نویس ویجت پیشنهادی جدید"}>
        <form noValidate onSubmit={(event) => { event.preventDefault(); onSave(); }}>
          <fieldset disabled={saving} className="min-w-0">
            <div className="grid gap-x-3 sm:grid-cols-2">
              <Field label="نام ویجت (لازم)" hint={errors.name}>
                <input required className={inputClass} value={draft.name} maxLength={WIDGET_TEXT_LIMITS.name} aria-invalid={Boolean(errors.name)} onChange={(e) => onChange({ name: e.target.value })} />
              </Field>
              <Field label="نوع کسب‌وکار" hint={errors.industry}>
                <select className={inputClass} value={draft.industry} aria-invalid={Boolean(errors.industry)} onChange={(e) => onChange({ industry: e.target.value })}>
                  {!isWidgetIndustry(draft.industry) && <option value={draft.industry} disabled>{widgetIndustryLabel(draft.industry)}</option>}
                  {INDUSTRY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="توضیح کوتاه" hint={errors.description}>
                <input className={inputClass} value={draft.description} maxLength={WIDGET_TEXT_LIMITS.description} aria-invalid={Boolean(errors.description)} onChange={(e) => onChange({ description: e.target.value })} />
              </Field>
              <Field label="برنامه یا قابلیت مبدأ" hint={errors.sourceApp}>
                <select className={inputClass} value={draft.sourceApp} aria-invalid={Boolean(errors.sourceApp)} onChange={(e) => onChange({ sourceApp: e.target.value })}>
                  <WidgetSourceOptions current={draft.sourceApp} />
                </select>
              </Field>
              <Field label="قالب نمایش" hint={errors.outputFormat}>
                <select className={inputClass} value={draft.outputFormat} aria-invalid={Boolean(errors.outputFormat)} onChange={(e) => onChange({ outputFormat: e.target.value as WidgetDraft["outputFormat"] })}>
                  {Object.entries(WIDGET_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <div className="grid grid-cols-2 gap-3">
                {(["width", "height"] as const).map((dimension) => <Field key={dimension} label={dimension === "width" ? "عرض" : "ارتفاع"} hint={errors[dimension]}>
                  <select className={inputClass} value={draft[dimension]} aria-invalid={Boolean(errors[dimension])} onChange={(e) => onChange({ [dimension]: Number(e.target.value) })}>
                    {WIDGET_LAYOUT_PRESETS[dimension].map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </Field>)}
              </div>
            </div>
            <Field label="متن پرسش (لازم)" hint={errors.prompt ?? `${formatPersianNumber(draft.prompt.length)} از ${formatPersianNumber(WIDGET_TEXT_LIMITS.prompt)} نویسه`}>
              <textarea required className={`${inputClass} h-auto py-2`} rows={4} dir="auto" value={draft.prompt} maxLength={WIDGET_TEXT_LIMITS.prompt} aria-invalid={Boolean(errors.prompt)} onChange={(e) => onChange({ prompt: e.target.value })} />
            </Field>
            <PermissionPicker selected={draft.requiredPermissions} error={errors.requiredPermissions} onChange={(requiredPermissions) => onChange({ requiredPermissions })} />
          </fieldset>
          {saveError && <div className="mt-3" role="alert"><ErrorBox>{saveError}</ErrorBox></div>}
          <p className="mt-3 text-xs text-muted-foreground">
            {draft.enabled ? "ذخیره، پیشنهاد فعال را به‌روز می‌کند. ویجت‌های ساخته‌شدهٔ اعضا تغییر نمی‌کنند."
              : "این ویجت بدون پیشنهاد ذخیره می‌شود. برای پیشنهاد به کاربران، آن را جداگانه فعال کنید."}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={saving || Boolean(draft.id && !dirty)}>{saving ? "در حال ذخیره…" : draft.id ? "ذخیرهٔ تغییرات" : "ذخیرهٔ بدون پیشنهاد"}</Button>
            <Button variant="ghost" disabled={saving} onClick={onCancel}>انصراف</Button>
            {dirty && <span className="text-xs text-amber-700 dark:text-amber-300">تغییرات ذخیره نشده‌اند.</span>}
          </div>
        </form>
      </Card>
      <WidgetPreview template={draft} draft />
    </div>
  );
}
