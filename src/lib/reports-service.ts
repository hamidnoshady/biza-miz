/**
 * DB-touching reporting orchestration (not unit-tested directly, per repo
 * convention — pure logic lives in reports.ts and is what *.test.ts covers).
 */
import { randomUUID } from "node:crypto";
import { queryReportPage } from "./report-page-query";
import { query, getPool } from "./db";
import {
  buildFoodCostVariance,
  buildReportQuery,
  previousPeriodRange,
  REPORT_VIEWS,
  STANDARD_REPORTS,
  standardReportsFor,
  reportViewsFor,
  validateReportConfig,
  type FoodCostVariance,
  type FoodCostVarianceItemInput,
  type ReportConfig,
  type ChartType,
} from "./reports";
import { addDays } from "./rollup";
import { dimensionLinePredicate } from "./accounting-dimension-reports";
import type { DimensionFilter, DimensionKind } from "./accounting-dimensions";
import { isValidIsoDate } from "./iso-date";
import { isUuid } from "./uuid";
import {
  accountAncestorPath,
  accountSubtreeIds,
  accountSubtreeOrdered,
  effectiveAccountNormalBalance,
  rollupAccountMovements,
  signedMovement,
  type AccountMovementBuckets,
  type LedgerBalanceScope,
} from "./ledger-hierarchy";
import { reportScopeLocationId, type ReportScope } from "./report-scope";
import { notCarryForwardSnapshotSql } from "./carry-forward-exclusion";
import {
  costOfSalesCodesForIndustry,
  isNonCurrentCode,
  WELL_KNOWN_CODES,
  type AccountLevel,
  type AccountType,
  type NormalBalance,
} from "./coa-template";
import { getBusinessIndustry } from "./industry-guard";
import { classifyAccounts, isClearing, isUsableLiquidity } from "./account-classification";
import { ledgerSourceLabel } from "./ledger-source-labels";
import type { Role } from "./auth";
import type { Industry } from "./industries";

export interface ReportRow extends Record<string, unknown> {
  dim: string | null;
  value: string | number | null;
}

/**
 * Runs a validated custom (or standard) report config against its view. Throws
 * if invalid — call validateReportConfig first for a user-facing error.
 *
 * The scope is required and comes from `authorizedReportScope` (issue #819):
 * this function used to take an optional `locationId`, so a caller that forgot
 * to resolve one read every branch in the business. `buildReportQuery` now
 * refuses a missing scope as well, so the widening has nowhere left to hide.
 */
export async function runCustomReportQuery(
  businessId: string,
  config: ReportConfig,
  scope: ReportScope,
): Promise<ReportRow[]> {
  const { sql, params } = buildReportQuery(config, businessId, scope);
  const { rows } = await query<ReportRow>(sql, params);
  return rows;
}

export interface DateRangeFilters {
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Raw (unaggregated) rows from a standard report's backing view, for its table
 * display. Null-view reports (P&L, Balance Sheet) use their own dedicated
 * functions instead.
 *
 * Every one of these views exposes `location_id` (checked by
 * `report-scope.test.ts`, which reads the migrations), so the branch predicate
 * is always applicable — a row dump is one branch's trading regardless of which
 * report it came from. The scope is required for the same reason it is on
 * `runCustomReportQuery`.
 */
export async function runStandardReportRows(
  key: string,
  businessId: string,
  scope: ReportScope,
  filters: DateRangeFilters = {},
): Promise<Record<string, unknown>[]> {
  const def = STANDARD_REPORTS.find((r) => r.key === key);
  if (!def || !def.view) throw new Error(`no_table_view_for_report: ${key}`);
  const view = REPORT_VIEWS[def.view]!;

  const params: unknown[] = [businessId];
  const where = ["business_id = $1"];
  const locationId = reportScopeLocationId(scope);
  if (locationId) {
    params.push(locationId);
    where.push("location_id = $" + params.length);
  }
  if (view.dateColumn && filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`${view.dateColumn} >= $${params.length}`);
  }
  if (view.dateColumn && filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`${view.dateColumn} <= $${params.length}`);
  }
  const order = view.dateColumn ? `ORDER BY ${view.dateColumn} DESC` : "";
  const { rows } = await query(
    `SELECT * FROM ${def.view} WHERE ${where.join(" AND ")} ${order} LIMIT 1000`,
    params,
  );
  return rows;
}

interface LedgerAccountTotal extends Record<string, unknown> {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  debit: string;
  credit: string;
}

async function ledgerAccountTotals(
  businessId: string,
  accountTypes: string[],
  dateTo?: string,
  dateFrom?: string,
  locationId?: string,
): Promise<LedgerAccountTotal[]> {
  const params: unknown[] = [businessId, accountTypes];
  const where = ["business_id = $1", "account_type::text = ANY($2::text[])"];
  if (locationId) {
    params.push(locationId);
    where.push("location_id = $" + params.length);
  }
  if (dateFrom) {
    params.push(dateFrom);
    where.push(`entry_date >= $${params.length}`);
  }
  if (dateTo) {
    params.push(dateTo);
    where.push(`entry_date <= $${params.length}`);
  }
  const { rows } = await query<LedgerAccountTotal>(
    `SELECT account_id, account_code, account_name, account_type,
            sum(debit) AS debit, sum(credit) AS credit
       FROM v_ledger_by_account
      WHERE ${where.join(" AND ")}
      GROUP BY account_id, account_code, account_name, account_type
      ORDER BY account_code`,
    params,
  );
  return rows;
}

/** Debit − credit for a specific set of account codes over a period — used where a report needs one or two named accounts' totals rather than a whole account_type (ledgerAccountTotals above). */
async function ledgerAccountCodeTotals(
  businessId: string,
  codes: string[],
  dateFrom?: string,
  dateTo?: string,
  locationId?: string,
): Promise<Map<string, number>> {
  const params: unknown[] = [businessId, codes];
  const where = ["business_id = $1", "account_code = ANY($2::text[])"];
  if (locationId) {
    params.push(locationId);
    where.push("location_id = $" + params.length);
  }
  if (dateFrom) {
    params.push(dateFrom);
    where.push(`entry_date >= $${params.length}`);
  }
  if (dateTo) {
    params.push(dateTo);
    where.push(`entry_date <= $${params.length}`);
  }
  const { rows } = await query<{ account_code: string; debit: string; credit: string }>(
    `SELECT account_code, sum(debit) AS debit, sum(credit) AS credit
       FROM v_ledger_by_account
      WHERE ${where.join(" AND ")}
      GROUP BY account_code`,
    params,
  );
  return new Map(rows.map((r) => [r.account_code, Number(r.debit) - Number(r.credit)]));
}

export interface PnlLine {
  accountCode: string;
  accountName: string;
  amount: number;
}

export interface ProfitAndLoss {
  revenue: PnlLine[];
  expenses: PnlLine[];
  totalRevenue: number;
  totalExpenses: number;
  netIncome: number;
  /** Material cost + inventory shrinkage (COGS, waste, count/write-down losses) — cost of sales, not overhead. */
  costOfSales: number;
  /** totalRevenue - costOfSales. */
  grossProfit: number;
  /** Staff wages (salariesExpense), tracked apart from other overhead. */
  laborCost: number;
  /** costOfSales + laborCost — the standard F&B "prime cost" metric. */
  primeCost: number;
  /** totalExpenses - costOfSales - laborCost: rent, utilities, marketing, and everything else. */
  operatingExpenses: number;
}

/**
 * The branch this statement is read for, or the consolidated scope.
 *
 * These entry points used to take `locationId?: string` and simply omit the
 * predicate when it was absent — the same "undefined location widens the query"
 * shape the audit found in `buildReportQuery` (issue #819). They now require an
 * explicit `ReportScope`, and `reportScopeLocationId` is the runtime backstop,
 * so a caller cannot reach the ledger without having decided *whose* books it
 * is reading. The branch predicate itself stays where it belongs — a query
 * builder must not invent authorization.
 */

/** P&L for a date range, traced directly from the Phase 7 ledger (v_ledger_by_account, revenue/expense accounts only). */
export async function getProfitAndLoss(
  businessId: string,
  filters: DateRangeFilters = {},
  scope: ReportScope,
): Promise<ProfitAndLoss> {
  const locationId = reportScopeLocationId(scope);
  const [rows, industry] = await Promise.all([
    ledgerAccountTotals(businessId, ["revenue", "expense"], filters.dateTo, filters.dateFrom, locationId),
    getBusinessIndustry(businessId),
  ]);
  // Which expense codes are cost of sales depends on what the business sells —
  // a jeweller's COGS is 5110, not F&B's 5100. An unknown business falls back
  // to F&B, the same default every other industry lookup in the app uses.
  const costOfSalesCodes = new Set(costOfSalesCodesForIndustry(industry ?? "food_service"));
  const revenue: PnlLine[] = [];
  const expenses: PnlLine[] = [];
  for (const r of rows) {
    const debit = Number(r.debit);
    const credit = Number(r.credit);
    if (r.account_type === "revenue") {
      revenue.push({ accountCode: r.account_code, accountName: r.account_name, amount: credit - debit });
    } else {
      expenses.push({ accountCode: r.account_code, accountName: r.account_name, amount: debit - credit });
    }
  }
  const totalRevenue = revenue.reduce((s, l) => s + l.amount, 0);
  const totalExpenses = expenses.reduce((s, l) => s + l.amount, 0);
  const costOfSales = expenses
    .filter((l) => costOfSalesCodes.has(l.accountCode))
    .reduce((s, l) => s + l.amount, 0);
  const laborCost = expenses
    .filter((l) => l.accountCode === WELL_KNOWN_CODES.salariesExpense)
    .reduce((s, l) => s + l.amount, 0);
  return {
    revenue,
    expenses,
    totalRevenue,
    totalExpenses,
    netIncome: totalRevenue - totalExpenses,
    costOfSales,
    grossProfit: totalRevenue - costOfSales,
    laborCost,
    primeCost: costOfSales + laborCost,
    operatingExpenses: totalExpenses - costOfSales - laborCost,
  };
}

/**
 * Food-cost variance for a date range (#160 §4, closes the last of Wave 4's
 * three deliberate deferrals — see buildFoodCostVariance's doc comment in
 * reports.ts for what "theoretical" vs. "actual" mean here). Per-item
 * theoretical cost is read straight off order_item_inventory_snapshots — the
 * same frozen per-unit ingredient requirements deductForOrder itself
 * consumes from — priced at each ingredient's current avg_cost, so it never
 * has to re-derive a recipe (and its modifier deltas) from scratch. Actual
 * COGS/waste come straight from the ledger (v_ledger_by_account), matching
 * the P&L's own figures exactly.
 */
async function readFoodCostVariance(
  businessId: string,
  filters: DateRangeFilters = {},
  locationId?: string,
  page?: number,
) {
  const params: unknown[] = [businessId];
  const where = [
    "o.status = 'completed'",
    "oi.status != 'voided'",
    "o.location_id = oi.location_id",
    `l.business_id = $${params.length}`,
  ];
  if (locationId) {
    params.push(locationId);
    where.push(`oi.location_id = $${params.length}`);
  }
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`o.closed_at::date >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`o.closed_at::date <= $${params.length}`);
  }

  const result = await queryReportPage<{
    menu_item_id: string | null; menu_item_name: string | null; units_sold: string;
    revenue: string; theoretical_cost: string;
  }, { theoreticalCost: number }>(
    `WITH sales AS (SELECT oi.menu_item_id, COALESCE(mi.name, MAX(oi.name_snapshot)) AS menu_item_name,
            SUM(oi.quantity)::text AS units_sold, SUM(oi.unit_price * oi.quantity)::text AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id AND o.location_id = oi.location_id
       JOIN locations l ON l.id = oi.location_id
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id AND mi.location_id = oi.location_id
      WHERE ${where.join(" AND ")}
      GROUP BY oi.menu_item_id, mi.name), theoretical AS (SELECT s.source_menu_item_id AS menu_item_id,
            ROUND(SUM(s.required_quantity * oi.quantity * ii.avg_cost))::text AS theoretical_cost
       FROM order_item_inventory_snapshots s
       JOIN order_items oi ON oi.id = s.order_item_id
       JOIN orders o ON o.id = oi.order_id AND o.location_id = oi.location_id
       JOIN locations l ON l.id = oi.location_id
       JOIN inventory_items ii ON ii.id = s.inventory_item_id AND ii.location_id = oi.location_id
      WHERE ${where.join(" AND ")}
      GROUP BY s.source_menu_item_id)
     SELECT sales.*, coalesce(theoretical.theoretical_cost,'0') AS theoretical_cost
       FROM sales LEFT JOIN theoretical ON theoretical.menu_item_id IS NOT DISTINCT FROM sales.menu_item_id`,
    params,
    { page,
      orderBy: "(CASE WHEN revenue::numeric > 0 THEN theoretical_cost::double precision / revenue::double precision ELSE -1 END) DESC, menu_item_id NULLS LAST",
      summary: `jsonb_build_object('theoreticalCost', coalesce(sum(theoretical_cost::numeric),0))`,
    },
  );
  const items: FoodCostVarianceItemInput[] = result.rows.map((r) => ({
    menuItemId: r.menu_item_id, menuItemName: r.menu_item_name ?? "قلم حذف‌شده",
    unitsSold: Number(r.units_sold), theoreticalCost: Number(r.theoretical_cost), revenue: Number(r.revenue),
  }));

  const codeTotals = await ledgerAccountCodeTotals(
    businessId,
    [WELL_KNOWN_CODES.cogs, WELL_KNOWN_CODES.wasteExpense],
    filters.dateFrom,
    filters.dateTo,
    locationId,
  );

  return { pagination: result.pagination, report: buildFoodCostVariance(
    items,
    codeTotals.get(WELL_KNOWN_CODES.cogs) ?? 0,
    codeTotals.get(WELL_KNOWN_CODES.wasteExpense) ?? 0,
    result.summary,
  ) };
}

export async function getFoodCostVariance(
  businessId: string,
  filters: DateRangeFilters = {},
  scope: ReportScope,
): Promise<FoodCostVariance> {
  return (await readFoodCostVariance(businessId, filters, reportScopeLocationId(scope))).report;
}
export const getFoodCostVariancePage = (
  businessId: string,
  filters: DateRangeFilters,
  scope: ReportScope,
  page: number,
) => readFoodCostVariance(businessId, filters, reportScopeLocationId(scope), page);

export interface BalanceSheet {
  assets: PnlLine[];
  liabilities: PnlLine[];
  equity: PnlLine[];
  /** cumulative net income to date, folded into equity so the sheet balances without a period-close step. */
  retainedEarnings: number;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  balanced: boolean;
  /**
   * The جاری/غیرجاری split a classified balance sheet is read by — fixed assets
   * and borrowings apart from everything that turns over within the year. Sub-
   * totals only: `assets`/`liabilities` still list every line once, and
   * `currentAssets + nonCurrentAssets === totalAssets` by construction
   * (`isNonCurrentCode` partitions, it doesn't filter).
   */
  currentAssets: number;
  nonCurrentAssets: number;
  currentLiabilities: number;
  nonCurrentLiabilities: number;
}

/**
 * Balance Sheet as of a date, traced directly from the ledger. There's no
 * period-closing step in this system (Phase 7 never transfers revenue/
 * expense into an equity account), so retained earnings is computed here as
 * all-time net income up to asOfDate and folded into equity — otherwise
 * assets would never equal liabilities + equity. This always balances by
 * construction: every posted entry balances (ledger.ts), so trial balance
 * across ALL accounts sums to zero, i.e. assets - (liabilities + equity +
 * (revenue - expenses)) = 0 identically.
 */
export async function getBalanceSheet(
  businessId: string,
  asOfDate: string | undefined,
  scope: ReportScope,
): Promise<BalanceSheet> {
  const locationId = reportScopeLocationId(scope);
  const [balanceRows, incomeRows] = await Promise.all([
    ledgerAccountTotals(businessId, ["asset", "liability", "equity"], asOfDate, undefined, locationId),
    ledgerAccountTotals(businessId, ["revenue", "expense"], asOfDate, undefined, locationId),
  ]);

  const assets: PnlLine[] = [];
  const liabilities: PnlLine[] = [];
  const equity: PnlLine[] = [];
  for (const r of balanceRows) {
    const debit = Number(r.debit);
    const credit = Number(r.credit);
    if (r.account_type === "asset") assets.push({ accountCode: r.account_code, accountName: r.account_name, amount: debit - credit });
    else if (r.account_type === "liability") liabilities.push({ accountCode: r.account_code, accountName: r.account_name, amount: credit - debit });
    else equity.push({ accountCode: r.account_code, accountName: r.account_name, amount: credit - debit });
  }

  let retainedEarnings = 0;
  for (const r of incomeRows) {
    const debit = Number(r.debit);
    const credit = Number(r.credit);
    retainedEarnings += r.account_type === "revenue" ? credit - debit : -(debit - credit);
  }

  const totalAssets = assets.reduce((s, l) => s + l.amount, 0);
  const totalLiabilities = liabilities.reduce((s, l) => s + l.amount, 0);
  const totalEquity = equity.reduce((s, l) => s + l.amount, 0) + retainedEarnings;

  const sumWhere = (lines: PnlLine[], type: AccountType, nonCurrent: boolean) =>
    lines
      .filter((l) => isNonCurrentCode(type, l.accountCode) === nonCurrent)
      .reduce((s, l) => s + l.amount, 0);

  return {
    assets,
    liabilities,
    equity,
    retainedEarnings,
    totalAssets,
    totalLiabilities,
    totalEquity,
    balanced: totalAssets === totalLiabilities + totalEquity,
    currentAssets: sumWhere(assets, "asset", false),
    nonCurrentAssets: sumWhere(assets, "asset", true),
    currentLiabilities: sumWhere(liabilities, "liability", false),
    nonCurrentLiabilities: sumWhere(liabilities, "liability", true),
  };
}

// ---------------------------------------------------------------------------
// Cash flow (direct method, by posting source)
// ---------------------------------------------------------------------------

/**
 * "Cash and cash equivalents" for this statement are the accounts the shared
 * classifier (`account-classification.ts`) calls usable liquidity: صندوق، بانک
 * and تنخواه, including any custom sub-account under them — the same set the
 * Accounting overview totals, so the two cannot disagree (dashboard audit F02,
 * F10). Card/PSP money in transit (1120) and platform receivables (1230) are
 * *not* cash: a sale paid by card is a movement into clearing, and the cash
 * flow happens when the settlement reaches the bank. Their net change over
 * the period is disclosed separately as `clearingChange`.
 *
 * Each cash-touching entry is classified IAS 7-style by its counter-lines:
 * a non-current asset (15xx) → investing; equity or a non-current liability
 * (≥ 2500) → financing; anything else → operating. The source-type grouping is
 * kept inside each activity as the operational movement detail, labelled
 * through the canonical `ledgerSourceLabel` vocabulary.
 */
export type CashFlowActivity = "operating" | "investing" | "financing";

export const CASH_FLOW_ACTIVITY_LABELS: Record<CashFlowActivity, string> = {
  operating: "فعالیت‌های عملیاتی",
  investing: "فعالیت‌های سرمایه‌گذاری",
  financing: "فعالیت‌های تأمین مالی",
};

export interface CashFlowLine {
  sourceType: string;
  label: string;
  amount: number;
  activity: CashFlowActivity;
}

export interface CashFlowStatement {
  openingCash: number;
  closingCash: number;
  netChange: number;
  lines: CashFlowLine[];
  /** Net cash flow per IAS 7 activity. */
  activities: Record<CashFlowActivity, number>;
  /** Net change in settlement-in-transit (card/gateway clearing, platform receivables) over the period — not cash. */
  clearingChange: number;
  /** What "cash" means here, for the screen to print. */
  cashDefinition: string;
}

async function liquidityAccountIds(businessId: string): Promise<{ cash: string[]; clearing: string[] }> {
  const { rows } = await query<{ id: string; code: string; parent_id: string | null; type: AccountType }>(
    `SELECT id, code, parent_id, type FROM accounts WHERE business_id = $1`,
    [businessId],
  );
  const roles = classifyAccounts(rows.map((r) => ({ id: r.id, code: r.code, parentId: r.parent_id, type: r.type })));
  const cash: string[] = [];
  const clearing: string[] = [];
  for (const [id, role] of roles) {
    if (isUsableLiquidity(role)) cash.push(id);
    else if (isClearing(role)) clearing.push(id);
  }
  return { cash, clearing };
}

async function cashBalanceAsOf(
  businessId: string,
  cashAccountIds: string[],
  asOfDate?: string,
  locationId?: string,
): Promise<number> {
  if (cashAccountIds.length === 0) return 0;
  const params: unknown[] = [businessId, cashAccountIds];
  const where = ["je.business_id = $1", "jl.account_id = ANY($2::uuid[])", notCarryForwardSnapshotSql("je")];
  if (asOfDate) {
    params.push(asOfDate);
    where.push("je.entry_date <= $" + params.length);
  }
  if (locationId) {
    params.push(locationId);
    where.push("je.location_id = $" + params.length);
  }
  const { rows } = await query<{ debit: string; credit: string }>(
    "SELECT COALESCE(SUM(jl.debit), 0) AS debit, COALESCE(SUM(jl.credit), 0) AS credit " +
      "FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE " +
      where.join(" AND "),
    params,
  );
  return Number(rows[0].debit) - Number(rows[0].credit);
}

/**
 * Cash flow for a date range, direct method, by activity and posting source.
 * See the block comment above for what counts as cash and how an entry is
 * classified.
 */
export async function getCashFlow(
  businessId: string,
  filters: DateRangeFilters = {},
  scope: ReportScope,
): Promise<CashFlowStatement> {
  const locationId = reportScopeLocationId(scope);
  const cashDefinition = "صندوق، بانک و تنخواه (وجوه در راه کارت‌خوان و درگاه جزو نقد نیست)";
  const empty = { operating: 0, investing: 0, financing: 0 };
  const { cash: cashAccountIds, clearing: clearingAccountIds } = await liquidityAccountIds(businessId);
  if (cashAccountIds.length === 0) {
    return { openingCash: 0, closingCash: 0, netChange: 0, lines: [], activities: empty, clearingChange: 0, cashDefinition };
  }

  const params: unknown[] = [businessId, cashAccountIds];
  const where = ["je.business_id = $1", notCarryForwardSnapshotSql("je")];
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`je.entry_date >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`je.entry_date <= $${params.length}`);
  }
  if (locationId) {
    params.push(locationId);
    where.push("je.location_id = $" + params.length);
  }

  const clearingRange = async (): Promise<number> => {
    if (clearingAccountIds.length === 0) return 0;
    const [open, close] = await Promise.all([
      filters.dateFrom
        ? cashBalanceAsOf(businessId, clearingAccountIds, addDays(filters.dateFrom, -1), locationId)
        : Promise.resolve(0),
      cashBalanceAsOf(businessId, clearingAccountIds, filters.dateTo, locationId),
    ]);
    return close - open;
  };

  const [openingCash, closingCash, lineRows, clearingChange] = await Promise.all([
    filters.dateFrom
      ? cashBalanceAsOf(businessId, cashAccountIds, addDays(filters.dateFrom, -1), locationId)
      : Promise.resolve(0),
    cashBalanceAsOf(businessId, cashAccountIds, filters.dateTo, locationId),
    query<{ source_type: string | null; activity: CashFlowActivity; amount: string }>(
      `WITH per_entry AS (
         SELECT je.id, je.source_type,
                SUM(CASE WHEN jl.account_id = ANY($2::uuid[]) THEN jl.debit - jl.credit ELSE 0 END) AS cash_delta,
                bool_or(jl.account_id = ANY($2::uuid[])) AS touches_cash,
                bool_or(NOT (jl.account_id = ANY($2::uuid[])) AND a.type = 'asset'
                        AND COALESCE(substring(a.code from '^[0-9]+')::numeric, 0) BETWEEN 1500 AND 1599) AS investing,
                bool_or(NOT (jl.account_id = ANY($2::uuid[])) AND (a.type = 'equity'
                        OR (a.type = 'liability' AND COALESCE(substring(a.code from '^[0-9]+')::numeric, 0) >= 2500))) AS financing
           FROM journal_entries je
           JOIN journal_lines jl ON jl.entry_id = je.id
           JOIN accounts a ON a.id = jl.account_id
          WHERE ${where.join(" AND ")}
          GROUP BY je.id, je.source_type
       )
       SELECT source_type,
              CASE WHEN investing THEN 'investing' WHEN financing THEN 'financing' ELSE 'operating' END AS activity,
              SUM(cash_delta)::text AS amount
         FROM per_entry
        WHERE touches_cash
        GROUP BY 1, 2`,
      params,
    ),
    clearingRange(),
  ]);

  const activities = { ...empty };
  const lines: CashFlowLine[] = lineRows.rows
    .map((r) => {
      const sourceType = r.source_type ?? "manual";
      const amount = Number(r.amount);
      activities[r.activity] += amount;
      return { sourceType, label: ledgerSourceLabel(sourceType), amount, activity: r.activity };
    })
    .filter((line) => line.amount !== 0)
    .sort((a, b) => a.activity.localeCompare(b.activity) || b.amount - a.amount);

  return {
    openingCash,
    closingCash,
    netChange: closingCash - openingCash,
    lines,
    activities,
    clearingChange,
    cashDefinition,
  };
}

// ---------------------------------------------------------------------------
// VAT / tax reporting — output vs input VAT and the net payable position
// ---------------------------------------------------------------------------

async function vatAccountTotals(
  businessId: string,
  codes: string[],
  dateFrom?: string,
  dateTo?: string,
): Promise<Map<string, { debit: number; credit: number }>> {
  const params: unknown[] = [businessId, codes];
  const where = ["je.business_id = $1", "a.code = ANY($2::text[])", notCarryForwardSnapshotSql("je")];
  if (dateFrom) {
    params.push(dateFrom);
    where.push(`je.entry_date >= $${params.length}`);
  }
  if (dateTo) {
    params.push(dateTo);
    where.push(`je.entry_date <= $${params.length}`);
  }
  const { rows } = await query<{ code: string; debit: string; credit: string }>(
    `SELECT a.code, SUM(jl.debit) AS debit, SUM(jl.credit) AS credit
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
      WHERE ${where.join(" AND ")}
      GROUP BY a.code`,
    params,
  );
  return new Map(rows.map((r) => [r.code, { debit: Number(r.debit), credit: Number(r.credit) }]));
}

export interface VatReport {
  periodFrom: string | null;
  periodTo: string | null;
  /** Net movement on vatPayable in the period — VAT collected on sales, net of any credited back (e.g. sales returns). */
  outputVat: number;
  /** Net movement on vatReceivable in the period — VAT paid on purchases (posted on receipt from the supplier invoice, or by a manual entry). */
  inputVat: number;
  /** outputVat - inputVat: positive is owed to the tax authority for the period, negative is a refundable position. */
  netPayable: number;
  /** All-time balance of vatPayable as of periodTo (or today, if not given) — not reset by reporting a period. */
  vatPayableBalance: number;
  /** All-time balance of vatReceivable as of periodTo. */
  vatReceivableBalance: number;
}

/**
 * Output VAT has posted to vatPayable since Phase 7 (every order payment
 * credits it). Input VAT is debited to vatReceivable when a purchase is
 * received with its supplier invoice's VAT (audit F11: the purchase posting's
 * own leg, in the same entry as the goods), and a manual journal entry can
 * still post to it for anything bought outside «خرید». This report just reads
 * both control accounts' movements over a period and nets them — a
 * return-shaped summary, not a new posting path.
 *
 * This is intentionally a business-wide accounting read, like the trial
 * balance: VAT liability is held in the business's central ledger and the
 * endpoint/tool is gated by `ledger.view`, not `reports.view`. It must not be
 * given a branch filter merely because the operational reports are branch-scoped.
 */
export async function getVatReport(businessId: string, filters: DateRangeFilters = {}): Promise<VatReport> {
  const codes = [WELL_KNOWN_CODES.vatPayable, WELL_KNOWN_CODES.vatReceivable];
  const [period, cumulative] = await Promise.all([
    vatAccountTotals(businessId, codes, filters.dateFrom, filters.dateTo),
    vatAccountTotals(businessId, codes, undefined, filters.dateTo),
  ]);
  const payablePeriod = period.get(WELL_KNOWN_CODES.vatPayable) ?? { debit: 0, credit: 0 };
  const receivablePeriod = period.get(WELL_KNOWN_CODES.vatReceivable) ?? { debit: 0, credit: 0 };
  const payableCumulative = cumulative.get(WELL_KNOWN_CODES.vatPayable) ?? { debit: 0, credit: 0 };
  const receivableCumulative = cumulative.get(WELL_KNOWN_CODES.vatReceivable) ?? { debit: 0, credit: 0 };

  const outputVat = payablePeriod.credit - payablePeriod.debit;
  const inputVat = receivablePeriod.debit - receivablePeriod.credit;

  return {
    periodFrom: filters.dateFrom ?? null,
    periodTo: filters.dateTo ?? null,
    outputVat,
    inputVat,
    netPayable: outputVat - inputVat,
    vatPayableBalance: payableCumulative.credit - payableCumulative.debit,
    vatReceivableBalance: receivableCumulative.debit - receivableCumulative.credit,
  };
}

// ---------------------------------------------------------------------------
// Period comparison — "vs previous period", same shape as the statement itself
// ---------------------------------------------------------------------------

export interface Comparison<T> {
  current: T;
  /** null when the range is open-ended (no dateFrom) — there's no length to mirror for a previous period. */
  previous: T | null;
}

export async function getProfitAndLossComparison(
  businessId: string,
  filters: DateRangeFilters,
  scope: ReportScope,
): Promise<Comparison<ProfitAndLoss>> {
  const current = await getProfitAndLoss(businessId, filters, scope);
  if (!filters.dateFrom || !filters.dateTo) return { current, previous: null };
  const previous = await getProfitAndLoss(
    businessId,
    previousPeriodRange(filters.dateFrom, filters.dateTo),
    scope,
  );
  return { current, previous };
}

export async function getCashFlowComparison(
  businessId: string,
  filters: DateRangeFilters,
  scope: ReportScope,
): Promise<Comparison<CashFlowStatement>> {
  const current = await getCashFlow(businessId, filters, scope);
  if (!filters.dateFrom || !filters.dateTo) return { current, previous: null };
  const previous = await getCashFlow(
    businessId,
    previousPeriodRange(filters.dateFrom, filters.dateTo),
    scope,
  );
  return { current, previous };
}

/**
 * Balance Sheet comparison: a snapshot has no "length" to mirror, so instead
 * of guessing one, the caller supplies the earlier as-of date directly (e.g.
 * "same day last month", or a fiscal period's start).
 */
export async function getBalanceSheetComparison(
  businessId: string,
  asOfDate: string | undefined,
  previousAsOfDate: string | undefined,
  scope: ReportScope,
): Promise<Comparison<BalanceSheet>> {
  const current = await getBalanceSheet(businessId, asOfDate, scope);
  if (!previousAsOfDate) return { current, previous: null };
  const previous = await getBalanceSheet(businessId, previousAsOfDate, scope);
  return { current, previous };
}

// ---------------------------------------------------------------------------
// Drill-down — the journal entries behind one account's figure in a statement
// ---------------------------------------------------------------------------

export interface DrillDownLine {
  lineId: string;
  entryId: string;
  entryDate: string;
  memo: string | null;
  sourceType: string | null;
  sourceId: string | null;
  debit: string;
  credit: string;
}

export interface AccountDrillDownPage {
  lines: DrillDownLine[];
  totals: { debit: string; credit: string; signedBalance: string };
  totalLines: number;
  hasMore: boolean;
  nextOffset: number | null;
}

/**
 * Exact, paginated journal lines behind one account figure. Window aggregates
 * carry the full debit/credit sum on each fetched row, so even a large account
 * ledger can prove its displayed amount without loading every posting at once.
 */
export async function getAccountDrillDown(
  businessId: string,
  accountCode: string,
  filters: DateRangeFilters & { offset?: number; limit?: number; locationId?: string } = {},
): Promise<AccountDrillDownPage> {
  const params: unknown[] = [businessId, accountCode];
  const where = ["je.business_id = $1", "a.business_id = $1", "a.code = $2", notCarryForwardSnapshotSql("je")];
  if (filters.dateFrom) {
    params.push(filters.dateFrom);
    where.push(`je.entry_date >= $${params.length}`);
  }
  if (filters.dateTo) {
    params.push(filters.dateTo);
    where.push(`je.entry_date <= $${params.length}`);
  }
  // The reporting caller passes its authorized branch, so the postings behind a
  // statement figure are the same postings the figure was computed from. The
  // accounting caller (the trial-balance overlay) deliberately does not: it
  // reads the business's whole ledger, which is what a trial balance is.
  if (filters.locationId) {
    params.push(filters.locationId);
    where.push(`je.location_id = $${params.length}`);
  }
  const whereSql = where.join(" AND ");
  const { rows: summaryRows } = await query<{
    debit: string;
    credit: string;
    total_lines: string;
  }>(
    `SELECT COALESCE(SUM(jl.debit), 0)::text AS debit,
            COALESCE(SUM(jl.credit), 0)::text AS credit,
            COUNT(jl.id)::text AS total_lines
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
      WHERE ${whereSql}`,
    params,
  );
  const summary = summaryRows[0];
  const totalDebit = summary?.debit ?? "0";
  const totalCredit = summary?.credit ?? "0";
  const totalLines = Number(summary?.total_lines ?? 0);
  const offset = Number.isSafeInteger(filters.offset) && (filters.offset ?? 0) >= 0
    ? filters.offset!
    : 0;
  const limit = Number.isSafeInteger(filters.limit) && (filters.limit ?? 0) > 0
    ? Math.min(filters.limit!, 200)
    : 200;
  const pageParams = [...params, limit + 1, offset];
  const { rows } = await query<{
    line_id: string;
    entry_id: string;
    entry_date: string;
    memo: string | null;
    source_type: string | null;
    source_id: string | null;
    debit: string;
    credit: string;
  }>(
    `SELECT jl.id::text AS line_id, je.id AS entry_id, je.entry_date::text AS entry_date,
            je.memo, je.source_type, je.source_id, jl.debit::text, jl.credit::text
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
      WHERE ${whereSql}
      ORDER BY je.entry_date DESC, je.posted_at DESC, jl.id DESC
      LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
    pageParams,
  );
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    lines: page.map((row) => ({
      lineId: row.line_id,
      entryId: row.entry_id,
      entryDate: row.entry_date,
      memo: row.memo,
      sourceType: row.source_type,
      sourceId: row.source_id,
      debit: row.debit,
      credit: row.credit,
    })),
    totals: {
      debit: totalDebit,
      credit: totalCredit,
      signedBalance: (BigInt(totalDebit) - BigInt(totalCredit)).toString(),
    },
    totalLines,
    hasMore,
    nextOffset: hasMore ? offset + limit : null,
  };
}

// ---------------------------------------------------------------------------
// Account statement (دفتر معین / گردش حساب) — Phase 22 Wave 5, issue #160 §7.3
// ---------------------------------------------------------------------------

export interface AccountStatementFilters extends DateRangeFilters {
  /** Issue #1319: direct (default) or consolidated (self + all descendants). */
  scope?: LedgerBalanceScope;
  locationId?: string;
  projectId?: string;
  dimension?: DimensionFilter | null;
}

export interface AccountStatementCounterpart {
  accountId: string;
  code: string;
  name: string;
  debit: string;
  credit: string;
}

export interface AccountStatementDimension {
  kind: DimensionKind;
  valueId: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface AccountStatementLine {
  lineId: string;
  entryId: string;
  voucherNumber: string | null;
  voucherReference: string | null;
  date: string;
  postedAt: string;
  memo: string | null;
  sourceType: string | null;
  sourceId: string | null;
  accountId: string;
  accountCode: string;
  accountName: string;
  accountLevel: AccountLevel;
  /** Exact integer Rial as decimal strings — never JavaScript numbers. */
  debit: string;
  credit: string;
  /** Running balance after this line, signed per the selected account's effective normal side. */
  balance: string;
  counterparts: AccountStatementCounterpart[];
  party: { id: string; name: string; roles: string[] } | null;
  location: { id: string; name: string } | null;
  project: { id: string; name: string } | null;
  dimensions: AccountStatementDimension[];
  foreign: { currencyCode: string; exchangeRate: string | null; debit: string; credit: string } | null;
  financialAccount: { id: string; name: string; kind: string } | null;
}

export interface AccountStatementPathNode {
  id: string;
  code: string;
  name: string;
  level: AccountLevel;
  isActive: boolean;
}

export interface AccountStatementDescendant {
  id: string;
  code: string;
  name: string;
  level: AccountLevel;
  depth: number;
  isActive: boolean;
  isContra: boolean;
  normalBalance: NormalBalance;
  openingBalance: string;
  periodDebit: string;
  periodCredit: string;
  closingBalance: string;
}

export interface AccountStatementLinkedFinancialAccount {
  id: string;
  name: string;
  kind: string;
  isActive: boolean;
}

export interface AccountStatement {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  /** Effective normal side (a contra account mirrors its stored normal balance). */
  normalBalance: NormalBalance;
  isContra: boolean;
  level: AccountLevel;
  path: AccountStatementPathNode[];
  scope: LedgerBalanceScope;
  descendants: AccountStatementDescendant[];
  linkedFinancialAccounts: AccountStatementLinkedFinancialAccount[];
  /** Net movement before `dateFrom` (0 if `dateFrom` is omitted — the statement then covers all history). */
  openingBalance: string;
  periodDebit: string;
  periodCredit: string;
  lines: AccountStatementLine[];
  closingBalance: string;
}

interface StatementAccountRow extends Record<string, unknown> {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  parent_id: string | null;
  level: AccountLevel;
  is_active: boolean;
  is_contra: boolean;
  normal_balance: NormalBalance;
}

interface StatementLineSqlRow extends Record<string, unknown> {
  line_id: string;
  entry_id: string;
  entry_date: string;
  posted_at: string;
  voucher_number: string | null;
  voucher_reference: string | null;
  memo: string | null;
  source_type: string | null;
  source_id: string | null;
  account_id: string;
  account_code: string;
  account_name: string;
  account_level: AccountLevel;
  debit: string;
  credit: string;
  foreign_debit: string;
  foreign_credit: string;
  currency_code: string | null;
  exchange_rate: string | null;
  party_id: string | null;
  party_name: string | null;
  party_roles: string[] | null;
  location_id: string | null;
  location_name: string | null;
  project_id: string | null;
  project_name: string | null;
  financial_account_id: string | null;
  financial_account_name: string | null;
  financial_account_kind: string | null;
  cc_id: string | null;
  cc_code: string | null;
  cc_name: string | null;
  cc_active: boolean | null;
  pc_id: string | null;
  pc_code: string | null;
  pc_name: string | null;
  pc_active: boolean | null;
  dep_id: string | null;
  dep_code: string | null;
  dep_name: string | null;
  dep_active: boolean | null;
  det_id: string | null;
  det_code: string | null;
  det_name: string | null;
  det_active: boolean | null;
}

/**
 * One account's full ledger for a period — opening balance, every movement
 * chronologically with a running balance, closing balance — the standard
 * دفتر معین/گردش حساب presentation. `scope: "consolidated"` (issue #1319)
 * includes the selected account plus every descendant account recursively,
 * each posting counted once; `scope: "direct"` (the default) preserves the
 * historical per-account statement. `null` if the account doesn't exist or
 * isn't this business's.
 *
 * Every amount is an exact decimal Rial string from PostgreSQL BIGINT through
 * BigInt arithmetic — no `Number` conversion anywhere.
 */
export async function getAccountStatement(
  businessId: string,
  accountId: string,
  filters: AccountStatementFilters = {},
  /**
   * Issue #868 — the cost-centre account card: the same account, restricted to
   * the lines that carry one dimension value (or none). The opening balance is
   * restricted the same way, so the card's arithmetic still closes.
   */
  dimension: DimensionFilter | null = null,
): Promise<AccountStatement | null> {
  if (!isUuid(accountId)) return null;
  const scope: LedgerBalanceScope = filters.scope ?? "direct";
  if (scope !== "direct" && scope !== "consolidated") throw new Error("invalid_statement_scope");
  const effectiveDimension = filters.dimension ?? dimension ?? null;
  if (
    effectiveDimension &&
    effectiveDimension.valueId !== "unassigned" &&
    !isUuid(effectiveDimension.valueId)
  ) {
    throw new Error("invalid_statement_scope");
  }
  if (filters.dateFrom !== undefined && !isValidIsoDate(filters.dateFrom)) {
    throw new Error("invalid_statement_scope");
  }
  if (filters.dateTo !== undefined && !isValidIsoDate(filters.dateTo)) {
    throw new Error("invalid_statement_scope");
  }
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
    throw new Error("invalid_date_range");
  }
  if (filters.locationId) {
    if (!isUuid(filters.locationId)) throw new Error("invalid_statement_scope");
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM locations WHERE id = $1 AND business_id = $2`,
      [filters.locationId, businessId],
    );
    if (!rows[0]) throw new Error("invalid_location");
  }
  if (filters.projectId) {
    if (!isUuid(filters.projectId)) throw new Error("invalid_statement_scope");
    const { rows } = await query<{ id: string }>(
      `SELECT id FROM ai_projects WHERE id = $1 AND business_id = $2`,
      [filters.projectId, businessId],
    );
    if (!rows[0]) throw new Error("invalid_project");
  }

  const { rows: accountRows } = await query<StatementAccountRow>(
    `SELECT id, code, name, type::text AS type, parent_id, level::text AS level,
            is_active, is_contra, normal_balance::text AS normal_balance
       FROM accounts WHERE business_id = $1 ORDER BY code`,
    [businessId],
  );
  const account = accountRows.find((row) => row.id === accountId);
  if (!account) return null;
  const effectiveNormal = effectiveAccountNormalBalance(account.normal_balance, account.is_contra);
  const accountNodes = accountRows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    parentId: row.parent_id,
    level: row.level,
  }));
  const includedIds =
    scope === "consolidated"
      ? accountSubtreeIds(accountNodes, accountId)
      : new Set<string>([accountId]);
  const includedList = [...includedIds];

  const buildWhere = (
    params: unknown[],
    options: { opening?: boolean } = {},
  ): string[] => {
    params.push(businessId, includedList);
    const clauses = [
      "je.business_id = $1",
      "jl.account_id = ANY($2::uuid[])",
      notCarryForwardSnapshotSql("je"),
    ];
    const push = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };
    if (options.opening) {
      if (filters.dateFrom) clauses.push(`je.entry_date < ${push(filters.dateFrom)}::date`);
    } else {
      if (filters.dateFrom) clauses.push(`je.entry_date >= ${push(filters.dateFrom)}::date`);
      if (filters.dateTo) clauses.push(`je.entry_date <= ${push(filters.dateTo)}::date`);
    }
    clauses.push(
      dimensionLinePredicate(effectiveDimension, (value) => push(value)),
    );
    if (filters.locationId) clauses.push(`je.location_id = ${push(filters.locationId)}::uuid`);
    if (filters.projectId) clauses.push(`je.project_id = ${push(filters.projectId)}::uuid`);
    return clauses;
  };

  // Per-account direct buckets (opening + period) for the selected subtree.
  // The opening aggregate uses `entry_date < dateFrom`; the period aggregate
  // uses the inclusive date bounds — both share every other filter so opening,
  // movement and closing stay on one line set. `rollupAccountMovements` then
  // folds descendants in for the consolidated scope.
  const openingParams: unknown[] = [];
  const openingWhere = buildWhere(openingParams, { opening: true });
  const periodParams: unknown[] = [];
  const periodWhere = buildWhere(periodParams);

  const [openingAgg, periodAgg] = await Promise.all([
    filters.dateFrom
      ? query<{ account_id: string; debit: string; credit: string }>(
          `SELECT jl.account_id, COALESCE(SUM(jl.debit), 0)::text AS debit,
                  COALESCE(SUM(jl.credit), 0)::text AS credit
             FROM journal_lines jl
             JOIN journal_entries je ON je.id = jl.entry_id
            WHERE ${openingWhere.join(" AND ")}
            GROUP BY jl.account_id`,
          openingParams,
        )
      : Promise.resolve({ rows: [] as { account_id: string; debit: string; credit: string }[] }),
    query<{ account_id: string; debit: string; credit: string }>(
      `SELECT jl.account_id, COALESCE(SUM(jl.debit), 0)::text AS debit,
              COALESCE(SUM(jl.credit), 0)::text AS credit
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
        WHERE ${periodWhere.join(" AND ")}
        GROUP BY jl.account_id`,
      periodParams,
    ),
  ]);

  const directBuckets = new Map<string, AccountMovementBuckets>();
  for (const row of openingAgg.rows) {
    const existing = directBuckets.get(row.account_id) ?? {
      openingDebit: "0",
      openingCredit: "0",
      periodDebit: "0",
      periodCredit: "0",
    };
    existing.openingDebit = row.debit;
    existing.openingCredit = row.credit;
    directBuckets.set(row.account_id, existing);
  }
  for (const row of periodAgg.rows) {
    const existing = directBuckets.get(row.account_id) ?? {
      openingDebit: "0",
      openingCredit: "0",
      periodDebit: "0",
      periodCredit: "0",
    };
    existing.periodDebit = row.debit;
    existing.periodCredit = row.credit;
    directBuckets.set(row.account_id, existing);
  }
  const rolled = rollupAccountMovements(
    accountRows.map((row) => ({ id: row.id, parentId: row.parent_id })),
    directBuckets,
    scope,
  );
  const selectedBuckets = rolled.get(accountId) ?? {
    openingDebit: "0",
    openingCredit: "0",
    periodDebit: "0",
    periodCredit: "0",
  };
  const openingBalance = signedMovement(
    selectedBuckets.openingDebit,
    selectedBuckets.openingCredit,
    effectiveNormal,
  );
  const closingBalance = (
    BigInt(openingBalance) +
    BigInt(signedMovement(selectedBuckets.periodDebit, selectedBuckets.periodCredit, effectiveNormal))
  ).toString();

  const lineParams: unknown[] = [];
  const lineWhere = buildWhere(lineParams);
  const { rows } = await query<StatementLineSqlRow>(
    `SELECT jl.id::text AS line_id, je.id AS entry_id, je.entry_date::text AS entry_date,
            je.posted_at::text AS posted_at, je.voucher_number, je.voucher_reference,
            je.memo, je.source_type, je.source_id,
            jl.account_id, a.code AS account_code, a.name AS account_name, a.level::text AS account_level,
            jl.debit::text AS debit, jl.credit::text AS credit,
            jl.foreign_debit::text AS foreign_debit, jl.foreign_credit::text AS foreign_credit,
            je.currency_code, je.exchange_rate,
            jl.party_id, p.name AS party_name, p.roles AS party_roles,
            je.location_id, loc.name AS location_name,
            je.project_id, proj.name AS project_name,
            jl.financial_account_id, fa.name AS financial_account_name, fa.kind AS financial_account_kind,
            jl.cost_center_id AS cc_id, cc.code AS cc_code, cc.name AS cc_name, cc.is_active AS cc_active,
            jl.profit_center_id AS pc_id, pc.code AS pc_code, pc.name AS pc_name, pc.is_active AS pc_active,
            jl.department_id AS dep_id, dep.code AS dep_code, dep.name AS dep_name, dep.is_active AS dep_active,
            jl.detail_dimension_id AS det_id, det.code AS det_code, det.name AS det_name, det.is_active AS det_active
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       LEFT JOIN parties p ON p.id = jl.party_id AND p.business_id = $1
       LEFT JOIN locations loc ON loc.id = je.location_id AND loc.business_id = $1
       LEFT JOIN ai_projects proj ON proj.id = je.project_id AND proj.business_id = $1
       LEFT JOIN financial_accounts fa ON fa.id = jl.financial_account_id AND fa.business_id = $1
       LEFT JOIN accounting_dimension_values cc ON cc.id = jl.cost_center_id AND cc.business_id = $1
       LEFT JOIN accounting_dimension_values pc ON pc.id = jl.profit_center_id AND pc.business_id = $1
       LEFT JOIN accounting_dimension_values dep ON dep.id = jl.department_id AND dep.business_id = $1
       LEFT JOIN accounting_dimension_values det ON det.id = jl.detail_dimension_id AND det.business_id = $1
      WHERE ${lineWhere.join(" AND ")}
      ORDER BY je.entry_date ASC, je.posted_at ASC, jl.id ASC`,
    lineParams,
  );

  // Counterpart accounts for every entry appearing in the statement, aggregated
  // per account — multi-line / multi-counterpart vouchers are the norm, never
  // an assumption of exactly one opposite line. The current line's own account
  // is removed when the line is built, so sibling accounts inside a consolidated
  // parent still show as counterparts.
  const entryIds = [...new Set(rows.map((row) => row.entry_id))];
  const counterpartsByEntry = new Map<string, AccountStatementCounterpart[]>();
  if (entryIds.length > 0) {
    const { rows: counterpartRows } = await query<{
      entry_id: string;
      account_id: string;
      code: string;
      name: string;
      debit: string;
      credit: string;
    }>(
      `SELECT jl.entry_id, a.id AS account_id, a.code, a.name,
              COALESCE(SUM(jl.debit), 0)::text AS debit,
              COALESCE(SUM(jl.credit), 0)::text AS credit
         FROM journal_lines jl
         JOIN accounts a ON a.id = jl.account_id
        WHERE jl.entry_id = ANY($1::uuid[])
        GROUP BY jl.entry_id, a.id, a.code, a.name
        ORDER BY a.code`,
      [entryIds],
    );
    for (const row of counterpartRows) {
      const list = counterpartsByEntry.get(row.entry_id) ?? [];
      list.push({
        accountId: row.account_id,
        code: row.code,
        name: row.name,
        debit: row.debit,
        credit: row.credit,
      });
      counterpartsByEntry.set(row.entry_id, list);
    }
  }

  let running = BigInt(openingBalance);
  const sign = effectiveNormal === "debit" ? 1n : -1n;
  const lines: AccountStatementLine[] = rows.map((row) => {
    running += (BigInt(row.debit) - BigInt(row.credit)) * sign;
    const dimensionDefs: Array<{
      kind: DimensionKind;
      id: string | null;
      code: string | null;
      name: string | null;
      active: boolean | null;
    }> = [
      { kind: "cost_center", id: row.cc_id, code: row.cc_code, name: row.cc_name, active: row.cc_active },
      { kind: "profit_center", id: row.pc_id, code: row.pc_code, name: row.pc_name, active: row.pc_active },
      { kind: "department", id: row.dep_id, code: row.dep_code, name: row.dep_name, active: row.dep_active },
      { kind: "detail", id: row.det_id, code: row.det_code, name: row.det_name, active: row.det_active },
    ];
    const dimensions: AccountStatementDimension[] = dimensionDefs
      .filter((def): def is typeof def & { id: string; code: string; name: string } =>
        Boolean(def.id && def.code && def.name))
      .map((def) => ({
        kind: def.kind,
        valueId: def.id,
        code: def.code,
        name: def.name,
        isActive: def.active !== false,
      }));
    return {
      lineId: row.line_id,
      entryId: row.entry_id,
      voucherNumber: row.voucher_number,
      voucherReference: row.voucher_reference,
      date: row.entry_date,
      postedAt: row.posted_at,
      memo: row.memo,
      sourceType: row.source_type,
      sourceId: row.source_id,
      accountId: row.account_id,
      accountCode: row.account_code,
      accountName: row.account_name,
      accountLevel: row.account_level,
      debit: row.debit,
      credit: row.credit,
      balance: running.toString(),
      counterparts: (counterpartsByEntry.get(row.entry_id) ?? []).filter(
        (counterpart) => counterpart.accountId !== row.account_id,
      ),
      party:
        row.party_id && row.party_name
          ? {
              id: row.party_id,
              name: row.party_name,
              roles: Array.isArray(row.party_roles) ? row.party_roles : [],
            }
          : null,
      location:
        row.location_id && row.location_name
          ? { id: row.location_id, name: row.location_name }
          : null,
      project:
        row.project_id && row.project_name
          ? { id: row.project_id, name: row.project_name }
          : null,
      dimensions,
      foreign: row.currency_code
        ? {
            currencyCode: row.currency_code,
            exchangeRate: row.exchange_rate,
            debit: row.foreign_debit,
            credit: row.foreign_credit,
          }
        : null,
      financialAccount:
        row.financial_account_id && row.financial_account_name
          ? {
              id: row.financial_account_id,
              name: row.financial_account_name,
              kind: row.financial_account_kind ?? "",
            }
          : null,
    };
  });

  const pathNodes = accountAncestorPath(accountNodes, accountId);
  const path: AccountStatementPathNode[] = pathNodes.map((node) => {
    const meta = accountRows.find((row) => row.id === node.id)!;
    return {
      id: node.id,
      code: node.code,
      name: node.name,
      level: node.level!,
      isActive: meta.is_active,
    };
  });

  const descendants: AccountStatementDescendant[] =
    scope === "consolidated"
      ? accountSubtreeOrdered(accountNodes, accountId)
          .slice(1)
          .map(({ account: node, depth }) => {
            const meta = accountRows.find((row) => row.id === node.id)!;
            const normal = effectiveAccountNormalBalance(meta.normal_balance, meta.is_contra);
            const buckets = rolled.get(node.id) ?? {
              openingDebit: "0",
              openingCredit: "0",
              periodDebit: "0",
              periodCredit: "0",
            };
            const opening = signedMovement(buckets.openingDebit, buckets.openingCredit, normal);
            const closing = (
              BigInt(opening) + BigInt(signedMovement(buckets.periodDebit, buckets.periodCredit, normal))
            ).toString();
            return {
              id: node.id,
              code: node.code,
              name: node.name,
              level: meta.level,
              depth,
              isActive: meta.is_active,
              isContra: meta.is_contra,
              normalBalance: normal,
              openingBalance: opening,
              periodDebit: buckets.periodDebit,
              periodCredit: buckets.periodCredit,
              closingBalance: closing,
            };
          })
      : [];

  const { rows: linkedRows } = await query<{
    id: string;
    name: string;
    kind: string;
    is_active: boolean;
  }>(
    `SELECT id, name, kind, is_active
       FROM financial_accounts
      WHERE business_id = $1 AND gl_account_id = $2
      ORDER BY name`,
    [businessId, accountId],
  );

  return {
    accountId,
    accountCode: account.code,
    accountName: account.name,
    accountType: account.type,
    normalBalance: effectiveNormal,
    isContra: account.is_contra,
    level: account.level,
    path,
    scope,
    descendants,
    linkedFinancialAccounts: linkedRows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      isActive: row.is_active,
    })),
    openingBalance,
    periodDebit: selectedBuckets.periodDebit,
    periodCredit: selectedBuckets.periodCredit,
    lines,
    closingBalance,
  };
}

interface SavedReportRow extends Record<string, unknown> {
  id: string;
  business_id: string;
  created_by: string | null;
  name: string;
  /** Optional free text saying what the report is for (issue #819, Step 8). */
  description: string | null;
  config: ReportConfig;
  is_standard: boolean;
  standard_key: string | null;
  /** Bumped by every edit, so a shared report says whether it changed. */
  version: number;
  created_at: string;
  updated_at: string;
}

export async function listSavedReports(businessId: string): Promise<SavedReportRow[]> {
  const { rows } = await query<SavedReportRow>(
    "SELECT * FROM saved_reports WHERE business_id = $1 ORDER BY is_standard DESC, created_at",
    [businessId],
  );
  return rows;
}

export async function getSavedReport(businessId: string, id: string): Promise<SavedReportRow | null> {
  const { rows } = await query<SavedReportRow>(
    "SELECT * FROM saved_reports WHERE id = $1 AND business_id = $2",
    [id, businessId],
  );
  return rows[0] ?? null;
}

export async function createSavedReport(
  businessId: string,
  createdBy: string | null,
  name: string,
  config: ReportConfig,
  description?: string | null,
): Promise<string> {
  const { rows } = await query<{ id: string }>(
    `INSERT INTO saved_reports (business_id, created_by, name, description, config)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [businessId, createdBy, name, description?.trim() || null, JSON.stringify(config)],
  );
  return rows[0].id;
}

/**
 * Edits a saved report. Every accepted patch bumps `version` (migration 0212):
 * the row is a shared definition, and "has it changed since I ran it" is only
 * answerable if edits are counted — including a rename or a description change,
 * which are exactly the edits a reader notices.
 */
export async function updateSavedReport(
  businessId: string,
  id: string,
  patch: { name?: string; description?: string | null; config?: ReportConfig },
): Promise<boolean> {
  const fields: string[] = [];
  const values: unknown[] = [id, businessId];
  if (patch.name !== undefined) {
    values.push(patch.name);
    fields.push(`name = $${values.length}`);
  }
  if (patch.description !== undefined) {
    // An explicit empty string clears it, matching how the builder's input
    // reports "the field is empty" rather than "the field was not sent".
    values.push(patch.description?.trim() || null);
    fields.push(`description = $${values.length}`);
  }
  if (patch.config !== undefined) {
    values.push(JSON.stringify(patch.config));
    fields.push(`config = $${values.length}`);
  }
  if (fields.length === 0) return false;
  fields.push("version = version + 1");
  fields.push("updated_at = now()");
  const { rowCount } = await query(
    `UPDATE saved_reports SET ${fields.join(", ")} WHERE id = $1 AND business_id = $2 AND is_standard = false`,
    values,
  );
  return (rowCount ?? 0) > 0;
}

export async function deleteSavedReport(businessId: string, id: string): Promise<boolean> {
  const { rowCount } = await query(
    "DELETE FROM saved_reports WHERE id = $1 AND business_id = $2 AND is_standard = false",
    [id, businessId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Which of `ids` name a saved report of this business.
 *
 * Used by the widgets route to check client-supplied report ids before it
 * stores a layout (issue #819): an id from another tenant (or a deleted one)
 * would otherwise be written into `dashboard_widgets` and render as a widget
 * nobody can open — and a dashboard layout is written from the browser, so the
 * ids are caller input, not facts.
 */
export interface SavedReportIdsInBusiness {
  /** IDs that exist in this tenant; caller-supplied IDs are not ownership facts. */
  owned: Set<string>;
  /** Owned IDs that still satisfy this business's trade and current engine schema. */
  applicable: Set<string>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function savedReportIdsInBusiness(
  businessId: string,
  ids: string[],
): Promise<SavedReportIdsInBusiness> {
  // Never pass arbitrary strings through `::uuid[]`: invalid client input must
  // be a 400, not a Postgres cast error turned into a 500.
  const unique = [...new Set(ids)].filter((id) => UUID_RE.test(id));
  if (unique.length === 0) return { owned: new Set(), applicable: new Set() };
  const [industry, result] = await Promise.all([
    getBusinessIndustry(businessId),
    query<{ id: string; config: ReportConfig; standard_key: string | null }>(
      "SELECT id, config, standard_key FROM saved_reports WHERE business_id = $1 AND id = ANY($2::uuid[])",
      [businessId, unique],
    ),
  ]);
  const offeredStandardKeys = new Set(standardReportsFor(industry).map((report) => report.key));
  const offeredViewKeys = new Set(reportViewsFor(industry).map(({ key }) => key));
  const owned = new Set(result.rows.map((row) => row.id));
  const applicable = new Set(
    result.rows
      .filter((row) => savedReportApplicability(row, offeredStandardKeys, offeredViewKeys).applicable)
      .map((row) => row.id),
  );
  return { owned, applicable };
}

/**
 * Idempotently materializes the pre-built report library as saved_reports rows
 * for a business, so they can be pinned to a dashboard like any custom report.
 * Safe to call repeatedly (upsert on standard_key).
 *
 * Only the reports this business's trade actually has: seeding all of them gave
 * a jewellery shop pinnable «چرخش میزها» and «گزارش ضایعات» tiles that could
 * only ever draw an empty chart. Rows seeded before this narrowing are left
 * alone rather than deleted — a `dashboard_widgets` row references them, and
 * silently removing a tile an owner arranged is worse than an empty one they
 * can remove themselves.
 */
export async function ensureStandardSavedReports(businessId: string): Promise<Map<string, string>> {
  const industry = await getBusinessIndustry(businessId);
  const withCharts = standardReportsFor(industry).filter((r) => r.defaultChart);
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    for (const report of withCharts) {
      await client.query(
        `INSERT INTO saved_reports (business_id, name, config, is_standard, standard_key)
         VALUES ($1, $2, $3, true, $4)
         ON CONFLICT (business_id, standard_key) WHERE standard_key IS NOT NULL
         DO UPDATE SET config = EXCLUDED.config, name = EXCLUDED.name`,
        [businessId, report.label, JSON.stringify(report.defaultChart!.config), report.key],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  const offeredKeys = new Set(withCharts.map((report) => report.key));
  const { rows } = await query<{ standard_key: string; id: string }>(
    "SELECT standard_key, id FROM saved_reports WHERE business_id = $1 AND standard_key IS NOT NULL",
    [businessId],
  );
  // Old standard rows remain because existing dashboard_widgets may reference
  // them, but they are not candidates for this trade's current default layout.
  return new Map(rows.filter((r) => offeredKeys.has(r.standard_key)).map((r) => [r.standard_key, r.id]));
}

export function standardChartType(key: string): ChartType | null {
  return STANDARD_REPORTS.find((r) => r.key === key)?.defaultChart?.chartType ?? null;
}

export interface DashboardWidgetRow extends Record<string, unknown> {
  id: string;
  saved_report_id: string;
  chart_type: ChartType;
  title: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  report_name: string;
  report_config: ReportConfig;
  standard_key: string | null;
  /** Set by the dashboard read: whether this report still means something for the business's trade. */
  applicable?: boolean;
  applicable_reason?: "standard_report_not_in_trade" | "unknown_view";
}

export type DashboardLayoutName = "personal" | "role-default";

/** The exact source shown to the client and the exact scope it intends to replace. */
export interface DashboardWidgetPrecondition {
  source: { scope: DashboardLayoutName; revision: string };
  target: { scope: DashboardLayoutName; revision: string | null };
}

export interface DashboardWidgetsResult {
  /** The layout actually rendered: personal, or the role default being inherited. */
  scope: DashboardLayoutName;
  widgets: DashboardWidgetRow[];
  /** Both revision domains are explicit; an inherited view has a role source and no personal target yet. */
  precondition: DashboardWidgetPrecondition;
}

type DashboardWidgetTarget = { userId: string; role: Role } | { role: Role };
type WidgetDbClient = import("pg").PoolClient;
type WidgetLayoutState = { revision: string } | null;
type WidgetLayoutSnapshot = {
  exists: boolean;
  revision: string | null;
  widgets: DashboardWidgetRow[];
};

/**
 * Whether a pinned report still says something about this business.
 *
 * A widget stores a `saved_reports` row, and that row can stop being usable for
 * reasons nobody deleted it for (issue #819):
 *
 *  - a **standard** report the trade no longer has. `ensureStandardSavedReports`
 *    seeds only the current trade's reports and deliberately keeps rows seeded
 *    before a business changed trade, because a `dashboard_widgets` row
 *    references them and silently removing a tile an owner arranged is worse
 *    than an empty one;
 *  - a **custom** report saved against a view the engine has since retired, or a
 *    metric/dimension pair that no longer exists in `REPORT_VIEWS`.
 *
 * Either way the tile used to render as a chart of zeros, which reads as "this
 * branch sold nothing" rather than "this report is obsolete". The grid says
 * which it is instead, and the member can remove it deliberately.
 */
export function savedReportApplicability(
  report: { config?: ReportConfig | null; report_config?: ReportConfig | null; standard_key: string | null },
  offeredStandardKeys: ReadonlySet<string>,
  offeredViewKeys: ReadonlySet<string>,
): { applicable: true } | { applicable: false; applicable_reason: "standard_report_not_in_trade" | "unknown_view" } {
  if (report.standard_key && !offeredStandardKeys.has(report.standard_key)) {
    return { applicable: false, applicable_reason: "standard_report_not_in_trade" };
  }
  const config = report.config ?? report.report_config ?? null;
  const view = config && Object.hasOwn(REPORT_VIEWS, config.view) ? REPORT_VIEWS[config.view] : undefined;
  if (!config || !view || !offeredViewKeys.has(config.view) || validateReportConfig(config).length > 0) {
    return { applicable: false, applicable_reason: "unknown_view" };
  }
  return { applicable: true };
}

function layoutName(target: DashboardWidgetTarget): DashboardLayoutName {
  return "userId" in target ? "personal" : "role-default";
}

function layoutScopeWhere(target: DashboardWidgetTarget, alias = ""): string {
  return "userId" in target ? `${alias}user_id = $2` : `${alias}role = $2`;
}

function layoutScopeValue(target: DashboardWidgetTarget): string {
  return "userId" in target ? target.userId : target.role;
}

/** A layout's state row is the source of truth, including when it has zero widgets. */
async function widgetLayoutState(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
  lock = false,
): Promise<WidgetLayoutState> {
  const { rows } = await client.query<{ revision: string }>(
    `SELECT revision::text AS revision
       FROM dashboard_widget_layout_state
      WHERE business_id = $1 AND ${layoutScopeWhere(target)}${lock ? " FOR UPDATE" : ""}`,
    [businessId, layoutScopeValue(target)],
  );
  return rows[0] ?? null;
}

async function widgetRowsForTarget(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
  lock = false,
): Promise<DashboardWidgetRow[]> {
  const { rows } = await client.query<DashboardWidgetRow>(
    `SELECT dw.id, dw.saved_report_id, dw.chart_type, dw.title, dw.x, dw.y, dw.w, dw.h,
            sr.name AS report_name, sr.config AS report_config, sr.standard_key
       FROM dashboard_widgets dw
       JOIN saved_reports sr ON sr.id = dw.saved_report_id AND sr.business_id = dw.business_id
      WHERE dw.business_id = $1 AND ${layoutScopeWhere(target, "dw.")}
      ORDER BY dw.y, dw.x, dw.id${lock ? " FOR UPDATE OF dw" : ""}`,
    [businessId, layoutScopeValue(target)],
  );
  return rows;
}

/**
 * A consistent read of a user's inherited-or-personal layout. The repeatable
 * read snapshot keeps the widget rows and their separately stored revisions in
 * agreement even if a write commits while the GET is being assembled.
 */
export async function getDashboardWidgets(
  businessId: string,
  userId: string,
  role: Role,
): Promise<DashboardWidgetsResult> {
  const personalTarget: DashboardWidgetTarget = { userId, role };

  // Role defaults are seeded lazily; personal layouts remain absent until a
  // member edits or pins. A non-empty row set without state is a legacy layout,
  // not an inheritance signal, so adopt it under the same per-user lock.
  if (role === "owner") await seedOwnerDashboardDefaults(businessId);
  else await ensureWidgetLayoutState(businessId, { role });
  await adoptLegacyPersonalWidgetLayout(businessId, personalTarget);

  const industry = await getBusinessIndustry(businessId);
  const offeredStandardKeys = new Set(standardReportsFor(industry).map((report) => report.key));
  const offeredViewKeys = new Set(reportViewsFor(industry).map(({ key }) => key));
  const snapshots = await readUserLayoutSnapshots(businessId, personalTarget, { role });
  const personal = snapshots.personal;
  const inherited = snapshots.role;

  if (personal.exists) {
    return {
      scope: "personal",
      widgets: annotateDashboardWidgets(personal.widgets, offeredStandardKeys, offeredViewKeys),
      precondition: {
        source: { scope: "personal", revision: personal.revision! },
        target: { scope: "personal", revision: personal.revision! },
      },
    };
  }

  return {
    scope: "role-default",
    widgets: annotateDashboardWidgets(inherited.widgets, offeredStandardKeys, offeredViewKeys),
    precondition: {
      source: { scope: "role-default", revision: inherited.revision! },
      target: { scope: "personal", revision: null },
    },
  };
}

/** Read the explicit role-default layout for its permission-checked manager. */
export async function getRoleDashboardWidgets(
  businessId: string,
  role: Role,
): Promise<DashboardWidgetsResult> {
  if (role === "owner") await seedOwnerDashboardDefaults(businessId);
  else await ensureWidgetLayoutState(businessId, { role });

  const industry = await getBusinessIndustry(businessId);
  const offeredStandardKeys = new Set(standardReportsFor(industry).map((report) => report.key));
  const offeredViewKeys = new Set(reportViewsFor(industry).map(({ key }) => key));
  const snapshot = await readLayoutSnapshot(businessId, { role });
  if (snapshot.revision === null) throw new Error("role_dashboard_layout_state_missing");

  return {
    scope: "role-default",
    widgets: annotateDashboardWidgets(snapshot.widgets, offeredStandardKeys, offeredViewKeys),
    precondition: {
      source: { scope: "role-default", revision: snapshot.revision },
      target: { scope: "role-default", revision: snapshot.revision },
    },
  };
}

function annotateDashboardWidgets(
  rows: DashboardWidgetRow[],
  offeredStandardKeys: ReadonlySet<string>,
  offeredViewKeys: ReadonlySet<string>,
): DashboardWidgetRow[] {
  return rows.map((row) => ({
    ...row,
    ...savedReportApplicability(row, offeredStandardKeys, offeredViewKeys),
  }));
}

async function readLayoutSnapshot(
  businessId: string,
  target: DashboardWidgetTarget,
): Promise<WidgetLayoutSnapshot> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const state = await widgetLayoutState(client, businessId, target);
    const widgets = await widgetRowsForTarget(client, businessId, target);
    await client.query("COMMIT");
    return { exists: state !== null, revision: state?.revision ?? null, widgets };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function readUserLayoutSnapshots(
  businessId: string,
  personalTarget: DashboardWidgetTarget & { userId: string },
  roleTarget: DashboardWidgetTarget & { userId?: never },
): Promise<{ personal: WidgetLayoutSnapshot; role: WidgetLayoutSnapshot }> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const personalState = await widgetLayoutState(client, businessId, personalTarget);
    const personalWidgets = await widgetRowsForTarget(client, businessId, personalTarget);
    const roleState = await widgetLayoutState(client, businessId, roleTarget);
    const roleWidgets = await widgetRowsForTarget(client, businessId, roleTarget);
    await client.query("COMMIT");
    return {
      personal: { exists: personalState !== null, revision: personalState?.revision ?? null, widgets: personalWidgets },
      role: { exists: roleState !== null, revision: roleState?.revision ?? null, widgets: roleWidgets },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * The Owner's day-to-day report picture. The role-scoped default is seeded at
 * most once; a saved empty role layout remains empty instead of being reseeded.
 */
async function seedOwnerDashboardDefaults(businessId: string): Promise<void> {
  const roleTarget: DashboardWidgetTarget = { role: "owner" };
  const before = await query<{ revision: string }>(
    "SELECT revision::text AS revision FROM dashboard_widget_layout_state WHERE business_id = $1 AND role = 'owner'",
    [businessId],
  );
  if (before.rows[0]) return;

  const ids = await ensureStandardSavedReports(businessId);
  const candidates: { key: string; chartType: ChartType }[] = [
    { key: "daily_sales_summary", chartType: "bar" },
    { key: "shift_reconciliation", chartType: "bar" },
    { key: "top_selling_items", chartType: "pie" },
    { key: "staff_performance", chartType: "bar" },
    { key: "expenses_by_category", chartType: "pie" },
    { key: "cogs_trend", chartType: "line" },
  ];
  const slots = [
    { x: 0, y: 0 },
    { x: 6, y: 0 },
    { x: 0, y: 3 },
    { x: 6, y: 3 },
  ];
  const selected = candidates.filter((candidate) => ids.has(candidate.key)).slice(0, slots.length);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await lockWidgetScope(client, businessId, roleTarget);
    if (await widgetLayoutState(client, businessId, roleTarget, true)) {
      await client.query("COMMIT");
      return;
    }

    // A non-empty legacy row set without state is adopted intact, never replaced.
    const existing = await widgetRowsForTarget(client, businessId, roleTarget, true);
    let initial: WidgetInput[] = [];
    if (existing.length === 0) {
      const selectedIds = selected.map((candidate) => ids.get(candidate.key)!).filter(Boolean);
      const availability = await widgetSavedReportAvailability(client, businessId, selectedIds);
      initial = selected
        .filter((candidate) => {
          const reportId = ids.get(candidate.key);
          return Boolean(reportId && availability.owned.has(reportId) && availability.applicable.has(reportId));
        })
        .map((candidate) => {
          const index = selected.indexOf(candidate);
          return {
            savedReportId: ids.get(candidate.key)!,
            chartType: candidate.chartType,
            x: slots[index].x,
            y: slots[index].y,
            w: 6,
            h: 3,
          };
        });
    }

    for (const widget of initial) await insertWidget(client, businessId, roleTarget, widget);
    await insertWidgetLayoutState(client, businessId, roleTarget, randomUUID());
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function ensureWidgetLayoutState(
  businessId: string,
  target: DashboardWidgetTarget,
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await lockWidgetScope(client, businessId, target);
    if (!(await widgetLayoutState(client, businessId, target, true))) {
      // Preserve a legacy non-empty row set and simply give it a durable revision.
      await widgetRowsForTarget(client, businessId, target, true);
      await insertWidgetLayoutState(client, businessId, target, randomUUID());
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Adopt old personal rows without turning a genuinely absent layout into one. */
async function adoptLegacyPersonalWidgetLayout(
  businessId: string,
  target: DashboardWidgetTarget & { userId: string },
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await lockWidgetScope(client, businessId, target);
    if (!(await widgetLayoutState(client, businessId, target, true))) {
      const rows = await widgetRowsForTarget(client, businessId, target, true);
      if (rows.length > 0) await insertWidgetLayoutState(client, businessId, target, randomUUID());
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Serializes widget writes for one scope. The advisory lock also protects an
 * empty layout, where `FOR UPDATE` has no row to lock. User transitions that
 * read a role default always acquire role then user locks in that order.
 */
async function lockWidgetScope(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
): Promise<void> {
  const key = `${businessId}:${"userId" in target ? `user:${target.userId}` : `role:${target.role}`}`;
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [key]);
}

interface WidgetSavedReportAvailability {
  owned: Set<string>;
  applicable: Set<string>;
}

/** Rechecks report ownership and trade applicability while the layout is locked. */
async function widgetSavedReportAvailability(
  client: WidgetDbClient,
  businessId: string,
  ids: string[],
): Promise<WidgetSavedReportAvailability> {
  if (ids.length === 0) return { owned: new Set(), applicable: new Set() };
  const businessResult = await client.query<{ industry: Industry | null }>(
    "SELECT industry FROM businesses WHERE id = $1 FOR SHARE",
    [businessId],
  );
  const industry = businessResult.rows[0]?.industry;
  if (!industry) return { owned: new Set(), applicable: new Set() };

  const reportResult = await client.query<{ id: string; config: ReportConfig; standard_key: string | null }>(
    `SELECT id, config, standard_key
       FROM saved_reports
      WHERE business_id = $1 AND id = ANY($2::uuid[])
      FOR SHARE`,
    [businessId, ids],
  );
  const offeredStandardKeys = new Set(standardReportsFor(industry).map((report) => report.key));
  const offeredViewKeys = new Set(reportViewsFor(industry).map(({ key }) => key));
  const owned = new Set(reportResult.rows.map((row) => row.id));
  const applicable = new Set(
    reportResult.rows
      .filter((row) => savedReportApplicability(row, offeredStandardKeys, offeredViewKeys).applicable)
      .map((row) => row.id),
  );
  return { owned, applicable };
}

export interface WidgetInput {
  savedReportId: string;
  chartType: ChartType;
  title?: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type WidgetLayoutWrite =
  | { ok: true; revision: string; precondition: DashboardWidgetPrecondition }
  | { ok: false; reason: "layout_changed" | "saved_report_not_applicable" | "unknown_saved_report" };

/** The insert every dashboard widget write shares. */
async function insertWidget(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
  widget: WidgetInput,
): Promise<void> {
  await client.query(
    `INSERT INTO dashboard_widgets (business_id, user_id, role, saved_report_id, chart_type, title, x, y, w, h)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      businessId,
      "userId" in target ? target.userId : null,
      "userId" in target ? null : target.role,
      widget.savedReportId,
      widget.chartType,
      widget.title ?? null,
      widget.x,
      widget.y,
      widget.w,
      widget.h,
    ],
  );
}

async function insertWidgetLayoutState(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
  revision: string,
): Promise<void> {
  await client.query(
    `INSERT INTO dashboard_widget_layout_state (business_id, user_id, role, revision)
     VALUES ($1, $2, $3, $4::uuid)`,
    [businessId, "userId" in target ? target.userId : null, "userId" in target ? null : target.role, revision],
  );
}

async function advanceWidgetLayoutState(
  client: WidgetDbClient,
  businessId: string,
  target: DashboardWidgetTarget,
  revision: string,
  stateExists: boolean,
): Promise<void> {
  if (!stateExists) {
    await insertWidgetLayoutState(client, businessId, target, revision);
    return;
  }
  await client.query(
    `UPDATE dashboard_widget_layout_state
        SET revision = $3::uuid, updated_at = now()
      WHERE business_id = $1 AND ${layoutScopeWhere(target)}`,
    [businessId, layoutScopeValue(target), revision],
  );
}

function validLayoutPrecondition(
  target: DashboardWidgetTarget,
  precondition: DashboardWidgetPrecondition,
): boolean {
  const targetName = layoutName(target);
  if (precondition.target.scope !== targetName || !precondition.source.revision) return false;
  if (targetName === "role-default") {
    return precondition.source.scope === "role-default" &&
      precondition.target.revision !== null &&
      precondition.source.revision === precondition.target.revision;
  }
  if (precondition.source.scope === "personal") {
    return precondition.target.revision !== null &&
      precondition.source.revision === precondition.target.revision;
  }
  return precondition.source.scope === "role-default" && precondition.target.revision === null;
}

/**
 * Replaces a whole layout only when both the visible source and write target
 * still match the revisions the caller read. When a user is inheriting a role
 * layout, the source role and empty personal target are both checked while
 * locked; the first replacement creates a durable personal state row, even if
 * the submitted layout is empty.
 */
export async function saveDashboardWidgets(
  businessId: string,
  target: DashboardWidgetTarget,
  widgets: WidgetInput[],
  precondition: DashboardWidgetPrecondition,
  options: { preserveInapplicableSavedReportIds?: readonly string[] } = {},
): Promise<WidgetLayoutWrite> {
  if (!validLayoutPrecondition(target, precondition)) return { ok: false, reason: "layout_changed" };

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if ("userId" in target && precondition.source.scope === "role-default") {
      await lockWidgetScope(client, businessId, { role: target.role });
    }
    await lockWidgetScope(client, businessId, target);

    const targetState = await widgetLayoutState(client, businessId, target, true);
    const targetRows = await widgetRowsForTarget(client, businessId, target, true);
    let sourceState = targetState;
    let sourceRows = targetRows;
    if ("userId" in target && precondition.source.scope === "role-default") {
      const roleTarget: DashboardWidgetTarget = { role: target.role };
      sourceState = await widgetLayoutState(client, businessId, roleTarget, true);
      sourceRows = await widgetRowsForTarget(client, businessId, roleTarget, true);
    }

    if (
      (targetState?.revision ?? null) !== precondition.target.revision ||
      sourceState?.revision !== precondition.source.revision
    ) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "layout_changed" };
    }

    const requestedIds = [...new Set(widgets.map((widget) => widget.savedReportId))];
    if (requestedIds.some((id) => !UUID_RE.test(id))) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "unknown_saved_report" };
    }
    const availability = await widgetSavedReportAvailability(client, businessId, requestedIds);
    if (requestedIds.some((id) => !availability.owned.has(id))) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "unknown_saved_report" };
    }

    // First-edit replacements are based on the inherited source, not the still-empty personal target.
    const existingReportIds = new Set([
      ...targetRows.map((widget) => widget.saved_report_id),
      ...(precondition.source.scope === "role-default" ? sourceRows.map((widget) => widget.saved_report_id) : []),
    ]);
    const requestedIdSet = new Set(requestedIds);
    const preservedIds = new Set(options.preserveInapplicableSavedReportIds ?? []);
    if ([...preservedIds].some((id) => !existingReportIds.has(id) || !requestedIdSet.has(id))) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "saved_report_not_applicable" };
    }
    if (
      requestedIds.some(
        (id) => !availability.applicable.has(id) &&
          (!existingReportIds.has(id) || !preservedIds.has(id)),
      )
    ) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "saved_report_not_applicable" };
    }

    if ("userId" in target) {
      await client.query("DELETE FROM dashboard_widgets WHERE business_id = $1 AND user_id = $2", [businessId, target.userId]);
    } else {
      await client.query("DELETE FROM dashboard_widgets WHERE business_id = $1 AND role = $2", [businessId, target.role]);
    }
    for (const widget of widgets) await insertWidget(client, businessId, target, widget);

    const revision = randomUUID();
    await advanceWidgetLayoutState(client, businessId, target, revision, targetState !== null);
    await client.query("COMMIT");
    const scope = layoutName(target);
    return {
      ok: true,
      revision,
      precondition: {
        source: { scope, revision },
        target: { scope, revision },
      },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export type WidgetAppendWrite =
  | { ok: true; revision: string; widget: WidgetInput }
  | { ok: false; reason: "unknown_saved_report" | "saved_report_not_applicable" };

/**
 * Appends one widget atomically. If the user's personal layout has never been
 * created, this transaction copies the locked role default first and then adds
 * the new pin. A prior explicit empty personal layout is never repopulated.
 */
export async function appendDashboardWidget(
  businessId: string,
  target: DashboardWidgetTarget,
  widget: Omit<WidgetInput, "x" | "y">,
): Promise<WidgetAppendWrite> {
  if ("userId" in target) {
    const personalState = await query<{ revision: string }>(
      "SELECT revision::text AS revision FROM dashboard_widget_layout_state WHERE business_id = $1 AND user_id = $2",
      [businessId, target.userId],
    );
    if (!personalState.rows[0]) {
      if (target.role === "owner") await seedOwnerDashboardDefaults(businessId);
      else await ensureWidgetLayoutState(businessId, { role: target.role });
    }
  } else if (target.role === "owner") {
    await seedOwnerDashboardDefaults(businessId);
  } else {
    await ensureWidgetLayoutState(businessId, target);
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if ("userId" in target) await lockWidgetScope(client, businessId, { role: target.role });
    await lockWidgetScope(client, businessId, target);

    const targetState = await widgetLayoutState(client, businessId, target, true);
    const existing = await widgetRowsForTarget(client, businessId, target, true);
    let inherited: DashboardWidgetRow[] = [];
    const shouldInherit = "userId" in target && targetState === null && existing.length === 0;
    if (shouldInherit && "userId" in target) {
      const roleTarget: DashboardWidgetTarget = { role: target.role };
      if (!(await widgetLayoutState(client, businessId, roleTarget, true))) {
        await insertWidgetLayoutState(client, businessId, roleTarget, randomUUID());
      }
      inherited = await widgetRowsForTarget(client, businessId, roleTarget, true);
      for (const row of inherited) {
        await insertWidget(client, businessId, target, {
          savedReportId: row.saved_report_id,
          chartType: row.chart_type,
          title: row.title,
          x: row.x,
          y: row.y,
          w: row.w,
          h: row.h,
        });
      }
    }

    if (!UUID_RE.test(widget.savedReportId)) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "unknown_saved_report" };
    }
    const availability = await widgetSavedReportAvailability(client, businessId, [widget.savedReportId]);
    if (!availability.owned.has(widget.savedReportId)) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "unknown_saved_report" };
    }
    if (!availability.applicable.has(widget.savedReportId)) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "saved_report_not_applicable" };
    }

    const allCurrent = shouldInherit ? [...inherited, ...existing] : existing;
    const nextY = allCurrent.reduce((maximum, row) => Math.max(maximum, row.y + row.h), 0);
    const placed: WidgetInput = {
      savedReportId: widget.savedReportId,
      chartType: widget.chartType,
      title: widget.title ?? null,
      x: 0,
      y: nextY,
      w: widget.w,
      h: widget.h,
    };
    await insertWidget(client, businessId, target, placed);

    const revision = randomUUID();
    await advanceWidgetLayoutState(client, businessId, target, revision, targetState !== null);
    await client.query("COMMIT");
    return { ok: true, revision, widget: placed };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** validateReportConfig re-exported for API routes that need it alongside the DB helpers above. */
export { validateReportConfig };

// ---------------------------------------------------------------------------
// Phase 14 — consolidated reporting across a business's own branches
// ---------------------------------------------------------------------------
//
// Distinct from the Phase 9 cross-*server* rollup (rollup_daily_summary,
// populated by a remote server's HTTP push): this is one business's own
// branches, all in this same database, queried directly off the Phase 8
// reporting views — the same views every per-branch report already reads, so
// a branch's numbers here can never disagree with its own reports.

export interface BranchReportRow {
  locationId: string;
  locationName: string;
  isActive: boolean;
  orderCount: number;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  cogs: number;
  wasteCost: number;
}

export interface BusinessOverview {
  from: string | null;
  to: string | null;
  branches: BranchReportRow[];
  /** Sum of every branch above — computed independently, not by adding branches client-side. */
  consolidated: Omit<BranchReportRow, "locationId" | "locationName" | "isActive">;
}

function emptyTotals() {
  return { orderCount: 0, subtotal: 0, discount: 0, tax: 0, total: 0, cogs: 0, wasteCost: 0 };
}

/**
 * Per-branch and business-wide totals for a date range, both derived from the
 * same underlying views so they are guaranteed to reconcile — the exit
 * criterion isn't "we hope these two numbers agree", it's that there is only
 * one query path they could have come from.
 */
export async function getBusinessOverview(
  businessId: string,
  filters: DateRangeFilters = {},
): Promise<BusinessOverview> {
  const { dateFrom, dateTo } = filters;
  const industry = await getBusinessIndustry(businessId);
  const costOfSalesCodes = Array.from(costOfSalesCodesForIndustry(industry ?? "food_service"));

  const [locationsResult, salesResult, cogsResult, wasteResult, consolidatedSales, consolidatedCogs, consolidatedWaste] =
    await Promise.all([
      query<{ id: string; name: string; is_active: boolean }>(
        "SELECT id, name, is_active FROM locations WHERE business_id = $1 ORDER BY created_at",
        [businessId],
      ),
      query<{ location_id: string; order_count: string; subtotal: string; discount: string; tax: string; total: string }>(
        `SELECT location_id, sum(order_count) AS order_count, sum(subtotal) AS subtotal,
                sum(discount) AS discount, sum(tax) AS tax, sum(total) AS total
           FROM v_sales_by_day
          WHERE business_id = $1
            AND ($2::date IS NULL OR sale_date >= $2) AND ($3::date IS NULL OR sale_date <= $3)
          GROUP BY location_id`,
        [businessId, dateFrom ?? null, dateTo ?? null],
      ),
      query<{ location_id: string; cogs: string }>(
        `SELECT location_id, sum(debit) - sum(credit) AS cogs
           FROM v_ledger_by_account
          WHERE business_id = $1 AND account_code = ANY($4::text[])
            AND ($2::date IS NULL OR entry_date >= $2) AND ($3::date IS NULL OR entry_date <= $3)
          GROUP BY location_id`,
        [businessId, dateFrom ?? null, dateTo ?? null, costOfSalesCodes],
      ),
      query<{ location_id: string; cost: string }>(
        `SELECT location_id, sum(cost) AS cost
           FROM v_waste_summary
          WHERE business_id = $1
            AND ($2::date IS NULL OR waste_date >= $2) AND ($3::date IS NULL OR waste_date <= $3)
          GROUP BY location_id`,
        [businessId, dateFrom ?? null, dateTo ?? null],
      ),
      query<{ order_count: string; subtotal: string; discount: string; tax: string; total: string }>(
        `SELECT sum(order_count) AS order_count, sum(subtotal) AS subtotal,
                sum(discount) AS discount, sum(tax) AS tax, sum(total) AS total
           FROM v_sales_by_day
          WHERE business_id = $1
            AND ($2::date IS NULL OR sale_date >= $2) AND ($3::date IS NULL OR sale_date <= $3)`,
        [businessId, dateFrom ?? null, dateTo ?? null],
      ),
      query<{ cogs: string }>(
        `SELECT sum(debit) - sum(credit) AS cogs
           FROM v_ledger_by_account
          WHERE business_id = $1 AND account_code = ANY($4::text[])
            AND ($2::date IS NULL OR entry_date >= $2) AND ($3::date IS NULL OR entry_date <= $3)`,
        [businessId, dateFrom ?? null, dateTo ?? null, costOfSalesCodes],
      ),
      query<{ cost: string }>(
        `SELECT sum(cost) AS cost
           FROM v_waste_summary
          WHERE business_id = $1
            AND ($2::date IS NULL OR waste_date >= $2) AND ($3::date IS NULL OR waste_date <= $3)`,
        [businessId, dateFrom ?? null, dateTo ?? null],
      ),
    ]);

  const salesByLocation = new Map(salesResult.rows.map((r) => [r.location_id, r]));
  const cogsByLocation = new Map(cogsResult.rows.map((r) => [r.location_id, r]));
  const wasteByLocation = new Map(wasteResult.rows.map((r) => [r.location_id, r]));

  const branches: BranchReportRow[] = locationsResult.rows.map((loc) => {
    const sales = salesByLocation.get(loc.id);
    const cogs = cogsByLocation.get(loc.id);
    const waste = wasteByLocation.get(loc.id);
    return {
      locationId: loc.id,
      locationName: loc.name,
      isActive: loc.is_active,
      orderCount: Number(sales?.order_count ?? 0),
      subtotal: Number(sales?.subtotal ?? 0),
      discount: Number(sales?.discount ?? 0),
      tax: Number(sales?.tax ?? 0),
      total: Number(sales?.total ?? 0),
      cogs: Number(cogs?.cogs ?? 0),
      wasteCost: Number(waste?.cost ?? 0),
    };
  });

  const sales = consolidatedSales.rows[0];
  const cogs = consolidatedCogs.rows[0];
  const waste = consolidatedWaste.rows[0];
  const consolidated = sales
    ? {
        orderCount: Number(sales.order_count ?? 0),
        subtotal: Number(sales.subtotal ?? 0),
        discount: Number(sales.discount ?? 0),
        tax: Number(sales.tax ?? 0),
        total: Number(sales.total ?? 0),
        cogs: Number(cogs?.cogs ?? 0),
        wasteCost: Number(waste?.cost ?? 0),
      }
    : emptyTotals();

  return { from: dateFrom ?? null, to: dateTo ?? null, branches, consolidated };
}
