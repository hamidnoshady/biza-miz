import { useState } from "react";
import { formatPersianNumber } from "@/lib/digits";
import { PERMISSION_GROUP_ORDER, permissionGroupLabel, searchPermissions } from "@/lib/permission-registry";
import {
  WIDGET_APP_OPTIONS, WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, WIDGET_TEXT_LIMITS, WORKSPACE_SOURCE_OPTION,
  isWidgetIndustry, isWidgetPermission, isWidgetSource, widgetIndustryLabel, widgetPermissionLabel,
  widgetSourceLabel, widgetTemplateIndustryOptions, type WidgetFieldErrors,
} from "@/lib/ai-widget-template-policy";
import { V18Alert, V18Button, V18Field, V18Panel } from "@/app/dashboard/v18/v18-ui";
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
      <p className="platform-muted text-xs">
        {selected.length ? `${formatPersianNumber(selected.length)} مجوز انتخاب شده است. کاربر باید همهٔ این مجوزها را داشته باشد.` : "مجوز اضافه‌ای لازم نیست؛ دسترسی‌های خود کاربر همچنان اعمال می‌شود."}
      </p>
      <V18Field label="جست‌وجوی مجوز" htmlFor="widget-permission-search">
        <input id="widget-permission-search" type="search" className="v18-input" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} placeholder="نام یا کلید مجوز" />
      </V18Field>
      {error && <p id="widget-permission-error" className="platform-danger-text text-sm" role="alert">{error}</p>}
      {selected.length > 0 && <div className="space-y-2">
        <p className="text-xs font-medium">مجوزهای انتخاب‌شده:</p>
        <div className="flex flex-wrap gap-1">
          {selected.map((key) => <V18Button key={key} variant="ghost" className="h-auto max-w-full whitespace-normal text-start" onClick={() => toggle(key, false)}>
            {unknown.includes(key) ? <>برداشتن مجوز ناشناختهٔ <bdi dir="ltr" className="min-w-0 wrap-anywhere">{key}</bdi></> : `برداشتن «${widgetPermissionLabel(key)}»`}
          </V18Button>)}
        </div>
      </div>}
      <div className="max-h-60 space-y-3 overflow-y-auto p-3" style={{ border: "1px solid var(--v18-border)", borderRadius: "var(--v18-radius-lg)", background: "var(--v18-surface)" }}>
        {matching.length === 0 && <p className="platform-muted text-sm">مجوزی مطابق جست‌وجو پیدا نشد.</p>}
        {PERMISSION_GROUP_ORDER.map((group) => {
          const items = matching.filter((item) => item.group === group);
          if (!items.length) return null;
          return <fieldset key={group}>
            <legend className="platform-muted mb-1 text-xs font-medium">{permissionGroupLabel(group)}</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {items.map((item) => <label key={item.key} className="platform-option-row min-w-0 text-sm">
                <input type="checkbox" className="platform-check mt-1" checked={selected.includes(item.key)} onChange={(e) => toggle(item.key, e.target.checked)} />
                <span className="min-w-0 wrap-anywhere">{item.label} <bdi dir="ltr" className="platform-muted text-xs">{item.key}</bdi></span>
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
      <V18Panel title={draft.id ? "ویرایش ویجت پیشنهادی" : "پیش‌نویس ویجت پیشنهادی جدید"}>
        <form noValidate onSubmit={(event) => { event.preventDefault(); onSave(); }}>
          <fieldset disabled={saving} className="min-w-0">
            <div className="grid gap-x-3 sm:grid-cols-2">
              <V18Field label="نام ویجت (لازم)" htmlFor="widget-name" error={errors.name}>
                <input id="widget-name" required className="v18-input" value={draft.name} maxLength={WIDGET_TEXT_LIMITS.name} aria-invalid={Boolean(errors.name)} onChange={(e) => onChange({ name: e.target.value })} />
              </V18Field>
              <V18Field label="نوع کسب‌وکار" htmlFor="widget-industry" error={errors.industry}>
                <select id="widget-industry" className="v18-select" value={draft.industry} aria-invalid={Boolean(errors.industry)} onChange={(e) => onChange({ industry: e.target.value })}>
                  {!isWidgetIndustry(draft.industry) && <option value={draft.industry} disabled>{widgetIndustryLabel(draft.industry)}</option>}
                  {INDUSTRY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
              <V18Field label="توضیح کوتاه" htmlFor="widget-description" error={errors.description}>
                <input id="widget-description" className="v18-input" value={draft.description} maxLength={WIDGET_TEXT_LIMITS.description} aria-invalid={Boolean(errors.description)} onChange={(e) => onChange({ description: e.target.value })} />
              </V18Field>
              <V18Field label="برنامه یا قابلیت مبدأ" htmlFor="widget-source" error={errors.sourceApp}>
                <select id="widget-source" className="v18-select" value={draft.sourceApp} aria-invalid={Boolean(errors.sourceApp)} onChange={(e) => onChange({ sourceApp: e.target.value })}>
                  <WidgetSourceOptions current={draft.sourceApp} />
                </select>
              </V18Field>
              <V18Field label="قالب نمایش" htmlFor="widget-format" error={errors.outputFormat}>
                <select id="widget-format" className="v18-select" value={draft.outputFormat} aria-invalid={Boolean(errors.outputFormat)} onChange={(e) => onChange({ outputFormat: e.target.value as WidgetDraft["outputFormat"] })}>
                  {Object.entries(WIDGET_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
              <div className="grid grid-cols-2 gap-3">
                {(["width", "height"] as const).map((dimension) => <V18Field key={dimension} label={dimension === "width" ? "عرض" : "ارتفاع"} htmlFor={`widget-${dimension}`} error={errors[dimension]}>
                  <select id={`widget-${dimension}`} className="v18-select" value={draft[dimension]} aria-invalid={Boolean(errors[dimension])} onChange={(e) => onChange({ [dimension]: Number(e.target.value) })}>
                    {WIDGET_LAYOUT_PRESETS[dimension].map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </V18Field>)}
              </div>
            </div>
            <V18Field label="متن پرسش (لازم)" htmlFor="widget-prompt" error={errors.prompt} hint={errors.prompt ? undefined : `${formatPersianNumber(draft.prompt.length)} از ${formatPersianNumber(WIDGET_TEXT_LIMITS.prompt)} نویسه`}>
              <textarea id="widget-prompt" required className="v18-input platform-textarea" rows={4} dir="auto" value={draft.prompt} maxLength={WIDGET_TEXT_LIMITS.prompt} aria-invalid={Boolean(errors.prompt)} onChange={(e) => onChange({ prompt: e.target.value })} />
            </V18Field>
            <PermissionPicker selected={draft.requiredPermissions} error={errors.requiredPermissions} onChange={(requiredPermissions) => onChange({ requiredPermissions })} />
          </fieldset>
          {saveError && <div className="mt-3"><V18Alert tone="danger" title={saveError} /></div>}
          <p className="platform-muted mt-3 text-xs">
            {draft.enabled ? "ذخیره، پیشنهاد فعال را به‌روز می‌کند. ویجت‌های ساخته‌شدهٔ اعضا تغییر نمی‌کنند."
              : "این ویجت بدون پیشنهاد ذخیره می‌شود. برای پیشنهاد به کاربران، آن را جداگانه فعال کنید."}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <V18Button type="submit" variant="primary" className="platform-touch" busy={saving} busyLabel="در حال ذخیره…" disabled={saving || Boolean(draft.id && !dirty)}>{draft.id ? "ذخیرهٔ تغییرات" : "ذخیرهٔ بدون پیشنهاد"}</V18Button>
            <V18Button variant="ghost" className="platform-touch" disabled={saving} onClick={onCancel}>انصراف</V18Button>
            {dirty && <span className="platform-warn-text text-xs">تغییرات ذخیره نشده‌اند.</span>}
          </div>
        </form>
      </V18Panel>
      <WidgetPreview template={draft} draft />
    </div>
  );
}
