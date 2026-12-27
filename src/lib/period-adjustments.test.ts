/**
 * Period-end adjustments (#1321 / ESH-158) — the pure rules, tested directly.
 *
 * The DB-touching service is covered by the database integration test; this
 * file pins the framework-free half: the deterministic remainder allocation,
 * the Jalali-aligned plan arithmetic, the line builders and the reversal
 * symmetry that keeps an accrual settlement from double-counting.
 */
import { describe, expect, it } from "vitest";
import { jalaliMonthLength, jalaliToIsoDate } from "./jalali";
import {
  allocateRemainder,
  ADJUSTMENT_PLAN_MAX_PERIODS,
  ADJUSTMENT_REQUIRED_ACCOUNTS,
  canTransitionAdjustmentSchedule,
  computeFuturePlan,
  computePlan,
  fiscalPeriodLabelForDate,
  initialLines,
  occurrenceIdempotencyKey,
  periodAdjustmentProblem,
  planProblem,
  recognitionLines,
  recognitionFailureCode,
  validAdjustmentPage,
  reversalLines,
  type AdjustmentAccounts,
} from "./period-adjustments";

const ACCOUNTS: AdjustmentAccounts = {
  expenseAccountId: "acc-expense",
  liabilityAccountId: "acc-liability",
  assetAccountId: "acc-asset",
  revenueAccountId: "acc-revenue",
  paymentAccountId: "acc-payment",
};

describe("recognition failures", () => {
  it("retains known rejection codes but never driver details", () => {
    for (const code of ["fiscal_period_locked", "fiscal_period_not_defined", "fiscal_period_soft_closed", "invalid_exact_journal_line"]) {
      expect(recognitionFailureCode(new Error(code))).toBe(code);
    }
    expect(recognitionFailureCode(new Error("unbalanced_journal_entry: internal data"))).toBe("unbalanced_journal_entry");
    for (const error of [null, "unexpected", new Error("fiscal_period_locked detail"), new Error("relation private_table missing")]) {
      expect(recognitionFailureCode(error)).toBe("recognition_failed");
    }
  });
});

it("bounds both adjustment pagination values before building SQL", () => {
  expect(validAdjustmentPage(200, 0)).toBe(true);
  for (const [limit, offset] of [[NaN, 0], [201, 0], [0, 0], [1.5, 0], [1, -1], [1, Infinity], [1, 0.1], [1, 2 ** 53]]) {
    expect(validAdjustmentPage(limit, offset)).toBe(false);
  }
});

describe("allocateRemainder", () => {
  it("sums exactly to the total, however the total divides", () => {
    for (const total of [1, 7, 10, 100, 999_999, 1_000_001, 12_345_678]) {
      for (const parts of [1, 2, 3, 4, 7, 12, 13, 365]) {
        const amounts = allocateRemainder(total, parts);
        expect(amounts).toHaveLength(parts);
        expect(amounts.reduce((sum, value) => sum + value, 0)).toBe(total);
      }
    }
  });

  it("hands the leftover rials to the earliest periods, deterministically", () => {
    // 100 rial over 3 periods: 33 + 33 + 34.
    expect(allocateRemainder(100, 3)).toEqual([34, 33, 33]);
    // 101 over 4: 25 + 25 + 25 + 26.
    expect(allocateRemainder(101, 4)).toEqual([26, 25, 25, 25]);
    // An even split leaves every period equal.
    expect(allocateRemainder(120, 4)).toEqual([30, 30, 30, 30]);
  });

  it("splits the largest supported Rial amount without rounding a share", () => {
    const total = Number.MAX_SAFE_INTEGER;
    for (const parts of [3, 7, 33, 120]) {
      const shares = allocateRemainder(total, parts).map(BigInt);
      const divisor = BigInt(parts);
      const base = BigInt(total) / divisor;
      expect(shares).toEqual(Array.from({ length: parts }, (_, index) =>
        base + (BigInt(index) < BigInt(total) % divisor ? 1n : 0n)));
    }
  });

  it("is stable across repeated calls", () => {
    expect(allocateRemainder(999_999, 12)).toEqual(allocateRemainder(999_999, 12));
  });

  it("rejects impossible inputs", () => {
    expect(() => allocateRemainder(-1, 3)).toThrow();
    expect(() => allocateRemainder(10, 0)).toThrow();
    expect(() => allocateRemainder(10, -2)).toThrow();
    expect(() => allocateRemainder(1.5, 3)).toThrow();
  });
});

describe("computePlan — the 12-month exact-sum contract", () => {
  it("splits a 12-month plan so the postings sum exactly to the approved total", () => {
    // 1,000,001 rial does not divide by 12; the remainder must be
    // distributed, not lost and not rounded into a phantom posting.
    const plan = computePlan({
      frequency: "monthly",
      startDate: "2026-03-21", // 1405-01-01, the start of a Jalali year
      endDate: "2027-03-19", // through 1405-12
      approvedTotal: 1_000_001,
    });
    expect(plan.occurrences).toHaveLength(12);
    expect(plan.total).toBe(1_000_001);
    expect(plan.occurrences.reduce((sum, o) => sum + o.amount, 0)).toBe(1_000_001);
  });

  it("posts every monthly occurrence on the last day of its Jalali month", () => {
    const plan = computePlan({
      frequency: "monthly",
      startDate: "2026-03-21",
      endDate: null,
      approvedTotal: 1_200,
    });
    // فروردین ۱۴۰۵ ends 2026-04-20, not a 30-day Gregorian step from the start.
    expect(plan.occurrences[0].scheduledDate).toBe("2026-04-20");
    expect(plan.occurrences[0].fiscalPeriodLabel).toBe("1405-01");
    expect(plan.occurrences[1].scheduledDate).toBe("2026-05-21");
    expect(plan.occurrences[1].fiscalPeriodLabel).toBe("1405-02");
    expect(plan.occurrences[11].fiscalPeriodLabel).toBe("1405-12");
  });

  it("quarterly plans post once per three Jalali months", () => {
    const plan = computePlan({
      frequency: "quarterly",
      startDate: "2026-03-21",
      endDate: "2027-03-19",
      approvedTotal: 3_000,
    });
    expect(plan.occurrences).toHaveLength(4);
    expect(plan.occurrences.map((o) => o.fiscalPeriodLabel)).toEqual([
      "1405-03",
      "1405-06",
      "1405-09",
      "1405-12",
    ]);
    expect(plan.occurrences.reduce((sum, o) => sum + o.amount, 0)).toBe(3_000);
  });

  it("one_time plans a single posting for the whole approved total", () => {
    const plan = computePlan({
      frequency: "one_time",
      startDate: "2026-06-21",
      endDate: null,
      approvedTotal: 50_000,
    });
    expect(plan.occurrences).toEqual([
      {
        sequence: 1,
        scheduledDate: "2026-06-21",
        fiscalPeriodLabel: "1405-03",
        amount: 50_000,
        partial: false,
      },
    ]);
  });

  it("marks partial first and last periods without disturbing the total", () => {
    // Starts mid-month (10دهم فروردین), ends mid-month (20اردیبهشت): both
    // boundary periods are partial, and the total is still exact.
    const plan = computePlan({
      frequency: "monthly",
      startDate: "2026-03-30",
      endDate: "2026-05-10",
      approvedTotal: 101,
    });
    expect(plan.occurrences).toHaveLength(2);
    expect(plan.occurrences[0].partial).toBe(true);
    expect(plan.occurrences[1].partial).toBe(true);
    expect(plan.occurrences.reduce((sum, o) => sum + o.amount, 0)).toBe(101);
  });

  it("does not mark a full-period boundary as partial", () => {
    // Starts on the first day of the month and ends on the month's last day.
    const plan = computePlan({
      frequency: "monthly",
      startDate: "2026-03-21",
      endDate: "2026-04-20", // last day of 1405-01
      approvedTotal: 100,
    });
    expect(plan.occurrences).toHaveLength(1);
    expect(plan.occurrences[0].partial).toBe(false);
  });

  it("honours early termination: the plan stops at the end date, exactly", () => {
    // 1405-04 (تیر) ends 2026-07-22, past the end date, so its posting is
    // clamped to 2026-07-21 as a partial final period; 1405-05 begins after
    // the end date and is not planned. The total is still exact.
    const plan = computePlan({
      frequency: "monthly",
      startDate: "2026-03-21",
      endDate: "2026-07-21",
      approvedTotal: 1_000,
    });
    expect(plan.occurrences.map((o) => o.fiscalPeriodLabel)).toEqual([
      "1405-01",
      "1405-02",
      "1405-03",
      "1405-04",
    ]);
    expect(plan.occurrences[3].scheduledDate).toBe("2026-07-21");
    expect(plan.occurrences[3].partial).toBe(true);
    expect(plan.occurrences.reduce((sum, o) => sum + o.amount, 0)).toBe(1_000);
  });

  it("refuses a recurring plan whose end date falls before the start month ends", () => {
    expect(() =>
      computePlan({
        frequency: "monthly",
        startDate: "2026-03-21",
        endDate: "2026-03-25",
        approvedTotal: 100,
      }),
    ).toThrow(/تاریخ پایان/);
  });

  for (const [frequency, followingYear] of [["monthly", 1415], ["quarterly", 1435]] as const) {
    const planInput = {
      frequency,
      startDate: jalaliToIsoDate(1405, 1, 1),
      approvedTotal: 1_003,
    };
    const endYear = followingYear - 1;
    const capEndDate = jalaliToIsoDate(endYear, 12, jalaliMonthLength(endYear, 12));
    const beyondCapEndDate = jalaliToIsoDate(followingYear, 1, 1);

    it(`accepts exactly the cap for a ${frequency} plan`, () => {
      const input = { ...planInput, endDate: capEndDate };
      expect(planProblem(input)).toBe("");
      const plan = computePlan(input);
      expect(plan.occurrences).toHaveLength(ADJUSTMENT_PLAN_MAX_PERIODS);
      expect(plan.occurrences.at(-1)?.scheduledDate).toBe(capEndDate);
      expect(plan.occurrences.reduce((sum, occurrence) => sum + occurrence.amount, 0)).toBe(input.approvedTotal);
      expect(computePlan({ ...input, endDate: null })).toEqual(plan);
    });

    it(`rejects a ${frequency} plan one day past the cap`, () => {
      const input = { ...planInput, endDate: beyondCapEndDate };
      const problem = "بازهٔ برنامه نمی‌تواند بیش از ۱۲۰ دوره باشد.";
      expect(planProblem(input)).toBe(problem);
      expect(() => computePlan(input)).toThrow(problem);
      expect(() => computeFuturePlan({ ...input, recognizedTotal: 8, recognizedSequence: 1 })).toThrow(problem);
    });
  }

  it("labels fiscal periods from the Jalali calendar, not Gregorian months", () => {
    expect(fiscalPeriodLabelForDate("2026-03-21")).toBe("1405-01");
    expect(fiscalPeriodLabelForDate("2027-03-20")).toBe("1405-12");
    expect(fiscalPeriodLabelForDate("not-a-date")).toBeNull();
  });
});

describe("computeFuturePlan — prospective amendments", () => {
  it("re-allocates only what is left after the recognized postings", () => {
    // 1,000 approved; 300 recognized in sequences 1..2; the amended plan
    // must recognize the remaining 700 across the remaining periods.
    const future = computeFuturePlan({
      frequency: "monthly",
      startDate: "2026-03-21",
      endDate: "2027-03-19",
      approvedTotal: 1_000,
      recognizedTotal: 300,
      recognizedSequence: 2,
    });
    expect(future.occurrences.length).toBe(10);
    expect(future.occurrences[0].sequence).toBe(3);
    expect(future.total).toBe(700);
    expect(future.occurrences.reduce((sum, o) => sum + o.amount, 0)).toBe(700);
  });

  it("returns an empty plan once the approved total is fully recognized", () => {
    const future = computeFuturePlan({
      frequency: "monthly",
      startDate: "2026-03-21",
      endDate: "2027-03-19",
      approvedTotal: 500,
      recognizedTotal: 500,
      recognizedSequence: 1,
    });
    expect(future.occurrences).toEqual([]);
    expect(future.total).toBe(0);
  });
});

describe("the four adjustment types' line builders", () => {
  it("accrued expense: Dr expense / Cr accrued liability", () => {
    const lines = recognitionLines("accrued_expense", ACCOUNTS, 700);
    expect(lines).toEqual([
      { accountId: "acc-expense", debit: 700, credit: 0 },
      { accountId: "acc-liability", debit: 0, credit: 700 },
    ]);
  });

  it("accrued revenue: Dr accrued receivable / Cr revenue", () => {
    const lines = recognitionLines("accrued_revenue", ACCOUNTS, 700);
    expect(lines).toEqual([
      { accountId: "acc-asset", debit: 700, credit: 0 },
      { accountId: "acc-revenue", debit: 0, credit: 700 },
    ]);
  });

  it("prepaid expense: Dr expense / Cr prepaid asset", () => {
    const lines = recognitionLines("prepaid_expense", ACCOUNTS, 700);
    expect(lines).toEqual([
      { accountId: "acc-expense", debit: 700, credit: 0 },
      { accountId: "acc-asset", debit: 0, credit: 700 },
    ]);
  });

  it("deferred revenue: Dr deferred liability / Cr revenue", () => {
    const lines = recognitionLines("deferred_revenue", ACCOUNTS, 700);
    expect(lines).toEqual([
      { accountId: "acc-liability", debit: 700, credit: 0 },
      { accountId: "acc-revenue", debit: 0, credit: 700 },
    ]);
  });

  it("prepaid and deferred schedules post an initial payment/receipt entry", () => {
    expect(initialLines("prepaid_expense", ACCOUNTS, 5_000)).toEqual([
      { accountId: "acc-asset", debit: 5_000, credit: 0 },
      { accountId: "acc-payment", debit: 0, credit: 5_000 },
    ]);
    expect(initialLines("deferred_revenue", ACCOUNTS, 5_000)).toEqual([
      { accountId: "acc-payment", debit: 5_000, credit: 0 },
      { accountId: "acc-liability", debit: 0, credit: 5_000 },
    ]);
    // The accrued types have no initial posting.
    expect(initialLines("accrued_expense", ACCOUNTS, 5_000)).toEqual([]);
    expect(initialLines("accrued_revenue", ACCOUNTS, 5_000)).toEqual([]);
  });

  it("a reversal mirrors the recognition exactly, so the pair nets to zero", () => {
    // Without this symmetry a settlement would double-count the expense or
    // revenue the accrual stands in for.
    for (const type of ["accrued_expense", "accrued_revenue", "prepaid_expense", "deferred_revenue"] as const) {
      const recognition = recognitionLines(type, ACCOUNTS, 1_234);
      const reversal = reversalLines(type, ACCOUNTS, 1_234);
      expect(reversal).toHaveLength(recognition.length);
      for (let i = 0; i < recognition.length; i++) {
        expect(reversal[i].accountId).toBe(recognition[i].accountId);
        expect(reversal[i].debit).toBe(recognition[i].credit);
        expect(reversal[i].credit).toBe(recognition[i].debit);
      }
      const netDebit = recognition.reduce((s, l) => s + l.debit, 0) + reversal.reduce((s, l) => s + l.debit, 0);
      const netCredit = recognition.reduce((s, l) => s + l.credit, 0) + reversal.reduce((s, l) => s + l.credit, 0);
      expect(netDebit).toBe(netCredit);
    }
  });

  it("declares exactly the accounts each type requires", () => {
    expect(ADJUSTMENT_REQUIRED_ACCOUNTS.accrued_expense).toEqual(["expense", "liability"]);
    expect(ADJUSTMENT_REQUIRED_ACCOUNTS.accrued_revenue).toEqual(["asset", "revenue"]);
    expect(ADJUSTMENT_REQUIRED_ACCOUNTS.prepaid_expense).toEqual(["asset", "payment", "expense"]);
    expect(ADJUSTMENT_REQUIRED_ACCOUNTS.deferred_revenue).toEqual(["payment", "liability", "revenue"]);
  });
});

describe("periodAdjustmentProblem", () => {
  const base = {
    type: "accrued_expense",
    name: "تعدیل پایان ماه",
    frequency: "monthly" as const,
    startDate: "2026-03-21",
    approvedTotal: 1_000,
    accounts: ACCOUNTS,
  };

  it("rejects unsupported calendar endpoints before preview, including one-time and open-ended plans", () => {
    for (const frequency of ["one_time", "monthly", "quarterly"]) {
      for (const startDate of ["0001-01-01", "9999-12-31"]) {
        expect(periodAdjustmentProblem({ ...base, frequency, startDate })).toMatch(/شروع/);
      }
      expect(periodAdjustmentProblem({ ...base, frequency, endDate: "9999-12-31" })).toMatch(/پایان/);
    }
    expect(periodAdjustmentProblem({ ...base, startDate: "3798-05-01" })).toMatch(/تقویم/);
  });

  it("accepts a well-formed document", () => {
    expect(periodAdjustmentProblem(base)).toBe("");
  });

  it("rejects an unknown adjustment type", () => {
    expect(periodAdjustmentProblem({ ...base, type: "pension_funding" })).toMatch(/نوع تعدیل/);
  });

  it("rejects an empty or over-long name", () => {
    expect(periodAdjustmentProblem({ ...base, name: "  " })).toMatch(/نام برنامه/);
    expect(
      periodAdjustmentProblem({ ...base, name: "x".repeat(201) }),
    ).toMatch(/۲۰۰/);
  });

  it("rejects an invalid or reversed date range", () => {
    expect(periodAdjustmentProblem({ ...base, startDate: "2026-02-31" })).toMatch(/تاریخ شروع/);
    expect(
      periodAdjustmentProblem({ ...base, startDate: "2026-06-01", endDate: "2026-05-01" }),
    ).toMatch(/تاریخ پایان/);
  });

  it("rejects a non-positive or fractional approved total", () => {
    expect(periodAdjustmentProblem({ ...base, approvedTotal: 0 })).toMatch(/مجموع تصویب‌شده/);
    expect(periodAdjustmentProblem({ ...base, approvedTotal: 10.5 })).toMatch(/مجموع تصویب‌شده/);
  });

  it("rejects a missing account the type requires", () => {
    expect(
      periodAdjustmentProblem({ ...base, accounts: { expenseAccountId: "acc-expense" } }),
    ).toMatch(/حساب/);
  });

  it("names the missing account slot", () => {
    const problem = periodAdjustmentProblem({
      type: "prepaid_expense",
      name: "پیش‌پرداخت",
      frequency: "monthly",
      startDate: "2026-03-21",
      approvedTotal: 100,
      accounts: { assetAccountId: "a", paymentAccountId: "p" },
    });
    expect(problem).toMatch(/هزینه/);
  });
});

describe("schedule status transitions", () => {
  it("allows the documented lifecycle and nothing else", () => {
    expect(canTransitionAdjustmentSchedule("draft", "active")).toBe(true);
    expect(canTransitionAdjustmentSchedule("active", "paused")).toBe(true);
    expect(canTransitionAdjustmentSchedule("paused", "active")).toBe(true);
    expect(canTransitionAdjustmentSchedule("active", "completed")).toBe(true);
    expect(canTransitionAdjustmentSchedule("draft", "cancelled")).toBe(true);
    expect(canTransitionAdjustmentSchedule("completed", "active")).toBe(false);
    expect(canTransitionAdjustmentSchedule("cancelled", "active")).toBe(false);
    expect(canTransitionAdjustmentSchedule("draft", "paused")).toBe(false);
  });
});

describe("idempotency keys", () => {
  it("are deterministic per schedule and sequence", () => {
    expect(occurrenceIdempotencyKey("sched-1", 3)).toBe("period_adjustment:sched-1:3");
    expect(occurrenceIdempotencyKey("sched-1", 3)).toBe(occurrenceIdempotencyKey("sched-1", 3));
    expect(occurrenceIdempotencyKey("sched-1", 4)).not.toBe(occurrenceIdempotencyKey("sched-1", 3));
    expect(occurrenceIdempotencyKey("sched-1", 3)).not.toBe(occurrenceIdempotencyKey("sched-2", 3));
  });
});
