import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { query } from "@/lib/db";
import { getSetting, SETTING_KEYS } from "@/lib/settings";
import { resolveBusinessBranding } from "@/lib/business-branding";
import { getPrimaryLocation } from "@/lib/setup-state";
import { isConsolidatedStandardReport, parseReportScope } from "@/lib/report-scope";
import { authorizedReportScope, reportScopeDenialResponse } from "@/lib/report-scope-service";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { parseReportOrderFilters } from "@/lib/report-order-filters";
import { reportConfigIsMoney, reportConfigLabels, validateReportConfigForIndustry, type ReportConfig } from "@/lib/reports";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { shiftOrdersExportTable } from "@/lib/shift-orders-export";
import { getShiftOrdersReport } from "@/lib/shift-orders-service";
import type { ShiftOrder } from "@/lib/shift-orders";
import { CASH_FLOW_ACTIVITY_LABELS, getAccountStatement, getBalanceSheet, getCashFlow, getProfitAndLoss, getBusinessOverview, runCustomReportQuery } from "@/lib/reports-service";
import { formatMoney, formatMoneyText, moneyToInput, type MoneyUnit } from "@/lib/money";
import {
  customReportTable,
  moneyColumnLabel,
  moneyExportCell,
  rowsToCsv,
  rowsToXlsxBuffer,
  type ReportTable,
} from "@/lib/report-export";
import { renderReportLedgerHtml, renderReportTableHtml, type ReportPdfBusinessInfo } from "@/lib/report-pdf-template";
import { renderHtmlToPdf } from "@/lib/pdf-render";
import { getTrialBalance } from "@/lib/ledger-reports-service";
import { getFinancialRatios } from "@/lib/financial-ratios-service";
import {
  accountStatement,
  currencyExposure,
  currencyPrecisions,
  foreignBankBalances,
  foreignPartyBalances,
  foreignTrialBalance,
  gainLossReport,
} from "@/lib/multicurrency-reports-service";
import { MulticurrencyError } from "@/lib/multicurrency-service";
import {
  applyMulticurrencyFilterSupport,
  describeMulticurrencyReportFilters,
  isMulticurrencyReportKind,
  multicurrencyExportTable,
  multicurrencyReportMeta,
  shapeMulticurrencyReport,
} from "@/lib/multicurrency-report-view";
import { parseDimensionFilter } from "@/lib/accounting-dimensions";
import { parseLedgerBalanceScope, type LedgerBalanceScope } from "@/lib/ledger-hierarchy";
import { accessibleLocationIdsForUserIncludingInactive } from "@/lib/setup-state";
import { isUuid } from "@/lib/uuid";
import { ledgerSourceLabel } from "@/lib/ledger-source-labels";
import { journalMemoForDisplay } from "@/lib/journal-memo";
import type { AccountLevel, AccountType } from "@/lib/coa-template";
import { isValidIsoDate } from "@/lib/iso-date";
import {
  filterTrialBalanceRows,
  sumTrialBalanceRowsForFooter,
  type TrialBalanceAccountStatus,
  type TrialBalanceDisplayFilters,
  type TrialBalancePresentation,
} from "@/lib/trial-balance";

type ExportFormat = "csv" | "excel" | "pdf";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface TrialBalanceExportOptions {
  presentation?: TrialBalancePresentation;
  search?: string;
  accountType?: AccountType | "all";
  accountStatus?: TrialBalanceAccountStatus;
  accountLevel?: AccountLevel | "all";
  balanceScope?: LedgerBalanceScope;
  locationId?: string;
  projectId?: string;
  includeZeroBalances?: boolean;
}

/**
 * The consolidated standard report each export kind re-reads, where one exists.
 * `shift_orders` and `business_overview` are deliberately absent: the shift file
 * is one branch's trading, and the consolidated comparison is the whole point of
 * its own kind (and its own capability).
 */
const EXPORT_KIND_STANDARD_KEY: Partial<Record<NonNullable<ExportBody["kind"]>, string>> = {
  pnl: "profit_and_loss",
  balance_sheet: "balance_sheet",
  cash_flow: "cash_flow",
};

interface ExportBody {
  format?: ExportFormat;
  title?: string;
  kind?:
    | "chart"
    | "pnl"
    | "balance_sheet"
    | "cash_flow"
    | "business_overview"
    | "trial_balance"
    | "account_statement"
    | "shift_orders"
    | "financial_ratios"
    | "multicurrency_report";
  config?: ReportConfig;
  dateFrom?: string;
  dateTo?: string;
  asOf?: string;
  trialBalanceOptions?: TrialBalanceExportOptions;
  /** Issue #1319: the account statement export's account and filters. */
  accountId?: string;
  /** Issue #1507: which multicurrency report the export covers, and its API-backed filters. */
  reportKind?: "trial_balance" | "statement" | "party_balances" | "gain_loss" | "exposure" | "foreign_banks";
  currency?: string;
  direction?: "both" | "receivable" | "payable";
  balanceScope?: LedgerBalanceScope;
  locationId?: string;
  projectId?: string;
  /**
   * Which rows the file covers. Absent = the caller's own branch. `"business-wide"`
   * is honored only for the consolidated statement kinds *and* only with
   * `reports.business_wide` (issue #819).
   */
  scope?: "branch" | "business-wide";
  /**
   * The shift screen's own query string (`/api/reports/shift-orders?...`).
   * Parsed here by `parseReportOrderFilters` — the same validator that route
   * uses — so an export can never widen or reinterpret what was on screen.
   */
  query?: string;
  /** The accounting-dimension filter the ratio screen was showing. */
  dimensionKind?: string;
  dimensionValue?: string;
}

async function getBusinessInfo(businessId: string): Promise<ReportPdfBusinessInfo> {
  const location = await getPrimaryLocation(businessId);
  const branding = await resolveBusinessBranding(businessId, location?.id ?? null);
  return {
    name: branding.businessName,
    legalName: branding.legalName,
    address: branding.address,
    phone: branding.phone,
    taxId: branding.taxId,
    email: branding.email,
    website: branding.website,
    logoDataUrl: branding.logoDataUrl,
    footer: branding.footer,
  };
}

/** filename carries Persian text — a bare `filename=` header value must be a ByteString (ASCII), so it's RFC 5987-encoded with an ASCII fallback for older clients. */
function fileResponse(body: string | Buffer, contentType: string, filename: string): NextResponse {
  const ext = filename.slice(filename.lastIndexOf("."));
  const encoded = encodeURIComponent(filename);
  return new NextResponse(typeof body === "string" ? body : new Uint8Array(body), {
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="report${ext}"; filename*=UTF-8''${encoded}`,
    },
  });
}

function periodLabel(dateFrom?: string, dateTo?: string): string {
  if (dateFrom && dateTo) return `از ${toPersianDigits(formatJalali(dateFrom))} تا ${toPersianDigits(formatJalali(dateTo))}`;
  if (dateTo) return `تا تاریخ ${toPersianDigits(formatJalali(dateTo))}`;
  if (dateFrom) return `از تاریخ ${toPersianDigits(formatJalali(dateFrom))}`;
  return "تمام بازه‌ها";
}

/**
 * Exports a report (custom or standard chart config, or P&L/Balance Sheet) as
 * CSV, Excel, or PDF.
 *
 * ## Authorization (issue #819)
 *
 * `reports.export` gates every *file* — that is the capability's meaning, and
 * it is checked here once rather than through a per-kind copy.
 *
 * Every kind is then run against an **authorized scope** from the one shared
 * policy (`report-scope.ts`), exactly as its screen's route does — the file and
 * the screen are the same report or the export is a way around the screen's
 * gate. Concretely:
 *
 *  - `chart` and `shift_orders` are branch-only, scoped to the resolved active
 *    branch.
 *  - `pnl` / `balance_sheet` / `cash_flow` are branch-scoped by default and
 *    accept an explicit `scope: "business-wide"`, which requires
 *    `reports.business_wide`. They used to be business-wide for anyone holding
 *    `reports.export` — a manager read the whole business's statements out of a
 *    CSV while the same manager's screen showed one branch.
 *  - `business_overview` is the consolidated comparison and requires
 *    `reports.business_wide` outright.
 *
 * A member with no accessible branch is refused (`no_accessible_branch`) rather
 * than exported every branch's rows.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.reportsExport);
  if (error) return error;
  const prefs = await getSetting<{ currencyDisplay?: "toman" | "rial" }>(session.businessId, SETTING_KEYS.businessPrefs);
  const unit = prefs?.currencyDisplay === "rial" ? "rial" : "toman";

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!isRecord(parsedBody)) return NextResponse.json({ error: "bad_request" }, { status: 400 });
  const body = parsedBody as ExportBody;

  const format = body.format;
  if (format !== "csv" && format !== "excel" && format !== "pdf") {
    return NextResponse.json({ error: "invalid_format" }, { status: 400 });
  }
  const kind = body.kind ?? "chart";
  const validKinds = new Set<NonNullable<ExportBody["kind"]>>([
    "chart", "pnl", "balance_sheet", "cash_flow", "business_overview", "trial_balance",
    "account_statement", "shift_orders", "financial_ratios", "multicurrency_report",
  ]);
  if (!validKinds.has(kind)) return NextResponse.json({ error: "invalid_kind" }, { status: 400 });
  if (body.title !== undefined && typeof body.title !== "string") {
    return NextResponse.json({ error: "invalid_title" }, { status: 400 });
  }
  if (
    (body.dateFrom !== undefined && body.dateFrom !== "" && !isValidIsoDate(body.dateFrom)) ||
    (body.dateTo !== undefined && body.dateTo !== "" && !isValidIsoDate(body.dateTo)) ||
    (body.asOf !== undefined && body.asOf !== "" && !isValidIsoDate(body.asOf)) ||
    (body.dateFrom && body.dateTo && body.dateFrom > body.dateTo)
  ) {
    return NextResponse.json({ error: "invalid_report_scope" }, { status: 400 });
  }
  if (body.query !== undefined && typeof body.query !== "string") {
    return NextResponse.json({ error: "invalid_shift_filters" }, { status: 400 });
  }
  if (body.trialBalanceOptions !== undefined && !isRecord(body.trialBalanceOptions)) {
    return NextResponse.json({ error: "invalid_trial_balance_filter" }, { status: 400 });
  }

  // A value that is not a scope this API serves is refused rather than treated
  // as the default, so a typo cannot silently change what the file contains.
  const requestedScope = parseReportScope(body.scope);
  if (requestedScope === null) return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
  // Which consolidated standard report (if any) this kind re-reads. The
  // definition of "consolidatable" lives in one place (`report-scope.ts`), so
  // the export cannot drift from the screen's own rule about which reports have
  // a business-wide form.
  const standardKey = EXPORT_KIND_STANDARD_KEY[kind];
  if (
    requestedScope === "business-wide" &&
    kind !== "financial_ratios" &&
    !(standardKey && isConsolidatedStandardReport(standardKey))
  ) {
    return NextResponse.json(
      { error: "scope_not_supported", message: "این خروجی فقط برای یک شعبه ساخته می‌شود." },
      { status: 400 },
    );
  }

  /**
   * The scope for this request. Resolved lazily and once per file: the
   * consolidated kinds are the only ones that may skip the branch, and asking
   * for them is what triggers the capability check.
   */
  const resolveScope = async () => {
    const resolved = await authorizedReportScope(session, {
      requested: requestedScope,
      authorizeBusinessWide: async () => {
        const { error: wideError } = await requirePermission(PERMISSIONS.reportsBusinessWide);
        return !wideError;
      },
    });
    return resolved;
  };

  if (kind === "trial_balance") {
    // Exporting this accounting report requires both the existing export grant
    // (checked above) and the same ledger-view grant as its on-screen route.
    const { error: ledgerViewError } = await requirePermission(PERMISSIONS.ledgerView);
    if (ledgerViewError) return ledgerViewError;

    const asOf = body.asOf;
    const dateFrom = body.dateFrom;
    const dateTo = body.dateTo;
    if (
      (asOf !== undefined &&
        (!isValidIsoDate(asOf) || dateFrom !== undefined || dateTo !== undefined)) ||
      (asOf === undefined &&
        (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo) || dateFrom! > dateTo!))
    ) {
      return NextResponse.json({ error: "invalid_report_scope" }, { status: 400 });
    }

    const requestedOptions = (body.trialBalanceOptions ?? {}) as TrialBalanceExportOptions;
    const validTypes = new Set<AccountType>(["asset", "liability", "equity", "revenue", "expense"]);
    const validLevels = new Set<AccountLevel>(["group", "kol", "moein", "tafsili"]);
    if (
      (requestedOptions.presentation !== undefined &&
        requestedOptions.presentation !== "detailed" && requestedOptions.presentation !== "closing") ||
      (requestedOptions.accountType !== undefined &&
        requestedOptions.accountType !== "all" && !validTypes.has(requestedOptions.accountType)) ||
      (requestedOptions.accountStatus !== undefined &&
        !["all", "active", "archived"].includes(requestedOptions.accountStatus)) ||
      (requestedOptions.accountLevel !== undefined &&
        requestedOptions.accountLevel !== "all" && !validLevels.has(requestedOptions.accountLevel)) ||
      (requestedOptions.balanceScope !== undefined &&
        requestedOptions.balanceScope !== "direct" &&
        requestedOptions.balanceScope !== "consolidated") ||
      (requestedOptions.locationId !== undefined &&
        (typeof requestedOptions.locationId !== "string" || !isUuid(requestedOptions.locationId))) ||
      (requestedOptions.projectId !== undefined &&
        (typeof requestedOptions.projectId !== "string" || !isUuid(requestedOptions.projectId))) ||
      (requestedOptions.includeZeroBalances !== undefined &&
        typeof requestedOptions.includeZeroBalances !== "boolean") ||
      (requestedOptions.search !== undefined &&
        (typeof requestedOptions.search !== "string" || requestedOptions.search.length > 200))
    ) {
      return NextResponse.json({ error: "invalid_trial_balance_filter" }, { status: 400 });
    }
    if (requestedOptions.locationId !== undefined) {
      const allowed = await accessibleLocationIdsForUserIncludingInactive(session.businessId, session.sub);
      if (!allowed.includes(requestedOptions.locationId)) {
        return NextResponse.json({ error: "location_not_permitted" }, { status: 403 });
      }
    }
    const reportFilters = {
      ...(asOf !== undefined ? { asOf } : { dateFrom: dateFrom!, dateTo: dateTo! }),
      ...(requestedOptions.balanceScope ? { scope: requestedOptions.balanceScope } : {}),
      ...(requestedOptions.locationId ? { locationId: requestedOptions.locationId } : {}),
      ...(requestedOptions.projectId ? { projectId: requestedOptions.projectId } : {}),
    };
    let report: Awaited<ReturnType<typeof getTrialBalance>>;
    try {
      report = await getTrialBalance(session.businessId, reportFilters);
    } catch (cause) {
      if (cause instanceof Error && cause.message === "invalid_project") {
        return NextResponse.json({ error: "invalid_project" }, { status: 400 });
      }
      if (cause instanceof Error && cause.message === "invalid_location") {
        return NextResponse.json({ error: "invalid_location" }, { status: 400 });
      }
      throw cause;
    }
    const effectiveReportScope: LedgerBalanceScope =
      requestedOptions.balanceScope ?? report.scope ?? "direct";
    const presentation: TrialBalancePresentation = report.mode;
    const displayFilters: TrialBalanceDisplayFilters = {
      ...requestedOptions,
      presentation,
      includeZeroBalances: requestedOptions.includeZeroBalances ?? false,
    };
    const accounts = filterTrialBalanceRows(report.accounts, displayFilters);
    const displayedTotals = sumTrialBalanceRowsForFooter(accounts, effectiveReportScope);
    const title = body.title?.trim() || "تراز آزمایشی";
    const generatedAt = new Date();
    const generatedLabel = toPersianDigits(formatJalali(generatedAt, { withMonthName: true }));
    const scopeLabel = report.mode === "closing"
      ? `مانده در تاریخ ${toPersianDigits(formatJalali(report.periodTo))} — دفتر تجمیعی همهٔ شعب`
      : `${periodLabel(report.periodFrom ?? undefined, report.periodTo)} — دفتر تجمیعی همهٔ شعب`;
    const balanceScopeLabel = effectiveReportScope === "consolidated"
      ? "دامنهٔ مانده: تجمیعی (ثبت مستقیم همین حساب + همهٔ زیرمجموعه‌ها)"
      : "دامنهٔ مانده: مستقیم (فقط ثبت مستقیم روی همین حساب)";
    const totalsBasisLabel = effectiveReportScope === "consolidated"
      ? "جمع ثبت‌های مستقیم حساب‌های نمایش‌داده‌شده (بدون احتساب دوباره)"
      : "جمع حساب‌های نمایش‌داده‌شده";
    // Lines, not entries: a journal header that arrived with no lines leaves
    // both columns at zero, and zero equals zero is not a verdict.
    const trialBalanceLabel = report.activity.lineCount === 0
      ? "بدون سند تا تاریخ گزارش؛ تراز هنوز قابل تأیید نیست"
      : report.trialBalanceBalanced ? "مانده‌های پایان دوره برابر است" : "مانده‌های پایان دوره نامتوازن است";
    const ledgerHealthLabel = report.integrity.ledgerHealthy
      ? "دفتر سالم است"
      : `دفتر نیازمند بازبینی: ${toPersianDigits(report.integrity.unbalancedEntryCount)} سند نامتوازن، ${toPersianDigits(report.integrity.invalidEntryCount)} سند ناقص`;
    const accountTypeLabels: Record<AccountType, string> = {
      asset: "دارایی", liability: "بدهی", equity: "حقوق صاحبان سرمایه", revenue: "درآمد", expense: "هزینه",
    };
    const accountLevelLabels: Record<string, string> = {
      group: "گروه", kol: "کل", moein: "معین", tafsili: "تفصیلی",
    };
    const activeLabel = (active: boolean) => active ? "فعال" : "بایگانی‌شده";
    const emptyAmounts = {
      openingDebit: "", openingCredit: "", periodDebit: "", periodCredit: "",
      closingDebit: "", closingCredit: "",
    };
    const reportRows: Record<string, unknown>[] = accounts.map((account) => ({
      code: account.code,
      name: account.name,
      type: accountTypeLabels[account.type],
      level: accountLevelLabels[account.level],
      status: activeLabel(account.isActive),
      openingDebit: account.openingDebit,
      openingCredit: account.openingCredit,
      periodDebit: account.periodDebit,
      periodCredit: account.periodCredit,
      closingDebit: account.closingDebit,
      closingCredit: account.closingCredit,
    }));
    const totalRow: Record<string, unknown> = {
      code: totalsBasisLabel,
      name: "",
      type: "",
      level: "",
      status: "",
      openingDebit: displayedTotals.openingDebit,
      openingCredit: displayedTotals.openingCredit,
      periodDebit: displayedTotals.periodDebit,
      periodCredit: displayedTotals.periodCredit,
      closingDebit: displayedTotals.closingDebit,
      closingCredit: displayedTotals.closingCredit,
    };
    const statusRows: Record<string, unknown>[] = [
      { code: "وضعیت تراز کل گزارش", name: trialBalanceLabel, type: "", level: "", status: "", ...emptyAmounts },
      { code: "سلامت دفتر", name: ledgerHealthLabel, type: "", level: "", status: "", ...emptyAmounts },
    ];
    const metadataRows: Record<string, unknown>[] = [
      { code: "کسب‌وکار", name: report.businessName, type: "", level: "", status: "", ...emptyAmounts },
      { code: "گزارش", name: title, type: "", level: "", status: "", ...emptyAmounts },
      { code: "بازه", name: scopeLabel, type: "", level: "", status: "", ...emptyAmounts },
      { code: "دامنهٔ مانده", name: balanceScopeLabel, type: "", level: "", status: "", ...emptyAmounts },
      { code: "مبنای جمع", name: totalsBasisLabel, type: "", level: "", status: "", ...emptyAmounts },
      { code: "تاریخ تولید", name: generatedLabel, type: "", level: "", status: "", ...emptyAmounts },
    ];
    /*
     * One column set, labelled with the unit its cells actually carry.
     *
     * CSV and Excel get **integer Rial as text**, deliberately: a spreadsheet
     * stores numbers as IEEE doubles, so writing a balance above
     * `Number.MAX_SAFE_INTEGER` as a numeric cell would silently round a Rial
     * away — the exact failure the report exists to avoid. Text keeps every
     * digit. The PDF is for reading, so it is rendered in the business's own
     * display unit through the same BigInt-safe formatter the screen uses.
     */
    const unitLabel = unit === "rial" ? "ریال" : "تومان";
    const amountColumns = (labelUnit: string) => [
      ...(presentation === "detailed"
        ? [
            { key: "openingDebit", label: `مانده افتتاحیه بدهکار (${labelUnit})` },
            { key: "openingCredit", label: `مانده افتتاحیه بستانکار (${labelUnit})` },
            { key: "periodDebit", label: `گردش بدهکار دوره (${labelUnit})` },
            { key: "periodCredit", label: `گردش بستانکار دوره (${labelUnit})` },
          ]
        : []),
      { key: "closingDebit", label: `مانده پایان بدهکار (${labelUnit})` },
      { key: "closingCredit", label: `مانده پایان بستانکار (${labelUnit})` },
    ];
    const identityColumns = [
      { key: "code", label: "کد حساب" },
      { key: "name", label: "نام حساب" },
      { key: "type", label: "نوع حساب" },
      { key: "level", label: "سطح" },
      { key: "status", label: "وضعیت" },
    ];

    if (format === "pdf") {
      const pdfRows = [...reportRows, totalRow, ...statusRows].map((row) => {
        const formatted = { ...row };
        for (const key of Object.keys(emptyAmounts)) {
          if (typeof formatted[key] === "string" && formatted[key]) {
            formatted[key] = formatMoneyText(String(formatted[key]), unit);
          }
        }
        return formatted;
      });
      const html = renderReportTableHtml({
        business: await getBusinessInfo(session.businessId),
        title,
        generatedAt,
        filterSummary: `${scopeLabel} — ${balanceScopeLabel} — ${trialBalanceLabel} — ${ledgerHealthLabel}`,
        columns: [...identityColumns, ...amountColumns(unitLabel)],
        rows: pdfRows,
      });
      return fileResponse(await renderHtmlToPdf(html), "application/pdf", `${title}.pdf`);
    }

    const table: ReportTable = {
      columns: [...identityColumns, ...amountColumns("ریال")],
      rows: [...metadataRows, ...reportRows, totalRow, ...statusRows],
    };
    return respondWithTable(table, title, format, session.businessId);
  }

  if (kind === "multicurrency_report") {
    // Issue #1507: the six «ارز و تسعیر» reports export through the same
    // platform file path as every other report — same `reports.export` grant
    // already checked above, plus the ledger-view grant their screen route
    // enforces, and the same displayed rows/columns/formatting as the screen.
    const { error: ledgerViewError } = await requirePermission(PERMISSIONS.ledgerView);
    if (ledgerViewError) return ledgerViewError;

    if (!isMulticurrencyReportKind(body.reportKind)) {
      return NextResponse.json({ error: "invalid_report_kind" }, { status: 400 });
    }
    const reportKind = body.reportKind;
    if (body.currency !== undefined && body.currency !== "") {
      if (typeof body.currency !== "string" || !/^[A-Za-z]{3}$/.test(body.currency)) {
        return NextResponse.json({ error: "invalid_currency" }, { status: 400 });
      }
    }
    if (
      body.direction !== undefined &&
      body.direction !== "both" &&
      body.direction !== "receivable" &&
      body.direction !== "payable"
    ) {
      return NextResponse.json({ error: "invalid_direction" }, { status: 400 });
    }
    if (
      body.accountId !== undefined &&
      body.accountId !== "" &&
      (typeof body.accountId !== "string" || !isUuid(body.accountId))
    ) {
      return NextResponse.json({ error: "invalid_account_id" }, { status: 400 });
    }
    const supported = applyMulticurrencyFilterSupport(reportKind, {
      dateFrom: body.dateFrom ?? "",
      dateTo: body.dateTo ?? "",
      currency: typeof body.currency === "string" ? body.currency.toUpperCase() : "",
      direction: body.direction ?? "both",
      accountId: typeof body.accountId === "string" ? body.accountId : "",
    });
    if (reportKind === "statement" && !supported.accountId) {
      return NextResponse.json({ error: "invalid_account_id" }, { status: 400 });
    }

    let payload: unknown;
    try {
      switch (reportKind) {
        case "trial_balance":
          payload = await foreignTrialBalance(session.businessId, {
            dateFrom: supported.dateFrom || null,
            dateTo: supported.dateTo || null,
          });
          break;
        case "statement":
          payload = await accountStatement(session.businessId, supported.accountId, {
            currencyCode: supported.currency || null,
            dateFrom: supported.dateFrom || null,
            dateTo: supported.dateTo || null,
          });
          break;
        case "party_balances":
          payload = await foreignPartyBalances(session.businessId, {
            direction: supported.direction,
            currencyCode: supported.currency || null,
          });
          break;
        case "gain_loss":
          payload = await gainLossReport(session.businessId, {
            dateFrom: supported.dateFrom || null,
            dateTo: supported.dateTo || null,
          });
          break;
        case "exposure":
          payload = await currencyExposure(session.businessId);
          break;
        case "foreign_banks":
          payload = await foreignBankBalances(session.businessId);
          break;
      }
    } catch (cause) {
      if (cause instanceof MulticurrencyError) {
        return NextResponse.json({ error: cause.message }, { status: cause.status });
      }
      throw cause;
    }

    const meta = multicurrencyReportMeta(reportKind);
    const report = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
    const view = shapeMulticurrencyReport(reportKind, report);
    const precisionMap = await currencyPrecisions();
    const table = multicurrencyExportTable(view, {
      unit,
      format,
      precisionFor: (code) => precisionMap.get(code) ?? 2,
    });
    const title = body.title?.trim() || meta.title;
    const accountLabel = reportKind === "statement"
      ? `${typeof report.accountCode === "string" ? report.accountCode : ""} ${typeof report.accountName === "string" ? report.accountName : ""}`.trim()
      : undefined;
    return respondWithTable(table, title, format, session.businessId, {
      dateFrom: supported.dateFrom || undefined,
      dateTo: supported.dateTo || undefined,
      filterSummary: describeMulticurrencyReportFilters(reportKind, supported, { accountLabel }),
    });
  }

  if (kind === "account_statement") {
    const { error: ledgerViewError } = await requirePermission(PERMISSIONS.ledgerView);
    if (ledgerViewError) return ledgerViewError;

    if (typeof body.accountId !== "string" || !isUuid(body.accountId)) {
      return NextResponse.json({ error: "invalid_account_id" }, { status: 400 });
    }
    const scope = parseLedgerBalanceScope(body.balanceScope);
    if (!scope) return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
    const dimension = parseDimensionFilter(body.dimensionKind, body.dimensionValue);
    if (!dimension.ok) return NextResponse.json({ error: "invalid_dimension" }, { status: 400 });
    if (body.locationId !== undefined) {
      if (typeof body.locationId !== "string" || !isUuid(body.locationId)) {
        return NextResponse.json({ error: "invalid_location" }, { status: 400 });
      }
      const allowed = await accessibleLocationIdsForUserIncludingInactive(session.businessId, session.sub);
      if (!allowed.includes(body.locationId)) {
        return NextResponse.json({ error: "location_not_permitted" }, { status: 403 });
      }
    }
    if (body.projectId !== undefined && (typeof body.projectId !== "string" || !isUuid(body.projectId))) {
      return NextResponse.json({ error: "invalid_project" }, { status: 400 });
    }
    const stmtDateFrom = body.dateFrom || undefined;
    const stmtDateTo = body.dateTo || undefined;
    let statement: Awaited<ReturnType<typeof getAccountStatement>>;
    try {
      statement = await getAccountStatement(
        session.businessId,
        body.accountId,
        {
          dateFrom: stmtDateFrom,
          dateTo: stmtDateTo,
          scope,
          locationId: body.locationId,
          projectId: body.projectId,
        },
        dimension.filter,
      );
    } catch (cause) {
      if (cause instanceof Error && cause.message === "invalid_project") {
        return NextResponse.json({ error: "invalid_project" }, { status: 400 });
      }
      if (cause instanceof Error && cause.message === "invalid_location") {
        return NextResponse.json({ error: "invalid_location" }, { status: 400 });
      }
      if (cause instanceof Error && cause.message === "invalid_statement_scope") {
        return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
      }
      if (cause instanceof Error && cause.message === "invalid_date_range") {
        return NextResponse.json({ error: "invalid_date_range" }, { status: 400 });
      }
      throw cause;
    }
    if (!statement) return NextResponse.json({ error: "account_not_found" }, { status: 404 });

    const title = body.title?.trim() || `گردش حساب ${statement.accountCode} ${statement.accountName}`;
    const generatedAt = new Date();
    const generatedLabel = toPersianDigits(formatJalali(generatedAt, { withMonthName: true }));
    const scopeLabel = statement.scope === "consolidated"
      ? "تجمیعی (ثبت مستقیم همین حساب + همهٔ زیرمجموعه‌ها)"
      : "مستقیم (فقط ثبت مستقیم روی همین حساب)";
    const labelUnit = format === "pdf" ? (unit === "rial" ? "ریال" : "تومان") : "ریال";
    const fmtAmount = (value: string) => (format === "pdf" ? formatMoneyText(value, unit) : value);
    const columns = [
      { key: "date", label: "تاریخ" },
      { key: "voucher", label: "شماره سند / مرجع" },
      { key: "accountCode", label: "کد حساب" },
      { key: "accountName", label: "نام حساب" },
      { key: "memo", label: "شرح" },
      { key: "source", label: "منبع" },
      { key: "counterparts", label: "حساب‌های مقابل" },
      { key: "party", label: "طرف‌حساب" },
      { key: "location", label: "شعبه" },
      { key: "project", label: "پروژه" },
      { key: "dimensions", label: "ابعاد حسابداری" },
      { key: "financialAccount", label: "حساب مالی" },
      { key: "foreign", label: "ارز و نرخ" },
      { key: "debit", label: `بدهکار (${labelUnit})` },
      { key: "credit", label: `بستانکار (${labelUnit})` },
      { key: "balance", label: `مانده (${labelUnit})` },
    ];
    const blank = {
      date: "", voucher: "", accountCode: "", accountName: "", memo: "", source: "",
      counterparts: "", party: "", location: "", project: "", dimensions: "",
      financialAccount: "", foreign: "", debit: "", credit: "", balance: "",
    };
    const rows: Record<string, unknown>[] = [
      { ...blank, accountCode: "کسب‌وکار", accountName: (await getBusinessInfo(session.businessId)).name },
      { ...blank, accountCode: "گزارش", accountName: title },
      { ...blank, accountCode: "بازه", accountName: periodLabel(stmtDateFrom, stmtDateTo) },
      { ...blank, accountCode: "دامنهٔ مانده", accountName: scopeLabel },
      { ...blank, accountCode: "تاریخ تولید", accountName: generatedLabel },
      {
        ...blank,
        memo: "مانده افتتاحیه",
        accountCode: statement.accountCode,
        accountName: statement.accountName,
        balance: fmtAmount(statement.openingBalance),
      },
      ...statement.lines.map((line) => ({
        date: toPersianDigits(formatJalali(line.date)),
        voucher: [line.voucherNumber, line.voucherReference].filter(Boolean).join(" / "),
        accountCode: line.accountCode,
        accountName: line.accountName,
        memo: journalMemoForDisplay(line.memo, line.sourceType) ?? "",
        source: ledgerSourceLabel(line.sourceType),
        counterparts: line.counterparts.map((c) => `${c.code} ${c.name}`).join("، "),
        party: line.party?.name ?? "",
        location: line.location?.name ?? "",
        project: line.project?.name ?? "",
        dimensions: line.dimensions
          .map((d) => `${d.code} ${d.name}${d.isActive ? "" : " (بایگانی)"}`)
          .join("، "),
        financialAccount: line.financialAccount?.name ?? "",
        foreign: line.foreign
          ? `${line.foreign.currencyCode}${line.foreign.exchangeRate ? ` @ ${line.foreign.exchangeRate}` : ""} (${line.foreign.debit}/${line.foreign.credit})`
          : "",
        debit: line.debit === "0" ? "" : fmtAmount(line.debit),
        credit: line.credit === "0" ? "" : fmtAmount(line.credit),
        balance: fmtAmount(line.balance),
      })),
      {
        ...blank,
        memo: "جمع گردش دوره",
        accountCode: statement.accountCode,
        accountName: statement.accountName,
        debit: fmtAmount(statement.periodDebit),
        credit: fmtAmount(statement.periodCredit),
      },
      {
        ...blank,
        memo: "مانده اختتامیه",
        accountCode: statement.accountCode,
        accountName: statement.accountName,
        balance: fmtAmount(statement.closingBalance),
      },
    ];
    const table: ReportTable = { columns, rows };
    return respondWithTable(table, title, format, session.businessId, {
      dateFrom: stmtDateFrom,
      dateTo: stmtDateTo,
    });
  }

  if (kind === "chart") {
    if (!body.config) return NextResponse.json({ error: "missing_fields" }, { status: 400 });
    const industry = await getBusinessIndustry(session.businessId);
    const errors = validateReportConfigForIndustry(body.config, industry);
    if (errors.length > 0) return NextResponse.json({ error: "invalid_config", details: errors }, { status: 400 });

    const { dimensionLabel, metricLabel, viewLabel } = reportConfigLabels(body.config);
    // Issue #819: the export must be the same report the screen showed, which
    // means the same branch. Phase 14's branch isolation is enforced by the
    // application, so the scope is resolved exactly as the query route resolves
    // it — the file cannot aggregate a sibling branch the member may not report
    // on, and a member with no branch is refused rather than exported every
    // branch. Never read a location from the body.
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);
    const rows = await runCustomReportQuery(session.businessId, body.config, resolved.scope);
    // A money metric is stored in integer Rial; the file speaks the business's
    // selected unit and says which one in the header, like the statements do.
    const table: ReportTable = customReportTable(
      rows,
      { dimensionLabel, metricLabel },
      { isMoney: reportConfigIsMoney(body.config), unit, format },
    );
    const title = body.title?.trim() || viewLabel;
    return respondWithTable(table, title, format, session.businessId, body.config.filters);
  }

  if (kind === "pnl") {
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);
    const report = await getProfitAndLoss(
      session.businessId,
      { dateFrom: body.dateFrom, dateTo: body.dateTo },
      resolved.scope,
    );
    const title = body.title?.trim() || "صورت سود و زیان";
    if (format === "pdf") {
      const html = renderReportLedgerHtml({
        business: await getBusinessInfo(session.businessId),
        title,
        generatedAt: new Date(),
        periodLabel: periodLabel(body.dateFrom, body.dateTo),
        sections: [
          { heading: "درآمدها", rows: report.revenue.map((l) => ({ code: l.accountCode, name: l.accountName, amount: l.amount })), totalLabel: "جمع درآمدها", totalAmount: report.totalRevenue },
          { heading: "هزینه‌ها", rows: report.expenses.map((l) => ({ code: l.accountCode, name: l.accountName, amount: l.amount })), totalLabel: "جمع هزینه‌ها", totalAmount: report.totalExpenses },
        ],
        grandTotalLabel: "سود (زیان) خالص",
        grandTotalAmount: report.netIncome,
        unit,
      });
      return fileResponse(await renderHtmlToPdf(html), "application/pdf", `${title}.pdf`);
    }
    const table = ledgerTable(
      [
        ["درآمدها", report.revenue],
        ["هزینه‌ها", report.expenses],
      ],
      [["جمع کل", "", report.netIncome]],
      unit,
    );
    return respondWithTable(table, title, format, session.businessId);
  }

  if (kind === "balance_sheet") {
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);
    const report = await getBalanceSheet(
      session.businessId,
      body.dateTo,
      resolved.scope,
    );
    const title = body.title?.trim() || "ترازنامه";
    if (format === "pdf") {
      const html = renderReportLedgerHtml({
        business: await getBusinessInfo(session.businessId),
        title,
        generatedAt: new Date(),
        periodLabel: periodLabel(undefined, body.dateTo),
        sections: [
          { heading: "دارایی‌ها", rows: report.assets.map((l) => ({ code: l.accountCode, name: l.accountName, amount: l.amount })), totalLabel: "جمع دارایی‌ها", totalAmount: report.totalAssets },
          { heading: "بدهی‌ها", rows: report.liabilities.map((l) => ({ code: l.accountCode, name: l.accountName, amount: l.amount })), totalLabel: "جمع بدهی‌ها", totalAmount: report.totalLiabilities },
          { heading: "حقوق صاحبان سرمایه", rows: [...report.equity.map((l) => ({ code: l.accountCode, name: l.accountName, amount: l.amount })), { code: "", name: "سود انباشته (جاری)", amount: report.retainedEarnings }], totalLabel: "جمع حقوق صاحبان سرمایه", totalAmount: report.totalEquity },
        ],
        grandTotalLabel: "بدهی‌ها + حقوق صاحبان سرمایه",
        grandTotalAmount: report.totalLiabilities + report.totalEquity,
        unit,
      });
      return fileResponse(await renderHtmlToPdf(html), "application/pdf", `${title}.pdf`);
    }
    const table = ledgerTable(
      [
        ["دارایی‌ها", report.assets],
        ["بدهی‌ها", report.liabilities],
        ["حقوق صاحبان سرمایه", [...report.equity, { accountCode: "", accountName: "سود انباشته (جاری)", amount: report.retainedEarnings }]],
      ],
      [["جمع دارایی‌ها", "", report.totalAssets], ["جمع بدهی‌ها + حقوق صاحبان سرمایه", "", report.totalLiabilities + report.totalEquity]],
      unit,
    );
    return respondWithTable(table, title, format, session.businessId);
  }

  if (kind === "cash_flow") {
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);
    const report = await getCashFlow(
      session.businessId,
      { dateFrom: body.dateFrom, dateTo: body.dateTo },
      resolved.scope,
    );
    const title = body.title?.trim() || "صورت گردش وجوه نقد";
    const activities = (["operating", "investing", "financing"] as const).map((activity) => ({
      activity,
      heading: CASH_FLOW_ACTIVITY_LABELS[activity],
      lines: report.lines.filter((l) => l.activity === activity),
      total: report.activities[activity],
    }));
    if (format === "pdf") {
      const html = renderReportLedgerHtml({
        business: await getBusinessInfo(session.businessId),
        title,
        generatedAt: new Date(),
        periodLabel: periodLabel(body.dateFrom, body.dateTo),
        sections: [
          ...activities.map((a) => ({
            heading: a.heading,
            rows: a.lines.map((l) => ({ code: "", name: l.label, amount: l.amount })),
            totalLabel: `جمع ${a.heading}`,
            totalAmount: a.total,
          })),
          {
            heading: "مانده و افشا",
            rows: [
              { code: "", name: "موجودی ابتدای دوره", amount: report.openingCash },
              { code: "", name: "تغییر وجوه در راه (جزو نقد نیست)", amount: report.clearingChange },
            ],
            totalLabel: "تغییر خالص وجه نقد",
            totalAmount: report.netChange,
          },
        ],
        grandTotalLabel: "موجودی پایان دوره",
        grandTotalAmount: report.closingCash,
        unit,
      });
      return fileResponse(await renderHtmlToPdf(html), "application/pdf", `${title}.pdf`);
    }
    const table = ledgerTable(
      activities.map((a) => [a.heading, a.lines.map((l) => ({ accountCode: "", accountName: l.label, amount: l.amount }))] as [string, { accountCode: string; accountName: string; amount: number }[]]),
      [
        ["موجودی ابتدای دوره", "", report.openingCash],
        ["موجودی پایان دوره", "", report.closingCash],
        ["تغییر خالص", "", report.netChange],
        ["تغییر وجوه در راه (جزو نقد نیست)", "", report.clearingChange],
      ],
      unit,
    );
    return respondWithTable(table, title, format, session.businessId);
  }

  if (kind === "shift_orders") {
    // The detailed shift file (issue #819): every page of the shift report,
    // not just the 25 rows the screen is showing. The screen's filters are
    // re-parsed with the same validator its API uses, and the file is scoped
    // to the same resolved branch.
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);
    // A shift file is one branch's trading by definition, so the scope policy
    // always answers with a branch here (the consolidated scope is refused
    // above for this kind).
    const location = resolved.scope.location;
    if (!location) return NextResponse.json({ error: "no_accessible_branch" }, { status: 403 });

    const parsed = parseReportOrderFilters(new URLSearchParams(body.query ?? ""));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const filters = { ...parsed.filters, timeZone: location.timezone };
    const orders: ShiftOrder[] = [];
    let page = 1;
    let pageCount = 1;
    do {
      const report = await getShiftOrdersReport(location.id, { ...filters, page, pageSize: 100 });
      if (!report) return NextResponse.json({ error: "shift_not_found" }, { status: 404 });
      orders.push(...report.orders);
      pageCount = report.pageCount;
      page += 1;
    } while (page <= pageCount);

    const title = body.title?.trim() || "سفارش‌های شیفت";
    // A printed page cannot hold 21 columns legibly; the PDF drops the free-text
    // context columns the spreadsheets keep (issue #819).
    return respondWithTable(
      shiftOrdersExportTable(orders, unit, { layout: format === "pdf" ? "pdf" : "full" }),
      title,
      format,
      session.businessId,
      {
        dateFrom: parsed.filters.dateFrom,
        dateTo: parsed.filters.dateTo,
      },
    );
  }

  if (kind === "financial_ratios") {
    // The same read the screen performs, with the same scope, dates and
    // dimension filter — so every figure in the file is a figure the screen
    // showed, and the two cannot drift apart.
    if (!body.dateFrom || !body.dateTo) {
      return NextResponse.json({ error: "invalid_report_scope" }, { status: 400 });
    }
    const parsedDimension = parseDimensionFilter(body.dimensionKind, body.dimensionValue);
    if (!parsedDimension.ok) {
      return NextResponse.json({ error: "invalid_dimension" }, { status: 400 });
    }
    if (parsedDimension.filter) {
      const ledgerAccess = await requirePermission(PERMISSIONS.ledgerView);
      if (ledgerAccess.error) return ledgerAccess.error;
    }
    const resolved = await resolveScope();
    if (!resolved.ok) return reportScopeDenialResponse(resolved.reason);

    const report = await getFinancialRatios(session.businessId, {
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
      scope: resolved.scope,
      dimension: parsedDimension.filter,
      compare: false,
      trendPeriods: 0,
    });
    const title = body.title?.trim() || "تحلیل مالی و نسبت‌ها";
    const statusLabels = {
      available: "محاسبه‌شده",
      unavailable: "ناموجود",
      not_applicable: "قابل محاسبه نیست",
    } as const;
    const unitLabels = { ratio: "نسبت", percent: "درصد", days: "روز" } as const;
    const rows: Record<string, unknown>[] = [];
    for (const group of report.groups) {
      for (const ratio of group.ratios) {
        rows.push({
          group: group.label,
          item: ratio.label,
          display: ratio.display ?? "—",
          numeric: ratio.value,
          unit: unitLabels[ratio.unit],
          status: statusLabels[ratio.status],
          note: ratio.reasonText ?? "",
          formula: ratio.formula,
        });
      }
    }
    for (const input of report.inputs) {
      rows.push({
        group: "ورودی محاسبه",
        item: input.label,
        display:
          input.value === null
            ? "—"
            : input.unit === "days"
              ? toPersianDigits(input.value)
              : moneyExportCell(input.value, unit, format),
        numeric: input.value,
        unit: input.unit === "days" ? "روز" : unit === "rial" ? "ریال" : "تومان",
        status: input.value === null ? "ناموجود" : "محاسبه‌شده",
        note: "",
        formula: "",
      });
    }
    for (const warning of report.warnings) {
      rows.push({
        group: "هشدار داده",
        item: warning,
        display: "—",
        numeric: null,
        unit: "",
        status: "",
        note: "",
        formula: "",
      });
    }
    const table: ReportTable = {
      columns: [
        { key: "group", label: "گروه" },
        { key: "item", label: "نسبت / ورودی" },
        { key: "display", label: "مقدار" },
        { key: "numeric", label: "مقدار عددی" },
        { key: "unit", label: "واحد" },
        { key: "status", label: "وضعیت" },
        { key: "note", label: "دلیل / توضیح" },
        { key: "formula", label: "فرمول" },
      ],
      rows,
    };
    return respondWithTable(table, title, format, session.businessId, {
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
    });
  }

  if (kind === "business_overview") {
    // The one kind whose numbers span branches: the same capability that opens
    // the branch-comparison screen gates its file (issue #819).
    const wide = await requirePermission(PERMISSIONS.reportsBusinessWide);
    if (wide.error) return wide.error;

    const overview = await getBusinessOverview(session.businessId, {
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
    });
    const title = body.title?.trim() || "مقایسهٔ عملکرد شعب";

    // Money columns: a spreadsheet gets the number in the selected unit with
    // the unit in its header; the PDF gets the formatted text. They used to
    // carry raw Rial under a unit-less header — ten times the Toman figure.
    const moneyLabel = (label: string) => (format === "pdf" ? label : moneyColumnLabel(label, unit));
    const tableColumns = [
      { key: "branch", label: "شعبه" },
      { key: "status", label: "وضعیت" },
      { key: "orderCount", label: "تعداد سفارش" },
      { key: "subtotal", label: moneyLabel("فروش ناخالص") },
      { key: "discount", label: moneyLabel("تخفیف") },
      { key: "tax", label: moneyLabel("مالیات") },
      { key: "total", label: moneyLabel("فروش خالص") },
      { key: "cogs", label: moneyLabel("بهای تمام‌شده") },
      { key: "wasteCost", label: moneyLabel("ضایعات") },
      { key: "grossProfit", label: moneyLabel("سود ناخالص") },
      { key: "margin", label: "حاشیه سود (%)" },
      { key: "avgTicket", label: moneyLabel("میانگین فاکتور") },
      { key: "share", label: "سهم از کل (%)" },
    ];

    const money = (rial: number) => moneyExportCell(rial, unit, format);

    const rows: Record<string, unknown>[] = overview.branches.map((b) => {
      const grossProfit = b.total - b.cogs;
      const margin = b.total > 0 ? ((grossProfit / b.total) * 100).toFixed(1) : "0";
      const avgTicket = b.orderCount > 0 ? Math.round(b.total / b.orderCount) : 0;
      const share =
        overview.consolidated.total > 0
          ? ((b.total / overview.consolidated.total) * 100).toFixed(1)
          : "0";

      return {
        branch: b.locationName,
        status: b.isActive ? "فعال" : "غیرفعال",
        orderCount: b.orderCount,
        subtotal: money(b.subtotal),
        discount: money(b.discount),
        tax: money(b.tax),
        total: money(b.total),
        cogs: money(b.cogs),
        wasteCost: money(b.wasteCost),
        grossProfit: money(grossProfit),
        margin: `${margin}%`,
        avgTicket: money(avgTicket),
        share: `${share}%`,
      };
    });

    const cGrossProfit = overview.consolidated.total - overview.consolidated.cogs;
    const cMargin =
      overview.consolidated.total > 0
        ? ((cGrossProfit / overview.consolidated.total) * 100).toFixed(1)
        : "0";
    const cAvgTicket =
      overview.consolidated.orderCount > 0
        ? Math.round(overview.consolidated.total / overview.consolidated.orderCount)
        : 0;

    rows.push({
      branch: "مجموع کسب‌وکار",
      status: "—",
      orderCount: overview.consolidated.orderCount,
      subtotal: money(overview.consolidated.subtotal),
      discount: money(overview.consolidated.discount),
      tax: money(overview.consolidated.tax),
      total: money(overview.consolidated.total),
      cogs: money(overview.consolidated.cogs),
      wasteCost: money(overview.consolidated.wasteCost),
      grossProfit: money(cGrossProfit),
      margin: `${cMargin}%`,
      avgTicket: money(cAvgTicket),
      share: "۱۰۰٪",
    });

    const table: ReportTable = {
      columns: tableColumns,
      rows,
    };

    return respondWithTable(table, title, format, session.businessId, {
      dateFrom: body.dateFrom,
      dateTo: body.dateTo,
    });
  }

  return NextResponse.json({ error: "invalid_kind" }, { status: 400 });
});

/**
 * The financial statements' shared CSV/Excel shape. Amounts are converted to
 * the business's display unit (the screen and the PDF already read in that
 * unit — the file formats used to carry raw Rial, so one report disagreed
 * with itself by a factor of ten across formats) and the column says which.
 */
function ledgerTable(
  sections: [string, { accountCode: string; accountName: string; amount: number }[]][],
  totals: [string, string, number][],
  unit: MoneyUnit,
): ReportTable {
  const inUnit = (amount: number) => moneyToInput(amount, unit);
  const unitLabel = unit === "rial" ? "ریال" : "تومان";
  const rows: Record<string, unknown>[] = [];
  for (const [heading, lines] of sections) {
    for (const l of lines) rows.push({ section: heading, code: l.accountCode, name: l.accountName, amount: inUnit(l.amount) });
  }
  for (const [label, , amount] of totals) rows.push({ section: label, code: "", name: "", amount: inUnit(amount) });
  return {
    columns: [
      { key: "section", label: "بخش" },
      { key: "code", label: "کد" },
      { key: "name", label: "حساب" },
      { key: "amount", label: `مبلغ (${unitLabel})` },
    ],
    rows,
  };
}

async function respondWithTable(
  table: ReportTable,
  title: string,
  format: ExportFormat,
  businessId: string,
  filters?: { dateFrom?: string; dateTo?: string; filterSummary?: string },
): Promise<NextResponse> {
  if (format === "csv") {
    return fileResponse(rowsToCsv(table), "text/csv; charset=utf-8", `${title}.csv`);
  }
  if (format === "excel") {
    const business = await getBusinessInfo(businessId);
    const buffer = await rowsToXlsxBuffer(table, title, {
      businessName: business.name,
      legalName: business.legalName,
      footer: business.footer,
      logoDataUrl: business.logoDataUrl,
    });
    return fileResponse(
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      `${title}.xlsx`,
    );
  }
  const html = renderReportTableHtml({
    business: await getBusinessInfo(businessId),
    title,
    generatedAt: new Date(),
    filterSummary: filters?.filterSummary ?? periodLabel(filters?.dateFrom, filters?.dateTo),
    columns: table.columns,
    rows: table.rows,
  });
  return fileResponse(await renderHtmlToPdf(html), "application/pdf", `${title}.pdf`);
}
