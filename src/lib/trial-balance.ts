/**
 * The trial balance's contract and its presentation rules — the pure half.
 *
 * Split out of `ledger-reports-service.ts` for one concrete reason: the screen
 * at `/accounting/trial-balance` needs these *types*, and that service touches
 * the database. A client component importing a DB module is a bundle bug
 * waiting for someone to drop the `type` keyword, so the shared vocabulary
 * lives here, with no I/O, and the service imports it rather than the reverse.
 *
 * What is here beyond types is the presentation filter: which rows a report
 * shows once the accountant has set a search, a type filter, an active/archived
 * filter and the zero-balance toggle. It is pure so the screen and the
 * CSV/Excel/PDF exporter cannot drift — an export that showed a different set
 * of accounts from the one on screen would be a different report.
 *
 * Every amount is a decimal Rial string. Comparisons are string comparisons and
 * arithmetic is `BigInt`: a balance above `Number.MAX_SAFE_INTEGER` must still
 * be exactly zero or exactly not.
 */
import type { AccountLevel, AccountType, NormalBalance } from "./coa-template";
import type { DimensionFilter } from "./accounting-dimensions";
import {
  rollupAccountMovements,
  type AccountMovementBuckets,
  type LedgerBalanceScope,
} from "./ledger-hierarchy";

export type { AccountLevel, AccountType, NormalBalance, LedgerBalanceScope };

/** What the report is asked for. Exactly one of the two shapes is valid. */
export interface TrialBalanceFilters {
  /**
   * Issue #868: restrict every figure to the lines carrying this dimension value
   * (or to the lines carrying none). Absent means the whole ledger.
   */
  dimension?: DimensionFilter | null;
  /**
   * Issue #1319: explicit balance scope. `direct` (the default) reports each
   * account's own postings only; `consolidated` makes a parent's figures its own
   * postings plus every descendant's, recursively. A leaf is identical in both.
   */
  scope?: LedgerBalanceScope;
  /** Optional branch and project restrictions (journal-entry header attribution). */
  locationId?: string;
  projectId?: string;
  /** Detailed view: everything posted before this date is the opening balance. */
  dateFrom?: string;
  /** Inclusive closing date, for both the detailed and the compact view. */
  dateTo?: string;
  /** Compact closing-only view; mutually exclusive with `dateFrom`/`dateTo`. */
  asOf?: string;
}

export interface TrialBalanceRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  /** False for an archived account, which still reports the postings it received. */
  isActive: boolean;
  parentId: string | null;
  parentCode: string | null;
  /** گروه / کل / معین / تفصیلی — the chart's own tier (migration 0056). */
  level: AccountLevel;
  hasChildren: boolean;
  isContra: boolean;
  /**
   * The side this account's balance is *expected* on: its type's normal side,
   * flipped for a contra account. A balance on the other side is not an error,
   * but it is worth naming — see `isAbnormalBalance`.
   */
  normalBalance: NormalBalance;
  /**
   * A non-zero closing balance on the unexpected side. Never hidden and never
   * sign-flipped: an asset in credit reports its amount in `closingCredit`.
   */
  isAbnormalBalance: boolean;
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
  /** Present only in consolidated mode: this account's own unmixed postings. */
  direct?: {
    openingDebit: string;
    openingCredit: string;
    periodDebit: string;
    periodCredit: string;
    closingDebit: string;
    closingCredit: string;
  };
}

export interface TrialBalanceTotals {
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
  /** Closing debit less closing credit; a signed decimal Rial string. */
  closingDifference: string;
}

export interface TrialBalanceReport {
  /** The dimension filter the figures were computed under, or null for the whole ledger. */
  dimension?: DimensionFilter | null;
  businessName: string;
  mode: "detailed" | "closing";
  /**
   * Issue #1319: which balance scope produced `accounts`. Absent on older
   * payloads means `direct`. `totals` is always the non-overlapping whole-ledger
   * set (direct postings); in consolidated mode it is the ledger total, never
   * the sum of overlapping rolled-up rows.
   */
  scope?: LedgerBalanceScope;
  /** Explains which row set `totals` sums, so a footer cannot be mistaken for a rolled-up sum. */
  totalsBasis?: "all-rows" | "direct-rows";
  /** Null in the compact as-of view, which has no period start. */
  periodFrom: string | null;
  periodTo: string;
  asOf: string | null;
  accounts: TrialBalanceRow[];
  totals: TrialBalanceTotals;
  /**
   * Whether the *displayed* closing columns meet. Deliberately not the same
   * question as `integrity.ledgerHealthy`: two corrupt entries can offset each
   * other and leave equal columns over an unhealthy book.
   */
  trialBalanceBalanced: boolean;
  /** Entries and lines inside this report's date, as opposed to the whole ledger. */
  activity: { entryCount: number; lineCount: number };
  /** Whole-ledger health, so a period report cannot hide a broken document. */
  integrity: {
    ledgerHealthy: boolean;
    entryCount: number;
    lineCount: number;
    unbalancedEntryCount: number;
    invalidEntryCount: number;
    /** Whole-ledger debit minus credit, as an exact Rial string. */
    balanceDifference: string;
  };
}

/**
 * Detailed shows opening / movement / closing; closing shows only the net
 * balance as of a date. Both are the same report at different depths, never
 * two different accounting semantics.
 */
export type TrialBalancePresentation = "detailed" | "closing";
export type TrialBalanceAccountStatus = "all" | "active" | "archived";

export interface TrialBalanceDisplayRow {
  id?: string;
  code: string;
  name: string;
  type: AccountType;
  level?: AccountLevel;
  isActive: boolean;
  parentId?: string | null;
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
  /**
   * In consolidated mode the displayed columns are rolled up; `direct` carries
   * this account's unmixed own postings so a footer can total a non-overlapping
   * set. Absent in direct mode (where the displayed figures already are direct).
   */
  direct?: {
    openingDebit: string;
    openingCredit: string;
    periodDebit: string;
    periodCredit: string;
    closingDebit: string;
    closingCredit: string;
  };
}

export interface TrialBalanceDisplayFilters {
  presentation: TrialBalancePresentation;
  search?: string;
  accountType?: AccountType | "all";
  accountStatus?: TrialBalanceAccountStatus;
  accountLevel?: AccountLevel | "all";
  includeZeroBalances?: boolean;
}

/** No floating-point conversion: zero detection stays exact for BIGINT amounts. */
export function isZeroTrialBalanceRow(
  row: TrialBalanceDisplayRow,
  presentation: TrialBalancePresentation,
): boolean {
  if (row.closingDebit !== "0" || row.closingCredit !== "0") return false;
  if (presentation === "closing") return true;
  return (
    row.openingDebit === "0" &&
    row.openingCredit === "0" &&
    row.periodDebit === "0" &&
    row.periodCredit === "0"
  );
}

/** Shared by the on-screen report and the CSV/Excel/PDF export. */
export function sumTrialBalanceRowsForFooter<T extends TrialBalanceDisplayRow>(
  rows: readonly T[],
  scope: LedgerBalanceScope = "direct",
): TrialBalanceTotals {
  const totals: TrialBalanceTotals = {
    openingDebit: "0",
    openingCredit: "0",
    periodDebit: "0",
    periodCredit: "0",
    closingDebit: "0",
    closingCredit: "0",
    closingDifference: "0",
  };
  const keys = [
    "openingDebit",
    "openingCredit",
    "periodDebit",
    "periodCredit",
    "closingDebit",
    "closingCredit",
  ] as const;
  // The footer always totals one non-overlapping canonical set: the direct
  // postings of each displayed account. In consolidated mode the displayed
  // columns are rolled up, so each row carries its own direct figures; summing
  // those never counts a descendant twice. In direct mode displayed == direct.
  for (const row of rows) {
    const direct = scope === "consolidated" ? row.direct ?? row : row;
    for (const key of keys) {
      totals[key] = (BigInt(totals[key]) + BigInt(direct[key])).toString();
    }
  }
  totals.closingDifference = (BigInt(totals.closingDebit) - BigInt(totals.closingCredit)).toString();
  return totals;
}
export function filterTrialBalanceRows<T extends TrialBalanceDisplayRow>(
  rows: readonly T[],
  filters: TrialBalanceDisplayFilters,
): T[] {
  const needle = filters.search?.trim().toLocaleLowerCase() ?? "";
  return rows.filter((row) => {
    if (filters.accountType && filters.accountType !== "all" && row.type !== filters.accountType) {
      return false;
    }
    if (filters.accountStatus === "active" && !row.isActive) return false;
    if (filters.accountStatus === "archived" && row.isActive) return false;
    if (filters.accountLevel && filters.accountLevel !== "all" && row.level !== filters.accountLevel) {
      return false;
    }
    if (!filters.includeZeroBalances && isZeroTrialBalanceRow(row, filters.presentation)) return false;
    if (needle && !`${row.code} ${row.name}`.toLocaleLowerCase().includes(needle)) return false;
    return true;
  });
}

export interface TrialBalanceRawFigures extends AccountMovementBuckets {
  rawClosingDebit: string;
  rawClosingCredit: string;
  matchedEntryCount: number;
}

/**
 * Direct per-account figures in, scoped figures out. `direct` is the identity
 * for the direct scope; `consolidated` adds every descendant's direct figures
 * to each ancestor's own (each descendant once). Mirrors the service's SQL
 * without touching the database, so scope semantics are unit-testable.
 */
export function rollupTrialBalanceFigures<T extends { id: string; parentId: string | null }>(
  accounts: readonly T[],
  direct: ReadonlyMap<string, TrialBalanceRawFigures>,
  scope: LedgerBalanceScope,
): Map<string, TrialBalanceRawFigures> {
  const movementInput = new Map<string, AccountMovementBuckets>();
  for (const account of accounts) {
    const figures = direct.get(account.id);
    if (figures) {
      movementInput.set(account.id, {
        openingDebit: figures.openingDebit,
        openingCredit: figures.openingCredit,
        periodDebit: figures.periodDebit,
        periodCredit: figures.periodCredit,
      });
    }
  }
  const rolledMovements = rollupAccountMovements(accounts, movementInput, scope);
  const zero: TrialBalanceRawFigures = {
    openingDebit: "0",
    openingCredit: "0",
    periodDebit: "0",
    periodCredit: "0",
    rawClosingDebit: "0",
    rawClosingCredit: "0",
    matchedEntryCount: 0,
  };
  if (scope === "direct") {
    const result = new Map<string, TrialBalanceRawFigures>();
    for (const account of accounts) result.set(account.id, direct.get(account.id) ?? zero);
    return result;
  }

  const childrenByParent = new Map<string, string[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const siblings = childrenByParent.get(account.parentId);
    if (siblings) siblings.push(account.id);
    else childrenByParent.set(account.parentId, [account.id]);
  }
  const memo = new Map<string, TrialBalanceRawFigures>();
  const visiting = new Set<string>();
  const compute = (id: string): TrialBalanceRawFigures => {
    const cached = memo.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return zero;
    visiting.add(id);
    const own = direct.get(id) ?? zero;
    const movement = rolledMovements.get(id) ?? zero;
    let rawClosingDebit = own.rawClosingDebit;
    let rawClosingCredit = own.rawClosingCredit;
    let matchedEntryCount = own.matchedEntryCount;
    for (const child of childrenByParent.get(id) ?? []) {
      const childFigures = compute(child);
      rawClosingDebit = (BigInt(rawClosingDebit) + BigInt(childFigures.rawClosingDebit)).toString();
      rawClosingCredit = (BigInt(rawClosingCredit) + BigInt(childFigures.rawClosingCredit)).toString();
      matchedEntryCount += childFigures.matchedEntryCount;
    }
    visiting.delete(id);
    const rolled: TrialBalanceRawFigures = {
      openingDebit: movement.openingDebit,
      openingCredit: movement.openingCredit,
      periodDebit: movement.periodDebit,
      periodCredit: movement.periodCredit,
      rawClosingDebit,
      rawClosingCredit,
      matchedEntryCount,
    };
    memo.set(id, rolled);
    return rolled;
  };
  for (const account of accounts) compute(account.id);
  return memo;
}
