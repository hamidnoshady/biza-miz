import { useState } from "react";
import { isAppKey } from "@/lib/apps";
import { needsWidgetWorkspace, type WidgetEligibilityBlocker } from "@/lib/ai-widget-eligibility";
import { formatPersianNumber } from "@/lib/digits";
import { INDUSTRIES, INDUSTRY_LABELS, isIndustry, type Industry } from "@/lib/industries";
import { ROLE_PRESET_ROLES } from "@/lib/permissions";
import { ROLE_LABELS } from "@/lib/role-labels";
import type { Role } from "@/lib/auth-edge";
import {
  WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, cataloguedWidgetSource, widgetIndustryLabel,
  widgetPermissionLabel, widgetSourceLabel,
} from "@/lib/ai-widget-template-policy";
import { V18Alert, V18Field, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { syntheticWidgetContent, widgetPreviewBlockers, type PreviewTemplate } from "./widget-preview-model";

function blockerLabel(reason: WidgetEligibilityBlocker): string {
  switch (reason.kind) {
    case "inactive": return "این قالب غیرفعال است و در فهرست پیشنهادها نمایش داده نمی‌شود.";
    case "industry": return `این قالب برای «${widgetIndustryLabel(reason.industry)}» است، نه نوع کسب‌وکار انتخاب‌شده.`;
    case "unknown_app": return `${widgetSourceLabel(reason.app)}؛ مبدأ ثبت‌شده را در فرم اصلاح کنید.`;
    case "app": {
      const app = widgetSourceLabel(reason.app);
      if (reason.reason === "industry") return `برنامهٔ «${app}» برای این نوع کسب‌وکار در دسترس نیست.`;
      if (reason.reason === "permission") return `نقش انتخاب‌شده به برنامهٔ «${app}» دسترسی ندارد.`;
      return `برنامهٔ «${app}» در این سناریو غیرفعال است.`;
    }
    case "feature": {
      if (reason.feature === "ai_assistant") return "قابلیت دستیار هوشمند در این سناریو غیرفعال است.";
      return reason.reason === "industry"
        ? "قابلیت «میز کار من» برای این نوع کسب‌وکار ارائه نمی‌شود."
        : "قابلیت «میز کار من» در این سناریو غیرفعال است.";
    }
    case "permission": return reason.unknown
      ? `مجوز «${reason.permission}» در سامانه ثبت نشده است.`
      : `این نقش مجوز «${widgetPermissionLabel(reason.permission)}» را ندارد.`;
  }
}

export function WidgetPreview({ template, draft = false }: { template: PreviewTemplate; draft?: boolean }) {
  const [industry, setIndustry] = useState<Industry>(() =>
    isIndustry(template.industry) ? template.industry : "architecture_construction");
  const [role, setRole] = useState<Role>("owner");
  const [appEnabled, setAppEnabled] = useState(true);
  const [workspaceEnabled, setWorkspaceEnabled] = useState(true);
  const [assistantEnabled, setAssistantEnabled] = useState(true);
  const [assumeActive, setAssumeActive] = useState(draft);
  const source = cataloguedWidgetSource(template.sourceApp);
  const reasons = widgetPreviewBlockers(template, { industry, role, appEnabled, workspaceEnabled, assistantEnabled, assumeActive });
  const content = syntheticWidgetContent(template.outputFormat);
  const width = WIDGET_LAYOUT_PRESETS.width.find((preset) => preset.value === template.width)?.label;
  const height = WIDGET_LAYOUT_PRESETS.height.find((preset) => preset.value === template.height)?.label;

  return (
    <V18Panel title="پیش‌نمایش آزمایشی و بررسی مخاطب">
      <V18Alert tone="info" title="راهنما">این سناریو با داده‌های ساختگی و مجوزهای پیش‌فرض نقش است. هیچ کسب‌وکار واقعی خوانده و هیچ پرامپتی اجرا نمی‌شود.</V18Alert>
      <div className="grid gap-x-3 sm:grid-cols-2">
        <V18Field label="نوع کسب‌وکار نمونه" htmlFor="widget-preview-industry">
          <select id="widget-preview-industry" className="v18-select" value={industry} onChange={(e) => setIndustry(e.target.value as Industry)}>
            {INDUSTRIES.map((value) => <option key={value} value={value}>{INDUSTRY_LABELS[value]}</option>)}
          </select>
        </V18Field>
        <V18Field label="نقش نمونه" htmlFor="widget-preview-role">
          <select id="widget-preview-role" className="v18-select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLE_PRESET_ROLES.map((value) => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
          </select>
        </V18Field>
      </div>
      <fieldset className="mb-4 space-y-2 text-sm">
        <legend className="mb-2 font-medium">وضعیت فرضی دسترسی‌ها</legend>
        {isAppKey(source) && <label className="platform-check-row">
          <input type="checkbox" className="platform-check" checked={appEnabled} onChange={(e) => setAppEnabled(e.target.checked)} />
          برنامهٔ «{widgetSourceLabel(source)}» فعال است
        </label>}
        <label className="platform-check-row">
          <input type="checkbox" className="platform-check" checked={assistantEnabled} onChange={(e) => setAssistantEnabled(e.target.checked)} />
          قابلیت دستیار هوشمند فعال است
        </label>
        {needsWidgetWorkspace(template) && <label className="platform-check-row">
          <input type="checkbox" className="platform-check" checked={workspaceEnabled} onChange={(e) => setWorkspaceEnabled(e.target.checked)} />
          قابلیت «میز کار من» فعال است
        </label>}
        {!template.enabled && <label className="platform-check-row">
          <input type="checkbox" className="platform-check" checked={assumeActive} onChange={(e) => setAssumeActive(e.target.checked)} />
          فقط در پیش‌نمایش، قالب را فعال فرض کن
        </label>}
      </fieldset>
      <div aria-live="polite" className="mb-4 space-y-1 text-sm">
        {reasons.length > 0 ? <>
          <p className="platform-warn-text font-medium">این مخاطب در سناریوی بالا واجد شرایط نیست</p>
          <ul className="platform-muted list-disc space-y-1 ps-5">
            {reasons.map((reason) => <li key={JSON.stringify(reason)}>{blockerLabel(reason)}</li>)}
          </ul>
        </> : <p className="platform-success-text font-medium">این مخاطب در سناریوی بالا واجد شرایط است.</p>}
        <p className="platform-muted text-xs">نتیجه برآورد است و دسترسی واقعی کاربر یا داده‌های پروژه و شعبه را بررسی نمی‌کند.</p>
      </div>
      <p className="platform-muted mb-2 text-xs">نمای ظاهری · {WIDGET_FORMAT_LABELS[template.outputFormat]} · {width} × {height}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className={`min-w-0 ${template.width === 2 ? "sm:col-span-2" : ""}`}>
          <div className={template.height === 2 ? "grid min-h-64" : "grid min-h-40"}>
            <V18Panel title={template.name.trim() || "ویجت نمونه"}>
              <div className="space-y-2 text-sm">
                <p className="platform-muted text-xs">دادهٔ ساختگی</p>
                {content.format === "summary" && <p>{content.text}</p>}
                {content.format === "bullets" && <ul className="list-disc space-y-1 ps-5">
                  {content.items.map((item) => <li key={item}>{item}</li>)}
                </ul>}
                {content.format === "metric" && <div>
                  <p className="text-3xl font-semibold tabular-nums">{formatPersianNumber(content.value)}</p>
                  <p className="platform-muted">{content.label}</p>
                </div>}
              </div>
            </V18Panel>
          </div>
        </div>
      </div>
    </V18Panel>
  );
}
