/**
 * «تعدیلات پایان دوره» — period-end adjustments (#1321 / ESH-158), the pure
 * half: the schedule arithmetic, the deterministic amount allocation and the
 * journal-line builders for the four adjustment types.
 *
 * ## What this module is
 *
 * A period-end adjustment schedule is a *plan over the existing ledger*, not
 * a second posting engine. Every recognition, settlement and reversal it
 * produces is posted through `postJournalEntry()` (`ledger-service.ts`) —
 * the same path, and the same fiscal-period lock trigger, every other
 * document in the system uses. This file owns only what is framework-free
 * and side-effect-free, so it is unit-tested directly
 * (`period-adjustments.test.ts`), the way `recurring-voucher.ts` is.
 *
 * ## The four adjustment types
 *
 *  - **accrued_expense** — expense incurred but not yet paid. Recognition:
 *    Dr Expense / Cr Accrued Liability, once per fiscal period. Settlement
 *    (the invoice arrives): the mirror entry, Dr Accrued Liability /
 *    Cr Expense, so the expense is never counted twice — the later invoice
 *    is posted by the expense/A-P flows, not here.
 *  - **accrued_revenue** — revenue earned but not yet billed. Recognition:
 *    Dr Accrued Receivable / Cr Revenue. Linking the later invoice posts
 *    the mirror, Dr Revenue / Cr Accrued Receivable, so the invoice's
 *    revenue is never counted twice.
 *  - **prepaid_expense** — a payment made before the coverage it buys.
 *    Approval posts the initial Dr Prepaid Asset / Cr Payment; each
 *    coverage period recognizes Dr Expense / Cr Prepaid Asset.
 *  - **deferred_revenue** — a receipt before the work is delivered.
 *    Approval posts the initial Dr Cash/Receivable / Cr Deferred Liability;
 *    each fulfillment period recognizes Dr Deferred Liability / Cr Revenue.
 *
 * ## Deterministic remainder allocation
 *
 * An approved total rarely divides evenly across its periods. `allocateRemainder`
 * splits it into equal base shares and hands the leftover rials out one at a
 * time to the *earliest* periods. The rule is total, deterministic and
 * exact: the scheduled postings always sum to the approved total, never one
 * rial more or less. The same allocation rebuilds a plan after an
 * amendment, so a prospective change cannot silently strand a remainder.
 *
 * ## Jalali alignment
 *
 * Monthly and quarterly schedules step through **Jalali** months — the
 * fiscal calendar's own periods (فروردین … اسفند), never 30-day Gregorian
 * arithmetic that would drift across fiscal periods. A posting lands on the
 * last day of its Jalali month, i.e. on the fiscal period's own boundary.
 * Partial first/last periods (a schedule starting or ending mid-month) and
 * early termination (an `endDate` that cuts the plan short) are first-class:
 * the plan simply stops there, and the deterministic allocation still sums
 * exactly to the approved total.
 *
 * Dates are stored and compared as ISO strings, as everywhere in this
 * codebase; the business's own timezone decides "today" at the tick, not
 * here.
 */
import { fiscalPeriodLockErrorCode } from "./fiscal-periods";
import { toPersianDigits } from "./digits";
import {
  isValidIsoDate,
  isValidJalaliDate,
  isoDateToJalali,
  jalaliMonthLength,
  jalaliToIsoDate,
  type JalaliDate,
} from "./jalali";
import type { JournalLine } from "./ledger";

/** Never persist a driver message or return one from an older failure row. */
export function recognitionFailureCode(error: unknown): string {
  const fiscal = fiscalPeriodLockErrorCode(error);
  if (fiscal) return fiscal;
  if (error instanceof Error) {
    if (error.message === "unbalanced_journal_entry" || error.message.startsWith("unbalanced_journal_entry: ")) {
      return "unbalanced_journal_entry";
    }
    if (error.message === "invalid_exact_journal_line") return "invalid_exact_journal_line";
  }
  return "recognition_failed";
}

export function validAdjustmentPage(limit: number, offset: number): boolean {
  return Number.isSafeInteger(limit) && limit >= 1 && limit <= 200 && Number.isSafeInteger(offset) && offset >= 0;
}

/** The four supported period-end adjustment types. */
export const ADJUSTMENT_TYPES = [
  "accrued_expense",
  "accrued_revenue",
  "prepaid_expense",
  "deferred_revenue",
] as const;
export type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

export const ADJUSTMENT_FREQUENCIES = ["one_time", "monthly", "quarterly"] as const;
export type AdjustmentFrequency = (typeof ADJUSTMENT_FREQUENCIES)[number];

/**
 * The schedule's own lifecycle. `draft` has no ledger effect; `active`
 * schedules are recognized by the tick and by manual recognition; `paused`
 * freezes recognition without cancelling the plan; `completed` and
 * `cancelled` are terminal.
 */
export const ADJUSTMENT_SCHEDULE_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
  "cancelled",
] as const;
export type AdjustmentScheduleStatus = (typeof ADJUSTMENT_SCHEDULE_STATUSES)[number];

/**
 * One planned posting's lifecycle. `pending` is claimed by recognition;
 * `recognized` means the journal entry is posted and linked; `failed` is a
 * held posting (a locked or un-authorized fiscal period) that a reviewer
 * decides about — it is never silently back-posted; `skipped` is a plan
 * slot emptied by an amendment or cancellation.
 */
export const ADJUSTMENT_OCCURRENCE_STATUSES = [
  "pending",
  "recognized",
  "failed",
  "skipped",
] as const;
export type AdjustmentOccurrenceStatus = (typeof ADJUSTMENT_OCCURRENCE_STATUSES)[number];

/** The maximum number of monthly or quarterly postings in a recurring plan. */
export const ADJUSTMENT_PLAN_MAX_PERIODS = 120;

export const ADJUSTMENT_NAME_MAX = 200;
export const ADJUSTMENT_MEMO_MAX = 500;
export const ADJUSTMENT_SETTLEMENT_REFERENCE_MAX = 200;

export const ADJUSTMENT_TYPE_LABELS: Record<AdjustmentType, string> = {
  accrued_expense: "هزینهٔ تعهدی",
  accrued_revenue: "درآمد تعهدی",
  prepaid_expense: "پیش‌پرداخت هزینه",
  deferred_revenue: "درآمد معوق (پیش‌دریافت)",
};

export const ADJUSTMENT_FREQUENCY_LABELS: Record<AdjustmentFrequency, string> = {
  one_time: "یک‌باره",
  monthly: "ماهانه",
  quarterly: "فصلی",
};

export const ADJUSTMENT_SCHEDULE_STATUS_LABELS: Record<AdjustmentScheduleStatus, string> = {
  draft: "پیش‌نویس",
  active: "فعال",
  paused: "موقتاً متوقف",
  completed: "پایان‌یافته",
  cancelled: "لغوشده",
};

export const ADJUSTMENT_OCCURRENCE_STATUS_LABELS: Record<AdjustmentOccurrenceStatus, string> = {
  pending: "در انتظار ثبت",
  recognized: "ثبت‌شده در دفتر",
  failed: "ثبت ناموفق",
  skipped: "کنار گذاشته‌شده",
};

/**
 * Which of the five account slots each adjustment type requires. Enforced by
 * `requiredAccountsFor` and re-checked by the service against the business's
 * live chart before anything is written.
 */
export type AdjustmentAccountSlot =
  | "expense"
  | "liability"
  | "asset"
  | "revenue"
  | "payment";

export const ADJUSTMENT_REQUIRED_ACCOUNTS: Record<AdjustmentType, readonly AdjustmentAccountSlot[]> = {
  accrued_expense: ["expense", "liability"],
  accrued_revenue: ["asset", "revenue"],
  prepaid_expense: ["asset", "payment", "expense"],
  deferred_revenue: ["payment", "liability", "revenue"],
};

/** The account slots a schedule may carry, as stored on the schedule row. */
export interface AdjustmentAccounts {
  expenseAccountId?: string | null;
  liabilityAccountId?: string | null;
  assetAccountId?: string | null;
  revenueAccountId?: string | null;
  paymentAccountId?: string | null;
}

export function accountSlotValue(accounts: AdjustmentAccounts, slot: AdjustmentAccountSlot): string | null {
  switch (slot) {
    case "expense":
      return accounts.expenseAccountId ?? null;
    case "liability":
      return accounts.liabilityAccountId ?? null;
    case "asset":
      return accounts.assetAccountId ?? null;
    case "revenue":
      return accounts.revenueAccountId ?? null;
    case "payment":
      return accounts.paymentAccountId ?? null;
  }
}

export function requiredAccountsFor(type: AdjustmentType): readonly AdjustmentAccountSlot[] {
  return ADJUSTMENT_REQUIRED_ACCOUNTS[type];
}

/**
 * Splits `total` integer Rial across `parts` periods, deterministically and
 * exactly.
 *
 * Every period receives `floor(total / parts)`; the leftover
 * `total − base × parts` rials are handed out one at a time to the earliest
 * periods. The result always sums to `total` — the invariant every schedule
 * plan and every amendment rebuild rests on.
 */
export function allocateRemainder(total: number, parts: number): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new Error(`allocateRemainder: total must be a non-negative safe integer, got ${total}`);
  }
  if (!Number.isInteger(parts) || parts <= 0) {
    throw new Error(`allocateRemainder: parts must be a positive integer, got ${parts}`);
  }
  const divisor = BigInt(parts);
  const base = Number(BigInt(total) / divisor);
  const remainder = Number(BigInt(total) % divisor);
  const amounts = new Array<number>(parts).fill(base);
  for (let i = 0; i < remainder; i++) amounts[i] += 1;
  return amounts;
}

/** One planned posting within a schedule's plan. */
export interface PlannedOccurrence {
  /** 1-based position of this posting within the plan. */
  sequence: number;
  /** ISO date the posting is scheduled for. */
  scheduledDate: string;
  /** The fiscal period this posting lands in, e.g. "1405-01". */
  fiscalPeriodLabel: string;
  /** Integer Rial, one slice of the approved total. */
  amount: number;
  /** True when this occurrence covers a partial fiscal period. */
  partial: boolean;
}

export interface AdjustmentPlanInput {
  frequency: AdjustmentFrequency;
  /** ISO date. For recurring schedules the anchor: the plan starts in this month. */
  startDate: string;
  /** ISO date, inclusive. `null` means the plan runs to the bounded horizon. */
  endDate: string | null;
  /** The approved total, integer Rial. */
  approvedTotal: number;
}

/** A schedule's full input: the plan fields plus the document fields. */
export interface AdjustmentScheduleInput {
  type: AdjustmentType;
  name: string;
  memo?: string | null;
  frequency: AdjustmentFrequency;
  startDate: string;
  endDate: string | null;
  approvedTotal: number;
  accounts: AdjustmentAccounts;
  locationId: string;
  currencyCode?: string | null;
  counterpartyId?: string | null;
}

export interface AdjustmentPlan {
  occurrences: PlannedOccurrence[];
  /** Always exactly `approvedTotal` — the plan's own invariant. */
  total: number;
}

// Gregorian validity alone does not guarantee a supported Jalali year.
function supportedPlanDate(value: unknown): value is string {
  if (!isValidIsoDate(value)) return false;
  try {
    const date = isoDateToJalali(value);
    return !!date && isValidJalaliDate(date.jy, date.jm, date.jd);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Invalid Jalali year ")) return false;
    throw error;
  }
}

/** The Jalali fiscal-period label ("1405-01") for an ISO date. */
export function fiscalPeriodLabelForDate(iso: string): string | null {
  const jalali = isoDateToJalali(iso);
  if (!jalali) return null;
  return `${jalali.jy}-${String(jalali.jm).padStart(2, "0")}`;
}

/** Last ISO day of a Jalali month. */
function jalaliMonthEnd(jy: number, jm: number): string {
  return jalaliToIsoDate(jy, jm, jalaliMonthLength(jy, jm));
}

/** Advance a Jalali month index by `step`, rolling the year. */
function advanceJalaliMonth(jy: number, jm: number, step: number): { jy: number; jm: number } {
  const total = (jy * 12 + (jm - 1)) + step;
  return { jy: Math.floor(total / 12), jm: (total % 12) + 1 };
}

type JalaliMonth = Pick<JalaliDate, "jy" | "jm">;

/** The month ending the first monthly or quarterly period. */
function firstPlanAnchor(start: JalaliMonth, step: number): JalaliMonth {
  return { jy: start.jy, jm: Math.ceil(start.jm / step) * step };
}

function explicitPlanRangeProblem(firstAnchor: JalaliMonth, endDate: string | null, step: number): string {
  if (typeof endDate !== "string") return "";

  // The cap includes the whole last allowed period. Even the first day of
  // the following period would require another posting.
  const last = advanceJalaliMonth(firstAnchor.jy, firstAnchor.jm, (ADJUSTMENT_PLAN_MAX_PERIODS - 1) * step);
  // Near the end of the supported calendar, the cap may lie beyond any
  // date that can be planned. Do not reject a shorter, supported range.
  if (!isValidJalaliDate(last.jy, last.jm, 1)) return "";
  return endDate.trim() > jalaliMonthEnd(last.jy, last.jm)
    ? `بازهٔ برنامه نمی‌تواند بیش از ${toPersianDigits(ADJUSTMENT_PLAN_MAX_PERIODS)} دوره باشد.`
    : "";
}

/**
 * The Jalali months a recurring schedule posts in, with the ISO date each
 * posting lands on.
 *
 * Monthly schedules post on the last day of every Jalali month the window
 * overlaps. Quarterly schedules post on the last day of every quarter the
 * window overlaps — the quarter *containing* the start date ends on the
 * 3rd, 6th, 9th or 12th month, so a schedule starting in فروردین posts its
 * first occurrence at the end of خرداد, not at the end of فروردین.
 *
 * The month containing `endDate` is always included; when the window ends
 * before that month's last day, the posting is clamped to the end date and
 * the period is partial.
 */
function planAnchors(
  startDate: string,
  endDate: string | null,
  step: number,
): { jy: number; jm: number; scheduledDate: string }[] {
  const start = isoDateToJalali(startDate);
  if (!start) throw new Error(`invalid start date: ${startDate}`);
  let cursor = firstPlanAnchor(start, step);
  // The amendment path also uses these anchors after some postings exist.
  const problem = explicitPlanRangeProblem(cursor, endDate, step);
  if (problem) throw new Error(problem);
  const anchors: { jy: number; jm: number; scheduledDate: string }[] = [];
  for (let guard = 0; guard < ADJUSTMENT_PLAN_MAX_PERIODS; guard++) {
    const monthEnd = jalaliMonthEnd(cursor.jy, cursor.jm);
    const scheduledDate = endDate !== null && monthEnd > endDate ? endDate : monthEnd;
    anchors.push({ jy: cursor.jy, jm: cursor.jm, scheduledDate });
    if (endDate !== null) {
      // Stop once the next anchor's month begins after the end date.
      const next = advanceJalaliMonth(cursor.jy, cursor.jm, step);
      if (!isValidJalaliDate(next.jy, next.jm, 1)) break;
      const nextMonthStart = jalaliToIsoDate(next.jy, next.jm, 1);
      if (nextMonthStart > endDate) break;
    }
    cursor = advanceJalaliMonth(cursor.jy, cursor.jm, step);
  }
  return anchors;
}

/**
 * The plan half of the document rules: the fields a plan is built from,
 * validated without the schedule-level fields (type, name, accounts). Empty
 * string = valid; otherwise a Persian sentence naming the problem.
 */
export function planProblem(input: AdjustmentPlanInput): string {
  if (
    typeof input.frequency !== "string" ||
    !(ADJUSTMENT_FREQUENCIES as readonly string[]).includes(input.frequency)
  ) {
    return "تناوب برنامه معتبر نیست.";
  }
  if (!supportedPlanDate(input.startDate)) {
    return "تاریخ شروع معتبر نیست.";
  }
  if (input.endDate !== null && input.endDate !== undefined && !supportedPlanDate(input.endDate)) {
    return "تاریخ پایان معتبر نیست.";
  }
  if (
    input.endDate !== null &&
    input.endDate !== undefined &&
    typeof input.endDate === "string" &&
    input.startDate > input.endDate
  ) {
    return "تاریخ پایان نمی‌تواند قبل از تاریخ شروع باشد.";
  }
  if (
    typeof input.approvedTotal !== "number" ||
    !Number.isSafeInteger(input.approvedTotal) ||
    input.approvedTotal <= 0
  ) {
    return "مجموع تصویب‌شده باید عدد صحیح مثبت ریال باشد.";
  }
  if (input.frequency !== "one_time" && input.endDate == null) {
    const start = isoDateToJalali(input.startDate)!;
    const step = input.frequency === "monthly" ? 1 : 3;
    const first = firstPlanAnchor(start, step);
    const last = advanceJalaliMonth(first.jy, first.jm, (ADJUSTMENT_PLAN_MAX_PERIODS - 1) * step);
    if (!isValidJalaliDate(last.jy, last.jm, 1)) return "بازهٔ برنامه خارج از محدودهٔ تقویم است.";
  }
  if (input.frequency !== "one_time" && typeof input.endDate === "string") {
    // A recurring plan needs to cover at least the first posting date.
    const start = isoDateToJalali(input.startDate);
    if (start) {
      const step = input.frequency === "monthly" ? 1 : 3;
      const firstAnchor = firstPlanAnchor(start, step);
      if (jalaliMonthEnd(firstAnchor.jy, firstAnchor.jm) > input.endDate) {
        return "تاریخ پایان باید در پایان دورهٔ شروع یا پس از آن باشد.";
      }
      return explicitPlanRangeProblem(firstAnchor, input.endDate, step);
    }
  }
  return "";
}

/**
 * Computes the full plan for a schedule: one planned posting per fiscal
 * period, amounts allocated deterministically so they sum exactly to the
 * approved total.
 *
 * A `one_time` schedule plans a single posting on the start date. Monthly
 * and quarterly plans post at the end of each covered period, as the
 * Jalali fiscal calendar defines those boundaries.
 */
export function computePlan(input: AdjustmentPlanInput): AdjustmentPlan {
  const problem = planProblem(input);
  if (problem) throw new Error(problem);

  if (input.frequency === "one_time") {
    return {
      occurrences: [
        {
          sequence: 1,
          scheduledDate: input.startDate,
          fiscalPeriodLabel: fiscalPeriodLabelForDate(input.startDate) ?? "unknown",
          amount: input.approvedTotal,
          partial: false,
        },
      ],
      total: input.approvedTotal,
    };
  }

  const step = input.frequency === "monthly" ? 1 : 3;
  return buildOccurrences(
    planAnchors(input.startDate, input.endDate, step),
    input.approvedTotal,
    input.startDate,
    input.endDate,
  );
}

/**
 * Builds the occurrence rows from a plan's anchors: deterministic amount
 * allocation across the anchors, exact partial-period flags, sequences
 * 1..n. The amounts always sum to `approvedTotal`.
 */
function buildOccurrences(
  anchors: { jy: number; jm: number; scheduledDate: string }[],
  approvedTotal: number,
  startDate: string,
  endDate: string | null,
): AdjustmentPlan {
  const amounts = allocateRemainder(approvedTotal, anchors.length);
  const startJalali = isoDateToJalali(startDate)!;
  const endJalali = endDate !== null ? isoDateToJalali(endDate) : null;

  const occurrences: PlannedOccurrence[] = anchors.map((anchor, index) => {
    const isFirst = index === 0;
    const isLast = index === anchors.length - 1;
    // A partial first period: the schedule did not start on its period's
    // first day. A partial last period: the schedule ended before the
    // period's last day. Informational — the amount allocation is
    // unaffected, so the plan still sums exactly to the approved total.
    const partial =
      (isFirst && startJalali.jd !== 1) ||
      (isLast &&
        endJalali !== null &&
        endJalali.jy === anchor.jy &&
        endJalali.jm === anchor.jm &&
        endJalali.jd !== jalaliMonthLength(anchor.jy, anchor.jm));
    return {
      sequence: index + 1,
      scheduledDate: anchor.scheduledDate,
      fiscalPeriodLabel: `${anchor.jy}-${String(anchor.jm).padStart(2, "0")}`,
      amount: amounts[index],
      partial,
    };
  });

  return { occurrences, total: approvedTotal };
}

/**
 * Computes the *future* half of a plan after an amendment: the occurrences
 * from `recognizedSequence + 1` onward, re-anchored on the schedule's
 * (possibly changed) parameters, with the remaining total allocated across
 * exactly those remaining slots.
 *
 * The first `recognizedSequence` anchor slots are treated as already
 * recognized — their shares are not re-emitted — and the leftover
 * `approvedTotal − recognizedTotal` is split across the rest with the same
 * deterministic allocation, so the amended plan still sums exactly to the
 * approved total. When nothing is left to recognize, the plan is empty.
 */
export function computeFuturePlan(input: {
  frequency: AdjustmentFrequency;
  startDate: string;
  endDate: string | null;
  approvedTotal: number;
  recognizedTotal: number;
  /** Highest sequence already recognized (0 when the plan is untouched). */
  recognizedSequence: number;
}): AdjustmentPlan {
  const remaining = input.approvedTotal - input.recognizedTotal;
  if (remaining <= 0 || input.recognizedSequence <= 0) {
    if (remaining <= 0) return { occurrences: [], total: 0 };
    // Nothing recognized yet: the future plan is the whole plan.
    return computePlan({
      frequency: input.frequency,
      startDate: input.startDate,
      endDate: input.endDate,
      approvedTotal: input.approvedTotal,
    });
  }
  if (input.frequency === "one_time") return { occurrences: [], total: 0 };
  const step = input.frequency === "monthly" ? 1 : 3;
  const anchors = planAnchors(input.startDate, input.endDate, step);
  const futureAnchors = anchors.slice(input.recognizedSequence);
  if (futureAnchors.length === 0) {
    return { occurrences: [], total: 0 };
  }
  const plan = buildOccurrences(futureAnchors, remaining, input.startDate, input.endDate);
  const occurrences = plan.occurrences.map((occurrence, index) => ({
    ...occurrence,
    sequence: input.recognizedSequence + index + 1,
  }));
  return { occurrences, total: occurrences.reduce((sum, o) => sum + o.amount, 0) };
}

/**
 * The journal lines a single recognition posts, per adjustment type.
 * Debit XOR credit per line, integer Rial, exactly as `postJournalEntry`
 * requires. The account ids come from the schedule's resolved chart.
 */
export function recognitionLines(
  type: AdjustmentType,
  accounts: AdjustmentAccounts,
  amount: number,
): JournalLine[] {
  switch (type) {
    case "accrued_expense":
      return [
        { accountId: accounts.expenseAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.liabilityAccountId!, debit: 0, credit: amount },
      ];
    case "accrued_revenue":
      return [
        { accountId: accounts.assetAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.revenueAccountId!, debit: 0, credit: amount },
      ];
    case "prepaid_expense":
      return [
        { accountId: accounts.expenseAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.assetAccountId!, debit: 0, credit: amount },
      ];
    case "deferred_revenue":
      return [
        { accountId: accounts.liabilityAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.revenueAccountId!, debit: 0, credit: amount },
      ];
  }
}

/**
 * The initial posting an approval makes for the two *prepaid* types — the
 * payment or receipt that the coverage periods then recognize against.
 * The two accrued types have no initial posting: their recognition postings
 * are the whole story.
 */
export function initialLines(
  type: AdjustmentType,
  accounts: AdjustmentAccounts,
  amount: number,
): JournalLine[] {
  switch (type) {
    case "prepaid_expense":
      return [
        { accountId: accounts.assetAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.paymentAccountId!, debit: 0, credit: amount },
      ];
    case "deferred_revenue":
      return [
        { accountId: accounts.paymentAccountId!, debit: amount, credit: 0 },
        { accountId: accounts.liabilityAccountId!, debit: 0, credit: amount },
      ];
    case "accrued_expense":
    case "accrued_revenue":
      return [];
  }
}

/**
 * The mirror of a recognition posting: the settlement/reversal entry that
 * removes the accrual without counting the underlying expense or revenue a
 * second time. Debit and credit are swapped from the recognition lines, so
 * the pair nets to zero and the later invoice — posted by the expense,
 * A-P or invoicing flows — is the only expense/revenue the period carries.
 */
export function reversalLines(
  type: AdjustmentType,
  accounts: AdjustmentAccounts,
  amount: number,
): JournalLine[] {
  return recognitionLines(type, accounts, amount).map((line) => ({
    accountId: line.accountId,
    debit: line.credit,
    credit: line.debit,
  }));
}

/**
 * The document rules, stated once and applied by both the browser (to enable
 * «پیش‌نمایش») and the server (to refuse the same document). Empty string =
 * valid; otherwise a Persian sentence naming the first thing wrong.
 */
export function periodAdjustmentProblem(input: {
  type?: unknown;
  name?: unknown;
  memo?: unknown;
  frequency?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  approvedTotal?: unknown;
  accounts?: AdjustmentAccounts | null;
}): string {
  if (typeof input.type !== "string" || !(ADJUSTMENT_TYPES as readonly string[]).includes(input.type)) {
    return "نوع تعدیل معتبر نیست.";
  }
  const type = input.type as AdjustmentType;
  if (typeof input.name !== "string" || input.name.trim().length === 0) {
    return "نام برنامه الزامی است.";
  }
  if (input.name.length > ADJUSTMENT_NAME_MAX) {
    return `نام برنامه باید حداکثر ${toPersianDigits(ADJUSTMENT_NAME_MAX)} نویسه باشد.`;
  }
  if (input.memo !== undefined && input.memo !== null && typeof input.memo !== "string") {
    return "یادداشت باید متن باشد.";
  }
  if (input.memo !== undefined && input.memo !== null && input.memo.length > ADJUSTMENT_MEMO_MAX) {
    return `یادداشت باید حداکثر ${toPersianDigits(ADJUSTMENT_MEMO_MAX)} نویسه باشد.`;
  }
  // The plan half of the rules — frequency, dates and the approved total —
  // is the same rule `computePlan` applies, so the browser and the server
  // can never disagree about a schedule's plan.
  const planProblemValue = planProblem({
    frequency: input.frequency as AdjustmentFrequency,
    startDate: input.startDate as string,
    endDate: (input.endDate as string | null) ?? null,
    approvedTotal: input.approvedTotal as number,
  });
  if (planProblemValue) return planProblemValue;
  const accounts = input.accounts ?? {};
  for (const slot of requiredAccountsFor(type)) {
    const value = accountSlotValue(accounts, slot);
    if (!value) {
      return `حساب ${ADJUSTMENT_ACCOUNT_SLOT_LABELS[slot]} برای این نوع تعدیل الزامی است.`;
    }
  }
  return "";
}

export const ADJUSTMENT_ACCOUNT_SLOT_LABELS: Record<AdjustmentAccountSlot, string> = {
  expense: "هزینه",
  liability: "بدهی",
  asset: "دارایی یا دریافتنی تعهدی",
  revenue: "درآمد",
  payment: "دریافت یا پرداخت",
};

/** The status transitions a schedule may make; anything else is refused. */
const ADJUSTMENT_ALLOWED_TRANSITIONS: Record<AdjustmentScheduleStatus, AdjustmentScheduleStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["paused", "completed", "cancelled"],
  paused: ["active", "completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export function canTransitionAdjustmentSchedule(
  from: AdjustmentScheduleStatus,
  to: AdjustmentScheduleStatus,
): boolean {
  return ADJUSTMENT_ALLOWED_TRANSITIONS[from].includes(to);
}

/**
 * The deterministic idempotency key of a planned posting. Recognition passes
 * it to `postJournalEntry` as the journal idempotency key, so a retried tick
 * or a duplicate request computes the same key and the database's unique
 * index makes the second attempt a no-op — zero duplicate journals.
 */
export function occurrenceIdempotencyKey(scheduleId: string, sequence: number): string {
  return `period_adjustment:${scheduleId}:${sequence}`;
}

/** The deterministic idempotency key of a schedule's initial posting. */
export function initialPostingIdempotencyKey(scheduleId: string): string {
  return `period_adjustment_initial:${scheduleId}`;
}

/** The deterministic idempotency key of a settlement/reversal entry. */
export function settlementIdempotencyKey(scheduleId: string, sequence: number): string {
  return `period_adjustment_settlement:${scheduleId}:${sequence}`;
}

/** The source type stamped on every journal entry this module posts. */
export const PERIOD_ADJUSTMENT_SOURCE_TYPE = "period_adjustment";
