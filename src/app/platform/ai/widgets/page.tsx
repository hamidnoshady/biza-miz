"use client";

import { useCallback, useEffect, useState } from "react";
import type { AiWidgetTemplate } from "@/lib/ai-widget-admin";
import {
  WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, cataloguedWidgetSource, validateWidgetTemplateInput,
  widgetIndustryLabel, widgetPermissionLabel, widgetSourceLabel, widgetTemplateIndustryOptions, type WidgetFieldErrors,
} from "@/lib/ai-widget-template-policy";
import { api, errorMessage } from "../../ui";
import { useCan } from "../../_lib/capability-context";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { formatPersianNumber } from "@/lib/digits";
import { AiConsoleNav } from "../ai-console-nav";
import { EMPTY_FILTERS, GROUP_LABELS, STATUS_LABELS, groupWidgetCatalogue, type WidgetFilters, type WidgetGroup } from "./widget-catalogue";
import { WidgetEditor, WidgetSourceOptions, type WidgetDraft } from "./widget-editor";
import { WidgetPreview } from "./widget-preview";

const ENDPOINT = "/api/platform/ai/widgets";
const INDUSTRY_OPTIONS = widgetTemplateIndustryOptions();
const EMPTY_DRAFT: WidgetDraft = {
  id: null,
  name: "",
  description: "",
  industry: "all",
  sourceApp: "all",
  prompt: "",
  outputFormat: "summary",
  requiredPermissions: [],
  width: 1,
  height: 1,
  enabled: false,
};

const ERROR_LABELS: Record<string, string> = {
  invalid_request: "درخواست معتبر نیست؛ دوباره تلاش کنید.",
  invalid_widget: "فیلدهای مشخص‌شده را اصلاح کنید.",
  unknown_industry: "نوع کسب‌وکار ثبت‌شده معتبر نیست.",
  unknown_app: "برنامه یا قابلیت ثبت‌شده معتبر نیست.",
  unknown_permission: "یک یا چند مجوز ثبت‌شده معتبر نیستند.",
  template_not_found: "این قالب دیگر در دسترس نیست؛ فهرست را دوباره بارگیری کنید.",
};

function widgetError(code?: string): string {
  return code && Object.hasOwn(ERROR_LABELS, code) ? ERROR_LABELS[code] : errorMessage(code);
}

function toDraft(template: AiWidgetTemplate): WidgetDraft {
  const { id, name, description, industry, sourceApp, prompt, outputFormat, requiredPermissions, defaultWidth, defaultHeight, enabled } = template;
  return { id, name, description, industry, sourceApp: cataloguedWidgetSource(sourceApp), prompt, outputFormat,
    requiredPermissions, width: defaultWidth, height: defaultHeight, enabled };
}

export default function PlatformAiWidgetsPage() {
  const canManage = useCan()("ai.config.manage");
  const [templates, setTemplates] = useState<AiWidgetTemplate[]>([]);
  const [filters, setFilters] = useState<WidgetFilters>(EMPTY_FILTERS);
  const [groupBy, setGroupBy] = useState<WidgetGroup>("industry");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ draft: WidgetDraft; initial: WidgetDraft } | null>(null);
  const [discard, setDiscard] = useState(false);
  const [transition, setTransition] = useState<AiWidgetTemplate | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | "status" | null>("load");
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [fields, setFields] = useState<WidgetFieldErrors>({});
  const [notice, setNotice] = useState("");

  const draft = editing?.draft ?? null;
  const dirty = Boolean(editing && JSON.stringify(editing.draft) !== JSON.stringify(editing.initial));
  const filtered = Object.values(filters).some(Boolean);
  const groups = groupWidgetCatalogue(templates, filters, groupBy);
  const catalogueLocked = Boolean(draft || transition || busy);

  const load = useCallback(async (signal?: AbortSignal) => {
    setBusy("load");
    setLoadError("");
    try {
      const { ok, data, aborted } = await api<{ templates?: AiWidgetTemplate[]; error?: string }>(ENDPOINT, { signal });
      if (aborted || signal?.aborted) return;
      if (!ok || !data.templates) setLoadError(`بارگیری فهرست ویجت‌ها ناموفق بود. ${widgetError(data.error)}`);
      else setTemplates(data.templates);
    } finally {
      if (!signal?.aborted) setBusy(null);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function openEditor(template?: AiWidgetTemplate) {
    const initial = template ? toDraft(template) : EMPTY_DRAFT;
    setEditing({ initial, draft: initial });
    setFields({});
    setSaveError("");
    setNotice("");
    setPreviewId(null);
  }

  function changeDraft(patch: Partial<WidgetDraft>) {
    setEditing((current) => current && ({ ...current, draft: { ...current.draft, ...patch } }));
    setFields((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as Array<keyof WidgetDraft>) if (key !== "id") delete next[key];
      return next;
    });
    setSaveError("");
  }

  function closeEditor() {
    setDiscard(false);
    setEditing(null);
    setSaveError("");
    setFields({});
  }

  async function save() {
    if (!draft || busy || discard || !canManage) return;
    const result = validateWidgetTemplateInput(draft);
    if (!result.ok) {
      setFields(result.fields);
      setSaveError(widgetError(result.error));
      return;
    }
    setFields({});
    setSaveError("");
    setNotice("");
    setBusy("save");
    try {
      const { input } = result;
      // Creation is inactive. For edits, only the status action changes eligibility state.
      const { ok, data } = await api<{ template?: AiWidgetTemplate; error?: string; fields?: WidgetFieldErrors }>(ENDPOINT, {
        method: "POST",
        body: JSON.stringify({ ...input, enabled: input.id ? undefined : false }),
      });
      if (!ok || !data.template) {
        setSaveError(widgetError(data.error));
        setFields(data.fields ?? {});
        return;
      }
      const saved = data.template;
      setTemplates((current) => input.id ? current.map((template) => template.id === saved.id ? saved : template) : [saved, ...current]);
      closeEditor();
      setNotice(input.id ? "تغییرات ویجت ذخیره شد." : "ویجت بدون پیشنهاد ذخیره شد. برای پیشنهاد به کاربران، آن را فعال کنید.");
    } finally {
      setBusy(null);
    }
  }

  function askStatus(template: AiWidgetTemplate) {
    setTransition(template);
    setStatusError("");
    setNotice("");
    setPreviewId(null);
  }

  async function changeStatus() {
    if (!transition || busy || !canManage) return;
    setStatusError("");
    setBusy("status");
    try {
      const { ok, data } = await api<{ template?: AiWidgetTemplate; error?: string }>(`${ENDPOINT}/${transition.id}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !transition.enabled }),
      });
      if (!ok || !data.template) {
        setStatusError(widgetError(data.error));
        return;
      }
      const updated = data.template;
      setTemplates((current) => current.map((template) => template.id === updated.id ? updated : template));
      setTransition(null);
      setNotice(updated.enabled ? "ویجت فعال شد و به مخاطبان واجد شرایط پیشنهاد می‌شود." : "ویجت بازنشسته شد و دیگر پیشنهاد نمی‌شود.");
    } finally {
      setBusy(null);
    }
  }

  const editor = canManage && draft ? (
    discard ? <V18Panel title="لغو پیش‌نویس">
      <p className="mb-3 text-sm">تغییرات ذخیره نشده‌اند. آیا پیش‌نویس را کنار می‌گذارید؟</p>
      <div className="flex flex-wrap gap-2">
        <V18Button variant="danger" className="platform-touch" onClick={closeEditor}>کنار گذاشتن تغییرات</V18Button>
        <V18Button variant="ghost" className="platform-touch" onClick={() => setDiscard(false)}>ادامهٔ ویرایش</V18Button>
      </div>
    </V18Panel> : <WidgetEditor key={draft.id ?? "new"} draft={draft} errors={fields} saveError={saveError} dirty={dirty} saving={busy === "save"}
      onChange={changeDraft} onSave={() => void save()} onCancel={() => dirty ? setDiscard(true) : closeEditor()} />
  ) : null;

  return (
    <div className="min-w-0 space-y-4" dir="rtl">
      <div className="v19-command">
        <div className="v19-command-top">
          <div className="v19-command-title">
            <div className="flex flex-wrap items-center gap-2">
              <h1>ویجت‌های پیشنهادی</h1>
              <V18Pill tone={templates.length > 0 ? "positive" : "neutral"}>{formatPersianNumber(templates.length)} قالب</V18Pill>
            </div>
            <p>قالب‌های پیشنهادی دستیار را برای نوع کسب‌وکار، برنامه و مجوزهای کاربران مدیریت کنید.</p>
          </div>
          <div className="v19-command-controls">
            {canManage && <V18Button variant="primary" className="platform-touch" disabled={catalogueLocked || Boolean(loadError)} onClick={() => openEditor()}>ویجت پیشنهادی جدید</V18Button>}
          </div>
        </div>
        <div className="v19-command-bottom">
          <AiConsoleNav />
        </div>
      </div>
      <V18Alert tone="info" title="راهنما">
        این قالب‌ها اختیاری‌اند و دسترسی تازه‌ای به کاربران نمی‌دهند. تغییر یا بازنشستگی قالب، ویجت‌های شخصی اعضا را تغییر نمی‌دهد.
        {!canManage && " این صفحه برای شما فقط خواندنی است."}
      </V18Alert>
      {notice && <V18Alert tone="positive" title={notice} />}
      {loadError && <V18Alert tone="danger" title={loadError} action={<V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => void load()}>بارگیری دوباره</V18Button>} />}
      {draft && !draft.id && editor}

      {busy === "load" ? <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگیری فهرست ویجت‌های پیشنهادی" className="space-y-2"><V18Skeleton style={{ height: 48 }} /><V18Skeleton style={{ height: 48 }} /><V18Skeleton style={{ height: 48 }} /><V18Skeleton style={{ height: 48 }} /></div> : !loadError && <>
        <V18Panel title="فهرست ویجت‌ها">
          <fieldset disabled={catalogueLocked} className="min-w-0">
            <div className="grid gap-x-3 sm:grid-cols-2 lg:grid-cols-3">
              <V18Field label="جست‌وجوی ویجت" htmlFor="widget-filter-search">
                <input id="widget-filter-search" type="search" className="v18-input" value={filters.search} placeholder="نام، توضیح یا مجوز" onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
              </V18Field>
              <V18Field label="نوع کسب‌وکار" htmlFor="widget-filter-industry">
                <select id="widget-filter-industry" className="v18-select" value={filters.industry} onChange={(e) => setFilters({ ...filters, industry: e.target.value })}>
                  <option value="">همهٔ گروه‌های کسب‌وکار</option>
                  {INDUSTRY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
              <V18Field label="برنامه یا قابلیت مبدأ" htmlFor="widget-filter-app">
                <select id="widget-filter-app" className="v18-select" value={filters.app} onChange={(e) => setFilters({ ...filters, app: e.target.value })}>
                  <option value="">همهٔ مبدأها</option><WidgetSourceOptions />
                </select>
              </V18Field>
              <V18Field label="قالب نمایش" htmlFor="widget-filter-format">
                <select id="widget-filter-format" className="v18-select" value={filters.format} onChange={(e) => setFilters({ ...filters, format: e.target.value })}>
                  <option value="">همهٔ قالب‌ها</option>
                  {Object.entries(WIDGET_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
              <V18Field label="وضعیت" htmlFor="widget-filter-status">
                <select id="widget-filter-status" className="v18-select" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                  <option value="">همهٔ وضعیت‌ها</option>
                  {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
              <V18Field label="گروه‌بندی بر اساس" htmlFor="widget-filter-group">
                <select id="widget-filter-group" className="v18-select" value={groupBy} onChange={(e) => setGroupBy(e.target.value as WidgetGroup)}>
                  {Object.entries(GROUP_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </V18Field>
            </div>
            {filtered && <V18Button variant="ghost" className="platform-touch" onClick={() => setFilters(EMPTY_FILTERS)}>پاک کردن فیلترها</V18Button>}
          </fieldset>
          {draft && <p className="platform-muted mt-1 text-xs">برای تغییر فیلترها، ابتدا پیش‌نویس را ذخیره یا لغو کنید.</p>}
        </V18Panel>
        {groups.length === 0 && (filtered && templates.length > 0
          ? <V18Panel><p className="py-8 text-center text-sm font-medium">ویجتی مطابق فیلترها پیدا نشد</p><p className="platform-muted pb-8 text-center text-sm">عبارت جست‌وجو یا فیلترها را تغییر دهید.</p></V18Panel>
          : <V18Panel><p className="py-8 text-center text-sm font-medium">هنوز قالب پیشنهادی ثبت نشده است</p>{canManage ? <p className="platform-muted pb-8 text-center text-sm">برای شروع، یک ویجت پیشنهادی جدید بسازید.</p> : <span className="pb-2" />}</V18Panel>)}
        {groups.map((group) => (
          <V18Panel key={group.key} title={group.label}>
            <ul className="divide-y" style={{ borderColor: "var(--v18-border)" }}>
              {group.templates.map((template) => (
                <li key={template.id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 wrap-anywhere font-semibold">{template.name}</h3>
                    <V18Pill tone={template.enabled ? "positive" : "neutral"}>{template.enabled ? "فعال" : "بازنشسته / غیرفعال"}</V18Pill>
                  </div>
                  <p className="platform-muted text-xs">
                    {widgetIndustryLabel(template.industry)} · {widgetSourceLabel(template.sourceApp)} · {WIDGET_FORMAT_LABELS[template.outputFormat]}
                    {" · "}{WIDGET_LAYOUT_PRESETS.width.find(({ value }) => value === template.defaultWidth)?.label}
                    {" × "}{WIDGET_LAYOUT_PRESETS.height.find(({ value }) => value === template.defaultHeight)?.label}
                  </p>
                  {template.description && <p className="platform-muted wrap-anywhere text-sm">{template.description}</p>}
                  <p className="platform-muted wrap-anywhere text-xs">مجوزهای لازم: {template.requiredPermissions.map(widgetPermissionLabel).join("، ") || "بدون مجوز اضافه"}</p>
                  <details className="text-sm">
                    <summary className="platform-summary platform-muted">متن پرسش قالب</summary>
                    <p dir="auto" className="mt-1 whitespace-pre-wrap wrap-anywhere">{template.prompt}</p>
                  </details>
                  <div className="flex flex-wrap gap-2">
                    <V18Button variant="ghost" className="platform-touch" disabled={catalogueLocked} onClick={() => setPreviewId(previewId === template.id ? null : template.id)}>
                      {previewId === template.id ? "بستن پیش‌نمایش" : "پیش‌نمایش و شرایط نمایش"}
                    </V18Button>
                    {canManage && <>
                      <V18Button variant="ghost" className="platform-touch" disabled={catalogueLocked} onClick={() => openEditor(template)}>ویرایش</V18Button>
                      <V18Button variant="ghost" className="platform-touch" disabled={catalogueLocked} onClick={() => askStatus(template)}>{template.enabled ? "بازنشسته کردن" : "فعال‌سازی پیشنهاد"}</V18Button>
                    </>}
                  </div>
                  {previewId === template.id && <WidgetPreview template={toDraft(template)} />}
                  {draft?.id === template.id && editor}
                  {canManage && transition?.id === template.id && <V18Panel title={transition.enabled ? "تأیید بازنشستگی" : "تأیید فعال‌سازی پیشنهاد"}>
                    <p className="mb-3 text-sm">{transition.enabled
                      ? <>«{transition.name}» دیگر پیشنهاد نمی‌شود. نسخه‌های افزوده‌شده به ویجت‌های شخصی بدون تغییر می‌مانند.</>
                      : <>«{transition.name}» به کاربران واجد شرایط در «{widgetIndustryLabel(transition.industry)}» پیشنهاد می‌شود.</>}</p>
                    {statusError && <V18Alert tone="danger" title={statusError} />}
                    <div className="flex flex-wrap gap-2">
                      <V18Button variant={transition.enabled ? "danger" : "primary"} className="platform-touch" busy={busy === "status"} busyLabel="در حال ثبت…" disabled={Boolean(busy)} onClick={() => void changeStatus()}>
                        {transition.enabled ? "تأیید بازنشستگی" : "تأیید فعال‌سازی"}
                      </V18Button>
                      <V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => setTransition(null)}>لغو</V18Button>
                    </div>
                  </V18Panel>}
                </li>
              ))}
            </ul>
          </V18Panel>
        ))}
      </>}
    </div>
  );
}
