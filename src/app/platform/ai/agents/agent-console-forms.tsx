import { Fragment, useEffect, useState, type ReactNode } from "react";
import { formatPersianNumber } from "@/lib/digits";
import { V18Alert, V18Button, V18Field, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { api } from "../../ui";
import {
  BUSINESS_OPTIONS_LIMIT, businessIndustryLabel, businessResultCount, businessSearchEndpoint, businessStatusLabel,
  businessSummary, normalizeBusinessOptions, type BusinessOption,
} from "./agent-business-options";
import {
  failureText, historicalModeLabel, MODE_OPTIONS, STATE_LABELS,
  type AgentDraft, type AgentRegistry, type AssignmentDraft, type FieldErrors, type RegistryOption, type SystemAgent,
} from "./agent-console-model";

function groupOptions(options: RegistryOption[]) {
  const groups = new Map<string, RegistryOption[]>();
  for (const option of options) {
    const group = option.group || "سایر";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)?.push(option);
  }
  return [...groups];
}

const checkboxClass = "platform-check";
const textareaClass = "v18-input platform-textarea";
const v18InputClass = "v18-input";
const selectClass = "v18-select";
const riskLabels: Record<string, string> = { low: "کم", medium: "متوسط", high: "زیاد", critical: "بحرانی" };
const AGENT_KEY_HINT = "کلید بین نسخه‌ها ثابت است.";

function invalidField(id: string, error?: string, hasHint = false) {
  return {
    id,
    "aria-invalid": Boolean(error),
    "aria-describedby": [hasHint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined,
  };
}

function FieldError({ id, error }: { id: string; error?: string }) {
  return error ? <span id={`${id}-error`} className="platform-danger-text mt-1 block text-sm" role="alert">{error}</span> : null;
}

function FormField({ id, label, error, hint, children }: {
  id: string; label: string; error?: string; hint?: string; children: ReactNode;
}) {
  // V18Field renders the hint/error with the hint/error ids that
  // `invalidField` already advertises via aria-describedby.
  return <div className="mb-4">
    <V18Field label={label} htmlFor={id} hint={hint} error={error}>{children}</V18Field>
  </div>;
}

function RegistrySelect({ id, label, error, options, value, onChange, emptyLabel }: {
  id: string; label: string; error?: string; options: RegistryOption[];
  value: string; onChange: (value: string) => void; emptyLabel: string;
}) {
  return <FormField id={id} label={label} error={error}>
    <select {...invalidField(id, error)} className={selectClass} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{emptyLabel}</option>
      {groupOptions(options).map(([group, entries]) => <optgroup key={group} label={group}>
        {entries.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
      </optgroup>)}
    </select>
  </FormField>;
}

function RegistryPicker({ id, label, options, value, onChange, hint, error, prerequisites, legacyLabel }: {
  id: string; label: string; options: RegistryOption[]; value: string[]; onChange: (value: string[]) => void;
  hint?: string; error?: string; prerequisites?: boolean; legacyLabel?: (key: string) => string;
}) {
  const [query, setQuery] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const selected = new Set(value);
  const search = query.trim().toLowerCase();
  const registered = new Set(options.map((entry) => entry.key));
  const legacy = [...selected].filter((key) => !registered.has(key));
  const visible = options.filter((entry) => (!selectedOnly || selected.has(entry.key)) &&
    `${entry.label} ${entry.key} ${entry.group} ${entry.description}`.toLowerCase().includes(search));

  function toggle(key: string) {
    onChange(selected.has(key) ? value.filter((entry) => entry !== key) : [...value, key]);
  }

  return <fieldset {...invalidField(id, error, Boolean(hint))} tabIndex={-1} className="min-w-0 p-3" style={{ border: "1px solid var(--v18-border)", borderRadius: "var(--v18-radius-lg)", background: "var(--v18-elevated)" }}>
    <legend className="px-1 text-sm font-medium">{label}</legend>
    {hint && <p id={`${id}-hint`} className="platform-muted mb-2 text-sm">{hint}</p>}
    <div className="platform-muted mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span>{formatPersianNumber(selected.size)} انتخاب‌شده</span>
      {options.length > 8 && <label className="platform-check-row">
        <input type="checkbox" className={checkboxClass} checked={selectedOnly} onChange={(event) => setSelectedOnly(event.target.checked)} />
        فقط انتخاب‌شده‌ها
      </label>}
    </div>
    {options.length > 8 && <input aria-label={`جست‌وجو در ${label}`} type="search" className={`${v18InputClass} mb-2`}
      onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
      placeholder="جست‌وجو با نام یا کلید" value={query} onChange={(event) => setQuery(event.target.value)} />}
    {legacy.length > 0 && <div className="platform-box mb-2 space-y-1 text-xs">
      <p className="platform-warn-text">این موارد دیگر قابل انتخاب نیستند؛ برای ذخیره، آن‌ها را حذف کنید.</p>
      {legacy.map((key) => <label key={key} className="platform-check-row">
        <input type="checkbox" className={checkboxClass} checked onChange={() => toggle(key)} />
        <bdi className="wrap-anywhere">{legacyLabel?.(key) ?? key}</bdi>
      </label>)}
    </div>}
    <div className="max-h-64 space-y-2 overflow-y-auto pe-1">
      {visible.length === 0 && <p className="platform-muted py-2 text-sm">{selectedOnly ? "گزینهٔ انتخاب‌شده‌ای با این جست‌وجو پیدا نشد." : "گزینه‌ای پیدا نشد."}</p>}
      {groupOptions(visible).map(([group, entries]) => <fieldset key={group} className="min-w-0">
        <legend className="platform-muted pb-1 text-xs font-semibold">{group}</legend>
        <div className="divide-y" style={{ borderColor: "var(--v18-border)" }}>
          {entries.map((entry) => {
            const optionId = `${id}-${entry.key}`;
            const showDetails = Boolean(entry.description || entry.risk || prerequisites);
            const prerequisiteApps = entry.apps ?? [];
            const prerequisitePermissions = entry.permissions ?? [];
            return <label key={entry.key} className="platform-option-row">
              <input type="checkbox" className={`${checkboxClass} mt-0.5`} checked={selected.has(entry.key)}
                onChange={() => toggle(entry.key)} aria-labelledby={`${optionId}-label`} aria-describedby={showDetails ? `${optionId}-details` : undefined} />
              <span className="min-w-0 flex-1 text-xs leading-relaxed wrap-anywhere">
                <bdi id={`${optionId}-label`} className="block text-sm font-medium">{entry.label}</bdi>
                {showDetails && <span id={`${optionId}-details`} className="platform-muted block">
                  {entry.description && <bdi className="block">{entry.description}</bdi>}
                  {entry.risk && <span className="block">ریسک: {Object.hasOwn(riskLabels, entry.risk) ? riskLabels[entry.risk] : entry.risk}</span>}
                  {prerequisites && <span className="block">برنامه‌های لازم: {prerequisiteApps.length ? prerequisiteApps.map((appKey, index) => <Fragment key={appKey}>{index > 0 ? "، " : ""}<bdi dir="ltr">{appKey}</bdi></Fragment>) : "—"} · مجوزهای لازم: {prerequisitePermissions.length ? prerequisitePermissions.map((permissionKey, index) => <Fragment key={permissionKey}>{index > 0 ? "، " : ""}<bdi dir="ltr">{permissionKey}</bdi></Fragment>) : "—"}</span>}
                </span>}
              </span>
            </label>;
          })}
        </div>
      </fieldset>)}
    </div>
    <FieldError id={id} error={error} />
  </fieldset>;
}

interface FormProps<T> {
  draft: T;
  registry: AgentRegistry;
  errors: FieldErrors<T>;
  error: string;
  disabled: boolean;
  saving: boolean;
  dirty: boolean;
  onChange: <K extends keyof T>(field: K, value: T[K]) => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export function AgentEditor({ source, draft, registry, errors, error, disabled, saving, dirty, onChange, onSubmit, onCancel }:
  FormProps<AgentDraft> & { source: SystemAgent | null }) {
  const newVersion = source && source.state !== "draft";
  const heading = !source ? "ایجنت جدید" : newVersion ? "ساخت پیش‌نویس از نسخهٔ موجود" : "ویرایش پیش‌نویس";
  const defaultHint = "خالی یعنی بدون حالت پیش‌فرض اختصاصی. انتخاب حالت، محدودیت‌های سکو و ارائه‌دهنده را تغییر نمی‌دهد.";
  return <V18Panel>
    <h2 id="agent-editor-heading" tabIndex={-1} className="mb-2 scroll-mt-24 text-sm font-semibold">{heading}</h2>
    {source && <p className="platform-muted mb-4 text-sm">
      {source.name} · نسخهٔ {formatPersianNumber(source.version)} · {STATE_LABELS[source.state]}
      {newVersion && <span className="mt-1 block">با ذخیره، پیش‌نویس تازه‌ای با همین کلید ساخته می‌شود؛ نسخهٔ منتشرشده تا انتشار پیش‌نویس تغییر نمی‌کند.</span>}
    </p>}
    {error && <div className="mb-4"><V18Alert tone="danger" title={error} /></div>}
    <form aria-labelledby="agent-editor-heading" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <fieldset disabled={disabled} className="min-w-0 space-y-4">
        <div className="grid gap-x-3 sm:grid-cols-2">
          <FormField id="agent-agentKey" label="کلید ایجنت" error={errors.agentKey} hint={source ? AGENT_KEY_HINT : undefined}>
            <input {...invalidField("agent-agentKey", errors.agentKey, Boolean(source))} className={v18InputClass} dir="ltr"
              placeholder="monthly-close-review" autoComplete="off" required readOnly={Boolean(source)} maxLength={64}
              value={draft.agentKey} onChange={(event) => onChange("agentKey", event.target.value)} />
          </FormField>
          <FormField id="agent-name" label="نام" error={errors.name}>
            <input {...invalidField("agent-name", errors.name)} className={v18InputClass} value={draft.name} required onChange={(event) => onChange("name", event.target.value)} />
          </FormField>
          <div className="sm:col-span-2">
            <FormField id="agent-description" label="توضیح" error={errors.description}>
              <input {...invalidField("agent-description", errors.description)} className={v18InputClass} value={draft.description}
                onChange={(event) => onChange("description", event.target.value)} />
            </FormField>
            <FormField id="agent-instructions" label="دستورالعمل ایجنت" error={errors.instructions}>
              <textarea {...invalidField("agent-instructions", errors.instructions)} className={textareaClass} rows={5} dir="auto" value={draft.instructions}
                onChange={(event) => onChange("instructions", event.target.value)} />
            </FormField>
          </div>
        </div>
        <div className="space-y-2 pt-3" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <h3 className="text-sm font-semibold">مخاطبان و مجوزهای لازم</h3>
          <div className="grid items-start gap-3 lg:grid-cols-2">
            <RegistryPicker id="agent-businessTypes" label="نوع‌های کسب‌وکار" options={registry.industries} value={draft.businessTypes}
              onChange={(value) => onChange("businessTypes", value)} error={errors.businessTypes} />
            <RegistryPicker id="agent-relevantApps" label="برنامه‌های مرتبط" options={registry.apps} value={draft.relevantApps}
              onChange={(value) => onChange("relevantApps", value)} error={errors.relevantApps} />
          </div>
          <div className="grid items-start gap-3 lg:grid-cols-2">
            <RegistryPicker id="agent-requiredFeatures" label="ویژگی‌های لازم" options={registry.features} value={draft.requiredFeatures}
              onChange={(value) => onChange("requiredFeatures", value)} error={errors.requiredFeatures} />
            <RegistryPicker id="agent-requiredPermissions" label="مجوزهای لازم از عضو" options={registry.permissions} value={draft.requiredPermissions}
              onChange={(value) => onChange("requiredPermissions", value)} error={errors.requiredPermissions} />
          </div>
        </div>
        <div className="space-y-2 pt-3" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <h3 className="text-sm font-semibold">ابزارها و عملیات</h3>
          <p className="platform-muted text-sm">فهرست خالی محدودیت اضافه‌ای نمی‌گذارد و مجوز جدیدی به عضو نمی‌دهد.</p>
          <div className="grid items-start gap-3 lg:grid-cols-2">
            <RegistryPicker id="agent-allowedTools" label="ابزارهای مجاز" options={registry.tools} value={draft.allowedTools}
              onChange={(value) => onChange("allowedTools", value)} error={errors.allowedTools} prerequisites />
            <RegistryPicker id="agent-allowedActions" label="عملیات مجاز" options={registry.actions} value={draft.allowedActions}
              onChange={(value) => onChange("allowedActions", value)} error={errors.allowedActions} prerequisites />
          </div>
        </div>
        <div className="grid items-start gap-3 pt-3 sm:grid-cols-2" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <RegistryPicker id="agent-allowedModes" label="حالت‌های مجاز گفتگو" options={MODE_OPTIONS} value={draft.allowedModes}
            onChange={(value) => onChange("allowedModes", value)} error={errors.allowedModes} legacyLabel={historicalModeLabel} />
          <FormField id="agent-defaultMode" label="حالت پیش‌فرض" error={errors.defaultMode} hint={defaultHint}>
            <select {...invalidField("agent-defaultMode", errors.defaultMode, true)} className={selectClass} value={draft.defaultMode ?? ""}
              onChange={(event) => onChange("defaultMode", event.target.value || null)}>
              <option value="">بدون حالت پیش‌فرض</option>
              {MODE_OPTIONS.map((mode) => <option key={mode.key} value={mode.key} disabled={!draft.allowedModes.includes(mode.key)}>{mode.label}</option>)}
              {draft.defaultMode && !MODE_OPTIONS.some((mode) => mode.key === draft.defaultMode) &&
                <option value={draft.defaultMode} disabled>{historicalModeLabel(draft.defaultMode)}</option>}
            </select>
          </FormField>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-3" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <V18Button type="submit" variant="primary" className="platform-touch" busy={saving} busyLabel="در حال ذخیره…" disabled={Boolean(source) && !dirty}>ذخیرهٔ پیش‌نویس</V18Button>
          <V18Button variant="ghost" className="platform-touch" onClick={onCancel}>انصراف</V18Button>
          {dirty && <span className="platform-warn-text text-sm">تغییرات ذخیره نشده‌اند.</span>}
        </div>
      </fieldset>
    </form>
  </V18Panel>;
}

function AssignmentBusinessPicker({
  id, label, value, selected, industries, error, onPick,
}: {
  id: string; label: string; value: string; selected: BusinessOption | null;
  industries: RegistryOption[]; error?: string; onPick: (business: BusinessOption | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<BusinessOption[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    const timer = setTimeout(async () => {
      try {
        const result = await api<{ businesses?: unknown; meta?: { total?: unknown }; error?: string; message?: string }>(
          businessSearchEndpoint(query), { signal: controller.signal },
        );
        if (cancelled || result.aborted || controller.signal.aborted) return;
        setLoading(false);
        if (!result.ok) {
          setResults([]);
          setTotal(0);
          setLoadError(failureText(result.data));
          return;
        }
        const options = normalizeBusinessOptions(result.data.businesses);
        setResults(options);
        const reportedTotal = Number(result.data.meta?.total);
        setTotal(Number.isFinite(reportedTotal) && reportedTotal >= options.length ? reportedTotal : options.length);
      } catch {
        if (cancelled) return;
        setLoading(false);
        setResults([]);
        setTotal(0);
        setLoadError("جست‌وجوی کسب‌وکارها ممکن نشد. دوباره تلاش کنید.");
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, reload]);

  const industryLabel = selected ? businessIndustryLabel(selected.industry, industries) : "";
  return <fieldset className="min-w-0 p-3" style={{ border: "1px solid var(--v18-border)", borderRadius: "var(--v18-radius-lg)", background: "var(--v18-elevated)" }}>
    <legend className="px-1 text-sm font-medium">{label}</legend>
    <p id={`${id}-hint`} className="platform-muted mb-2 text-xs">نام کسب‌وکار را جست‌وجو و از فهرست انتخاب کنید؛ شناسه به‌صورت دستی پذیرفته نمی‌شود.</p>
    <label htmlFor={id} className="platform-muted mb-1 block text-xs">جست‌وجوی کسب‌وکار</label>
    <input {...invalidField(id, error, true)} className={`${v18InputClass} mb-2`} type="search" value={query}
      placeholder="نام یا زیردامنهٔ کسب‌وکار" autoComplete="off"
      onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
      onChange={(event) => setQuery(event.target.value)} />
    {error && <FieldError id={id} error={error} />}
    {selected && <div className="platform-box mb-2 flex flex-wrap items-start justify-between gap-2 text-xs">
      <div className="min-w-0">
        <p className="text-sm font-medium wrap-anywhere">انتخاب‌شده: <bdi>{selected.name}</bdi></p>
        <p className="platform-muted wrap-anywhere">
          <bdi dir="ltr">{selected.subdomain || selected.id}</bdi>
          {industryLabel ? ` · ${industryLabel}` : ""} · {businessStatusLabel(selected.status)}
        </p>
      </div>
      <V18Button variant="ghost" className="platform-touch" onClick={() => onPick(null)}>حذف انتخاب</V18Button>
    </div>}
    <div className="platform-muted mb-1 text-xs" role="status" aria-live="polite">
      {loading ? "در حال جست‌وجوی کسب‌وکارها…" : loadError ? "" : businessResultCount(results.length, total)}
    </div>
    {loadError && <div className="mb-2 flex flex-wrap items-center gap-2">
      <span className="platform-danger-text text-sm" role="alert">{loadError}</span>
      <V18Button variant="ghost" className="platform-touch" disabled={loading} onClick={() => setReload((value) => value + 1)}>تلاش دوباره</V18Button>
    </div>}
    {!loading && !loadError && <div className="max-h-56 space-y-1 overflow-y-auto pe-1">
      {results.length === 0
        ? <p className="platform-muted py-2 text-sm">{query.trim() ? "کسب‌وکاری با این جست‌وجو پیدا نشد." : "هنوز کسب‌وکاری ثبت نشده است."}</p>
        : <ul className="divide-y" style={{ borderColor: "var(--v18-border)" }}>
          {results.slice(0, BUSINESS_OPTIONS_LIMIT).map((business) => {
            const optionId = `${id}-${business.id}`;
            return <li key={business.id}>
              <label className="platform-option-row">
                <input type="radio" name={`${id}-options`} className={`${checkboxClass} mt-0.5`} checked={value === business.id}
                  onChange={() => onPick(business)} aria-labelledby={`${optionId}-label`} aria-describedby={`${optionId}-details`} />
                <span className="min-w-0 flex-1 text-xs leading-relaxed wrap-anywhere">
                  <bdi id={`${optionId}-label`} className="block text-sm font-medium">{business.name}</bdi>
                  <span id={`${optionId}-details`} className="platform-muted block">{businessSummary(business, industries)}</span>
                </span>
              </label>
            </li>;
          })}
        </ul>}
    </div>}
  </fieldset>;
}

export function AssignmentEditor({ agents, selectedBusiness, onPickBusiness, draft, registry, errors, error, disabled, saving, dirty, onChange, onSubmit, onCancel }:
  FormProps<AssignmentDraft> & {
    agents: SystemAgent[];
    selectedBusiness: BusinessOption | null;
    onPickBusiness: (business: BusinessOption | null) => void;
  }) {
  const focusOptions = [{ key: "workspace", label: "فضای کار", group: "عمومی", description: "" }, ...registry.apps];
  return <V18Panel title="تخصیص پرسش پیشنهادی">
    <p className="platform-muted mb-3 text-sm">پرسش فقط پس از انتشار ایجنت، فعال بودن تخصیص و برآورده شدن پیش‌نیازهای مخاطب نمایش داده می‌شود.</p>
    {error && <div className="mb-4"><V18Alert tone="danger" title={error} /></div>}
    <form aria-label="تخصیص پرسش پیشنهادی" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        <div className="grid gap-x-3 sm:grid-cols-2">
          <FormField id="assignment-agentId" label="ایجنت" error={errors.agentId}>
            <select {...invalidField("assignment-agentId", errors.agentId)} className={selectClass} value={draft.agentId} required
              onChange={(event) => onChange("agentId", event.target.value)}>
              <option value="">یک ایجنت انتخاب کنید</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name} · {STATE_LABELS[agent.state]}</option>)}
            </select>
          </FormField>
          <V18Field label="مخاطب تخصیص" htmlFor="assignment-audience">
            <select id="assignment-audience" className={selectClass} value={draft.audience} onChange={(event) => onChange("audience", event.target.value === "business" ? "business" : "industry")}>
              <option value="industry">یک نوع کسب‌وکار</option>
              <option value="business">یک کسب‌وکار مشخص</option>
            </select>
          </V18Field>
          {draft.audience === "industry" ? <RegistrySelect id="assignment-businessType" label="نوع کسب‌وکار" error={errors.businessType}
            options={registry.industries} value={draft.businessType} onChange={(value) => onChange("businessType", value)} emptyLabel="نوع کسب‌وکار را انتخاب کنید" /> :
            <AssignmentBusinessPicker id="assignment-businessId" label="کسب‌وکار" value={draft.businessId}
              selected={selectedBusiness} industries={registry.industries} error={errors.businessId} onPick={onPickBusiness} />}
          <RegistrySelect id="assignment-appFocus" label="برنامهٔ مقصد" options={focusOptions} value={draft.appFocus === "all" ? "" : draft.appFocus} error={errors.appFocus}
            onChange={(value) => onChange("appFocus", value || "all")} emptyLabel="بدون تمرکز روی برنامه‌ای خاص" />
          <RegistrySelect id="assignment-preferredMode" label="حالت ترجیحی" options={MODE_OPTIONS} value={draft.preferredMode} error={errors.preferredMode}
            onChange={(value) => onChange("preferredMode", value)} emptyLabel="بدون حالت ترجیحی" />
          <div className="sm:col-span-2">
            <FormField id="assignment-prompt" label="پرسش پیشنهادی که کاربر می‌بیند" error={errors.prompt}>
              <textarea {...invalidField("assignment-prompt", errors.prompt)} className={textareaClass} rows={3} dir="auto" required value={draft.prompt}
                onChange={(event) => onChange("prompt", event.target.value)} />
            </FormField>
          </div>
        </div>
        <div className="grid items-start gap-3 lg:grid-cols-2">
          <RegistryPicker id="assignment-requiredApps" label="برنامه‌های لازم" options={registry.apps} value={draft.requiredApps}
            onChange={(value) => onChange("requiredApps", value)} error={errors.requiredApps} />
          <RegistryPicker id="assignment-requiredPermissions" label="مجوزهای لازم از عضو" options={registry.permissions} value={draft.requiredPermissions}
            onChange={(value) => onChange("requiredPermissions", value)} error={errors.requiredPermissions} />
          <RegistryPicker id="assignment-requiredFeatures" label="ویژگی‌های لازم" options={registry.features} value={draft.requiredFeatures}
            onChange={(value) => onChange("requiredFeatures", value)} error={errors.requiredFeatures} />
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-3" style={{ borderTop: "1px solid var(--v18-border)" }}>
          <V18Button type="submit" variant="primary" className="platform-touch" busy={saving} busyLabel="در حال ثبت…" disabled={!agents.length}>ثبت تخصیص</V18Button>
          {dirty && <><V18Button variant="ghost" className="platform-touch" onClick={onCancel}>پاک کردن فرم</V18Button>
            <span className="platform-warn-text text-sm">تخصیص هنوز ثبت نشده است.</span></>}
        </div>
      </fieldset>
    </form>
  </V18Panel>;
}
