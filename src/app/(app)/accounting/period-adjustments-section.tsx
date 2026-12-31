"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CheckCircle2Icon, ClockIcon, PlayIcon, PlusIcon, TriangleAlert } from "lucide-react";

import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { api } from "@/app/dashboard/ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { V18Alert, V18Button, V18Field, V18Kpi, V18Panel, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { useMoney } from "@/components/money/money-context";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali, todayIsoDate } from "@/lib/jalali";
import {
  ADJUSTMENT_TYPES,
  ADJUSTMENT_TYPE_LABELS,
  ADJUSTMENT_FREQUENCIES,
  ADJUSTMENT_FREQUENCY_LABELS,
  ADJUSTMENT_SCHEDULE_STATUSES,
  ADJUSTMENT_SCHEDULE_STATUS_LABELS,
  ADJUSTMENT_OCCURRENCE_STATUS_LABELS,
  ADJUSTMENT_REQUIRED_ACCOUNTS,
  ADJUSTMENT_ACCOUNT_SLOT_LABELS,
  ADJUSTMENT_NAME_MAX,
  ADJUSTMENT_MEMO_MAX,
  ADJUSTMENT_PLAN_MAX_PERIODS,
  computePlan,
  periodAdjustmentProblem,
  type AdjustmentAccounts,
  type AdjustmentAccountSlot,
  type AdjustmentFrequency,
  type AdjustmentScheduleInput,
  type AdjustmentScheduleStatus,
  type AdjustmentType,
} from "@/lib/period-adjustments";
import type {
  AdjustmentScheduleRecord,
  PeriodAdjustmentScheduleDetail,
  PeriodAdjustmentListResult,
} from "@/lib/period-adjustments-service";
import type { AccountRow, Runner } from "./accounting-manager";
import styles from "./period-adjustments-section.module.css";

const PAGE_SIZE = 50;
const TIME_ZONE = "Asia/Tehran";
type RegisterRow = PeriodAdjustmentListResult["schedules"][number];
type PlanRow = PeriodAdjustmentScheduleDetail["plan"]["occurrences"][number];
type HistoryRow = PeriodAdjustmentScheduleDetail["occurrences"][number];
type PillTone = NonNullable<Parameters<typeof V18Pill>[0]["tone"]>;

const STATUS_TONE: Record<AdjustmentScheduleStatus, PillTone> = {
  draft: "neutral", active: "info", paused: "warn", completed: "positive", cancelled: "danger",
};
const OCCURRENCE_TONE: Record<HistoryRow["status"], PillTone> = {
  pending: "neutral", recognized: "positive", failed: "danger", skipped: "neutral",
};
const HOLD_REASON_TEXT: Record<string, string> = {
  fiscal_period_locked: "دورهٔ مالی قفل است. پیش از تلاش دوباره، دوره را باز کنید.",
  fiscal_period_soft_closed: "دورهٔ مالی موقتاً بسته است. وضعیت دوره را بررسی کنید.",
  fiscal_period_not_defined: "برای این تاریخ دورهٔ مالی تعریف نشده است.",
  invalid_schedule: "برنامه معتبر نیست. مقادیر را بررسی کنید.",
  account_not_found: "یکی از حساب‌های انتخاب‌شده یافت نشد.",
  account_not_postable: "حساب انتخاب‌شده برای ثبت سند قابل استفاده نیست.",
  location_not_found: "شعبهٔ انتخاب‌شده یافت نشد.",
  counterparty_not_found: "طرف‌حساب انتخاب‌شده یافت نشد.",
  schedule_not_found: "برنامه یافت نشد.",
  schedule_not_editable: "فقط برنامه‌های پیش‌نویس یا متوقف قابل ویرایش‌اند.",
  schedule_not_active: "فقط برنامه‌های فعال را می‌توان برای دوره‌های آینده اصلاح کرد.",
  schedule_has_unposted_occurrences: "هنوز نوبت‌های ثبت‌نشده باقی مانده‌اند. به جزئیات برنامه بازگردید و وضعیت نوبت‌ها را بررسی کنید.",
  occurrence_not_found: "نوبت ثبت یافت نشد.",
  occurrence_not_recognized: "سند این نوبت هنوز ثبت نشده است.",
  occurrence_already_settled: "این نوبت قبلاً تسویه شده است.",
  invalid_transition: "این تغییر وضعیت مجاز نیست.",
  invalid_status: "وضعیت ناشناخته است.",
};

const ACCOUNT_FIELDS = {
  expense: "expenseAccountId",
  liability: "liabilityAccountId",
  asset: "assetAccountId",
  revenue: "revenueAccountId",
  payment: "paymentAccountId",
} satisfies Record<AdjustmentAccountSlot, keyof AdjustmentAccounts>;

type ConfirmedAction = "generate" | "complete" | "activate" | "cancel";
const CONFIRM_TITLE: Record<ConfirmedAction, string> = {
  generate: "تأیید ثبت نوبت‌های سررسیدشده",
  complete: "تأیید پایان برنامه",
  activate: "تأیید فعال‌سازی برنامه",
  cancel: "تأیید لغو برنامه",
};
const CONFIRM_LABEL: Record<ConfirmedAction, string> = {
  generate: "تأیید ثبت نوبت‌ها",
  complete: "تأیید پایان برنامه",
  activate: "تأیید فعال‌سازی",
  cancel: "تأیید لغو برنامه",
};

function confirmationText(action: ConfirmedAction, schedule: AdjustmentScheduleRecord): string {
  const named = `برنامهٔ «${schedule.name}»`;
  if (action === "cancel") {
    return `با لغو ${named}، همهٔ نوبت‌های در انتظار یا ناموفق برای همیشه نادیده گرفته می‌شوند. این کار برگشت‌پذیر نیست.`;
  }
  if (action === "complete") {
    return `با پایان ${named}، دیگر نوبتی برای آن ثبت نمی‌شود. اگر نوبت ثبت‌نشده‌ای باقی مانده باشد، پایان انجام نمی‌شود.`;
  }
  if (action === "activate") {
    return schedule.type === "prepaid_expense" || schedule.type === "deferred_revenue"
      ? `با فعال‌سازی ${named}، سند اولیهٔ آن ثبت می‌شود و نوبت‌های برنامه زمان‌بندی می‌شوند.`
      : `با فعال‌سازی ${named}، نوبت‌های برنامه زمان‌بندی می‌شوند و برای ثبت سررسیدها آماده می‌شوند.`;
  }
  return `با تأیید، نوبت‌های سررسیدشدهٔ ${named} ثبت می‌شوند و سند حسابداری آن‌ها ایجاد می‌شود.`;
}

function emptyForm() {
  return {
    type: "accrued_expense" as AdjustmentType,
    name: "",
    memo: "",
    frequency: "monthly" as AdjustmentFrequency,
    startDate: todayIsoDate(TIME_ZONE),
    endDate: "",
    locationId: "",
    counterpartyId: "",
  };
}

type AdjustmentForm = ReturnType<typeof emptyForm>;

function draftSignature(form: AdjustmentForm, accounts: AdjustmentAccounts, approvedTotal: string) {
  const accountValues = Object.values(ACCOUNT_FIELDS).map((key) => accounts[key] ?? "");
  return JSON.stringify([
    form.type, form.name, form.memo, form.frequency, form.startDate, form.endDate,
    form.locationId, form.counterpartyId, accountValues, approvedTotal,
  ]);
}

function FilterOptions<T extends string>({ label, values, labels, selected, onSelect, disabled }: {
  label: string;
  values: readonly T[];
  labels: Record<T, string>;
  selected: T;
  onSelect: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`v19-filter-row ${styles.controls}`} role="group" aria-label={label}>
      {values.map((value) => (
        <button key={value} type="button" className="v19-filter-chip" aria-pressed={value === selected}
          onClick={() => onSelect(value)} disabled={disabled}>
          {labels[value]}
        </button>
      ))}
    </div>
  );
}

function LoadingRows({ label }: { label: string }) {
  return (
    <div className="grid gap-2" role="status" aria-label={label}>
      {[0, 1, 2, 3].map((row) => <V18Skeleton key={row} style={{ height: 42 }} />)}
    </div>
  );
}

/** At phone widths each amount and status has an explicit label, not a horizontal scroller. */
function ResponsiveRegister<T>({ rows, rowKey, caption, columns, empty }: {
  rows: readonly T[];
  rowKey: (row: T) => string | number;
  caption: string;
  columns: readonly {
    label: string;
    cell: (row: T) => ReactNode;
    numeric?: boolean;
    sort?: { direction: "ascending" | "descending"; toggle: () => void };
  }[];
  empty: string;
}) {
  if (rows.length === 0) return <p className="v19-empty">{empty}</p>;
  return (
    <>
      <DataTable caption={caption} className={`v19-table ${styles.desktopTable}`}>
        <DataTableHead>
          {columns.map(({ label, numeric, sort }) => (
            <Th key={label} numeric={numeric} aria-sort={sort?.direction}>
              {sort ? <V18Button variant="ghost" size="sm" onClick={sort.toggle} aria-label={`مرتب‌سازی بر اساس ${label}`}>
                {label} <span aria-hidden="true">{sort.direction === "ascending" ? "↑" : "↓"}</span>
              </V18Button> : label}
            </Th>
          ))}
        </DataTableHead>
        <DataTableBody>
          {rows.map((row) => (
            <DataTableRow key={rowKey(row)}>
              {columns.map(({ label, cell, numeric }) => <Td key={label} numeric={numeric}>{cell(row)}</Td>)}
            </DataTableRow>
          ))}
        </DataTableBody>
      </DataTable>
      <ul className={styles.mobileCards} aria-label={caption}>
        {rows.map((row) => (
          <li key={rowKey(row)}>
            <dl className={styles.cardFields}>
              {columns.map(({ label, cell }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{cell(row)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function PlanPreview({ rows, formatAmount, caption }: {
  rows: readonly PlanRow[];
  formatAmount: (amount: number) => string;
  caption: string;
}) {
  return (
    <ResponsiveRegister rows={rows} rowKey={(row) => row.sequence} caption={caption}
      columns={[
        { label: "ردیف", cell: (row) => toPersianDigits(row.sequence) },
        { label: "تاریخ ثبت", cell: (row) => formatJalali(row.scheduledDate) },
        { label: "دورهٔ مالی", cell: (row) => row.fiscalPeriodLabel },
        { label: "مبلغ", numeric: true, cell: (row) => formatAmount(row.amount) },
        { label: "دورهٔ ناقص", cell: (row) => row.partial ? "بله" : "خیر" },
      ]}
      empty="نوبتی برای ثبت در این برنامه وجود ندارد."
    />
  );
}

const keyOf = (row: { id: string }) => row.id;

export function PeriodAdjustmentsSection({ accounts, busy, refreshKey, canPropose, canPost }: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
  refreshKey: number;
  canPropose: boolean;
  canPost: boolean;
}) {
  const money = useMoney();
  const fieldId = useId();
  const [typeFilter, setTypeFilter] = useState<AdjustmentType | "">("");
  const [statusFilter, setStatusFilter] = useState<AdjustmentScheduleStatus | "">("");
  const [page, setPage] = useState(0);
  const [startDateOrder, setStartDateOrder] = useState<"asc" | "desc">("desc");
  const [register, setRegister] = useState<{ key: string; result: PeriodAdjustmentListResult | null }>();
  const [branches, setBranches] = useState<{ value: string; label: string }[]>([]);
  const [activeBranch, setActiveBranch] = useState("");
  const [drawer, setDrawer] = useState<"detail" | "editor" | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PeriodAdjustmentScheduleDetail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [confirmAction, setConfirmAction] = useState<ConfirmedAction | null>(null);
  const [pending, setPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editAction, setEditAction] = useState<"edit" | "amend">("edit");
  const [form, setForm] = useState(emptyForm);
  const [accountSlots, setAccountSlots] = useState<AdjustmentAccounts>({});
  const [approvedTotal, setApprovedTotal] = useState("");
  const [originalAmount, setOriginalAmount] = useState<{ display: string; rial: number } | null>(null);
  const [discardPending, setDiscardPending] = useState(false);
  const editorInitial = useRef("");
  const discardIntent = useRef<"close" | "detail">("close");
  const hadDiscardPrompt = useRef(false);
  const discardPanelRef = useRef<HTMLDivElement>(null);
  const createKey = useRef("");
  const confirmPanelRef = useRef<HTMLDivElement>(null);
  const actionAreaRef = useRef<HTMLDivElement>(null);
  const hadConfirm = useRef(false);
  const listTicket = useRef(0);
  const detailTicket = useRef(0);
  const mutationActive = useRef(false);
  const editorDirty = drawer === "editor" &&
    draftSignature(form, accountSlots, approvedTotal) !== editorInitial.current;

  useEffect(() => {
    if (confirmAction) {
      hadConfirm.current = true;
      confirmPanelRef.current?.focus({ preventScroll: true });
    } else if (hadConfirm.current) {
      hadConfirm.current = false;
      actionAreaRef.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus({ preventScroll: true });
    }
  }, [confirmAction]);

  useEffect(() => {
    if (confirmAction && actionError) confirmPanelRef.current?.focus({ preventScroll: true });
  }, [confirmAction, actionError]);

  useEffect(() => {
    if (discardPending) {
      hadDiscardPrompt.current = true;
      discardPanelRef.current?.focus({ preventScroll: true });
    } else if (hadDiscardPrompt.current) {
      hadDiscardPrompt.current = false;
      if (drawer === "editor") {
        document.getElementById(`${fieldId}-name`)?.focus({ preventScroll: true });
      }
    }
  }, [discardPending, drawer, fieldId]);
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
  if (startDateOrder === "asc") query.set("startDateOrder", startDateOrder);
  if (typeFilter) query.set("type", typeFilter);
  if (statusFilter) query.set("status", statusFilter);
  const listUrl = `/api/ledger/period-adjustments?${query}`;
  const listKey = `${refreshKey}:${listUrl}`;
  const visible = register?.key === listKey ? register.result : undefined;
  const locked = busy || pending;
  const canEdit = (status: AdjustmentScheduleStatus) =>
    status === "draft" ? canPropose : (status === "paused" || status === "active") && canPost;

  const leafAccounts = useMemo(() => accounts.filter((account) => account.is_postable !== false).map((account) => ({
    value: account.id,
    label: `${account.code} · ${account.name}`,
    searchString: `${account.code} ${account.name}`,
  })), [accounts]);

  const load = useCallback(async (signal?: AbortSignal) => {
    const ticket = ++listTicket.current;
    const result = await api<PeriodAdjustmentListResult>(listUrl, { signal });
    if (signal?.aborted || ticket !== listTicket.current) return;
    if (result.ok && page > 0 && page * PAGE_SIZE >= result.data.total) {
      setPage(Math.max(0, Math.ceil(result.data.total / PAGE_SIZE) - 1));
      return;
    }
    setRegister({ key: listKey, result: result.ok ? result.data : null });
  }, [listKey, listUrl, page]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ active: { id: string } | null; locations: { id: string; name: string }[] }>(
      "/api/locations/active", { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setBranches(result.data.locations.map(({ id, name }) => ({ value: id, label: name })));
      setActiveBranch(result.data.active?.id ?? "");
    });
    return () => controller.abort();
  }, [refreshKey]);

  async function openDetail(id: string, refresh = false) {
    const ticket = ++detailTicket.current;
    setConfirmAction(null);
    setDiscardPending(false);
    setDetailId(id);
    if (!refresh) {
      setDetail(null);
      setActionError("");
    }
    setDetailError(false);
    setDrawer("detail");
    const result = await api<PeriodAdjustmentScheduleDetail>(`/api/ledger/period-adjustments/${id}`);
    if (ticket !== detailTicket.current) return;
    setDetail(result.ok ? result.data : null);
    setDetailError(!result.ok);
  }

  function closeDrawer() {
    if (mutationActive.current) return;
    detailTicket.current++;
    setConfirmAction(null);
    setDiscardPending(false);
    setDetailId(null);
    setDetail(null);
    setDrawer(null);
  }

  function returnToDetail() {
    detailTicket.current++;
    setConfirmAction(null);
    setDiscardPending(false);
    setActionError("");
    setDrawer("detail");
  }

  function requestCloseDrawer(intent: "close" | "detail" = "close") {
    if (mutationActive.current) return;
    if (drawer === "editor" && editorDirty) {
      discardIntent.current = intent;
      setDiscardPending(true);
      return;
    }
    if (intent === "detail" && editingId) returnToDetail();
    else closeDrawer();
  }

  function handleDrawerClose() {
    if (discardPending) {
      setDiscardPending(false);
      return;
    }
    requestCloseDrawer();
  }

  function discardDraft() {
    if (mutationActive.current) return;
    const intent = discardIntent.current;
    setDiscardPending(false);
    if (intent === "detail" && editingId) {
      returnToDetail();
      return;
    }
    closeDrawer();
  }

  function startNew() {
    createKey.current = crypto.randomUUID();
    setEditingId(null);
    setEditAction("edit");
    const nextForm = emptyForm();
    setForm(nextForm);
    editorInitial.current = draftSignature(nextForm, {}, "");
    setAccountSlots({});
    setApprovedTotal("");
    setOriginalAmount(null);
    setActionError("");
    setConfirmAction(null);
    discardIntent.current = "close";
    setDiscardPending(false);
    setNotice("");
    setDrawer("editor");
  }

  function startEdit(schedule: AdjustmentScheduleRecord) {
    const nextForm: AdjustmentForm = {
      type: schedule.type, name: schedule.name, memo: schedule.memo ?? "", frequency: schedule.frequency,
      startDate: schedule.startDate, endDate: schedule.endDate ?? "", locationId: schedule.locationId,
      counterpartyId: schedule.counterpartyId ?? "",
    };
    const display = money.toInputText(String(schedule.approvedTotal));
    setEditingId(schedule.id);
    setEditAction(schedule.status === "draft" ? "edit" : "amend");
    setForm(nextForm);
    setAccountSlots(schedule.accounts);
    editorInitial.current = draftSignature(nextForm, schedule.accounts, display);
    setApprovedTotal(display);
    setOriginalAmount({ display, rial: schedule.approvedTotal });
    setActionError("");
    setConfirmAction(null);
    discardIntent.current = "close";
    setDiscardPending(false);
    setNotice("");
    setDrawer("editor");
  }

  function changeType(type: AdjustmentType) {
    setForm((current) => ({ ...current, type }));
    setAccountSlots((previous) => {
      const next: AdjustmentAccounts = {};
      for (const slot of ADJUSTMENT_REQUIRED_ACCOUNTS[type]) {
        const key = ACCOUNT_FIELDS[slot];
        next[key] = previous[key];
      }
      return next;
    });
  }

  const currentPlan = useMemo((): {
    plan?: PeriodAdjustmentScheduleDetail["plan"];
    input?: AdjustmentScheduleInput;
    problem?: string;
  } => {
    if (drawer !== "editor") return {};
    const parsed = money.tryParse(approvedTotal);
    if (!parsed.ok) return { problem: approvedTotal ? money.problemMessage(parsed.problem) : undefined };
    const total = originalAmount?.display === approvedTotal ? originalAmount.rial : parsed.rial;
    const input: AdjustmentScheduleInput = {
      ...form, memo: form.memo || null, endDate: form.endDate || null,
      locationId: form.locationId || activeBranch, counterpartyId: form.counterpartyId || null,
      approvedTotal: total, accounts: accountSlots,
    };
    const problem = periodAdjustmentProblem(input);
    if (problem) return { problem };
    try {
      return { plan: computePlan({ ...input, approvedTotal: total }), input };
    } catch (err) {
      return { problem: err instanceof Error ? err.message : "برنامه معتبر نیست." };
    }
  }, [accountSlots, activeBranch, approvedTotal, drawer, form, money, originalAmount]);

  async function mutate(url: string, init: RequestInit, failure: string, onSuccess: () => Promise<void>): Promise<boolean> {
    if (mutationActive.current || busy) return false;
    mutationActive.current = true;
    setPending(true);
    setActionError("");
    try {
      const result = await api<{ error?: string }>(url, init);
      if (!result.ok) {
        setActionError(HOLD_REASON_TEXT[result.data?.error ?? ""] ?? failure);
        return false;
      }
      await onSuccess();
      return true;
    } finally {
      mutationActive.current = false;
      setPending(false);
    }
  }

  async function saveSchedule() {
    const input = currentPlan.input;
    if (!input?.locationId) return;
    if (editingId ? !(editAction === "amend" ? canPost : canPropose) : !canPropose) return;
    await mutate(editingId ? `/api/ledger/period-adjustments/${editingId}` : "/api/ledger/period-adjustments", {
      method: editingId ? "PATCH" : "POST",
      headers: editingId ? { "Content-Type": "application/json" } : {
        "Content-Type": "application/json", "Idempotency-Key": createKey.current,
      },
      body: JSON.stringify(editingId ? { action: editAction, input } : input),
    }, "ذخیرهٔ برنامه انجام نشد.", async () => {
      setNotice(editingId ? "تغییرات برنامه ذخیره شد." : "برنامهٔ جدید ساخته شد.");
      if (editingId) await openDetail(editingId, true);
      else setDrawer(null);
      await load();
    });
  }

  function changeSchedule(id: string, action: string) {
    const url = `/api/ledger/period-adjustments/${id}`;
    return mutate(action === "generate" ? `${url}/generate` : url, action === "generate" ? { method: "POST" } : {
      method: "PATCH", body: JSON.stringify({ action }),
    }, "عملیات انجام نشد.", async () => {
      await Promise.all([load(), openDetail(id, true)]);
    });
  }

  function showConfirmation(action: ConfirmedAction | null) {
    setActionError("");
    setConfirmAction(action);
  }

  async function confirmScheduleChange() {
    if (!schedule || !confirmAction) return;
    const action = confirmAction;
    const ok = await changeSchedule(schedule.id, action);
    if (ok) setConfirmAction(null);
  }

  const schedule = detail?.schedule;
  const registerRow = visible?.schedules.find((row) => row.id === detailId);
  const canUseEditor = editingId ? (editAction === "amend" ? canPost : canPropose) : canPropose;
  const tableColumns = [
    { label: "برنامه", cell: (row: RegisterRow) => <><strong>{row.name}</strong><p className="v18-muted">{ADJUSTMENT_TYPE_LABELS[row.type]}</p></> },
    { label: "مبلغ ثبت‌شده", numeric: true, cell: (row: RegisterRow) => money.format(row.recognizedTotal) },
    {
      label: "تاریخ شروع", cell: (row: RegisterRow) => formatJalali(row.startDate),
      sort: {
        direction: startDateOrder === "asc" ? "ascending" as const : "descending" as const,
        toggle: () => { setStartDateOrder((current) => current === "asc" ? "desc" : "asc"); setPage(0); },
      },
    },
    { label: "وضعیت", cell: (row: RegisterRow) => <V18Pill tone={STATUS_TONE[row.status]}>{ADJUSTMENT_SCHEDULE_STATUS_LABELS[row.status]}</V18Pill> },
    { label: "اقدام", cell: (row: RegisterRow) => (
      <V18Button size="sm" aria-label={`جزئیات برنامهٔ ${row.name}`} onClick={() => {
        setNotice("");
        void openDetail(row.id);
      }}>جزئیات</V18Button>
    ) },
  ];

  return (
    <div className={`v19-page space-y-4 ${styles.workspace}`} dir="rtl">
      {visible ? (
        <div className="v18-kpis" aria-label="خلاصهٔ همهٔ برنامه‌های منطبق با فیلترها">
          <V18Kpi label="برنامه‌های فعال" value={toPersianDigits(visible.summary.activeCount)} icon={PlayIcon} />
          <V18Kpi label="مجموع مبلغ تصویب‌شده" value={money.formatText(visible.summary.approvedTotal)} icon={CheckCircle2Icon} />
          <V18Kpi label="مجموع مبلغ ثبت‌شده" value={money.formatText(visible.summary.recognizedTotal)} icon={ClockIcon} />
          <V18Kpi label="ثبت‌های ناموفق" value={toPersianDigits(visible.summary.failedCount)} icon={TriangleAlert} />
        </div>
      ) : null}
      {notice && !drawer ? <V18Alert tone="positive" title={notice} /> : null}
      <V18Panel title="برنامه‌های تعدیلات پایان دوره"
        description="هزینه و درآمد تعهدی، پیش‌پرداخت هزینه و پیش‌دریافت درآمد را برای ثبت در دفتر روزنامه زمان‌بندی کنید."
        actions={canPropose ? <V18Button variant="primary" icon={PlusIcon} onClick={startNew}>برنامهٔ جدید</V18Button> : null}>
        <div className="grid gap-3">
          <FilterOptions label="فیلتر نوع تعدیل" values={["", ...ADJUSTMENT_TYPES]}
            labels={{ "": "همهٔ انواع", ...ADJUSTMENT_TYPE_LABELS }} selected={typeFilter}
            onSelect={(value) => { setTypeFilter(value); setPage(0); }} />
          <FilterOptions label="فیلتر وضعیت" values={["", ...ADJUSTMENT_SCHEDULE_STATUSES]}
            labels={{ "": "همهٔ وضعیت‌ها", ...ADJUSTMENT_SCHEDULE_STATUS_LABELS }} selected={statusFilter}
            onSelect={(value) => { setStatusFilter(value); setPage(0); }} />
          {visible === undefined ? <LoadingRows label="در حال بارگذاری برنامه‌های تعدیل" />
            : visible === null ? <V18Alert tone="danger" title="بارگذاری برنامه‌ها انجام نشد."
                action={<V18Button onClick={() => void load()}>تلاش دوباره</V18Button>} />
              : <ResponsiveRegister rows={visible.schedules} rowKey={keyOf} caption="برنامه‌های تعدیلات پایان دوره"
                  columns={tableColumns} empty={typeFilter || statusFilter ? "برنامه‌ای با این فیلترها یافت نشد." : "هنوز برنامه‌ای تعریف نشده است."} />}
          {visible && visible.total > 0 ? (
            <nav className={`flex flex-wrap items-center justify-between gap-2 ${styles.controls}`} aria-label="صفحه‌بندی برنامه‌ها">
              <span className="v18-muted" aria-live="polite">
                {toPersianDigits(page * PAGE_SIZE + 1)} تا {toPersianDigits(page * PAGE_SIZE + visible.schedules.length)} از {toPersianDigits(visible.total)} برنامه
              </span>
              {visible.total > PAGE_SIZE ? <div className="flex gap-2">
                <V18Button size="sm" disabled={page === 0} onClick={() => setPage((current) => current - 1)}>صفحهٔ قبل</V18Button>
                <V18Button size="sm" disabled={(page + 1) * PAGE_SIZE >= visible.total} onClick={() => setPage((current) => current + 1)}>صفحهٔ بعد</V18Button>
              </div> : null}
            </nav>
          ) : null}
        </div>
      </V18Panel>

      <V18SlideOver open={drawer === "detail" || (drawer === "editor" && canUseEditor)} onClose={handleDrawerClose} width="lg"
        eyebrow="تعدیلات پایان دوره"
        title={drawer === "editor" ? (editingId ? "ویرایش برنامهٔ تعدیل" : "برنامهٔ تعدیل جدید") : schedule?.name ?? "جزئیات برنامه"}
        description={drawer === "editor" ? "اصلاح برنامه فقط بر نوبت‌های ثبت آینده اثر می‌گذارد." : undefined}
        footer={drawer === "editor" && !discardPending ? (
          <div className={`flex flex-wrap gap-2 ${styles.controls}`}>
            <V18Button variant="primary" busy={pending} disabled={busy || !currentPlan.input?.locationId}
              onClick={() => void saveSchedule()}>{editingId ? "ذخیرهٔ تغییرات" : "ساخت برنامه"}</V18Button>
            <V18Button variant="ghost" disabled={locked} onClick={() => requestCloseDrawer(editingId ? "detail" : "close")}>
              {editingId ? "بازگشت به جزئیات" : "انصراف"}
            </V18Button>
          </div>
        ) : undefined}>
        <div className={`grid gap-4 ${styles.controls}`}>
          {discardPending ? (
            <div ref={discardPanelRef} role="alertdialog" aria-labelledby={`${fieldId}-discard-title`} tabIndex={-1}>
              <V18Panel title={<span id={`${fieldId}-discard-title`}>تغییرات ذخیره‌نشده</span>}>
                <p>تغییرات این برنامه ذخیره نشده است. با دور انداختن آن‌ها، اطلاعات واردشده از بین می‌رود.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <V18Button variant="ghost" disabled={locked} onClick={() => setDiscardPending(false)}>ادامهٔ ویرایش</V18Button>
                  <V18Button variant="danger" disabled={locked} onClick={discardDraft}>دور انداختن تغییرات</V18Button>
                </div>
              </V18Panel>
            </div>
          ) : null}
          {!discardPending && notice && drawer === "detail" ? <V18Alert tone="positive" title={notice} /> : null}
          {!discardPending && !confirmAction && actionError ? <V18Alert tone="danger" title={actionError} /> : null}
          {drawer === "detail" && detailId ? (
            detailError ? <V18Alert tone="danger" title="بارگذاری جزئیات برنامه انجام نشد."
              action={<V18Button onClick={() => void openDetail(detailId)}>تلاش دوباره</V18Button>} />
              : !detail || !schedule ? <LoadingRows label="در حال بارگذاری جزئیات برنامه" />
                : confirmAction ? (
                  <div ref={confirmPanelRef} role="alertdialog" aria-labelledby={`${fieldId}-confirm-title`} tabIndex={-1}>
                    <V18Panel title={<span id={`${fieldId}-confirm-title`}>{CONFIRM_TITLE[confirmAction]}</span>}>
                      <p>{confirmationText(confirmAction, schedule)}</p>
                      {actionError ? <V18Alert tone="danger" title={actionError} /> : null}
                      <div className="mt-3 flex flex-wrap gap-2">
                        <V18Button variant="ghost" disabled={locked} onClick={() => showConfirmation(null)}>بازگشت</V18Button>
                        <V18Button variant={confirmAction === "cancel" ? "danger" : "primary"} busy={pending} disabled={locked}
                          onClick={() => void confirmScheduleChange()}>{CONFIRM_LABEL[confirmAction]}</V18Button>
                      </div>
                    </V18Panel>
                  </div>
                ) : <>
                  <V18Panel as="div" title="مشخصات برنامه">
                    <dl className={styles.cardFields}>
                      <div><dt>نوع و تکرار</dt><dd>{ADJUSTMENT_TYPE_LABELS[schedule.type]} · {ADJUSTMENT_FREQUENCY_LABELS[schedule.frequency]}</dd></div>
                      <div><dt>وضعیت</dt><dd><V18Pill tone={STATUS_TONE[schedule.status]}>{ADJUSTMENT_SCHEDULE_STATUS_LABELS[schedule.status]}</V18Pill></dd></div>
                      <div><dt>مبلغ تصویب‌شده</dt><dd>{money.format(schedule.approvedTotal)}</dd></div>
                      <div><dt>تاریخ ثبت بعدی</dt><dd>{schedule.nextOccurrenceDate ? formatJalali(schedule.nextOccurrenceDate) : "—"}</dd></div>
                      {registerRow ? <>
                        <div><dt>مبلغ ثبت‌شده</dt><dd>{money.format(registerRow.recognizedTotal)}</dd></div>
                        <div><dt>تعداد نوبت‌ها</dt><dd>{toPersianDigits(registerRow.occurrenceCount)}</dd></div>
                        <div><dt>ثبت‌های ناموفق</dt><dd>{toPersianDigits(registerRow.failedCount)}</dd></div>
                      </> : null}
                      {registerRow?.counterpartyName ? <div><dt>طرف‌حساب</dt><dd>{registerRow.counterpartyName}</dd></div> : null}
                      {schedule.memo ? <div><dt>شرح سند</dt><dd>{schedule.memo}</dd></div> : null}
                    </dl>
                    <div ref={actionAreaRef} className="mt-3 flex flex-wrap gap-2">
                      {canEdit(schedule.status) ? <V18Button disabled={locked} onClick={() => startEdit(schedule)}>ویرایش برنامه</V18Button> : null}
                      {canPost && schedule.status === "active" ? <V18Button variant="primary" icon={PlayIcon} disabled={locked} onClick={() => showConfirmation("generate")}>ثبت نوبت‌های سررسیدشده</V18Button> : null}
                      {canPropose && schedule.status === "active" ? <>
                        <V18Button disabled={locked} onClick={() => void changeSchedule(schedule.id, "pause")}>توقف موقت</V18Button>
                        <V18Button disabled={locked} onClick={() => showConfirmation("complete")}>پایان برنامه</V18Button>
                      </> : null}
                      {canPost && schedule.status === "paused" ? <V18Button variant="primary" disabled={locked} onClick={() => void changeSchedule(schedule.id, "resume")}>ادامهٔ برنامه</V18Button> : null}
                      {canPost && schedule.status === "draft" ? <V18Button variant="primary" disabled={locked} onClick={() => showConfirmation("activate")}>فعال‌سازی</V18Button> : null}
                      {canPropose && ["draft", "active", "paused"].includes(schedule.status) ? <V18Button variant="danger" disabled={locked} onClick={() => showConfirmation("cancel")}>لغو برنامه</V18Button> : null}
                    </div>
                  </V18Panel>
                  <V18Panel title="زمان‌بندی ثبت">
                    <PlanPreview rows={detail.plan.occurrences} formatAmount={money.format} caption="زمان‌بندی ثبت برنامه" />
                  </V18Panel>
                  <V18Panel title="تاریخچهٔ ثبت‌ها">
                    <ResponsiveRegister rows={detail.occurrences} rowKey={keyOf} caption="تاریخچهٔ ثبت‌ها" columns={[
                      { label: "تاریخ ثبت", cell: (row) => <><strong>{formatJalali(row.scheduledDate)}</strong><p className="v18-muted">{row.fiscalPeriod} · ردیف {toPersianDigits(row.sequence)}</p></> },
                      { label: "مبلغ", numeric: true, cell: (row) => money.format(row.amount) },
                      { label: "وضعیت", cell: (row) => <V18Pill tone={OCCURRENCE_TONE[row.status]}>{ADJUSTMENT_OCCURRENCE_STATUS_LABELS[row.status]}</V18Pill> },
                      { label: "تسویه", cell: (row) => row.settlementReference ? <>{row.settlementReference}{row.settledAt ? ` · ${formatJalali(row.settledAt.slice(0, 10))}` : ""}</> : "—" },
                      { label: "شرح خطا", cell: (row) => row.lastError ? (HOLD_REASON_TEXT[row.lastError] ?? "ثبت سند انجام نشد.") : "—" },
                    ]} empty="هنوز نوبتی ثبت نشده است." />
                  </V18Panel>
                </>
          ) : null}
          {drawer === "editor" && canUseEditor && !discardPending ? <>
            <div className="grid gap-4 min-[770px]:grid-cols-2">
              <div className="v18-field">
                <span className="v18-muted">نوع تعدیل</span>
                <FilterOptions label="نوع تعدیل" values={ADJUSTMENT_TYPES} labels={ADJUSTMENT_TYPE_LABELS}
                  selected={form.type} onSelect={changeType} disabled={locked || editingId !== null} />
              </div>
              <V18Field label="شعبه" htmlFor={`${fieldId}-branch`}>
                <SearchableSelect collisionPadding={8} contentClassName={styles.pickerContent} id={`${fieldId}-branch`} value={form.locationId || activeBranch} options={branches}
                  disabled={locked || editingId !== null || branches.length === 0}
                  onChange={(locationId) => setForm((current) => ({ ...current, locationId }))} />
              </V18Field>
              <V18Field label="نام برنامه" htmlFor={`${fieldId}-name`}>
                <input id={`${fieldId}-name`} className={`v18-input ${styles.formInput}`} value={form.name} maxLength={ADJUSTMENT_NAME_MAX} disabled={locked}
                  onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} />
              </V18Field>
              <V18Field label="شرح سند" htmlFor={`${fieldId}-memo`}>
                <input id={`${fieldId}-memo`} className={`v18-input ${styles.formInput}`} value={form.memo} maxLength={ADJUSTMENT_MEMO_MAX} disabled={locked}
                  onChange={(event) => setForm((current) => ({ ...current, memo: event.target.value }))} />
              </V18Field>
              <div className="v18-field">
                <span className="v18-muted">تکرار</span>
                <FilterOptions label="تکرار" values={ADJUSTMENT_FREQUENCIES} labels={ADJUSTMENT_FREQUENCY_LABELS}
                  selected={form.frequency} onSelect={(frequency) => setForm((current) => ({ ...current, frequency }))} disabled={locked} />
              </div>
              <V18Field label="تاریخ شروع" htmlFor={`${fieldId}-start`}>
                <JalaliDatePicker phoneTouch id={`${fieldId}-start`} value={form.startDate} className="v19-date-trigger" popoverClass="v19-calendar"
                  timeZone={TIME_ZONE} clearable={false} disabled={locked} onChange={(startDate) => setForm((current) => ({ ...current, startDate }))} />
              </V18Field>
              <V18Field label="تاریخ پایان (اختیاری)" htmlFor={`${fieldId}-end`} hint={`حداکثر ${toPersianDigits(ADJUSTMENT_PLAN_MAX_PERIODS)} نوبت ثبت.`}>
                <JalaliDatePicker phoneTouch id={`${fieldId}-end`} value={form.endDate} className="v19-date-trigger" popoverClass="v19-calendar"
                  timeZone={TIME_ZONE} disabled={locked} onChange={(endDate) => setForm((current) => ({ ...current, endDate }))} />
              </V18Field>
              <V18Field label={`مبلغ تصویب‌شده (${money.unitLabel})`} htmlFor={`${fieldId}-amount`}>
                <PersianNumberInput id={`${fieldId}-amount`} className={`v18-input ${styles.formInput}`} value={approvedTotal} allowDecimal={money.unit === "toman"}
                  disabled={locked} onChange={(event) => setApprovedTotal(event.target.value)} placeholder="مثلاً ۱۰۰۰۰۰۰" />
              </V18Field>
              {ADJUSTMENT_REQUIRED_ACCOUNTS[form.type].map((slot) => (
                <V18Field key={slot} label={`حساب ${ADJUSTMENT_ACCOUNT_SLOT_LABELS[slot]}`} htmlFor={`${fieldId}-${slot}`}>
                  <SearchableSelect collisionPadding={8} contentClassName={styles.pickerContent} id={`${fieldId}-${slot}`} value={accountSlots[ACCOUNT_FIELDS[slot]] ?? ""} options={leafAccounts}
                    disabled={locked} placeholder="انتخاب حساب" onChange={(value) => setAccountSlots((current) => ({ ...current, [ACCOUNT_FIELDS[slot]]: value || null }))} />
                </V18Field>
              ))}
            </div>
            {currentPlan.problem ? <V18Alert tone="danger" title={currentPlan.problem} /> : null}
            {currentPlan.plan ? <V18Panel title="پیش‌نمایش ثبت‌ها" description={`مجموع: ${money.format(currentPlan.plan.total)}`}>
              <PlanPreview rows={currentPlan.plan.occurrences} formatAmount={money.format} caption="پیش‌نمایش ثبت‌ها" />
            </V18Panel> : null}
          </> : null}
        </div>
      </V18SlideOver>
    </div>
  );
}
