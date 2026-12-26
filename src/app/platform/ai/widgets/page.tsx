"use client";

import { useCallback, useEffect, useState } from "react";
import type { AiWidgetTemplate } from "@/lib/ai-widget-admin";
import {
  WIDGET_FORMAT_LABELS, WIDGET_LAYOUT_PRESETS, cataloguedWidgetSource, validateWidgetTemplateInput,
  widgetIndustryLabel, widgetPermissionLabel, widgetSourceLabel, widgetTemplateIndustryOptions, type WidgetFieldErrors,
} from "@/lib/ai-widget-template-policy";
import { api, Button, Card, EmptyState, ErrorBox, errorMessage, Field, InfoBox, inputClass, SkeletonRows, StatusBadge, useCan } from "../../ui";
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
    discard ? <Card title="لغو پیش‌نویس">
      <p className="mb-3 text-sm">تغییرات ذخیره نشده‌اند. آیا پیش‌نویس را کنار می‌گذارید؟</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" onClick={closeEditor}>کنار گذاشتن تغییرات</Button>
        <Button variant="ghost" onClick={() => setDiscard(false)}>ادامهٔ ویرایش</Button>
      </div>
    </Card> : <WidgetEditor key={draft.id ?? "new"} draft={draft} errors={fields} saveError={saveError} dirty={dirty} saving={busy === "save"}
      onChange={changeDraft} onSave={() => void save()} onCancel={() => dirty ? setDiscard(true) : closeEditor()} />
  ) : null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4" dir="rtl">
      <AiConsoleNav />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-bold text-foreground">ویجت‌های پیشنهادی</h1>
          <p className="text-sm text-muted-foreground">قالب‌های پیشنهادی دستیار را برای نوع کسب‌وکار، برنامه و مجوزهای کاربران مدیریت کنید.</p>
        </div>
        {canManage && <Button disabled={catalogueLocked || Boolean(loadError)} onClick={() => openEditor()}>ویجت پیشنهادی جدید</Button>}
      </div>
      <InfoBox>این قالب‌ها اختیاری‌اند و دسترسی تازه‌ای به کاربران نمی‌دهند. تغییر یا بازنشستگی قالب، ویجت‌های شخصی اعضا را تغییر نمی‌دهد.
        {!canManage && " این صفحه برای شما فقط خواندنی است."}
      </InfoBox>
      {notice && <div role="status"><InfoBox>{notice}</InfoBox></div>}
      {loadError && <div role="alert"><ErrorBox>{loadError} <Button variant="ghost" disabled={Boolean(busy)} onClick={() => void load()}>بارگیری دوباره</Button></ErrorBox></div>}
      {draft && !draft.id && editor}

      {busy === "load" ? <SkeletonRows label="در حال بارگیری فهرست ویجت‌های پیشنهادی" /> : !loadError && <>
        <Card title="فهرست ویجت‌ها">
          <fieldset disabled={catalogueLocked} className="min-w-0">
            <div className="grid gap-x-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="جست‌وجوی ویجت">
                <input type="search" className={inputClass} value={filters.search} placeholder="نام، توضیح یا مجوز" onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
              </Field>
              <Field label="نوع کسب‌وکار">
                <select className={inputClass} value={filters.industry} onChange={(e) => setFilters({ ...filters, industry: e.target.value })}>
                  <option value="">همهٔ گروه‌های کسب‌وکار</option>
                  {INDUSTRY_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="برنامه یا قابلیت مبدأ">
                <select className={inputClass} value={filters.app} onChange={(e) => setFilters({ ...filters, app: e.target.value })}>
                  <option value="">همهٔ مبدأها</option><WidgetSourceOptions />
                </select>
              </Field>
              <Field label="قالب نمایش">
                <select className={inputClass} value={filters.format} onChange={(e) => setFilters({ ...filters, format: e.target.value })}>
                  <option value="">همهٔ قالب‌ها</option>
                  {Object.entries(WIDGET_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="وضعیت">
                <select className={inputClass} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                  <option value="">همهٔ وضعیت‌ها</option>
                  {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
              <Field label="گروه‌بندی بر اساس">
                <select className={inputClass} value={groupBy} onChange={(e) => setGroupBy(e.target.value as WidgetGroup)}>
                  {Object.entries(GROUP_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </Field>
            </div>
            {filtered && <Button variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)}>پاک کردن فیلترها</Button>}
          </fieldset>
          {draft && <p className="mt-1 text-xs text-muted-foreground">برای تغییر فیلترها، ابتدا پیش‌نویس را ذخیره یا لغو کنید.</p>}
        </Card>
        {groups.length === 0 && (filtered && templates.length > 0
          ? <EmptyState title="ویجتی مطابق فیلترها پیدا نشد" hint="عبارت جست‌وجو یا فیلترها را تغییر دهید." />
          : <EmptyState title="هنوز قالب پیشنهادی ثبت نشده است" hint={canManage ? "برای شروع، یک ویجت پیشنهادی جدید بسازید." : undefined} />)}
        {groups.map((group) => (
          <Card key={group.key} title={group.label}>
            <ul className="divide-y divide-border">
              {group.templates.map((template) => (
                <li key={template.id} className="space-y-2 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 wrap-anywhere font-semibold">{template.name}</h3>
                    <StatusBadge status={template.enabled ? "active" : "بازنشسته / غیرفعال"} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {widgetIndustryLabel(template.industry)} · {widgetSourceLabel(template.sourceApp)} · {WIDGET_FORMAT_LABELS[template.outputFormat]}
                    {" · "}{WIDGET_LAYOUT_PRESETS.width.find(({ value }) => value === template.defaultWidth)?.label}
                    {" × "}{WIDGET_LAYOUT_PRESETS.height.find(({ value }) => value === template.defaultHeight)?.label}
                  </p>
                  {template.description && <p className="wrap-anywhere text-sm text-muted-foreground">{template.description}</p>}
                  <p className="wrap-anywhere text-xs text-muted-foreground">مجوزهای لازم: {template.requiredPermissions.map(widgetPermissionLabel).join("، ") || "بدون مجوز اضافه"}</p>
                  <details className="text-sm">
                    <summary className="cursor-pointer text-muted-foreground">متن پرسش قالب</summary>
                    <p dir="auto" className="mt-1 whitespace-pre-wrap wrap-anywhere">{template.prompt}</p>
                  </details>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" disabled={catalogueLocked} onClick={() => setPreviewId(previewId === template.id ? null : template.id)}>
                      {previewId === template.id ? "بستن پیش‌نمایش" : "پیش‌نمایش و شرایط نمایش"}
                    </Button>
                    {canManage && <>
                      <Button variant="ghost" disabled={catalogueLocked} onClick={() => openEditor(template)}>ویرایش</Button>
                      <Button variant="ghost" disabled={catalogueLocked} onClick={() => askStatus(template)}>{template.enabled ? "بازنشسته کردن" : "فعال‌سازی پیشنهاد"}</Button>
                    </>}
                  </div>
                  {previewId === template.id && <WidgetPreview template={toDraft(template)} />}
                  {draft?.id === template.id && editor}
                  {canManage && transition?.id === template.id && <Card title={transition.enabled ? "تأیید بازنشستگی" : "تأیید فعال‌سازی پیشنهاد"}>
                    <p className="mb-3 text-sm">{transition.enabled
                      ? <>«{transition.name}» دیگر پیشنهاد نمی‌شود. نسخه‌های افزوده‌شده به ویجت‌های شخصی بدون تغییر می‌مانند.</>
                      : <>«{transition.name}» به کاربران واجد شرایط در «{widgetIndustryLabel(transition.industry)}» پیشنهاد می‌شود.</>}</p>
                    {statusError && <div role="alert"><ErrorBox>{statusError}</ErrorBox></div>}
                    <div className="flex flex-wrap gap-2">
                      <Button variant={transition.enabled ? "danger" : "primary"} disabled={Boolean(busy)} onClick={() => void changeStatus()}>
                        {busy === "status" ? "در حال ثبت…" : transition.enabled ? "تأیید بازنشستگی" : "تأیید فعال‌سازی"}
                      </Button>
                      <Button variant="ghost" disabled={Boolean(busy)} onClick={() => setTransition(null)}>لغو</Button>
                    </div>
                  </Card>}
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </>}
    </div>
  );
}
