"use client";

/**
 * «اتوماسیون‌ها» — the business's own WHEN / IF / THEN rules (Phase I).
 *
 * The automation engine shipped in Phase D (validation against the live action
 * catalogue, real-fact conditions, the shared guarded firing path) with its UI
 * explicitly deferred to Phase I. This is that UI: list the rules, create or edit
 * one (trigger · optional single condition · action · approval · optional project
 * label), toggle it on/off, preview it, run it once on demand, and delete it —
 * every write going through `/api/ai/automations`, which is the same service the
 * assistant proposes through, so a rule made here and a rule the AI proposes are
 * the same object under one guard.
 *
 * The condition editor is deliberately one optional condition (the API accepts
 * up to ten in an all/any document); a single gate covers "when A/R is over X,
 * remind me" — the motivating case — without a query-builder's weight. Richer
 * documents remain expressible through the assistant and are preserved here.
 *
 * V18 surface: the rules are a hairline table (a card grid at ≤769px, see the
 * CSS module), and create/edit and preview open in left-edge RTL `V18SlideOver`s.
 */

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { PlayIcon, PlusIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { toast } from "sonner";
import { useFeatureLocked } from "@/components/feature-lock";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import {
  AUTOMATION_FIELD_LABELS,
  MAX_AUTOMATION_CONDITION_VALUES,
  MAX_AUTOMATION_COOLDOWN_MINUTES,
  automationCooldownMinutes,
  automationErrorMessage,
  type AutomationField,
  type AutomationOperator,
} from "@/lib/ai-automations";
import { toLatinDigits } from "@/lib/digits";
import {
  COWORKER_APPROVAL_LABELS,
  COWORKER_EVENT_LABELS,
  COWORKER_TRIGGER_LABELS,
  COWORKER_WEEKDAYS,
  coworkerTriggerSummary,
} from "@/lib/ai-coworker";
import { actionLabel, type ActionType } from "@/lib/ai";
import { api } from "@/app/dashboard/ui";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { clearPendingIdempotencyKey, pendingIdempotencyKey } from "@/lib/pending-idempotency";
import styles from "@/components/ai/ai-v18.module.css";

const OPERATOR_LABELS: Record<AutomationOperator, string> = {
  gte: "بزرگ‌تر یا مساوی",
  lte: "کوچک‌تر یا مساوی",
  eq: "برابر با",
  gt: "بزرگ‌تر از",
  lt: "کوچک‌تر از",
  neq: "مخالف",
  in: "یکی از فهرست",
  between: "بزرگ‌تر یا مساوی و کوچک‌تر یا مساوی",
};

type ConditionValue = number | number[];

function displayValue(value: ConditionValue): string {
  const format = (n: number) => n.toLocaleString("fa-IR");
  return Array.isArray(value) ? value.map(format).join("، ") : format(value);
}

function parseIntegerToken(raw: string): number | null {
  const normalized = toLatinDigits(raw).trim();
  if (!/^-?\d+$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isSafeInteger(value) ? value : null;
}

export function parseValueList(raw: string): number[] | null {
  const tokens = raw.split(/[,،\s]+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_AUTOMATION_CONDITION_VALUES) return null;
  const values: number[] = [];
  for (const token of tokens) {
    const value = parseIntegerToken(token);
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

export function parseConditionValue(
  op: AutomationOperator,
  raw: string,
  upperRaw: string,
): { ok: true; value: ConditionValue } | { ok: false; message: string } {
  if (op === "in") {
    const values = parseValueList(raw);
    return values
      ? { ok: true, value: values }
      : { ok: false, message: `بین ۱ تا ${MAX_AUTOMATION_CONDITION_VALUES.toLocaleString("fa-IR")} عدد صحیح با ویرگول وارد کنید.` };
  }
  const lower = parseIntegerToken(raw);
  if (op === "between") {
    const upper = parseIntegerToken(upperRaw);
    if (lower === null || upper === null) {
      return { ok: false, message: "هر دو مقدار شرط باید عدد صحیح باشند." };
    }
    if (lower > upper) {
      return { ok: false, message: "کمترین مقدار شرط نباید بیشتر از بیشترین مقدار باشد." };
    }
    return { ok: true, value: [lower, upper] };
  }
  return lower === null
    ? { ok: false, message: "مقدار شرط باید عدد صحیح باشد." }
    : { ok: true, value: lower };
}

interface AutomationView {
  id: string;
  name: string;
  locationId: string | null;
  projectId: string | null;
  triggerKind: "manual" | "schedule" | "event";
  eventKind: "shift_open" | "shift_close" | "day_close" | null;
  scheduleHour: number | null;
  scheduleWeekday: number | null;
  conditions: { all?: { field: string; op: string; value: ConditionValue }[]; any?: { field: string; op: string; value: ConditionValue }[] };
  cooldownMinutes: number;
  actionType: string;
  actionPayload: Record<string, unknown>;
  approvalMode: "ask" | "auto";
  enabled: boolean;
  lastRunAt: string | null;
}

interface AutomationPreview {
  facts: Record<string, number>;
  conditionsMet: boolean;
  evaluation: {
    all: { condition: { field: string; op: string; value: ConditionValue }; actual: number | null; matched: boolean }[];
    any: { condition: { field: string; op: string; value: ConditionValue }; actual: number | null; matched: boolean }[];
  };
  wouldFire: boolean;
  blockedBy: string | null;
}

const PREVIEW_BLOCKER_LABELS: Record<string, string> = {
  automation_disabled: "قاعده غیرفعال است",
  unknown_action: "این نوع اقدام دیگر در دسترس نیست",
  invalid_configuration: "پیکربندی قاعده معتبر نیست",
  fact_access_required: "دیدن داده‌های سراسری کسب‌وکار فقط با نقش مالک ممکن است",
  conditions_not_met: "شرط‌ها اکنون برقرار نیستند",
  schedule_not_due: "زمان‌بندی امروز هنوز نرسیده است",
  waiting_for_event: "رویداد مربوط هنوز رخ نداده است",
  already_claimed: "اجرای امروز قبلاً ثبت شده است",
  cooldown_active: "فاصلهٔ لازم از اجرای قبلی نگذشته است",
};

interface Catalogue {
  selectableFields: { field: AutomationField; label: string }[];
  selectableOperators: readonly AutomationOperator[];
  selectableEventKinds: readonly ("shift_open" | "shift_close" | "day_close")[];
  selectableActions: ActionType[];
}

interface ProjectOption {
  id: string;
  name: string;
}

function conditionSummary(a: AutomationView, fieldLabels: Record<string, string>) {
  const first = a.conditions.all?.[0] ?? a.conditions.any?.[0];
  if (!first) return null;
  const field = fieldLabels[first.field] ?? first.field;
  const op = OPERATOR_LABELS[first.op as AutomationOperator] ?? first.op;
  const remaining = (a.conditions.all?.length ?? 0) + (a.conditions.any?.length ?? 0) - 1;
  return (
    <>اگر {field} {op} <bdi dir="ltr">{displayValue(first.value)}</bdi>
      {remaining > 0 ? <>؛ و <bdi dir="ltr">{remaining.toLocaleString("fa-IR")}</bdi> شرط دیگر</> : null}
    </>
  );
}

/**
 * The idempotency key for one automation's manual run, retained until the
 * outcome is confirmed.
 *
 * A key held only in component state disappears when this manager unmounts —
 * switching to another AI panel section and back, or a page reload — and the
 * next click then generates a new key and runs the automation a second time.
 * It is persisted per tab instead, under the automation's own scope, by the
 * same helper the retail forms use. The run's dedupe key on the server is
 * `manual-request:<actorUserId>:<key>`, so a retained key stays bound to the
 * member and business that caused it.
 */
function runKeyScope(automationId: string): string {
  return `ai.automation.run:${automationId}`;
}


export function AutomationsManager({ canAutoApply }: { canAutoApply: boolean }) {
  const locked = useFeatureLocked();
  const [automations, setAutomations] = useState<AutomationView[]>([]);
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const loadSequence = useRef(0);
  const addButton = useRef<HTMLButtonElement>(null);
  const editReturn = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);
  const formId = useId();
  /** `null` = closed; `"create"` = new rule; an automation = editing that rule. */
  const [formMode, setFormMode] = useState<null | "create" | AutomationView>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewReturn = useRef<HTMLButtonElement | null>(null);
  const restorePreviewFocus = useRef(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const deleteCancel = useRef<HTMLButtonElement>(null);
  const deleteReturnId = useRef<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, AutomationPreview>>({});

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    const { ok, data } = await api<{ automations: AutomationView[] } & Catalogue>("/api/ai/automations");
    if (sequence !== loadSequence.current) return;
    if (ok && Array.isArray(data?.automations) && Array.isArray(data.selectableFields) &&
      Array.isArray(data.selectableOperators) && Array.isArray(data.selectableEventKinds) &&
      Array.isArray(data.selectableActions)) {
      const { automations, ...catalogue } = data;
      setAutomations(automations);
      setCatalogue(catalogue);
      setLoadError(false);
    } else {
      setLoadError(true);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (locked) {
      setLoading(false);
      return;
    }
    void load();
    void api<{ projects: ProjectOption[] }>("/api/ai/projects").then(({ ok, data }) => {
      if (ok) setProjects(data.projects ?? []);
    });
  }, [load, locked]);

  // Focus returns to the control that opened the drawer once it has closed.
  // The drawer's own restore runs in its cleanup, so this runs after it.
  useEffect(() => {
    if (formMode !== null || !restoreFocus.current) return;
    restoreFocus.current = false;
    (editReturn.current ?? addButton.current)?.focus();
    editReturn.current = null;
  }, [formMode]);

  useEffect(() => {
    if (previewId !== null || !restorePreviewFocus.current || previewReturn.current?.disabled) return;
    restorePreviewFocus.current = false;
    previewReturn.current?.focus({ preventScroll: true });
    previewReturn.current = null;
  }, [busyId, previewId]);

  useEffect(() => {
    if (confirmId !== null) {
      deleteCancel.current?.focus();
    } else if (deleteReturnId.current !== null) {
      document.getElementById(`${formId}-delete-${deleteReturnId.current}`)?.focus();
      deleteReturnId.current = null;
    }
  }, [confirmId, formId]);

  const fieldLabels: Record<string, string> = { ...AUTOMATION_FIELD_LABELS };

  function clearPreview(id: string) {
    setPreviews((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  async function toggle(a: AutomationView) {
    setBusyId(a.id);
    const { ok, data } = await api<{ error?: string }>(`/api/ai/automations/${a.id}`, {
      method: "PUT",
      body: JSON.stringify({
        name: a.name,
        projectId: a.projectId,
        triggerKind: a.triggerKind,
        eventKind: a.eventKind,
        scheduleHour: a.scheduleHour,
        scheduleWeekday: a.scheduleWeekday,
        conditions: a.conditions,
        cooldownMinutes: a.cooldownMinutes,
        actionType: a.actionType,
        approvalMode: a.approvalMode,
        enabled: !a.enabled,
      }),
    });
    setBusyId(null);
    if (!ok) {
      toast.error(automationErrorMessage(data.error ?? ""));
      return;
    }
    clearPreview(a.id);
    toast.success(a.enabled ? "غیرفعال شد" : "فعال شد");
    void load();
  }

  async function preview(a: AutomationView, trigger: HTMLButtonElement) {
    setBusyId(a.id);
    const { ok, data } = await api<{ error?: string; preview?: AutomationPreview }>(
      `/api/ai/automations/${a.id}/preview`,
    );
    previewReturn.current = trigger;
    restorePreviewFocus.current = !ok || !data.preview;
    setBusyId(null);
    if (!ok || !data.preview) {
      toast.error(automationErrorMessage(data.error ?? ""));
      return;
    }
    setPreviews((current) => ({ ...current, [a.id]: data.preview! }));
    setPreviewId(a.id);
  }

  async function runNow(a: AutomationView) {
    const key = pendingIdempotencyKey(window.sessionStorage, runKeyScope(a.id), { automationId: a.id });
    setBusyId(a.id);
    const { ok, data } = await api<{ error?: string; run?: { outcome: string } }>(
      `/api/ai/automations/${a.id}/run`,
      { method: "POST", headers: { "Idempotency-Key": key } },
    );
    setBusyId(null);
    if (!ok) {
      // Network and server errors can leave the outcome unknown. Keep the key
      // for the next attempt so a committed action cannot run twice.
      toast.error(automationErrorMessage(data.error ?? ""));
      return;
    }
    const outcome = data.run?.outcome;
    if (outcome === "running") {
      toast.info("در حال اجراست. برای بررسی نتیجه دوباره همین دکمه را بزنید.");
      return;
    }
    switch (outcome) {
      case "applied": toast.success("اجرا شد و ثبت گردید"); break;
      case "pending_approval": toast.info("برای تأیید شما گذاشته شد"); break;
      case "skipped": toast.info("شرط‌ها برقرار نبود؛ کاری انجام نشد"); break;
      case "failed": toast.error("اجرای اتوماسیون ناموفق بود"); break;
      default: toast.info("نتیجهٔ اجرا هنوز تأیید نشده است"); return;
    }
    clearPendingIdempotencyKey(window.sessionStorage, runKeyScope(a.id));
    clearPreview(a.id);
    void load();
  }

  function closeDeleteConfirmation(id: string) {
    deleteReturnId.current = id;
    setConfirmId(null);
  }

  async function remove(a: AutomationView) {
    setBusyId(a.id);
    const { ok } = await api(`/api/ai/automations/${a.id}`, { method: "DELETE" });
    setBusyId(null);
    if (!ok) {
      closeDeleteConfirmation(a.id);
      toast.error("حذف نشد");
      return;
    }
    setConfirmId(null);
    addButton.current?.focus();
    clearPreview(a.id);
    toast.success("حذف شد");
    void load();
  }

  if (loading && !catalogue && !loadError) return <AutomationsSkeleton />;

  const enabledCount = automations.filter((a) => a.enabled).length;
  const previewing = previewId ? automations.find((a) => a.id === previewId) ?? null : null;
  const previewResult = previewId ? previews[previewId] : undefined;
  const editing = formMode && formMode !== "create" ? formMode : null;

  return (
    <div className={`v18-surface-root ${styles.aiScope} ${styles.surface}`}>
      <header className={styles.command}>
        <div className={styles.commandTop}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>قاعده‌های خودکار</h1>
            {locked || !catalogue ? null : (
              <V18Pill tone={automations.length > 0 ? "positive" : "neutral"} icon={ZapIcon}>
                {automations.length > 0
                  ? `${enabledCount.toLocaleString("fa-IR")} فعال از ${automations.length.toLocaleString("fa-IR")}`
                  : "بدون قاعده"}
              </V18Pill>
            )}
          </div>
          {locked ? null : (
            <div className={styles.commandActions}>
              <V18Button
                buttonRef={addButton}
                variant="primary"
                size="sm"
                icon={PlusIcon}
                aria-expanded={formMode !== null}
                aria-controls={formMode !== null ? formId : undefined}
                disabled={!catalogue}
                onClick={() => setFormMode("create")}
              >
                قاعدهٔ جدید
              </V18Button>
            </div>
          )}
        </div>
        <p className={styles.lede}>
          قاعده‌ها هر وقت برقرار شوند، با شرط اختیاری، یک اقدام را پیشنهاد یا انجام می‌دهند.
        </p>
      </header>

      {locked ? (
        <V18Alert
          tone="warn"
          title="این بخش برای کسب‌وکار شما فعال نیست"
          action={
            <Link className="v18-btn is-sm" href="/support">
              درخواست فعال‌سازی از پشتیبانی
            </Link>
          }
        >
          می‌توانید قاعده‌های نمونه را ببینید، اما ساخت و اجرای قاعده تا فعال‌سازی ممکن نیست.
        </V18Alert>
      ) : null}

      {!locked && loadError ? (
        <V18Alert
          tone={catalogue ? "warn" : "danger"}
          title={catalogue ? "فهرست قاعده‌ها به‌روز نشد" : "فهرست قاعده‌ها بارگیری نشد"}
          action={(
            <V18Button size="sm" busy={loading} busyLabel="در حال بارگیری…" onClick={() => void load()}>
              تلاش دوباره
            </V18Button>
          )}
        >
          {catalogue ? "آخرین فهرست بارگیری‌شده نمایش داده می‌شود." : "برای دیدن یا ساختن قاعده‌ها دوباره تلاش کنید."}
        </V18Alert>
      ) : null}

      {!locked && !catalogue ? null : automations.length === 0 ? (
        <V18Panel>
          <p className={styles.empty}>
            یک قاعدهٔ «هر وقت… اگر… آنگاه…» بسازید — مثلاً «هر روز صبح، اگر مجموع مطالبات از ۵۰ میلیون گذشت، یک
            سند یادآوری پیشنهاد بده».
          </p>
        </V18Panel>
      ) : (
        <DataTable
          caption="قاعده‌های خودکار این کسب‌وکار"
          className={styles.tableWrap}
          tableClassName={styles.table}
          frame={false}
          dedicatedMobileView
        >
          <DataTableHead>
            <Th>قاعده</Th>
            <Th>هر وقت</Th>
            <Th>آنگاه</Th>
            <Th>وضعیت</Th>
            <Th>عملیات</Th>
          </DataTableHead>
          <DataTableBody>
              {automations.map((a) => {
                const cond = conditionSummary(a, fieldLabels);
                const confirming = confirmId === a.id;
                return (
                  <DataTableRow key={a.id}>
                    <Td data-label="قاعده" className={styles.nameCell}>
                      <span className={styles.ruleName}>{a.name}</span>
                      {cond ? <span className={styles.subtle}>{cond}</span> : null}
                      {a.cooldownMinutes > 0 ? (
                        <span className={styles.subtle}>
                          حداقل فاصله: <bdi dir="ltr">{a.cooldownMinutes.toLocaleString("fa-IR")}</bdi> دقیقه
                        </span>
                      ) : null}
                    </Td>
                    <Td data-label="هر وقت">{coworkerTriggerSummary(a)}</Td>
                    <Td data-label="آنگاه">{actionLabel(a.actionType)}</Td>
                    <Td data-label="وضعیت">
                      <div className={styles.pills}>
                        <V18Pill tone={a.enabled ? "positive" : "neutral"}>{a.enabled ? "فعال" : "غیرفعال"}</V18Pill>
                        <V18Pill tone={a.approvalMode === "auto" ? "info" : "neutral"}>
                          {COWORKER_APPROVAL_LABELS[a.approvalMode]}
                        </V18Pill>
                        {a.projectId ? (
                          <V18Pill>{projects.find((p) => p.id === a.projectId)?.name ?? "پروژه"}</V18Pill>
                        ) : null}
                      </div>
                    </Td>
                    <Td data-label="عملیات" className={styles.actionCell}>
                      {confirming ? (
                        <div className={styles.confirm} role="group" aria-label={`حذف ${a.name}`}>
                          <span>«{a.name}» حذف شود؟</span>
                          <V18Button size="sm" variant="danger" busy={busyId === a.id} busyLabel="در حال حذف…" onClick={() => void remove(a)}>
                            تأیید حذف
                          </V18Button>
                          <V18Button
                            size="sm"
                            variant="ghost"
                            buttonRef={deleteCancel}
                            disabled={busyId === a.id}
                            onClick={() => closeDeleteConfirmation(a.id)}
                          >
                            انصراف
                          </V18Button>
                        </div>
                      ) : (
                        <div className={styles.rowActions}>
                          <V18Button size="sm" disabled={busyId === a.id} onClick={(event) => void preview(a, event.currentTarget)}>
                            پیش‌نمایش
                          </V18Button>
                          <V18Button
                            size="sm"
                            icon={PlayIcon}
                            disabled={!a.enabled || busyId === a.id || locked}
                            onClick={() => void runNow(a)}
                          >
                            اجرای فوری
                          </V18Button>
                          <V18Button size="sm" disabled={busyId === a.id || locked} onClick={() => void toggle(a)}>
                            {a.enabled ? "غیرفعال کن" : "فعال کن"}
                          </V18Button>
                          {locked ? null : (
                            <V18Button
                              size="sm"
                              onClick={(event) => {
                                editReturn.current = event.currentTarget;
                                setFormMode(a);
                              }}
                            >
                              ویرایش
                            </V18Button>
                          )}
                          {locked ? null : (
                            <V18Button
                              id={`${formId}-delete-${a.id}`}
                              size="sm"
                              variant="ghost"
                              icon={Trash2Icon}
                              disabled={busyId === a.id || (confirmId !== null && busyId === confirmId)}
                              onClick={() => setConfirmId(a.id)}
                            >
                              حذف
                            </V18Button>
                          )}
                        </div>
                      )}
                    </Td>
                  </DataTableRow>
                );
              })}
          </DataTableBody>
        </DataTable>
      )}

      <V18SlideOver
        open={formMode !== null && catalogue !== null}
        onClose={() => {
          restoreFocus.current = true;
          setFormMode(null);
        }}
        title={editing ? "ویرایش قاعده" : "قاعدهٔ جدید"}
        description="هر وقت، شرط اختیاری، اقدام و نوع ثبت را مشخص کنید."
        footer={null}
      >
        {formMode !== null && catalogue ? (
          <AutomationForm
            key={editing ? editing.id : "create"}
            formId={formId}
            initial={editing}
            catalogue={catalogue}
            projects={projects}
            canAutoApply={canAutoApply}
            onSaved={() => {
              restoreFocus.current = true;
              setFormMode(null);
              void load();
            }}
          />
        ) : null}
      </V18SlideOver>

      <V18SlideOver
        open={previewing !== null && previewResult !== undefined}
        onClose={() => {
          restorePreviewFocus.current = true;
          setPreviewId(null);
        }}
        title={previewing ? `پیش‌نمایش «${previewing.name}»` : "پیش‌نمایش"}
        width="sm"
      >
        {previewResult ? <PreviewBody preview={previewResult} fieldLabels={fieldLabels} /> : null}
      </V18SlideOver>
    </div>
  );
}

function AutomationsSkeleton() {
  return (
    <div className={`v18-surface-root ${styles.aiScope} ${styles.surface}`} aria-busy="true" aria-live="polite">
      <span className="sr-only">در حال بارگیری قاعده‌ها</span>
      <V18Skeleton className={styles.skeletonBar} />
      <V18Skeleton className={styles.skeletonRow} />
      <V18Skeleton className={styles.skeletonRow} />
      <V18Skeleton className={styles.skeletonRow} />
    </div>
  );
}

function PreviewBody({ preview, fieldLabels }: { preview: AutomationPreview; fieldLabels: Record<string, string> }) {
  return (
    <div className={styles.previewBody} aria-live="polite">
      <div className={styles.pills}>
        <V18Pill tone={preview.wouldFire ? "positive" : "neutral"}>
          {preview.wouldFire ? "در صورت بررسی اکنون، اجرا می‌شد" : "در صورت بررسی اکنون، اجرا نمی‌شد"}
        </V18Pill>
      </div>
      {preview.blockedBy ? (
        <p className={styles.subtle}>{PREVIEW_BLOCKER_LABELS[preview.blockedBy] ?? "مانع اجرا وجود دارد"}</p>
      ) : null}
      <p className={styles.subtle}>پیش‌نمایش بدون اجرا یا ارسال اعلان</p>
      {(["all", "any"] as const).map((group) => {
        const entries = preview.evaluation[group];
        const label = group === "all" ? "همهٔ شرط‌ها باید برقرار باشند" : "حداقل یک شرط باید برقرار باشد";
        return entries.length ? (
          <div key={group} className={styles.previewGroup}>
            <p className={styles.previewLabel}>{label}</p>
            <ul aria-label={label} className={styles.previewList}>
              {entries.map((entry, index) => (
                <li key={`${entry.condition.field}-${index}`} className={styles.previewItem}>
                  <span>{fieldLabels[entry.condition.field] ?? entry.condition.field}</span>
                  <span>{OPERATOR_LABELS[entry.condition.op as AutomationOperator] ?? entry.condition.op}</span>
                  <bdi dir="ltr">{displayValue(entry.condition.value)}</bdi>
                  <span className={styles.subtle}>
                    (مقدار کنونی: <bdi dir="ltr">{entry.actual === null ? "نامشخص" : displayValue(entry.actual)}</bdi>)
                  </span>
                  <V18Pill tone={entry.matched ? "positive" : "danger"}>{entry.matched ? "برقرار" : "برقرار نیست"}</V18Pill>
                </li>
              ))}
            </ul>
          </div>
        ) : null;
      })}
      {Object.keys(preview.facts).length === 0 ? (
        <p className={styles.subtle}>داده‌ای برای بررسی این شرط‌ها خوانده نشد.</p>
      ) : null}
    </div>
  );
}

function initialCondition(a: AutomationView | null, catalogue: Catalogue) {
  const first = a?.conditions.all?.[0] ?? a?.conditions.any?.[0];
  if (!first) {
    return {
      useCondition: false,
      field: catalogue.selectableFields[0]?.field ?? "",
      op: catalogue.selectableOperators[0] ?? ("gte" as AutomationOperator),
      value: "0",
      upper: "0",
    };
  }
  const value = first.value;
  const isList = Array.isArray(value);
  return {
    useCondition: true,
    field: first.field,
    op: first.op as AutomationOperator,
    value: isList && first.op === "in" ? value.join("، ") : isList ? String(value[0]) : String(value),
    upper: isList && first.op === "between" ? String(value[1]) : "0",
  };
}

function AutomationForm({
  formId,
  initial,
  catalogue,
  projects,
  canAutoApply,
  onSaved,
}: {
  formId: string;
  initial: AutomationView | null;
  catalogue: Catalogue;
  projects: ProjectOption[];
  canAutoApply: boolean;
  onSaved: () => void;
}) {
  const seed = initialCondition(initial, catalogue);
  const originalConditions = initial?.conditions;
  const compound = (originalConditions?.all?.length ?? 0) + (originalConditions?.any?.length ?? 0) > 1;
  const [name, setName] = useState(initial?.name ?? "");
  const [triggerKind, setTriggerKind] = useState<"manual" | "schedule" | "event">(initial?.triggerKind ?? "schedule");
  const [eventKind, setEventKind] = useState<"shift_open" | "shift_close" | "day_close">(initial?.eventKind ?? "day_close");
  const [scheduleHour, setScheduleHour] = useState(String(initial?.scheduleHour ?? 9));
  const [scheduleWeekday, setScheduleWeekday] = useState(
    initial?.scheduleWeekday === null || initial?.scheduleWeekday === undefined ? "" : String(initial.scheduleWeekday),
  );
  const [actionType, setActionType] = useState<string>(initial?.actionType ?? catalogue.selectableActions[0] ?? "");
  const [approvalMode, setApprovalMode] = useState<"ask" | "auto">(initial?.approvalMode ?? "ask");
  const [projectId, setProjectId] = useState(initial?.projectId ?? "");
  const [useCondition, setUseCondition] = useState(seed.useCondition);
  const [condField, setCondField] = useState<string>(seed.field);
  const [condOp, setCondOp] = useState<AutomationOperator>(seed.op);
  const [condValue, setCondValue] = useState(seed.value);
  const [condUpper, setCondUpper] = useState(seed.upper);
  const [cooldownMinutes, setCooldownMinutes] = useState(String(initial?.cooldownMinutes ?? (triggerKind === "event" ? 5 : 0)));
  const [saving, setSaving] = useState(false);

  const [error, setError] = useState<{ field: string; message: string } | null>(null);
  function invalid(field: string, message: string) {
    setError({ field, message });
    document.getElementById(`${formId}-${field}`)?.focus();
  }
  function control(field: string) {
    const failed = error?.field === field;
    return {
      id: `${formId}-${field}`,
      "aria-invalid": failed || undefined,
      "aria-describedby": failed ? `${formId}-error` : undefined,
    };
  }

  async function submit() {
    if (saving) return;
    if (!name.trim()) {
      return invalid("name", "نام قاعده را وارد کنید.");
    }
    const minutes = parseIntegerToken(cooldownMinutes);
    const min = triggerKind === "event" ? 1 : 0;
    if (triggerKind !== "manual" && automationCooldownMinutes(minutes, triggerKind) === null) {
      return invalid("cooldown", `فاصله باید عدد صحیح بین ${min.toLocaleString("fa-IR")} و ${MAX_AUTOMATION_COOLDOWN_MINUTES.toLocaleString("fa-IR")} دقیقه باشد.`);
    }
    let value: ConditionValue = 0;
    const preserveConditions = originalConditions && (compound || (
      useCondition === seed.useCondition && condField === seed.field && condOp === seed.op &&
      condValue === seed.value && condUpper === seed.upper
    ));
    if (!preserveConditions && useCondition && condField) {
      const parsed = parseConditionValue(condOp, condValue, condUpper);
      if (!parsed.ok) {
        return invalid(condOp === "between" && parseIntegerToken(condValue) !== null ? "upper" : "value", parsed.message);
      }
      const max = condField === "hour" ? 23 : condField === "weekday" ? 6 : Number.MAX_SAFE_INTEGER;
      const minValue = condField.endsWith("Rial") ? -Number.MAX_SAFE_INTEGER : 0;
      const values = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
      const badIndex = values.findIndex((number) => number < minValue || number > max);
      if (badIndex >= 0) {
        return invalid(condOp === "between" && badIndex === 1 ? "upper" : "value",
          max === Number.MAX_SAFE_INTEGER ? "مقدار منفی مجاز نیست." : `مقدار باید بین ۰ و ${max.toLocaleString("fa-IR")} باشد.`);
      }
      value = parsed.value;
    }
    const group = originalConditions?.any?.length ? "any" : "all";
    const conditions = preserveConditions
      ? originalConditions
      : useCondition && condField
        ? { [group]: [{ field: condField, op: condOp, value }] }
        : {};
    const payload = {
      name: name.trim(),
      triggerKind,
      eventKind: triggerKind === "event" ? eventKind : undefined,
      scheduleHour: triggerKind === "schedule" ? Number(scheduleHour) : undefined,
      scheduleWeekday:
        triggerKind === "schedule" && scheduleWeekday !== "" ? Number(scheduleWeekday) : undefined,
      conditions,
      cooldownMinutes: triggerKind === "manual" ? undefined : minutes,
      actionType,
      approvalMode,
      projectId: projectId || undefined,
    };
    setSaving(true);
    const { ok, data } = initial
      ? await api<{ error?: string; messages?: string[] }>(`/api/ai/automations/${initial.id}`, {
          method: "PUT",
          body: JSON.stringify({
            ...payload,
            eventKind: triggerKind === "event" ? eventKind : null,
            scheduleHour: triggerKind === "schedule" ? Number(scheduleHour) : null,
            scheduleWeekday: triggerKind === "schedule" && scheduleWeekday !== "" ? Number(scheduleWeekday) : null,
            cooldownMinutes: triggerKind === "manual" ? 0 : minutes,
            projectId: projectId || null,
            locationId: initial.locationId,
            actionPayload: actionType === initial.actionType ? initial.actionPayload : undefined,
            enabled: initial.enabled,
          }),
        })
      : await api<{ error?: string; messages?: string[] }>("/api/ai/automations", {
          method: "POST",
          body: JSON.stringify({ ...payload, enabled: true }),
        });
    setSaving(false);
    if (!ok) {
      toast.error(data.messages?.[0] ?? automationErrorMessage(data.error ?? ""));
      return;
    }
    toast.success(initial ? "قاعده ذخیره شد" : "قاعده ساخته شد");
    onSaved();
  }

  const valueLabel = condOp === "in" ? "فهرست مقادیر" : condOp === "between" ? "کمترین مقدار" : "مقدار شرط";

  return (
    <form
      id={formId}
      className={styles.form}
      onChange={() => setError(null)}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <V18Field label="نام قاعده" htmlFor={`${formId}-name`}>
        <input
          className="v18-input"
          {...control("name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="مثلاً: یادآوری مطالبات صبحگاهی"
          maxLength={120}
        />
      </V18Field>

      <V18Field label="هر وقت" htmlFor={`${formId}-trigger`}>
        <select
          id={`${formId}-trigger`}
          className="v18-select"
          value={triggerKind}
          onChange={(e) => {
            const next = e.target.value as typeof triggerKind;
            setTriggerKind(next);
            if (next === "manual") setCooldownMinutes("0");
            else if (next === "event" && Number(cooldownMinutes) < 1) setCooldownMinutes("5");
          }}
        >
          <option value="schedule">{COWORKER_TRIGGER_LABELS.schedule}</option>
          <option value="event">{COWORKER_TRIGGER_LABELS.event}</option>
          <option value="manual">{COWORKER_TRIGGER_LABELS.manual}</option>
        </select>
      </V18Field>

      {triggerKind === "schedule" ? (
        <div className={styles.twoCol}>
          <V18Field label="ساعت (۰ تا ۲۳)" htmlFor={`${formId}-hour`}>
            <PersianNumberInput
              id={`${formId}-hour`}
              className="v18-input"
              value={scheduleHour}
              onChange={(e) => setScheduleHour(e.target.value)}
              inputMode="numeric"
            />
          </V18Field>
          <V18Field label="روز هفته" htmlFor={`${formId}-weekday`}>
            <select
              id={`${formId}-weekday`}
              className="v18-select"
              value={scheduleWeekday}
              onChange={(e) => setScheduleWeekday(e.target.value)}
            >
              {COWORKER_WEEKDAYS.map((w) => (
                <option key={w.value} value={w.value}>
                  {w.label}
                </option>
              ))}
            </select>
          </V18Field>
        </div>
      ) : null}

      {triggerKind === "event" ? (
        <V18Field label="رویداد کاری" htmlFor={`${formId}-event`}>
          <select
            id={`${formId}-event`}
            className="v18-select"
            value={eventKind}
            onChange={(e) => setEventKind(e.target.value as typeof eventKind)}
          >
            {catalogue.selectableEventKinds.map((k) => (
              <option key={k} value={k}>
                {COWORKER_EVENT_LABELS[k]}
              </option>
            ))}
          </select>
        </V18Field>
      ) : null}

      <V18Field label="آنگاه این کار پیشنهاد/انجام شود" htmlFor={`${formId}-action`}>
        <select id={`${formId}-action`} className="v18-select" value={actionType} onChange={(e) => setActionType(e.target.value)}>
          {catalogue.selectableActions.map((t) => (
            <option key={t} value={t}>
              {actionLabel(t)}
            </option>
          ))}
        </select>
      </V18Field>

      {triggerKind !== "manual" ? (
        <V18Field
          label="حداقل فاصله بین دو اجرا (دقیقه)"
          hint={`پیش‌فرض رویداد ۵ و زمان‌بندی ۰ است؛ حداکثر ${MAX_AUTOMATION_COOLDOWN_MINUTES.toLocaleString("fa-IR")} دقیقه.`}
          htmlFor={`${formId}-cooldown`}
        >
          <PersianNumberInput
            className="v18-input"
            {...control("cooldown")}
            value={cooldownMinutes}
            onChange={(e) => setCooldownMinutes(e.target.value)}
            inputMode="numeric"
          />
        </V18Field>
      ) : null}

      {compound ? (
        <V18Alert title="شرط‌های ترکیبی بدون تغییر می‌مانند">
          شرط‌های این قاعده در این فرم قابل ویرایش نیستند. برای دیدن همهٔ شرط‌ها، پیش‌نمایش قاعده را باز کنید.
        </V18Alert>
      ) : null}
      {!compound && <fieldset className={styles.fieldset}>
        <legend>شرط (اختیاری)</legend>
        <label className={styles.checkRow}>
          <input type="checkbox" className={styles.checkbox} checked={useCondition} onChange={(e) => setUseCondition(e.target.checked)} />
          فقط وقتی یک شرط برقرار باشد اجرا شود
        </label>
        {useCondition ? (
          <div className={styles.threeCol}>
            <V18Field label="فیلد شرط" htmlFor={`${formId}-field`}>
              <select id={`${formId}-field`} className="v18-select" value={condField} onChange={(e) => setCondField(e.target.value)}>
                {catalogue.selectableFields.map((f) => (
                  <option key={f.field} value={f.field}>
                    {f.label}
                  </option>
                ))}
              </select>
            </V18Field>
            <V18Field label="عملگر شرط" htmlFor={`${formId}-op`}>
              <select
                id={`${formId}-op`}
                className="v18-select"
                value={condOp}
                onChange={(e) => setCondOp(e.target.value as AutomationOperator)}
              >
                {catalogue.selectableOperators.map((op) => (
                  <option key={op} value={op}>
                    {OPERATOR_LABELS[op]}
                  </option>
                ))}
              </select>
            </V18Field>
            <V18Field label={valueLabel} htmlFor={`${formId}-value`}>
              {condOp === "in" ? (
                <input
                  className="v18-input"
                  {...control("value")}
                  value={condValue}
                  onChange={(e) => setCondValue(e.target.value)}
                  inputMode="text"
                  placeholder={`تا ${MAX_AUTOMATION_CONDITION_VALUES.toLocaleString("fa-IR")} عدد، با ویرگول`}
                />
              ) : (
                <PersianNumberInput
                  className="v18-input"
                  {...control("value")}
                  value={condValue}
                  onChange={(e) => setCondValue(e.target.value)}
                  inputMode="numeric"
                  allowNegative={condField.endsWith("Rial")}
                />
              )}
            </V18Field>
            {condOp === "between" ? (
              <V18Field label="بیشترین مقدار" htmlFor={`${formId}-upper`}>
                <PersianNumberInput
                  {...control("upper")}
                  className="v18-input"
                  value={condUpper}
                  onChange={(e) => setCondUpper(e.target.value)}
                  inputMode="numeric"
                  allowNegative={condField.endsWith("Rial")}
                />
              </V18Field>
            ) : null}
          </div>
        ) : null}
      </fieldset>}

      <V18Field label="ثبت" htmlFor={`${formId}-approval`}>
        <select
          id={`${formId}-approval`}
          className="v18-select"
          value={approvalMode}
          onChange={(e) => setApprovalMode(e.target.value as "ask" | "auto")}
        >
          <option value="ask">{COWORKER_APPROVAL_LABELS.ask}</option>
          {canAutoApply ? <option value="auto">{COWORKER_APPROVAL_LABELS.auto}</option> : null}
        </select>
      </V18Field>

      {projects.length > 0 ? (
        <V18Field label="پروژه (اختیاری)" hint="این قاعده را به یک پروژه نسبت دهید." htmlFor={`${formId}-project`}>
          <select id={`${formId}-project`} className="v18-select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">بدون پروژه</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </V18Field>
      ) : null}

      {error ? (
        <p role="alert" id={`${formId}-error`} className={styles.formError}>
          {error.message}
        </p>
      ) : null}

      <div className={styles.formFooter}>
        <V18Button type="submit" form={formId} variant="primary" busy={saving} busyLabel="در حال ذخیره…">
          {initial ? "ذخیرهٔ تغییرات" : "ساخت قاعده"}
        </V18Button>
      </div>
    </form>
  );
}
