"use client";

/**
 * «تسویه‌های پایان دوره» — period-end adjustments (issue #1321 / ESH-158).
 *
 * The screen is the accountant's workspace for the four adjustment types:
 *
 *  - **accrued expense** (Dr expense / Cr accrued liability) — settle the
 *    liability when the invoice arrives, without posting the expense twice;
 *  - **accrued revenue** (Dr accrued receivable / Cr revenue) — settle the
 *    receivable when the invoice is issued, without posting revenue twice;
 *  - **prepaid expense** (Dr prepaid asset / Cr payment) — recognize over the
 *    covered periods;
 *  - **deferred revenue** (Dr cash / receivable / Cr deferred liability) —
 *    recognize as it is fulfilled.
 *
 * Every recognition ends at `postJournalEntry()`, so the fiscal-period
 * trigger, voucher numbering and idempotency-key constraint are the existing
 * ones. The screen is a *scheduling* surface: it previews every proposed
 * posting, then activates a schedule whose recognitions post on the Jalali
 * schedule.
 *
 * Jalali throughout: every date is rendered through `formatJalali`, every
 * date input is `JalaliDatePicker`, and the preview's dates come from the same
 * pure plan module the server runs (`@/lib/period-adjustments`) — so the
 * recognition preview cannot disagree with what the tick will actually post.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClockIcon,
  CheckCircle2Icon,
  ClockIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  TriangleAlert,
} from "lucide-react";

import {
  EmptyState,
  KpiCard,
  KpiRow,
  LoadingSkeleton,
  SectionCard,
  SectionCardSkeleton,
  StatusBadge,
} from "@/app/dashboard/page-chrome";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { FilterChip } from "@/app/dashboard/filters";
import {
  api,
  ErrorBox,
  Field,
  InfoBox,
  inputClass,
  PrimaryButton,
  SecondaryButton,
} from "@/app/dashboard/ui";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useMoney } from "@/components/money/money-context";
import { formatJalali, todayIsoDate } from "@/lib/jalali";
import {
  ADJUSTMENT_TYPES,
  ADJUSTMENT_TYPE_LABELS,
  ADJUSTMENT_FREQUENCIES,
  ADJUSTMENT_FREQUENCY_LABELS,
  ADJUSTMENT_SCHEDULE_STATUS_LABELS,
  ADJUSTMENT_OCCURRENCE_STATUS_LABELS,
  ADJUSTMENT_REQUIRED_ACCOUNTS,
  ADJUSTMENT_ACCOUNT_SLOT_LABELS,
  ADJUSTMENT_NAME_MAX,
  ADJUSTMENT_MEMO_MAX,
  computePlan,
  periodAdjustmentProblem,
  type AdjustmentAccountSlot,
  type AdjustmentType,
  type AdjustmentFrequency,
  type AdjustmentScheduleStatus,
  type AdjustmentOccurrenceStatus,
  type AdjustmentAccounts,
  type AdjustmentScheduleInput,
} from "@/lib/period-adjustments";
import type { AccountRow, Runner } from "./accounting-manager";

interface ScheduleRow {
  id: string;
  type: AdjustmentType;
  name: string;
  memo: string | null;
  frequency: AdjustmentFrequency;
  startDate: string;
  endDate: string | null;
  approvedTotal: number;
  status: AdjustmentScheduleStatus;
  nextOccurrenceDate: string | null;
  lastRecognizedAt: string | null;
  locationId: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  accounts: AdjustmentAccounts;
  recognizedTotal: number;
  occurrenceCount: number;
  failedCount: number;
}

interface OccurrenceRow {
  id: string;
  sequence: number;
  scheduledDate: string;
  status: AdjustmentOccurrenceStatus;
  amount: number;
  fiscalPeriod: string;
  partial: boolean;
  entryId: string | null;
  settlementReference: string | null;
  settledAt: string | null;
  attemptCount: number;
  lastError: string | null;
  memo: string | null;
}

interface PlanPreview {
  occurrences: {
    sequence: number;
    scheduledDate: string;
    fiscalPeriodLabel: string;
    amount: number;
    partial: boolean;
  }[];
  total: number;
}

interface ScheduleDetail extends ScheduleRow {
  plan: PlanPreview;
  occurrences: OccurrenceRow[];
}

const STATUS_TONE: Record<
  AdjustmentScheduleStatus,
  "active" | "positive" | "neutral" | "danger"
> = {
  draft: "neutral",
  active: "active",
  paused: "neutral",
  completed: "positive",
  cancelled: "danger",
};

const OCCURRENCE_TONE: Record<
  AdjustmentOccurrenceStatus,
  "active" | "positive" | "neutral" | "danger"
> = {
  pending: "neutral",
  recognized: "positive",
  failed: "danger",
  skipped: "neutral",
};

const HOLD_REASON_TEXT: Record<string, string> = {
  fiscal_period_locked: "دورهٔ مالی قفل است؛ برای ثبت سند، دوره را باز کنید یا دوباره تلاش کنید.",
  fiscal_period_soft_closed: "دورهٔ مالی بستهٔ نرم است؛ پیش از ثبت سند، وضعیت دوره را بررسی کنید.",
  fiscal_period_not_defined: "دوره‌ای مالی برای این تاریخ تعریف نشده است.",
  invalid_schedule: "برنامه معتبر نیست؛ مقادیر را بررسی کنید.",
  account_not_found: "یکی از حساب‌های انتخاب‌شده یافت نشد.",
  account_not_postable: "حساب انتخاب‌شده قابل استناد نیست (غیرفعال یا حساب کل).",
  location_not_found: "بازوی انتخاب‌شده یافت نشد.",
  counterparty_not_found: "طرف‌حساب انتخاب‌شده یافت نشد.",
  schedule_not_found: "برنامه یافت نشد.",
  schedule_not_editable: "فقط برنامه‌های دسته یا متوقف قابل ویرایش است.",
  schedule_not_active: "فقط برنامه‌های فعال قابل اصلاح آتی است.",
  occurrence_not_found: "دوره یافت نشد.",
  occurrence_not_recognized: "دوره هنوز ثبت نشده است.",
  occurrence_already_settled: "دوره قبلاً تسویه شده است.",
  invalid_transition: "انتقال وضعیت مجاز نیست.",
  invalid_status: "وضعیت ناشناخته است.",
};

function holdText(code: string | null): string {
  if (!code) return "—";
  return HOLD_REASON_TEXT[code] ?? code;
}

function blankAccounts(): AdjustmentAccounts {
  return {
    expenseAccountId: "",
    liabilityAccountId: "",
    assetAccountId: "",
    revenueAccountId: "",
    paymentAccountId: "",
  };
}

const ACCOUNT_FIELDS = {
  expense: "expenseAccountId",
  liability: "liabilityAccountId",
  asset: "assetAccountId",
  revenue: "revenueAccountId",
  payment: "paymentAccountId",
} satisfies Record<AdjustmentAccountSlot, keyof AdjustmentAccounts>;

export function PeriodAdjustmentsSection({
  accounts,
  busy,
  run,
  refreshKey,
  canPropose,
  canPost,
}: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
  refreshKey: number;
  canPropose: boolean;
  canPost: boolean;
}) {
  const money = useMoney();
  function canEdit(status: AdjustmentScheduleStatus) {
    return status === "draft" ? canPropose : (status === "paused" || status === "active") && canPost;
  }

  const [schedules, setSchedules] = useState<ScheduleRow[] | null>(null);
  const [listError, setListError] = useState("");
  const [typeFilter, setTypeFilter] = useState<AdjustmentType | "">("");
  const [statusFilter, setStatusFilter] = useState<AdjustmentScheduleStatus | "">("");

  const [branches, setBranches] = useState<{ value: string; label: string }[]>([]);
  const [activeBranch, setActiveBranch] = useState("");
  const [detail, setDetail] = useState<ScheduleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [notice, setNotice] = useState("");

  const [editorOpen, setEditorOpen] = useState(false);
  const createKey = useRef("");
  const [editAction, setEditAction] = useState<"edit" | "amend">("edit");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState({
    type: "accrued_expense" as AdjustmentType,
    name: "",
    memo: "",
    frequency: "monthly" as AdjustmentFrequency,
    startDate: todayIsoDate(),
    endDate: "",
    locationId: "",
    counterpartyId: "",
  });
  const [accountSlots, setAccountSlots] = useState<AdjustmentAccounts>(blankAccounts());
  const [approvedTotal, setApprovedTotal] = useState("");
  const [originalAmount, setOriginalAmount] = useState<{ display: string; rial: number } | null>(null);
  const [formError, setFormError] = useState("");

  const requestId = useRef(0);

  const leafAccounts = useMemo(
    () =>
      accounts
        .filter((account) => account.is_postable !== false)
        .map((account) => ({
          value: account.id,
          label: `${account.code} — ${account.name}`,
          searchString: `${account.code} ${account.name}`,
        })),
    [accounts],
  );

  const accountById = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const load = useCallback(async () => {
    const ticket = ++requestId.current;
    const queryString = new URLSearchParams();
    if (typeFilter) queryString.set("type", typeFilter);
    if (statusFilter) queryString.set("status", statusFilter);
    const result = await api<{ schedules: ScheduleRow[]; total: number }>(
      `/api/ledger/period-adjustments${queryString.toString() ? `?${queryString}` : ""}`,
    );
    if (ticket !== requestId.current) return;
    if (!result.ok) {
      setListError("بارگذاری برنامه‌های تسویه انجام نشد.");
      setSchedules([]);
      return;
    }
    setListError("");
    setSchedules(result.data.schedules);
  }, [typeFilter, statusFilter]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    void api<{ active: { id: string } | null; locations: { id: string; name: string }[] }>(
      "/api/locations/active",
    ).then((result) => {
      if (cancelled || !result.ok) return;
      setBranches(result.data.locations.map(({ id, name }) => ({ value: id, label: name })));
      setActiveBranch(result.data.active?.id ?? "");
    });
    return () => { cancelled = true; };
  }, [refreshKey]);

  async function openDetail(id: string) {
    setDetailLoading(true);
    setNotice("");
    const result = await api<{
      schedule: ScheduleDetail;
      plan: PlanPreview;
      occurrences: OccurrenceRow[];
    }>(`/api/ledger/period-adjustments/${id}`);
    setDetailLoading(false);
    if (!result.ok) {
      setNotice("بارگذاری جزئیات برنامه انجام نشد.");
      return;
    }
    setDetail({
      ...result.data.schedule,
      plan: result.data.plan,
      occurrences: result.data.occurrences,
    });
  }

  function resetForm() {
    createKey.current = crypto.randomUUID();
    setEditingId(null);
    setForm({
      type: "accrued_expense",
      name: "",
      memo: "",
      frequency: "monthly",
      startDate: todayIsoDate(),
      endDate: "",
      locationId: "",
      counterpartyId: "",
    });
    setAccountSlots(blankAccounts());
    setApprovedTotal("");
    setOriginalAmount(null);
    setFormError("");
  }

  function startNew() {
    setEditorOpen(true);
    setDetail(null);
    resetForm();
  }

  function startEdit(schedule: ScheduleRow) {
    setEditorOpen(true);
    setEditAction(schedule.status === "draft" ? "edit" : "amend");
    setEditingId(schedule.id);
    setDetail((current) => (current && current.id === schedule.id ? current : null));
    setForm({
      type: schedule.type,
      name: schedule.name,
      memo: schedule.memo ?? "",
      frequency: schedule.frequency,
      startDate: schedule.startDate,
      endDate: schedule.endDate ?? "",
      locationId: schedule.locationId,
      counterpartyId: schedule.counterpartyId ?? "",
    });
    setAccountSlots(schedule.accounts);
    const display = money.toInputText(String(schedule.approvedTotal));
    setApprovedTotal(display);
    setOriginalAmount({ display, rial: schedule.approvedTotal });
    setFormError("");
    if (!("plan" in schedule)) void openDetail(schedule.id);
  }

  /** Switching the type re-enables the slots that type needs. */
  function changeType(type: AdjustmentType) {
    setForm((f) => ({ ...f, type }));
    const previous = accountSlots;
    const fresh = blankAccounts();
    // Preserve any already-set account for a slot the new type also needs.
    const merged: AdjustmentAccounts = { ...fresh };
    for (const slot of ADJUSTMENT_REQUIRED_ACCOUNTS[type]) {
      const key = ACCOUNT_FIELDS[slot];
      if (previous[key]) merged[key] = previous[key];
    }
    setAccountSlots(merged);
  }

  const currentPlan = useMemo((): { plan: PlanPreview | null; input?: AdjustmentScheduleInput; problem: string } => {
    if (!editorOpen) return { plan: null, problem: "" };
    const parsed = money.tryParse(approvedTotal);
    if (!parsed.ok) return { plan: null, problem: approvedTotal ? money.problemMessage(parsed.problem) : "" };
    const total = originalAmount?.display === approvedTotal ? originalAmount.rial : parsed.rial;
    const input: AdjustmentScheduleInput = {
      type: form.type,
      name: form.name,
      memo: form.memo || null,
      frequency: form.frequency,
      startDate: form.startDate,
      endDate: form.endDate || null,
      approvedTotal: total,
      accounts: accountSlots,
      locationId: form.locationId || activeBranch,
      counterpartyId: form.counterpartyId || null,
    };
    const problem = periodAdjustmentProblem(input);
    if (problem) return { plan: null, problem };
    try {
      const plan = computePlan({
        frequency: form.frequency,
        startDate: form.startDate,
        endDate: form.endDate || null,
        approvedTotal: total,
      });
      return {
        input,
        plan: {
          occurrences: plan.occurrences,
          total: plan.total,
        },
        problem: "",
      };
    } catch (err) {
      return { plan: null, problem: err instanceof Error ? err.message : "برنامه معتبر نیست." };
    }
  }, [form, accountSlots, approvedTotal, money, activeBranch, editorOpen, originalAmount]);

  async function saveSchedule() {
    const input = currentPlan.input;
    if (!input?.locationId) return;
    const isEdit = editingId !== null;
    setFormError("");
    const result = isEdit
      ? await api<{ schedule: ScheduleRow }>(`/api/ledger/period-adjustments/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify({ action: editAction, input }),
        })
      : await api<{ schedule: ScheduleRow; plan: PlanPreview }>(
          "/api/ledger/period-adjustments",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": createKey.current },
            body: JSON.stringify(input),
          },
        );
    if (!result.ok) {
      setFormError("ذخیره ناموفق بود.");
      return;
    }
    setEditorOpen(false);
    setNotice(isEdit ? "برنامه ویرایش شد." : "برنامه جدید ساخته شد.");
    await load();
  }

  async function transition(id: string, action: string) {
    const result = await api<{ schedule: ScheduleRow }>(`/api/ledger/period-adjustments/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action }),
    });
    if (!result.ok) {
      setNotice("عملیات ناموفق بود.");
      return;
    }
    await load();
    if (detail?.id === id) await openDetail(id);
  }

  async function generateNow(id: string) {
    const result = await api<{
      recognized: number;
      failed: number;
      occurrences: { id: string; status: string }[];
    }>(`/api/ledger/period-adjustments/${id}/generate`, { method: "POST" });
    if (!result.ok) {
      setNotice("ثبت ناموفق بود.");
      return;
    }
    await load();
    if (detail?.id === id) await openDetail(id);
  }

  const recognizedTotal = useMemo(
    () =>
      (schedules ?? []).reduce(
        (sum, schedule) => sum + (schedule.recognizedTotal ?? 0),
        0,
      ),
    [schedules],
  );
  const approvedTotalAll = useMemo(
    () => (schedules ?? []).reduce((sum, schedule) => sum + schedule.approvedTotal, 0),
    [schedules],
  );
  const activeCount = useMemo(
    () => (schedules ?? []).filter((s) => s.status === "active").length,
    [schedules],
  );
  const failedCount = useMemo(
    () => (schedules ?? []).reduce((sum, s) => sum + (s.failedCount ?? 0), 0),
    [schedules],
  );

  return (
    <div className="space-y-6">
      <KpiRow>
        <KpiCard
          label="برنامه‌های فعال"
          value={String(activeCount)}
          icon={PlayIcon}
        />
        <KpiCard
          label="مجموع تصویب‌شده"
          value={money.format(approvedTotalAll)}
          icon={CheckCircle2Icon}
        />
        <KpiCard
          label="جمعِ ثبت‌شده"
          value={money.format(recognizedTotal)}
          icon={ClockIcon}
        />
        <KpiCard
          label="رخدادهای متوقف"
          value={String(failedCount)}
          icon={TriangleAlert}
        />
      </KpiRow>

      {notice ? <InfoBox>{notice}</InfoBox> : null}
      {listError ? <ErrorBox>{listError}</ErrorBox> : null}

      <SectionCard
        title="برنامه‌های تسویه پایان دوره"
        description="استراحت، پیش‌پرداخت، درآمد مندرج و هزینه مندرج: هر رویش یک سند حسابداری می‌سازد که با ثبت در دفتر روزنامه نهایی می‌شود."
        actions={
          canPropose ? (
            <PrimaryButton type="button" onClick={startNew}>
              <span className="inline-flex items-center gap-1">
                <PlusIcon className="size-4" aria-hidden="true" />
                برنامه جدید
              </span>
            </PrimaryButton>
          ) : null
        }
        flush
      >
        <div className="flex flex-wrap items-center gap-2 px-4 pb-3 pt-1">
          <FilterChip selected={typeFilter === ""} onClick={() => setTypeFilter("")}>
            همه انواع
          </FilterChip>
          {ADJUSTMENT_TYPES.map((type) => (
            <FilterChip
              key={type}
              selected={typeFilter === type}
              onClick={() => setTypeFilter(type)}
            >
              {ADJUSTMENT_TYPE_LABELS[type]}
            </FilterChip>
          ))}
          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
          <FilterChip selected={statusFilter === ""} onClick={() => setStatusFilter("")}>
            همه وضعیت‌ها
          </FilterChip>
          {(
            ["draft", "active", "paused", "completed", "cancelled"] as AdjustmentScheduleStatus[]
          ).map((status) => (
            <FilterChip
              key={status}
              selected={statusFilter === status}
              onClick={() => setStatusFilter(status)}
            >
              {ADJUSTMENT_SCHEDULE_STATUS_LABELS[status]}
            </FilterChip>
          ))}
        </div>
        {schedules === null ? (
          <div className="px-4 pb-4">
            <LoadingSkeleton rows={4} label="در حال بارگذاری برنامه‌های تسویه" />
          </div>
        ) : schedules.length === 0 ? (
          <div className="px-4 pb-4">
            <EmptyState icon={CalendarClockIcon} title="هنوز برنامهٔ تسویه‌ای ساخته نشده است">
              هزینه مندرج، درآمد مندرج، پیش‌پرداخت یا درآمد مندرج را یک‌بار تعریف کنید؛
              رویش‌ها بر اساس کالیندر جلالی ثبت می‌شوند.
            </EmptyState>
          </div>
        ) : (
          <DataTable caption="برنامه‌های تسویه پایان دوره">
            <DataTableHead>
              <tr>
                <Th>نام</Th>
                <Th>نوع</Th>
                <Th>تکرار</Th>
                <Th>مبلغ تصویب‌شده</Th>
                <Th>مبلغ ثبت‌شده</Th>
                <Th>تاریخ بعدی</Th>
                <Th>وضعیت</Th>
                <Th />
              </tr>
            </DataTableHead>
            <DataTableBody>
              {schedules.map((schedule) => (
                <DataTableRow key={schedule.id}>
                  <Td>
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">{schedule.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {schedule.memo ?? ""}
                        {schedule.failedCount > 0 ? ` · ${schedule.failedCount} رخداد متوقف` : ""}
                      </p>
                    </div>
                  </Td>
                  <Td>{ADJUSTMENT_TYPE_LABELS[schedule.type]}</Td>
                  <Td>{ADJUSTMENT_FREQUENCY_LABELS[schedule.frequency]}</Td>
                  <Td className="tabular-nums">{money.format(schedule.approvedTotal)}</Td>
                  <Td className="tabular-nums">{money.format(schedule.recognizedTotal)}</Td>
                  <Td>
                    {schedule.nextOccurrenceDate
                      ? formatJalali(schedule.nextOccurrenceDate)
                      : "—"}
                  </Td>
                  <Td>
                    <StatusBadge tone={STATUS_TONE[schedule.status]}>
                      {ADJUSTMENT_SCHEDULE_STATUS_LABELS[schedule.status]}
                    </StatusBadge>
                  </Td>
                  <Td>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <SecondaryButton
                        type="button"
                        onClick={() => {
                          void openDetail(schedule.id);
                          if (canEdit(schedule.status)) startEdit(schedule);
                        }}
                      >
                        {canEdit(schedule.status) || (canPropose && schedule.status === "active") ? "مدیریت" : "جزئیات"}
                      </SecondaryButton>
                    </div>
                  </Td>
                </DataTableRow>
              ))}
            </DataTableBody>
          </DataTable>
        )}
      </SectionCard>

      {detailLoading ? (
        <SectionCardSkeleton rows={5} label="در حال بارگذاری جزئیات برنامه" />
      ) : detail ? (
        <SectionCard
          title={`جزئیات: ${detail.name}`}
          description={`${ADJUSTMENT_TYPE_LABELS[detail.type]} · ${ADJUSTMENT_FREQUENCY_LABELS[detail.frequency]} · مبلغ تصویب‌شده ${money.format(detail.approvedTotal)}`}
          actions={
            <SecondaryButton
              type="button"
              onClick={() => {
                setDetail(null);
              }}
            >
              بستن
            </SecondaryButton>
          }
          flush
        >
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-2">
              {canPost && detail.status === "active" ? (
                <>
                  <PrimaryButton
                    type="button"
                    onClick={() => void generateNow(detail.id)}
                    disabled={busy}
                  >
                    <span className="inline-flex items-center gap-1">
                      <PlayIcon className="size-4" aria-hidden="true" />
                      ثبت اکنون
                    </span>
                  </PrimaryButton>
                </>
              ) : null}
              {canPropose && detail.status === "active" ? (
                <>
                  <SecondaryButton type="button" onClick={() => void transition(detail.id, "pause")}>
                    توقف موقت
                  </SecondaryButton>
                  <SecondaryButton type="button" onClick={() => void transition(detail.id, "complete")}>
                    تکمیل
                  </SecondaryButton>
                </>
              ) : null}
              {canPost && detail.status === "paused" ? (
                <PrimaryButton type="button" onClick={() => void transition(detail.id, "resume")}>
                  melanjutkan
                </PrimaryButton>
              ) : null}
              {canPost && detail.status === "draft" ? (
                <PrimaryButton type="button" onClick={() => void transition(detail.id, "activate")}>
                  فعال‌سازی
                </PrimaryButton>
              ) : null}
              {canPropose && (detail.status === "draft" || detail.status === "active" || detail.status === "paused") ? (
                <SecondaryButton type="button" onClick={() => void transition(detail.id, "cancel")}>
                  انصراف
                </SecondaryButton>
              ) : null}
            </div>

            <div>
              <h4 className="mb-2 text-sm font-medium">برنامه‌ی پیشنهادی (پیش‌نمایش)</h4>
              <DataTable caption="برنامه‌ی پیشنهادی">
                <DataTableHead>
                  <tr>
                    <Th>ردیف</Th>
                    <Th>تاریخ ثبت</Th>
                    <Th>دوره‌ی مالی</Th>
                    <Th>مبلغ</Th>
                    <Th>بخشی</Th>
                  </tr>
                </DataTableHead>
                <DataTableBody>
                  {detail.plan.occurrences.map((occurrence) => (
                    <DataTableRow key={occurrence.sequence}>
                      <Td>{occurrence.sequence}</Td>
                      <Td>{formatJalali(occurrence.scheduledDate)}</Td>
                      <Td>{occurrence.fiscalPeriodLabel}</Td>
                      <Td className="tabular-nums">{money.format(occurrence.amount)}</Td>
                      <Td>{occurrence.partial ? "آری" : "خیر"}</Td>
                    </DataTableRow>
                  ))}
                  {detail.plan.occurrences.length === 0 ? (
                    <DataTableRow>
                      <Td colSpan={5}>
                        <p className="py-2 text-center text-sm text-muted-foreground">
                          هیچ رخداد آینده‌ای در برنامه نیست.
                        </p>
                      </Td>
                    </DataTableRow>
                  ) : null}
                </DataTableBody>
              </DataTable>
            </div>

            <div>
              <h4 className="mb-2 text-sm font-medium">היסטוריه‌ی رویش‌های ثبت‌شده</h4>
              <DataTable caption="تاريخچه‌ی رویش‌های ثبت‌شده">
                <DataTableHead>
                  <tr>
                    <Th>ردیف</Th>
                    <Th>تاریخ</Th>
                    <Th>دوره‌ی مالی</Th>
                    <Th>مبلغ</Th>
                    <Th>وضعیت</Th>
                    <Th>تسویه</Th>
                    <Th>شرح خطا</Th>
                  </tr>
                </DataTableHead>
                <DataTableBody>
                  {detail.occurrences.map((occurrence) => (
                    <DataTableRow key={occurrence.id}>
                      <Td>{occurrence.sequence}</Td>
                      <Td>{formatJalali(occurrence.scheduledDate)}</Td>
                      <Td>{occurrence.fiscalPeriod}</Td>
                      <Td className="tabular-nums">{money.format(occurrence.amount)}</Td>
                      <Td>
                        <StatusBadge tone={OCCURRENCE_TONE[occurrence.status]}>
                          {ADJUSTMENT_OCCURRENCE_STATUS_LABELS[occurrence.status]}
                        </StatusBadge>
                      </Td>
                      <Td>
                        {occurrence.settlementReference
                          ? `${occurrence.settlementReference}${occurrence.settledAt ? ` · ${formatJalali(occurrence.settledAt.slice(0, 10))}` : ""}`
                          : "—"}
                      </Td>
                      <Td className="text-xs text-muted-foreground">
                        {occurrence.lastError ? holdText(occurrence.lastError) : "—"}
                      </Td>
                    </DataTableRow>
                  ))}
                  {detail.occurrences.length === 0 ? (
                    <DataTableRow>
                      <Td colSpan={7}>
                        <p className="py-2 text-center text-sm text-muted-foreground">
                          هنوز رخدادی ثبت نشده است.
                        </p>
                      </Td>
                    </DataTableRow>
                  ) : null}
                </DataTableBody>
              </DataTable>
            </div>
          </div>
        </SectionCard>
      ) : null}

      {editorOpen && (editingId ? (editAction === "amend" ? canPost : canPropose) : canPropose) ? (
        <SectionCard
          title={editingId ? "ویرایش برنامهٔ تسویه" : "برنامهٔ تسویه جدید"}
          description="هر تغییر، رویش‌های آینده را تغییر می‌دهد؛ رویش‌های قبلی دست‌نخورده می‌مانند."
          actions={
            <SecondaryButton
              type="button"
              onClick={() => {
                setEditorOpen(false);
                resetForm();
              }}
            >
              بستن
            </SecondaryButton>
          }
        >
          {currentPlan.problem ? (
            <ErrorBox>{currentPlan.problem}</ErrorBox>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="نوع تسویه" as="div">
              <div className="flex flex-wrap gap-2">
                {ADJUSTMENT_TYPES.map((type) => (
                  <FilterChip
                    key={type}
                    selected={form.type === type}
                    disabled={editingId !== null}
                    onClick={() => changeType(type)}
                  >
                    {ADJUSTMENT_TYPE_LABELS[type]}
                  </FilterChip>
                ))}
              </div>
            </Field>
            <Field label="شعبه">
              <SearchableSelect
                value={form.locationId || activeBranch}
                options={branches}
                disabled={editingId !== null || branches.length === 0}
                onChange={(locationId) => setForm((current) => ({ ...current, locationId }))}
              />
            </Field>
            <Field label="نام برنامه">
              <input
                className={inputClass}
                value={form.name}
                maxLength={ADJUSTMENT_NAME_MAX}
                onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
              />
            </Field>
            <Field label="متن سند (شرح حسابداری)">
              <input
                className={inputClass}
                value={form.memo}
                maxLength={ADJUSTMENT_MEMO_MAX}
                onChange={(event) => setForm((f) => ({ ...f, memo: event.target.value }))}
              />
            </Field>
            <Field label="تکرار" as="div">
              <div className="flex flex-wrap gap-2">
                {ADJUSTMENT_FREQUENCIES.map((frequency) => (
                  <FilterChip
                    key={frequency}
                    selected={form.frequency === frequency}
                    onClick={() => setForm((f) => ({ ...f, frequency }))}
                  >
                    {ADJUSTMENT_FREQUENCY_LABELS[frequency]}
                  </FilterChip>
                ))}
              </div>
            </Field>
            <Field label="تاریخ شروع">
              <JalaliDatePicker
                value={form.startDate}
                onChange={(value) => setForm((f) => ({ ...f, startDate: value }))}
              />
            </Field>
            <Field label="تاریخ پایان (اختیاری)" hint="نبذه: برنامه تا دورهٔ ۱۲۰ماهه محدود می‌شود.">
              <JalaliDatePicker
                value={form.endDate}
                onChange={(value) => setForm((f) => ({ ...f, endDate: value }))}
              />
            </Field>
            <Field label={`مبلغ تصویب‌شده (${money.unitLabel})`}>
              <PersianNumberInput
                className={inputClass}
                value={approvedTotal}
                allowDecimal={money.unit === "toman"}
                onChange={(event) => setApprovedTotal(event.target.value)}
                placeholder="مثلاً ۱۰۰۰۰۰۰"
              />
            </Field>

            {/* Account selection */}
            {ADJUSTMENT_REQUIRED_ACCOUNTS[form.type].map((slot) => {
              const slotKey = ACCOUNT_FIELDS[slot];
              return (
                <Field
                  key={slot}
                  label={`حساب ${ADJUSTMENT_ACCOUNT_SLOT_LABELS[slot]}`}
                >
                  <SearchableSelect
                    value={accountSlots[slotKey] ?? ""}
                    options={leafAccounts}
                    placeholder="انتخاب حساب"
                    onChange={(value) =>
                      setAccountSlots((current) => ({ ...current, [slotKey]: value || null }))
                    }
                  />
                </Field>
              );
            })}
          </div>

          {/* Recognition preview */}
          {currentPlan.plan ? (
            <div className="mt-4">
              <h4 className="mb-2 text-sm font-medium">پیش‌نمایش رویش‌ها</h4>
              <DataTable caption="پیش‌نمایش رویش‌ها">
                <DataTableHead>
                  <tr>
                    <Th>ردیف</Th>
                    <Th>تاریخ ثبت</Th>
                    <Th>دوره‌ی مالی</Th>
                    <Th>مبلغ</Th>
                    <Th>بخشی</Th>
                  </tr>
                </DataTableHead>
                <DataTableBody>
                  {currentPlan.plan.occurrences.map((occurrence) => (
                    <DataTableRow key={occurrence.sequence}>
                      <Td>{occurrence.sequence}</Td>
                      <Td>{formatJalali(occurrence.scheduledDate)}</Td>
                      <Td>{occurrence.fiscalPeriodLabel}</Td>
                      <Td className="tabular-nums">{money.format(occurrence.amount)}</Td>
                      <Td>{occurrence.partial ? "آری" : "خیر"}</Td>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
              <p className="mt-2 text-xs text-muted-foreground">
                مجموع رویش‌ها: {money.format(currentPlan.plan.total)}
              </p>
            </div>
          ) : null}

          {formError ? <ErrorBox>{formError}</ErrorBox> : null}

          <div className="mt-4 flex justify-end gap-2">
            <SecondaryButton
              type="button"
              onClick={() => {
                setEditorOpen(false);
                resetForm();
              }}
            >
              انصراف
            </SecondaryButton>
            <PrimaryButton type="button" onClick={() => void saveSchedule()} disabled={busy || !currentPlan.input?.locationId}>
              {editingId ? "ذخیره تغییرات" : "ساخت برنامه"}
            </PrimaryButton>
          </div>
        </SectionCard>
      ) : null}
    </div>
  );
}
