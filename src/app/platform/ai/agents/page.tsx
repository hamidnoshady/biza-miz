"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { formatPersianNumber } from "@/lib/digits";
import { fmtDateTime } from "@/lib/platform-format";
import { api } from "../../ui";
import { useCan } from "../../_lib/capability-context";
import { AiConsoleNav } from "../ai-console-nav";
import { AgentEditor, AssignmentEditor } from "./agent-console-forms";
import {
  BUSINESS_CATALOGUE_ENDPOINT, businessStatusLabel, normalizeBusinessOptions, type BusinessOption,
} from "./agent-business-options";
import {
  agentDraft, EMPTY_ASSIGNMENT, ENDPOINT, expectation, failureText, historicalModeLabel, LIFECYCLE_LABELS, optionLabel,
  sameDraft, stableId, STATE_LABELS, validateAgent, validateAssignment,
  type AgentDraft, type AgentRegistry, type ApiFailure, type Assignment, type AssignmentDraft,
  type Catalogue, type FieldErrors, type LifecycleAction, type SystemAgent,
} from "./agent-console-model";

type Editor = { source: SystemAgent | null; baseline: AgentDraft; draft: AgentDraft };
type PendingDialog = { kind: "discard"; proceed: () => void } | { kind: "lifecycle"; action: LifecycleAction; row: SystemAgent };
type MutationResult = ApiFailure & { agent?: SystemAgent; assignment?: Assignment };

const STALE_ERRORS = new Set(["agent_conflict", "agent_state_conflict", "agent_draft_exists", "agent_rollback_unavailable", "agent_not_found"]);
const STATE_TONE = { draft: "warn", published: "positive", retired: "neutral" } as const;

function auditText(actor?: string | null, iso?: string | null) {
  return [actor, iso ? fmtDateTime(iso) : null].filter(Boolean).join(" · ");
}

function AuditContext({ row }: { row: SystemAgent }) {
  const changed = auditText(row.updatedBy, row.updatedAt);
  const published = auditText(row.publishedBy, row.publishedAt);
  return <>
    {changed && <span className="block">آخرین تغییر: <bdi>{changed}</bdi></span>}
    {published && <span className="block">آخرین انتشار: <bdi>{published}</bdi></span>}
  </>;
}

function chooseField(prefix: string, field: string) {
  requestAnimationFrame(() => document.getElementById(`${prefix}-${field}`)?.focus());
}

function agentLabels(keys: string[], options: AgentRegistry[keyof AgentRegistry]) {
  return keys.map((key) => optionLabel(options, key)).join("، ");
}

function AssignmentAudience({ assignment, registry, businessesById }: {
  assignment: Assignment;
  registry: AgentRegistry;
  businessesById: Record<string, BusinessOption>;
}) {
  if (assignment.businessId) {
    const business = businessesById[assignment.businessId.toLowerCase()];
    if (business) return <>
      کسب‌وکار <bdi>{business.name}</bdi>
      <span className="platform-muted"> (<bdi dir="ltr">{business.subdomain || business.id}</bdi> · {businessStatusLabel(business.status)})</span>
    </>;
    return <>کسب‌وکار <bdi dir="ltr">{assignment.businessId}</bdi></>;
  }
  if (assignment.businessType) return <>{optionLabel(registry.industries, assignment.businessType)}</>;
  return <>مخاطب مشخص نشده</>;
}

function AgentsSkeleton() {
  return <V18Panel>
    <div role="status" aria-busy="true" aria-label="در حال بارگیری فهرست ایجنت‌ها" className="space-y-3">
      <V18Skeleton style={{ height: 36, maxWidth: 360 }} />
      <V18Skeleton style={{ height: 64 }} />
      <V18Skeleton style={{ height: 64 }} />
    </div>
  </V18Panel>;
}

export default function PlatformAiAgentsPage() {
  const canManage = useCan()("ai.config.manage");
  const router = useRouter();
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [busy, setBusy] = useState<string | null>("load");
  const [loadError, setLoadError] = useState("");
  const [pageError, setPageError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [state, setState] = useState<SystemAgent["state"] | "">("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [agentErrors, setAgentErrors] = useState<FieldErrors<AgentDraft>>({});
  const [agentError, setAgentError] = useState("");
  const [assignmentDraft, setAssignmentDraft] = useState<AssignmentDraft>(EMPTY_ASSIGNMENT);
  const [assignmentErrors, setAssignmentErrors] = useState<FieldErrors<AssignmentDraft>>({});
  const [assignmentError, setAssignmentError] = useState("");
  const [dialog, setDialog] = useState<PendingDialog | null>(null);
  const [dialogError, setDialogError] = useState("");
  const [businessesById, setBusinessesById] = useState<Record<string, BusinessOption>>({});
  const afterDiscard = useRef<(() => void) | null>(null);

  const agentDirty = Boolean(editor && !sameDraft(editor.draft, editor.baseline));
  const assignmentDirty = !sameDraft(assignmentDraft, EMPTY_ASSIGNMENT);
  const hasChanges = agentDirty || assignmentDirty;
  const editorIdentity = editor ? (editor.source ? `${editor.source.id}:${editor.source.version}:${editor.source.updatedAt}` : "new") : null;

  const load = useCallback(async (signal?: AbortSignal) => {
    const result = await api<Catalogue & ApiFailure>(ENDPOINT, { signal });
    if (result.aborted || signal?.aborted) return;
    if (!result.ok || !result.data.registry || !Array.isArray(result.data.registry.features)) {
      setLoadError(result.ok ? "فهرست گزینه‌های ایجنت دریافت نشد. دوباره تلاش کنید." : failureText(result.data));
      return;
    }
    setCatalogue(result.data);
    setLoadError("");
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).finally(() => { if (!controller.signal.aborted) setBusy(null); });
    return () => controller.abort();
  }, [load]);

  // Seed names for existing business-targeted assignments from the same
  // admin-readable business directory the assignment picker searches. A
  // failure here leaves the rest of the agent console usable.
  useEffect(() => {
    const controller = new AbortController();
    void api<{ businesses?: unknown }>(BUSINESS_CATALOGUE_ENDPOINT, { signal: controller.signal }).then((result) => {
      if (result.aborted || controller.signal.aborted || !result.ok) return;
      const options = normalizeBusinessOptions(result.data.businesses);
      if (!options.length) return;
      setBusinessesById((current) => {
        const next = { ...current };
        for (const business of options) next[business.id] = business;
        return next;
      });
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (editorIdentity) document.getElementById("agent-editor-heading")?.focus();
  }, [editorIdentity]);

  useEffect(() => {
    if (!hasChanges) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [hasChanges]);

  // Confirmation/discard prompts render in the left-edge V18SlideOver,
  // which owns inert, Escape, the focus trap and focus restore itself.
  const showDialog = useCallback((next: PendingDialog) => {
    setDialogError("");
    setDialog(next);
  }, []);

  // A discard's proceed() runs only after the dialog has closed, so the
  // SlideOver's own focus-restore cleanup cannot steal focus from the
  // heading focus / navigation proceed() performs.
  useEffect(() => {
    if (dialog || !afterDiscard.current) return;
    const proceed = afterDiscard.current;
    afterDiscard.current = null;
    proceed();
  }, [dialog]);

  useEffect(() => {
    if (!hasChanges) return;
    // The AI subnav and platform sidebar use same-tab links. Guard those without
    // rewriting the router or the browser's history; document exits use beforeunload.
    function onNavigate(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const target = new URL(link.href, window.location.href);
      if (target.origin !== window.location.origin || !/^https?:$/.test(target.protocol) ||
        (target.pathname === window.location.pathname && target.search === window.location.search)) return;
      event.preventDefault();
      if (busy) return;
      showDialog({ kind: "discard", proceed: () => {
        setEditor(null);
        setAssignmentDraft(EMPTY_ASSIGNMENT);
        router.push(target.href);
      } });
    }
    document.addEventListener("click", onNavigate, true);
    return () => document.removeEventListener("click", onNavigate, true);
  }, [busy, hasChanges, router, showDialog]);

  function openEditor(source: SystemAgent | null) {
    const baseline = agentDraft(source);
    setEditor({ source, baseline, draft: baseline });
    setAgentErrors({});
    setAgentError("");
  }

  function switchEditor(next: SystemAgent | null) {
    if (editor && editor.source?.id === next?.id && editor.source?.version === next?.version && editor.source?.updatedAt === next?.updatedAt) {
      document.getElementById("agent-editor-heading")?.focus();
      return;
    }
    if (agentDirty) showDialog({ kind: "discard", proceed: () => openEditor(next) });
    else openEditor(next);
  }

  function closeEditor() {
    const proceed = () => {
      setEditor(null);
      document.getElementById("agents-catalogue-heading")?.focus();
    };
    if (agentDirty) showDialog({ kind: "discard", proceed });
    else proceed();
  }

  function changeAgent<K extends keyof AgentDraft>(field: K, value: AgentDraft[K]) {
    setEditor((current) => current && { ...current, draft: { ...current.draft, [field]: value } });
    setAgentErrors((current) => ({ ...current, [field]: undefined }));
    setAgentError("");
  }

  function changeAssignment<K extends keyof AssignmentDraft>(field: K, value: AssignmentDraft[K]) {
    setAssignmentDraft((current) => ({ ...current, [field]: value }));
    setAssignmentErrors((current) => ({ ...current, [field]: undefined }));
    setAssignmentError("");
  }

  function resetAssignment() {
    setAssignmentDraft(EMPTY_ASSIGNMENT);
    setAssignmentErrors({});
    setAssignmentError("");
  }

  function pickAssignmentBusiness(business: BusinessOption | null) {
    if (business) setBusinessesById((current) => ({ ...current, [business.id]: business }));
    changeAssignment("businessId", business?.id ?? "");
  }

  async function mutate(
    action: string, body: Record<string, unknown>, progress: string,
    success: (data: MutationResult) => void, fail: (data: ApiFailure) => void,
  ) {
    if (busy || !canManage || loadError) return;
    setBusy(progress);
    setPageError("");
    setNotice("");
    try {
      const result = await api<MutationResult>(ENDPOINT, { method: "POST", body: JSON.stringify({ action, ...body }) });
      if (!result.ok) {
        fail(result.data);
        if (result.data.error && STALE_ERRORS.has(result.data.error)) await load();
        return;
      }
      success(result.data);
      await load();
    } finally {
      setBusy(null);
    }
  }

  function saveAgent() {
    if (!editor || busy || (editor.source && !agentDirty)) return;
    const { source, draft } = editor;
    const errors = validateAgent(draft);
    setAgentError("");
    setAgentErrors(errors);
    const firstError = Object.keys(errors)[0];
    if (firstError) { chooseField("agent", firstError); return; }
    const { agentKey, ...fields } = draft;
    const body = source ? { ...expectation(source), ...fields } : { agentKey: agentKey.trim().toLowerCase(), ...fields };
    void mutate(source ? "update" : "create", body, "save-agent", ({ agent }) => {
      setEditor(null);
      setNotice(agent ? `پیش‌نویس نسخهٔ ${formatPersianNumber(agent.version)} ذخیره شد.` : "پیش‌نویس ذخیره شد.");
      document.getElementById("agents-catalogue-heading")?.focus();
    }, (failure) => {
      const field = failure.field ?? (failure.error === "agent_key_taken" ? "agentKey" : undefined);
      if (field && Object.hasOwn(draft, field)) {
        setAgentErrors({ [field]: failureText(failure) });
        chooseField("agent", field);
      } else setAgentError(failureText(failure));
    });
  }

  function saveAssignment() {
    if (busy) return;
    const errors = validateAssignment(assignmentDraft);
    setAssignmentError("");
    setAssignmentErrors(errors);
    const firstError = Object.keys(errors)[0];
    if (firstError) { chooseField("assignment", firstError); return; }
    const { audience, businessId, businessType, preferredMode, ...fields } = assignmentDraft;
    void mutate("assign", {
      ...fields,
      businessId: audience === "business" ? businessId.trim() : null,
      businessType: audience === "industry" ? businessType : null,
      preferredMode: preferredMode || null,
    }, "save-assignment", () => {
      resetAssignment();
      setNotice("تخصیص ثبت شد.");
      document.getElementById("agent-assignments-heading")?.focus();
    }, (failure) => {
      const field = failure.field;
      if (field && field !== "audience" && Object.hasOwn(assignmentDraft, field)) {
        setAssignmentErrors({ [field]: failureText(failure) });
        chooseField("assignment", field);
      } else setAssignmentError(failureText(failure));
    });
  }

  function changeLifecycle(action: LifecycleAction, row: SystemAgent) {
    setDialogError("");
    void mutate(action, expectation(row), action, ({ agent }) => {
      setDialog(null);
      if (editor?.source?.agentKey === row.agentKey) setEditor(null);
      const message = { publish: "نسخه منتشر شد.", retire: "نسخه بایگانی شد.", rollback: "بازگردانی ثبت شد." }[action];
      setNotice(`${message}${agent ? ` نسخهٔ ${formatPersianNumber(agent.version)}.` : ""}`);
    }, (failure) => {
      if (failure.error && STALE_ERRORS.has(failure.error)) {
        setDialog(null);
        setPageError(failureText(failure));
      } else setDialogError(failureText(failure));
    });
  }

  const { agents = [], assignments = [], registry } = catalogue ?? {};
  const byStableId = new Map(agents.filter((row) => row.id === stableId(row)).map((row) => [row.id, row]));
  const byAgentAssignments = new Map<string, Assignment[]>();
  for (const assignment of assignments) {
    const rows = byAgentAssignments.get(assignment.agentId) ?? [];
    rows.push(assignment);
    byAgentAssignments.set(assignment.agentId, rows);
  }
  const lowered = search.trim().toLowerCase();
  const visible = agents.filter((row) => (!state || row.state === state) && (!lowered || [
    row.name, row.agentKey, row.description, STATE_LABELS[row.state], String(row.version), formatPersianNumber(row.version),
    registry && agentLabels(row.businessTypes, registry.industries), registry && agentLabels(row.relevantApps, registry.apps),
  ].join(" ").toLowerCase().includes(lowered)));
  const disabled = Boolean(busy || loadError);
  const lifecycle = dialog?.kind === "lifecycle" ? dialog : null;
  const currentLive = lifecycle && agents.find((row) => row.agentKey === lifecycle.row.agentKey && row.state === "published");
  const selectedBusiness = assignmentDraft.businessId ? businessesById[assignmentDraft.businessId.toLowerCase()] ?? null : null;

  return <div dir="rtl" className="min-w-0 space-y-4">
    <div className="v19-command">
      <div className="v19-command-top">
        <div className="v19-command-title">
          <div className="flex flex-wrap items-center gap-2">
            <h1>ایجنت‌های سیستمی</h1>
            <V18Pill tone="positive">{formatPersianNumber(agents.length)} ایجنت</V18Pill>
          </div>
          <p>پیش‌نویس بسازید، نسخه‌ها را منتشر کنید و پرسش‌های پیشنهادی را به مخاطبان اختصاص دهید.</p>
        </div>
        <div className="v19-command-controls">
          {canManage && registry && <V18Button variant="primary" className="platform-touch" disabled={disabled} onClick={() => switchEditor(null)}>ایجنت جدید</V18Button>}
        </div>
      </div>
      <div className="v19-command-bottom">
        <AiConsoleNav />
      </div>
    </div>
    <V18Alert tone="info" title="راهنما">
      مجوزهای هر ایجنت فقط دامنهٔ دسترسی را محدود می‌کنند. ابزارهای بومی، برنامه‌های فعال کسب‌وکار، مجوزهای مؤثر عضو و دامنهٔ شعبه و پروژه هم‌زمان در هر اجرا بررسی می‌شوند.
      انتشار ایجنت، اجرای پولی یا دسترسی جدیدی برای کسب‌وکار فعال نمی‌کند.
    </V18Alert>
    <V18Alert tone="info" title="توکن‌های رابط برنامه‌نویسی سکو">
      توکن‌های رابط برنامه‌نویسی سکو برای وصل‌کردن دستیارهای خارجی به سکو هستند و به ایجنت‌های اینجا هیچ ابزاری
      اضافه نمی‌کنند: ایجنت‌ها فقط از ابزارهای بومی با همان تقاطع مجوزها استفاده می‌کنند. اتصال یک ارائه‌دهندهٔ
      رابط برنامه‌نویسی خارجی به ایجنت، قابلیت جداگانه‌ای است که هنوز ارائه نشده است.
    </V18Alert>
    {loadError && <V18Alert tone="danger" title={loadError} action={<V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => {
      setBusy("load"); void load().finally(() => setBusy(null));
    }}>{busy === "load" ? "در حال بارگیری…" : "بارگیری دوباره"}</V18Button>} />}
    {pageError && <V18Alert tone="danger" title={pageError} />}
    {notice && <V18Alert tone="positive" title={notice} />}
    {!catalogue && busy === "load" && <AgentsSkeleton />}

    {canManage && editor && registry && <AgentEditor key={editorIdentity} source={editor.source} draft={editor.draft} registry={registry}
      errors={agentErrors} error={agentError} saving={busy === "save-agent"} dirty={agentDirty} disabled={disabled}
      onChange={changeAgent} onSubmit={saveAgent} onCancel={closeEditor} />}

    {registry && <>
      <V18Panel>
        <h2 id="agents-catalogue-heading" tabIndex={-1} className="mb-4 text-sm font-semibold">فهرست ایجنت‌ها</h2>
        <div className="grid gap-x-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <V18Field label="جست‌وجوی ایجنت" htmlFor="agents-search">
            <input id="agents-search" className="v18-input" type="search" value={search} placeholder="نام، کلید، نسخه یا مخاطب"
              onChange={(event) => setSearch(event.target.value)} />
          </V18Field>
          <V18Field label="وضعیت نسخه" htmlFor="agents-state">
            <select id="agents-state" className="v18-select" value={state} onChange={(event) => setState(event.target.value as typeof state)}>
              <option value="">همهٔ وضعیت‌ها</option>
              {Object.entries(STATE_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </V18Field>
        </div>
        {agentDirty && <p className="platform-muted mb-3 text-xs">برای انتشار، بایگانی یا بازگردانی نسخه، ابتدا ویرایش را ذخیره یا لغو کنید.</p>}
        {!visible.length && <p className="platform-muted text-sm">{agents.length ? "ایجنتی با این جست‌وجو و وضعیت پیدا نشد." : "هنوز ایجنتی ساخته نشده است."}</p>}
        <ul className="space-y-2">
          {visible.map((row) => {
            const pending = row.draftVersion == null ? null : agents.find((candidate) =>
              candidate.agentKey === row.agentKey && candidate.state === "draft" && candidate.version === row.draftVersion);
            const rowAssignments = byAgentAssignments.get(stableId(row)) ?? [];
            const enabledAssignments = rowAssignments.filter((assignment) => assignment.enabled);
            const configuredAudience = [agentLabels(row.businessTypes, registry.industries), agentLabels(row.relevantApps, registry.apps)].filter(Boolean).join(" · ");
            const canRollback = row.state !== "draft" && row.previousVersion != null;
            return <li key={row.id} className="platform-row-card space-y-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                    <h3 className="font-semibold wrap-anywhere">{row.name}</h3>
                    <V18Pill tone={STATE_TONE[row.state]}>{STATE_LABELS[row.state]}</V18Pill>
                    <span>نسخهٔ {formatPersianNumber(row.version)}</span>
                  </div>
                  <bdi dir="ltr" className="platform-muted block text-xs wrap-anywhere">{row.agentKey}</bdi>
                </div>
                {canManage && <div className="flex flex-wrap gap-1" role="group" aria-label={`عملیات ${row.name}، نسخهٔ ${formatPersianNumber(row.version)}`}>
                  <V18Button variant="ghost" className="platform-touch" disabled={disabled || (row.draftVersion != null && !pending)} onClick={() => switchEditor(pending ?? row)}>
                    {row.draftVersion != null ? "باز کردن پیش‌نویس" : row.state === "draft" ? "ویرایش" : "ساخت پیش‌نویس"}
                  </V18Button>
                  {row.state === "draft" && <V18Button variant="ghost" className="platform-touch" disabled={disabled || agentDirty} onClick={() => showDialog({ kind: "lifecycle", action: "publish", row })}>انتشار</V18Button>}
                  {row.state === "published" && <V18Button variant="ghost" className="platform-touch" disabled={disabled || agentDirty} onClick={() => showDialog({ kind: "lifecycle", action: "retire", row })}>بایگانی</V18Button>}
                  {canRollback && <V18Button variant="ghost" className="platform-touch" disabled={disabled || agentDirty} onClick={() => showDialog({ kind: "lifecycle", action: "rollback", row })}>بازگردانی</V18Button>}
                </div>}
              </div>
              {row.description && <p className="platform-muted wrap-anywhere text-sm">{row.description}</p>}
              <div className="platform-muted space-y-1 text-xs">
                {row.draftVersion != null && <p>پیش‌نویس موجود: نسخهٔ {formatPersianNumber(row.draftVersion)}</p>}
                <p>مخاطب تعریف‌شده: {configuredAudience || "محدودیت نوع یا برنامه مشخص نشده"}</p>
                <p>{formatPersianNumber(rowAssignments.length)} تخصیص برای این ایجنت · {formatPersianNumber(enabledAssignments.length)} فعال</p>
                {row.state === "published" && enabledAssignments.length > 0 && <p className="wrap-anywhere">
                  مخاطبان تخصیص فعال: {enabledAssignments.slice(0, 3).map((assignment, index) => <span key={assignment.id}>
                    {index > 0 && "، "}<AssignmentAudience assignment={assignment} registry={registry} businessesById={businessesById} />
                  </span>)}{enabledAssignments.length > 3 && ` و ${formatPersianNumber(enabledAssignments.length - 3)} تخصیص دیگر`}
                </p>}
                {row.state !== "published" && <p>این نسخه تا زمان انتشار برای کسب‌وکارها نمایش داده نمی‌شود.</p>}
                <AuditContext row={row} />
              </div>
              <details className="text-sm">
                <summary className="platform-summary platform-muted">جزئیات نسخه</summary>
                <div className="mt-2 space-y-1 wrap-anywhere text-xs">
                  {row.instructions && <pre dir="auto" className="platform-pre mb-2 max-h-40 text-xs">{row.instructions}</pre>}
                  <p>ابزارها: {agentLabels(row.allowedTools, registry.tools) || "بدون محدودیت اضافه"}</p>
                  <p>عملیات: {agentLabels(row.allowedActions, registry.actions) || "بدون محدودیت اضافه"}</p>
                  <p>مجوزهای لازم: {agentLabels(row.requiredPermissions, registry.permissions) || "—"}</p>
                  <p>ویژگی‌های لازم: {agentLabels(row.requiredFeatures, registry.features) || "—"}</p>
                  <p>حالت‌های مجاز: {row.allowedModes.map(historicalModeLabel).join("، ") || "—"}</p>
                  <p>حالت پیش‌فرض: {row.defaultMode ? historicalModeLabel(row.defaultMode) : "—"}</p>
                </div>
              </details>
            </li>;
          })}
        </ul>
      </V18Panel>

      {canManage && <AssignmentEditor agents={[...byStableId.values()]} selectedBusiness={selectedBusiness} onPickBusiness={pickAssignmentBusiness}
        draft={assignmentDraft} registry={registry}
        errors={assignmentErrors} error={assignmentError} saving={busy === "save-assignment"} dirty={assignmentDirty} disabled={disabled}
        onChange={changeAssignment} onSubmit={saveAssignment} onCancel={() => showDialog({ kind: "discard", proceed: () => {
          resetAssignment();
          chooseField("assignment", "agentId");
        } })} />}

      <V18Panel>
        <h2 id="agent-assignments-heading" tabIndex={-1} className="mb-4 text-sm font-semibold">تخصیص‌ها</h2>
        {!assignments.length && <p className="platform-muted text-sm">تخصیصی ثبت نشده است.</p>}
        <ul className="space-y-2">
          {assignments.map((assignment) => {
            const row = byStableId.get(assignment.agentId);
            const progress = `assignment:${assignment.id}`;
            return <li key={assignment.id} className="platform-row-card flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1 text-sm wrap-anywhere">
                <p><b>{row?.name ?? "ایجنت در دسترس نیست"}</b> · <AssignmentAudience assignment={assignment} registry={registry} businessesById={businessesById} /></p>
                <p dir="auto">{assignment.prompt}</p>
                <p className="platform-muted text-xs">
                  {assignment.enabled ? "فعال" : "غیرفعال"} · {assignment.appFocus === "all" ? "بدون برنامهٔ مقصد" :
                    assignment.appFocus === "workspace" ? "فضای کار" : optionLabel(registry.apps, assignment.appFocus)}
                  {assignment.preferredMode && ` · ${historicalModeLabel(assignment.preferredMode)}`}
                </p>
                <details className="platform-muted text-xs">
                  <summary className="platform-summary">پیش‌نیازهای تخصیص</summary>
                  <p className="mt-1">برنامه‌ها: {agentLabels(assignment.requiredApps, registry.apps) || "—"}</p>
                  <p>مجوزها: {agentLabels(assignment.requiredPermissions, registry.permissions) || "—"}</p>
                  <p>ویژگی‌ها: {agentLabels(assignment.requiredFeatures, registry.features) || "—"}</p>
                </details>
              </div>
              {canManage && <V18Button variant="ghost" className="platform-touch" disabled={disabled} onClick={() => void mutate("assignment-enabled",
                { id: assignment.id, enabled: !assignment.enabled }, progress,
                () => setNotice(assignment.enabled ? "تخصیص غیرفعال شد." : "تخصیص فعال شد."),
                (failure) => setPageError(failureText(failure)))}>
                {busy === progress ? "در حال ثبت…" : assignment.enabled ? "غیرفعال‌سازی" : "فعال‌سازی"}
              </V18Button>}
            </li>;
          })}
        </ul>
      </V18Panel>
    </>}

    <V18SlideOver
      open={Boolean(dialog)}
      onClose={() => { if (!busy) setDialog(null); }}
      title={lifecycle ? `تأیید ${LIFECYCLE_LABELS[lifecycle.action]}` : "کنار گذاشتن تغییرات؟"}
      description={!lifecycle
        ? "تغییرات ذخیره نشده‌اند. برای ادامه، آن‌ها را کنار بگذارید یا به فرم برگردید."
        : lifecycle.action === "publish"
          ? "پس از انتشار، این نسخه برای تخصیص‌های واجد شرایط قابل استفاده خواهد بود."
          : lifecycle.action === "retire"
            ? "با بایگانی، این نسخه دیگر برای کسب‌وکارها قابل استفاده نیست. سابقهٔ نسخه حذف نمی‌شود."
            : "پیکربندی آخرین نسخهٔ منتشرشدهٔ قبلی در قالب یک نسخهٔ تازه فعال می‌شود. تخصیص‌ها تغییر نمی‌کنند."}
      footer={<>
        <V18Button variant="ghost" className="platform-touch" disabled={Boolean(busy)} onClick={() => setDialog(null)}>{lifecycle ? "انصراف" : "بازگشت به فرم"}</V18Button>
        <V18Button
          variant={lifecycle?.action === "publish" ? "primary" : "danger"}
          className="platform-touch"
          busy={Boolean(busy)}
          busyLabel="در حال ثبت…"
          disabled={Boolean(busy)}
          onClick={() => {
            if (!dialog) return;
            if (dialog.kind === "discard") {
              afterDiscard.current = dialog.proceed;
              setDialog(null);
            } else changeLifecycle(dialog.action, dialog.row);
          }}
        >
          {lifecycle ? `تأیید ${LIFECYCLE_LABELS[lifecycle.action]}` : "کنار گذاشتن تغییرات"}
        </V18Button>
      </>}
    >
      {dialog && <>
        {lifecycle && <div className="platform-box space-y-1 text-sm wrap-anywhere">
          <p><strong>{lifecycle.row.name}</strong> · <bdi dir="ltr">{lifecycle.row.agentKey}</bdi></p>
          <p>نسخهٔ انتخاب‌شده: {formatPersianNumber(lifecycle.row.version)} · {STATE_LABELS[lifecycle.row.state]}</p>
          <p>نسخهٔ فعال: {currentLive ? formatPersianNumber(currentLive.version) : "ندارد"}</p>
          {lifecycle.action === "rollback" && lifecycle.row.previousVersion != null &&
            <p>مقصد بازگردانی: پیکربندی نسخهٔ {formatPersianNumber(lifecycle.row.previousVersion)}</p>}
          {lifecycle.action === "rollback" && lifecycle.row.draftVersion != null &&
            <p>پیش‌نویس موجود بدون تغییر محتوا، با شمارهٔ نسخهٔ بعدی حفظ می‌شود.</p>}
          <div className="platform-muted text-xs">
            {lifecycle.action === "rollback" && <p>اطلاعات نسخهٔ فعلی (نسخهٔ {formatPersianNumber(lifecycle.row.version)})</p>}
            <AuditContext row={lifecycle.row} />
          </div>
          <p className="platform-muted text-xs">این تغییر با حساب کاربری شما ثبت می‌شود.</p>
        </div>}
        {dialogError && <div className="mt-3"><V18Alert tone="danger" title={dialogError} /></div>}
      </>}
    </V18SlideOver>
  </div>;
}
