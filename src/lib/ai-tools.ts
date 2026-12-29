/**
 * Server-side executors for the assistant's read-only tools. These run with the
 * caller's business scope and never mutate data — mutations always go through the
 * confirmed-action flow (propose_action → human "Apply" → existing API endpoint).
 *
 * #1724 / ESH-251 — retire the four Phase 18b proposal IDs, not runtime aliases:
 * - get_expiring_batches → get_near_expiry_items: item_batches.expiry_date
 *   (0078), via the cosmetics report, not a shelf-life guess for inventory_lots.
 * - get_overtime_summary → get_payroll_summary: recorded payroll overtime
 *   (0214, 0217), not time inferred from till sessions.
 * - get_delivery_zone_heatmap: deliveries.address is free text (0001, 0011);
 *   no delivery zone or coordinates. Never geocode customer addresses here.
 * - get_shift_coverage_gaps: employee_shifts (0045, 0241) records actual
 *   clock-ins, not planned staffing or required coverage. A gap needs both.
 */
import { businessToday, locationBusinessToday } from "./business-day-service";
import { shiftIsoDate } from "./business-day";
import { phoneMatchKeys, phoneMatchSql } from "./parties-service";
import { query } from "./db";
import { getTenantScope } from "./tenant-context";
import { loadMembership } from "./authorize";
import type { SessionPayload } from "./auth-edge";
import { WELL_KNOWN_CODES } from "./coa-template";
import { reportShape, standardReportsFor } from "./reports";
import { runTradeReport } from "./trade-reports-service";
import {
  getBalanceSheet,
  getProfitAndLoss,
  getVatReport,
  runStandardReportRows,
} from "./reports-service";
import { branchScope, BUSINESS_WIDE_SCOPE, isConsolidatedStandardReport, parseReportScope } from "./report-scope";
import { authorizedReportScopeForUser, reportScopeDenialReasonText } from "./report-scope-service";
import { computeSetupState, resolveActiveLocationForUser } from "./setup-state";
import { getArAging, getCustomerStatement, getReceiptDetail, listCustomerBalancePage, listCustomerDirectory } from "./ar-service";
import { getRecurringTemplate, listRecurringTemplates, RecurringVoucherError } from "./recurring-voucher-service";
import { getBusinessCurrencyConfig, listCurrencies, listOpenLots, listRates, MulticurrencyError, previewFxRevaluation } from "./multicurrency-service";
import { accountStatement as multicurrencyAccountStatement, currencyExposure, foreignBankBalances, foreignPartyBalances, foreignTrialBalance, gainLossReport } from "./multicurrency-reports-service";
import { getOpeningSet, listOpeningSets, OpeningBalanceError, reconcileCarryForwardSet } from "./opening-balances-service";
import { getSummaryVoucher, listRenumberLog, listSummaryVouchers, listVoucherRegister, VoucherError, voucherGapReport } from "./voucher-numbering-service";
import { AccountingDimensionError, listDimensionSettings, listDimensionValues, searchDimensionValues } from "./accounting-dimensions-service";
import { listDimensionMappings } from "./accounting-dimension-mappings-service";
import { getAccountDimensionMatrix, getDimensionRollup, getProfitAndLossByDimension } from "./accounting-dimension-reports-service";
import { parseDimensionFilter } from "./accounting-dimensions";
import { getProviderErrorReport, getTaxReconciliation, getTaxRecordDetail, listPendingQueue, listTaxCustomers, listTaxRegister, listUnpreparedSales } from "./tax-invoice-queries";
import { getTaxSettings, listProductsWithoutCodes, TaxServiceError } from "./tax-invoice-service";
import { AgencyBriefError, listAgencyBriefs, loadAgencyBrief } from "./agency-brief-service";
import { AgencyProposalError, listAgencyProposals, loadAgencyProposal } from "./agency-proposal-service";
import { AgencyCampaignError, listAgencyCampaigns, loadAgencyCampaign } from "./agency-campaign-service";
import { AgencyReimbursableCostError, listAgencyReimbursableCosts, loadAgencyCostPolicy, loadAgencyReimbursableCost } from "./agency-reimbursable-cost-service";
import { listVendorPurchases } from "./agency-vendor-purchase-service";
import { VendorPurchaseError } from "./agency-vendor-purchase";
import { AgencyCommercialError, loadAgencyChangeRequest, loadAgencyCommercial, loadAgencyMilestone } from "./agency-commercial-service";
import { summarizeVehicles, getVehicle, listVehiclePriceHistory, listVehicleTransfers, VehicleError } from "./automotive-service";
import { redactVehicleCostSensitive } from "./automotive";
import { getApAging } from "./ap-service";
import { listPayrollRuns, listStaffWages } from "./payroll-service";
import { resolvePayrollPeriodKey } from "./payroll-period";
import { listBranches } from "./branch-service";
import { getCustomer } from "./parties-service";
import {
  FULL_PARTY_AUDIENCE,
  partyReadAudienceForPermissions,
  type PartyReadAudience,
} from "./personnel-access";
import { computeSessionBill } from "./table-session-service";
import { evenSplit } from "./table-sessions";
import { nearExpiryBatches } from "./cosmetics-service";
import { staffCommissionReport } from "./commission-service";
import { customersDueForRepurchase } from "./loyalty-service";
import { getCustomerFile } from "./crm-service";
import { listJournalEntries } from "./journal-service";
import { decodeJournalCursor } from "./journal-filters";
import { listAccounts } from "./accounts-service";
import { listDrafts } from "./manual-journal-service";
import { getExpense, listExpenses } from "./expense-service";
import { encodeExpenseCursor, parseExpenseCursor, parseExpenseRegisterStatus } from "./expense-input";
import { listInstallmentPlans, listPaymentsPage, listReceiptsPage } from "./installments-service";
import { listCheques } from "./cheques-service";
import { listFixedAssets } from "./fixed-assets-service";
import { listFiscalYears } from "./fiscal-periods-service";
import { listAdvances } from "./payroll-advances-service";
import { listReconciliations } from "./reconciliation-service";
import { listOrders, getOrderDetail, isOrderStatus } from "./order-read-service";
import { listShifts } from "./shift-service";
import { getMenuTree } from "./menu-service";
import { listFormulas, listRuns } from "./production-service";
import { listBarcodes, listItemsWithoutBarcode } from "./inventory-item-barcodes-service";
import { listCustomerNotes, listActivities } from "./crm-service";
import { listMembers } from "./team-service";
import { getBackupHealth, listBackupRuns } from "./backup-service";
import { listDevices, findActiveDeviceId } from "./device-service";
import { listWeightItems } from "./items-service";
import { listCosmeticBoard } from "./cosmetics-service";
import { listBrands } from "./item-brands-service";
import { listVariantBoard } from "./accessories-service";
import { listVariantBoard as listTradeGoodsBoard } from "./trade-goods-service";
import { isTradeGoodsIndustry } from "./trade-goods";
import { listExportJobs, getExportJob } from "./data-transfer/export-service";
import { listImportJobs, getImportJob } from "./data-transfer/import-service";
import { listScheduledExports } from "./data-transfer/schedule-service";
import { listExportTemplates, listMappingTemplates } from "./data-transfer/templates-service";
import { findEntity, entitiesForIndustry, defaultExportFields, isImportable } from "./data-transfer/registry";
import { DATA_MODULE_LABELS } from "./data-transfer/types";
import { listCustomFields, CUSTOM_FIELD_TARGETS, type CustomFieldTarget } from "./crm-custom-fields-service";
import { listPromotions, getGiftCardByCode, giftCardBalance, giftCardHistory } from "./promotions-service";
import { listStockCounts, getStockCountDetail } from "./stock-count-service";
import { listWorkspaceProjects } from "./workspace";
import { searchKbArticles, listKbCatalogue } from "./knowledge-service";
import { listAttributeDefinitions } from "./product-attributes-service";
import { listWeightBarcodeTemplates } from "./weight-barcode-templates-service";
import { listCmsPages, listCmsMedia, cmsWebsiteDns, cmsSiteCdn } from "./cms/website-service";
import { listRetailInvoices } from "./retail-invoice/list-service";
import { listAuditLog } from "./audit-service";
import { getAccountStatement } from "./reports-service";
import { getFiscalReadiness } from "./fiscal-periods-service";
import { listMediaCollections, listMediaFolders } from "./media-service";
import { listConnections, getConnection } from "./integrations/connections-service";
import { wpOverviewStats, wpQueue, wpQueueSummary } from "./integrations/wp-manager-service";
import { getRetailInvoiceDetail } from "./retail-invoice/read-service";
import { toLatinDigits } from "./digits";
import { listMediaAssets, getMediaAsset } from "./media-service";
import { listSavedReports } from "./reports-service";
import { getWorkspaceDashboard, workspaceInsights, projectReport, listTemplates, listCalendar, listComments, resolveWorkspaceSubject, listDocuments, getDocument, listDocumentVersions, getContract, WorkspaceError } from "./workspace";
import { listDeals, listCases } from "./crm-service";
import { listInventoryTransfers } from "./transfer-service";
import { listPriceLists, listPriceEntries } from "./price-lists-service";
import { listWarehouseDocuments, isWarehouseDocumentKind } from "./warehouse-document-service";
import { listLeads } from "./crm-lead-service";
import { listPipelines } from "./crm-pipeline-service";
import { crmOverview } from "./crm-overview";
import { crmDataQuality } from "./crm-data-quality";
import { listAssignableMembers } from "./crm-ownership";
import { crmQueueView, crmQueueViewFilters } from "./crm-queue-views";
import { getPool } from "./db";
import { listParties } from "./parties-service";
import { listAutomations } from "./crm-automation-service";

/** Case-insensitive contains over a whitelist of row fields — tool-side `q`. */
function rowMatches(row: Record<string, unknown>, fields: readonly string[], q: string): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => {
    const value = row[field];
    return typeof value === "string" && value.toLowerCase().includes(needle);
  });
}
import { customerTimeline } from "./customer-timeline-service";
import { listSegmentsWithCounts, previewSegment } from "./crm-segments-service";
import { listWebsitePostsTool, listWebsiteProductsTool, websiteStatusTool } from "./website/content-service";
import { listMessageCampaigns, listMessageTemplates } from "./message-campaigns-service";
import { CAMPAIGN_CHANNELS, type CampaignChannel } from "./campaign-channels";
import { isWorkspaceToolName, runWorkspaceReadTool, WORKSPACE_TOOL_NAMES } from "./ai-workspace-tools";
import { AEC_AI_TOOL_NAMES, isAecAiToolName, runAecReadTool } from "./aec-ai-tools";
import { workspaceAccessFlags } from "./workspace-shared";
import { WEBSITE_ERROR_LABELS } from "./website/adapter";
import {
  describeSegment,
  isSegmentPurpose,
  validateSegmentDefinition,
  type SegmentDefinition,
  type SegmentPurpose,
} from "./segments";
import { getBusinessIndustry } from "./industry-guard";
import { canSeeCatalogueCost } from "./catalogue-cost-policy";
import { readCatalogueEditFields, runServiceCatalogueRead } from "./ai-product-catalogue";
import { isRetailCatalogueIndustry } from "./industries";
import { isServiceInvoiceIndustry } from "./service-invoice";
import { isAppAvailable } from "./app-availability-service";
import {
  getOperationalCatalogueSummary,
  getOperationalProduct,
  listOperationalProducts,
  parseCatalogueListQuery,
  type CatalogueReadContext,
} from "./operational-catalogue-read-service";
import { operationalAdapterForIndustry } from "./operational-read-adapters";
import {
  getOperationalStockItem,
  getOperationalStockSummary,
  listOperationalStockLevels,
  listOperationalStockMovements,
  parseStockListQuery,
} from "./operational-stock-read-service";
import { workspaceAccessFor } from "./workspace-access";
import { WORKSPACE_KNOWLEDGE_SECTION_KEYS } from "./workspace-eligibility";
import { runAccountingReview } from "./accounting-review-service";
import { summarizeFindings } from "./accounting-review";
import { countPendingCoworkerRuns, listCoworkerJobs } from "./ai-coworker-service";
import { ACTION_CATALOG, ACTION_TYPES } from "./ai";
import { authorizedAiDestinations, findAuthorizedAiDestinations } from "./ai-navigation";
import { AI_GUIDED_TOURS, resolveAuthorizedAiGuide } from "./ai-guided-tours";
import { learningRecommendationsFor } from "./learning-recommendation-service";
import { RECONCILABLE_ACCOUNT_LABELS, WASTE_REASON_LABELS, labelFor, moneyFields } from "./ai-labels";
import { formatMoneyText, moneyToExportText, sumRialText, type MoneyUnit } from "./money";
import { resolveBusinessMoneyUnit } from "./ai-money-unit";
import { formatJalali } from "./jalali";
import {
  RECONCILABLE_ACCOUNTS,
  RECONCILABLE_ACCOUNT_CODES,
  type ReconcilableAccount,
} from "./reconciliation-service";
import { isFeatureEnabled } from "./features";
import { INDUSTRY_LABELS, type Industry } from "./industries";
import { hasModule, industryProfile, labelFor as industryLabelFor } from "./industry-profile";
import { canUseAiTool, SYSTEM_AI_READ_PERMISSIONS } from "./ai-capabilities";
import { callExternalMcpTool, isExternalMcpToolName } from "./mcp/outbound/service";
import { PERMISSIONS, type Permission } from "./permissions";
import { buildGenUiBlocks, genUiSource } from "./ai-genui";
import { normalizeOptionalIsoDate } from "./iso-date";

export interface ToolResult {
  ok: boolean;
  data: unknown;
}

/**
 * Knowledge article section keys that describe My Workspace — shared with the
 * learning-centre routes, so both surfaces hide the same guides.
 */
async function workspaceUnavailableFor(
  businessId: string,
  permissions: ReadonlySet<Permission> | undefined,
): Promise<boolean> {
  try {
    return !(await workspaceAccessFor(businessId, permissions ?? new Set())).available;
  } catch {
    return true;
  }
}

/** The business's primary (oldest active) location — the same shape businessTimezone uses for a per-tenant default. */
async function primaryLocationId(businessId: string): Promise<string | null> {
  const { rows } = await query<{ id: string }>(
    `SELECT id FROM locations WHERE business_id = $1 AND is_active ORDER BY created_at LIMIT 1`,
    [businessId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Issue #883 §1 — the MCP connection's branch consent, which read executors
 * must honour. A connection consented to one branch may not receive an answer
 * that aggregates or resolves another branch.
 *
 * Delivered as a single optional parameter on `runReadTool` rather than
 * swapped into `floorScope` (which is real floor-assistant state) — the two
 * pins differ in meaning: the floor pin says "where the waiter stands", this
 * one says "which branches the owner consented to the connector seeing".
 */
export interface McpReadScope {
  /**
   * Branch-consented location ids, or null when consent covers every branch
   * ("all"). A legacy connection has null here. An empty array means the
   * stored grants named no branch, i.e. a closed credential.
   */
  allowedBranchIds: string[] | null;
}

/** The single branch a pinned read resolves to. Policy:
 *
 *   * consent 'all'/legacy → the primary location (today's behaviour);
 *   * consent [a]         → a;
 *   * consent [a,b,…]     → the model must pass an explicit locationId (the
 *     refusing message below says so); a silently-chosen one would guess.
 *
 * An explicitly-requested branch outside the consented set is refused; so is a
 * business with no live branch for the pin.
 */
type PinnedLocation =
  | { ok: true; locationId: string | null }
  | { ok: false; error: string };

/** The one connected WooCommerce shop this read or write names. */
type WpConnection = { id: string } | { error: string };
async function resolveWpConnection(businessId: string, args: Record<string, unknown>): Promise<WpConnection> {
  const explicit = typeof args.connectionId === "string" ? args.connectionId.trim() : "";
  if (explicit) {
    const conn = await getConnection(businessId, explicit);
    if (!conn || conn.provider !== "woocommerce") return { error: "not_found" };
    return { id: conn.id };
  }
  const connections = (await listConnections(businessId)).filter((c) => c.provider === "woocommerce");
  if (connections.length === 0) return { error: "not_connected" };
  if (connections.length > 1) return { error: "connection_required" };
  return { id: connections[0].id };
}

async function pinnedLocation(
  businessId: string,
  args: Record<string, unknown>,
  mcpScope: McpReadScope | undefined,
): Promise<PinnedLocation> {
  if (!mcpScope || mcpScope.allowedBranchIds === null) {
    return { ok: true, locationId: await primaryLocationId(businessId) };
  }
  const allowed = mcpScope.allowedBranchIds;
  if (allowed.length === 0) {
    return { ok: false, error: "این اتصال به هیچ شعبه‌ای اجازهٔ خواندن ندارد." };
  }
  const requested =
    typeof args.locationId === "string" && args.locationId.length > 0 ? args.locationId : null;
  if (requested !== null) {
    return allowed.includes(requested)
      ? { ok: true, locationId: requested }
      : { ok: false, error: "شعبهٔ درخواستی در فهرست شعبه‌های مجاز این اتصال نیست." };
  }
  if (allowed.length === 1) return { ok: true, locationId: allowed[0] };
  return {
    ok: false,
    error:
      "این اتصال به چند شعبهٔ خاص اجازهٔ دیدن دارد و این ابزار شعبه‌لحاظ است؛ locationId را از بین شعبه‌های مجاز صریح بده.",
  };
}

/**
 * The floor assistant has a deliberately narrower scope than dashboard mode:
 * one active location, and—when the caller is a waiter—only the tables in
 * sections assigned to that member.
 */
export interface FloorReadScope {
  locationId: string;
  userId: string;
  role: "cashier" | "waiter";
}

/** Payroll totals can exceed Number.MAX_SAFE_INTEGER and corrections can be signed. */
function exactMoneyFields(rial: string, unit: MoneyUnit) {
  return { rial, toman: moneyToExportText(rial, "toman"), text: formatMoneyText(rial, unit) };
}

/** Cap rows/size so a big report can't blow the model's context window. */
function cap<T>(rows: T[], limit = 50): T[] {
  return rows.slice(0, limit);
}

const READ_TOOL_DATE_RANGE_NAMES = new Set([
  "get_menu_performance",
  "get_void_pattern",
  "get_waste_history",
  "list_stock_movements",
  "get_supplier_performance",
  "get_table_turnover_rate",
  "get_courier_performance",
  "get_branch_comparison",
  "run_report",
  "get_vat_liability",
  "get_staff_commission",
]);
const READ_TOOL_SINGLE_DATE_NAMES = new Set(["get_ar_aging", "run_accounting_review"]);

/** Reject malformed wire dates before a read can reach a PostgreSQL date cast. */
function readToolDateError(name: string, args: Record<string, unknown>): string | null {
  const keys = READ_TOOL_DATE_RANGE_NAMES.has(name)
    ? ["dateFrom", "dateTo"] as const
    : READ_TOOL_SINGLE_DATE_NAMES.has(name)
      ? ["asOfDate"] as const
      : [];
  const dates = new Map<string, string>();
  for (const key of keys) {
    const parsed = normalizeOptionalIsoDate(args[key]);
    if (!parsed.ok) return "تاریخ واردشده معتبر نیست؛ تاریخ را به‌صورت واقعی YYYY-MM-DD بفرست.";
    if (parsed.value) dates.set(key, parsed.value);
  }
  const dateFrom = dates.get("dateFrom");
  const dateTo = dates.get("dateTo");
  if (dateFrom && dateTo && dateFrom > dateTo) {
    return "تاریخ شروع نمی‌تواند بعد از تاریخ پایان باشد.";
  }
  return null;
}

function readToolOptionalDate(value: unknown): string | undefined {
  const parsed = normalizeOptionalIsoDate(value);
  return parsed.ok ? parsed.value ?? undefined : undefined;
}

/**
 * Default lookback window for tools that accept an optional date range.
 *
 * Anchored on the business's own business date, not on `new Date()`. Both of
 * this function's earlier assumptions were wrong for a Tehran evening: the UTC
 * date rolls over at 03:30 local, so "today" became tomorrow for the last hours
 * of every night; and a branch trading past midnight files those hours under
 * the previous business day anyway. Since every view these tools read is
 * bucketed by `app_business_date`, asking for a range in anything else means
 * the assistant quietly answers about the wrong day.
 */
async function defaultRange(
  businessId: string,
  args: Record<string, unknown>,
  days = 30,
  locationId?: string | null,
): Promise<{ dateFrom: string; dateTo: string }> {
  const requestedFrom = readToolOptionalDate(args.dateFrom);
  const requestedTo = readToolOptionalDate(args.dateTo);
  const hasFrom = requestedFrom !== undefined;
  const hasTo = requestedTo !== undefined;
  // Only pay for the lookup when the caller left a bound open.
  const today = hasFrom && hasTo
    ? ""
    : locationId
      ? await locationBusinessToday(businessId, locationId)
      : await businessToday(businessId);
  const dateTo = requestedTo ?? today;
  const dateFrom = requestedFrom ?? shiftIsoDate(today, -(days - 1));
  return { dateFrom, dateTo };
}

// ---------------------------------------------------------------------------
// Wave 1 — orders & menu
// ---------------------------------------------------------------------------

async function menuPerformance(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args, 30, locationId);
  const { rows: sold } = await query<{
    menu_item_id: string;
    item_name: string;
    category_name: string | null;
    quantity: string;
    revenue: string;
  }>(
    `SELECT menu_item_id, max(item_name) AS item_name, max(category_name) AS category_name,
            sum(quantity)::text AS quantity, sum(revenue)::text AS revenue
       FROM v_menu_item_performance
      WHERE business_id = $1 AND sale_date BETWEEN $2 AND $3 AND menu_item_id IS NOT NULL
        AND ($4::uuid IS NULL OR location_id = $4)
      GROUP BY menu_item_id
      ORDER BY sum(quantity) DESC`,
    [businessId, dateFrom, dateTo, locationId],
  );
  const shaped = sold.map((r) => ({
    menuItemId: r.menu_item_id,
    name: r.item_name,
    category: r.category_name,
    quantity: Number(r.quantity),
    revenue: Number(r.revenue),
  }));

  const { rows: neverOrdered } = await query<{ id: string; name: string; category_name: string | null }>(
    `SELECT mi.id, mi.name, mc.name AS category_name
       FROM menu_items mi
       JOIN locations l ON l.id = mi.location_id
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id AND mc.location_id = mi.location_id
      WHERE l.business_id = $1 AND mi.is_active
        AND ($2::uuid IS NULL OR l.id = $2)
        AND NOT EXISTS (
           SELECT 1 FROM order_items oi
           WHERE oi.menu_item_id = mi.id AND oi.location_id = mi.location_id AND oi.status != 'voided'
        )
      ORDER BY mi.name`,
    [businessId, locationId],
  );

  return {
    dateFrom,
    dateTo,
    bestSellers: cap(shaped, 10),
    worstSellers: cap([...shaped].reverse(), 10),
    neverOrdered: cap(
      neverOrdered.map((r) => ({ menuItemId: r.id, name: r.name, category: r.category_name })),
      20,
    ),
  };
}

async function voidPattern(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args, 30, locationId);
  const { rows: byItem } = await query<{ name_snapshot: string; void_count: string }>(
    `SELECT oi.name_snapshot, count(*)::text AS void_count
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id AND o.location_id = oi.location_id
       JOIN locations l ON l.id = o.location_id
      WHERE l.business_id = $1 AND oi.status = 'voided' AND oi.created_at::date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR l.id = $4)
      GROUP BY oi.name_snapshot
      ORDER BY count(*) DESC`,
    [businessId, dateFrom, dateTo, locationId],
  );
  const { rows: byOpener } = await query<{ full_name: string | null; void_count: string }>(
    `SELECT u.full_name, count(*)::text AS void_count
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id AND o.location_id = oi.location_id
       JOIN locations l ON l.id = o.location_id
       LEFT JOIN users u ON u.id = o.opened_by
      WHERE l.business_id = $1 AND oi.status = 'voided' AND oi.created_at::date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR l.id = $4)
      GROUP BY o.opened_by, u.full_name
      ORDER BY count(*) DESC`,
    [businessId, dateFrom, dateTo, locationId],
  );
  const { rows: byHour } = await query<{ hour: string; void_count: string }>(
    `SELECT extract(hour FROM oi.created_at)::text AS hour, count(*)::text AS void_count
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id AND o.location_id = oi.location_id
       JOIN locations l ON l.id = o.location_id
      WHERE l.business_id = $1 AND oi.status = 'voided' AND oi.created_at::date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR l.id = $4)
      GROUP BY 1 ORDER BY 1`,
    [businessId, dateFrom, dateTo, locationId],
  );

  return {
    dateFrom,
    dateTo,
    note: "«باز کننده سفارش» لزوماً همان کسی نیست که آیتم را باطل کرده — این ستون در دیتابیس ذخیره نمی‌شود.",
    byItem: cap(byItem.map((r) => ({ item: r.name_snapshot, count: Number(r.void_count) })), 15),
    byOrderOpener: cap(
      byOpener.map((r) => ({ staff: r.full_name ?? "نامشخص", count: Number(r.void_count) })),
      15,
    ),
    byHourOfDay: byHour.map((r) => ({ hour: Number(r.hour), count: Number(r.void_count) })),
  };
}

// ---------------------------------------------------------------------------
// Phase 33 — knowing what things are called
// ---------------------------------------------------------------------------

/**
 * Resolves a Persian name the owner typed into the ids the action catalogue
 * needs.
 *
 * This exists because the assistant used to answer «نان چند تکه مونده؟» with a
 * request for an `inventoryItemId` — a UUID nobody can read off a shelf, let
 * alone remember. The owner knows the name; the ids are the software's problem.
 *
 * Deliberately returns everything needed to decide *without a second question*:
 * whether the item is still active (a disabled item is a real answer, not an
 * empty result), how much is on hand right now, and what it is worth — so the
 * model can say "«نان» غیرفعال است" instead of "پیدا نشد".
 */
async function findItems(
  businessId: string,
  args: Record<string, unknown>,
  /** The branch this read resolved to; null = every branch (trusted/system reads). */
  locationId: string | null,
  /** Issue #883 §1: consented branch set for an MCP caller; null = all branches. */
  allowedBranchIds: string[] | null = null,
) {
  const search = typeof args.query === "string" ? args.query.trim() : "";
  const kind = args.kind === "menu" || args.kind === "inventory" ? args.kind : "all";
  if (search.length === 0) return { ok: false as const, data: { error: "عبارت جست‌وجو خالی است." } };

  // An MCP connection consented to a subset of branches finds only that
  // subset's items — even as candidates, an out-of-branch id would be a write
  // the branch gate refuses anyway, and the find would leak the item's
  // existence. Filter in the query, not after it, so the LIMIT cannot be
  // exhausted by invisible rows.
  const branchFilter =
    allowedBranchIds === null ? "" : "AND l.id = ANY($4::uuid[])";
  const branchParam = allowedBranchIds === null ? [] : [allowedBranchIds];
  if (allowedBranchIds !== null && allowedBranchIds.length === 0) {
    return { ok: false as const, data: { error: "این اتصال به هیچ شعبه‌ای اجازهٔ خواندن ندارد." } };
  }

  // ILIKE on both sides: an owner typing «نان» must find «نان باگت» and
  // «نان لواش», and typing «باگت» must find the same row.
  const pattern = `%${search}%`;
  const results: Record<string, unknown>[] = [];

  if (kind === "all" || kind === "inventory") {
    const { rows } = await query<{
      id: string;
      name: string;
      unit: string;
      is_active: boolean;
      is_produced: boolean;
      on_hand: string;
      avg_cost: string;
      location_name: string;
      location_id: string;
    }>(
      `SELECT i.id, i.name, i.unit, i.is_active, i.is_produced,
              trim_scale(COALESCE(sm.total, 0))::text AS on_hand,
              COALESCE(i.avg_cost, 0)::text AS avg_cost,
              l.name AS location_name, l.id AS location_id
         FROM inventory_items i
         JOIN locations l ON l.id = i.location_id
         LEFT JOIN LATERAL (
           SELECT sum(quantity) AS total
             FROM stock_movements sm
            WHERE sm.inventory_item_id = i.id AND sm.location_id = i.location_id
         ) sm ON true
        WHERE l.business_id = $1 AND i.name ILIKE $2
          AND ($3::uuid IS NULL OR l.id = $3) ${branchFilter}
        ORDER BY i.is_active DESC, i.name
        LIMIT 25`,
      [businessId, pattern, locationId, ...branchParam],
    );
    for (const row of rows) {
      results.push({
        kind: "inventory",
        kindLabel: "کالای انبار",
        inventoryItemId: row.id,
        name: row.name,
        unit: row.unit,
        branch: row.location_name,
        onHandQty: row.on_hand,
        isActive: row.is_active,
        statusLabel: row.is_active ? "فعال" : "غیرفعال",
        isProduced: row.is_produced,
        unitCost: moneyFields(Math.round(Number(row.avg_cost))),
      });
    }
  }

  if (kind === "all" || kind === "menu") {
    const { rows } = await query<{
      id: string;
      name: string;
      price: string;
      is_active: boolean;
      category_name: string | null;
      location_name: string;
    }>(
      `SELECT m.id, m.name, m.price::text AS price, m.is_active,
              c.name AS category_name, l.name AS location_name
       FROM menu_items m
       JOIN locations l ON l.id = m.location_id
       LEFT JOIN menu_categories c ON c.id = m.category_id AND c.location_id = m.location_id
        WHERE l.business_id = $1 AND m.name ILIKE $2
          AND ($3::uuid IS NULL OR l.id = $3) ${branchFilter}
        ORDER BY m.is_active DESC, m.name
        LIMIT 25`,
      [businessId, pattern, locationId, ...branchParam],
    );
    for (const row of rows) {
      results.push({
        kind: "menu",
        kindLabel: "آیتم منو",
        menuItemId: row.id,
        name: row.name,
        category: row.category_name,
        branch: row.location_name,
        price: moneyFields(Number(row.price)),
        isActive: row.is_active,
        statusLabel: row.is_active ? "فعال" : "غیرفعال",
      });
    }
  }

  return {
    ok: true as const,
    data: {
      query: search,
      matchCount: results.length,
      // An explicit "nothing matched" beats an empty array the model might
      // paper over with a plausible-sounding guess.
      note:
        results.length === 0
          ? `هیچ کالا یا آیتمی با نام «${search}» پیدا نشد. شاید نام دیگری دارد یا هنوز ثبت نشده است.`
          : null,
      matches: cap(results, 25),
    },
  };
}

/**
 * The waste question the owner actually asks — "how much bread have we thrown
 * away, ever?" — answered in one call, broken down by item and reason, with
 * Persian reason labels and Toman totals.
 *
 * Before this, that question forced the model to reach for the generic
 * valuation tool, which knows only what is on the shelf *now* and nothing about
 * what left it.
 */
async function wasteHistory(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const search = typeof args.itemQuery === "string" && args.itemQuery.trim().length > 0
    ? `%${args.itemQuery.trim()}%`
    : null;
  const dateFrom = readToolOptionalDate(args.dateFrom) ?? null;
  const dateTo = readToolOptionalDate(args.dateTo) ?? null;

  const { rows } = await query<{
    item_name: string;
    unit: string;
    waste_reason: string | null;
    quantity: string;
    cost: string;
    entries: string;
    first_at: string;
    last_at: string;
  }>(
    // The ledger of what left the shelf, not the shelf itself. Quantities are
    // stored negative for an outflow, so they are negated back here.
    `SELECT ii.name AS item_name, ii.unit, sm.waste_reason::text AS waste_reason,
            trim_scale(sum(-sm.quantity))::text AS quantity,
            COALESCE(sum(sm.cost_value_rial), 0)::text AS cost,
            count(*)::text AS entries,
            min(sm.occurred_at)::date::text AS first_at,
            max(sm.occurred_at)::date::text AS last_at
       FROM stock_movements sm
       JOIN inventory_items ii ON ii.id = sm.inventory_item_id AND ii.location_id = sm.location_id
       JOIN locations l ON l.id = sm.location_id
      WHERE l.business_id = $1 AND sm.type = 'waste'
        AND ($2::text IS NULL OR ii.name ILIKE $2)
        AND ($3::date IS NULL OR sm.occurred_at >= $3::date)
        AND ($4::date IS NULL OR sm.occurred_at < ($4::date + 1))
        AND ($5::uuid IS NULL OR sm.location_id = $5)
      GROUP BY ii.name, ii.unit, sm.waste_reason
      ORDER BY sum(sm.cost_value_rial) DESC NULLS LAST
      LIMIT 60`,
    [businessId, search, dateFrom, dateTo, locationId]
  );

  const lines = rows.map((row) => ({
    item: row.item_name,
    unit: row.unit,
    reason: labelFor(WASTE_REASON_LABELS, row.waste_reason),
    quantity: row.quantity,
    entryCount: Number(row.entries),
    cost: moneyFields(Number(row.cost)),
    firstAt: row.first_at,
    lastAt: row.last_at,
  }));
  const totalCost = rows.reduce((sum, row) => sum + Number(row.cost), 0);

  return {
    ok: true as const,
    data: {
      scope: {
        item: typeof args.itemQuery === "string" ? args.itemQuery : "همهٔ کالاها",
        dateFrom: dateFrom ?? "از ابتدا",
        dateTo: dateTo ?? "تا امروز",
      },
      lineCount: lines.length,
      note: lines.length === 0 ? "هیچ ضایعاتی با این شرایط ثبت نشده است." : null,
      totalCost: moneyFields(totalCost),
      lines,
    },
  };
}

/**
 * What this business's copy of the product actually is.
 *
 * The assistant is embedded in an app with ten industries, per-trade modules,
 * per-business feature flags and several branches — and it knew none of that.
 * It would offer to do things this business cannot do, and fail to mention
 * things it can. This is the orientation it was missing.
 */
async function describeApp(businessId: string, locationId: string | null) {
  const [{ rows: business }, { rows: locations }] = await Promise.all([
    query<{ name: string; industry: Industry }>(
      "SELECT name, industry FROM businesses WHERE id = $1",
      [businessId],
    ),
    query<{ name: string; is_active: boolean }>(
      `SELECT name, is_active FROM locations
        WHERE business_id = $1 AND ($2::uuid IS NULL OR id = $2)
        ORDER BY created_at`,
      [businessId, locationId],
    ),
  ]);

  const industry = business[0]?.industry ?? "food_service";
  const profile = industryProfile(industry);
  // The trade's own words: a café sells «سفارش», a shop sells «فاکتور». The
  // assistant should use the noun this owner uses, not F&B's by default.
  const vocabulary = {
    saleDocument: industryLabelFor(industry, "saleDocument"),
    saleDocumentPlural: industryLabelFor(industry, "saleDocumentPlural"),
    sellScreen: industryLabelFor(industry, "sellScreen"),
  };

  const features: string[] = [];
  for (const flag of ["inventory", "ledger", "reporting", "reservations", "delivery", "multi_location"]) {
    if (await isFeatureEnabled(businessId, flag)) features.push(flag);
  }

  return {
    ok: true as const,
    data: {
      business: business[0]?.name ?? null,
      industry: { code: industry, label: INDUSTRY_LABELS[industry] },
      brand: profile.brandTitle,
      salesModel: profile.salesModel,
      vocabulary,
      branches: locations.map((row) => ({ name: row.name, isActive: row.is_active })),
      modules: profile.modules.map((key) => String(key)),
      enabledFeatures: features,
      // What the assistant may CHANGE, in the owner's language — so it can say
      // "این کار از من برمی‌آید" or "این کار را باید خودتان از صفحهٔ … انجام
      // دهید" instead of guessing at its own reach.
      actionsICanPropose: ACTION_TYPES.map((type) => ({
        type,
        label: ACTION_CATALOG[type].label,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — inventory
// ---------------------------------------------------------------------------

async function stockValuation(businessId: string, locationId: string | null) {
  const { rows } = await query<{
    inventory_item_id: string;
    item_name: string;
    unit: string;
    stock_qty: string;
    valuation: string;
  }>(
    `SELECT inventory_item_id, item_name, unit, stock_qty::text, valuation::text
       FROM v_inventory_valuation
      WHERE business_id = $1 AND ($2::uuid IS NULL OR location_id = $2)
      ORDER BY valuation DESC`,
    [businessId, locationId],
  );
  const shaped = rows.map((r) => ({
    inventoryItemId: r.inventory_item_id,
    name: r.item_name,
    unit: r.unit,
    stockQty: Number(r.stock_qty),
    valuation: Number(r.valuation),
  }));
  return {
    totalValuation: shaped.reduce((sum, r) => sum + r.valuation, 0),
    items: cap(shaped, 50),
  };
}

async function supplierPerformance(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args, 90, locationId);
  const { rows } = await query<{
    supplier_id: string | null;
    supplier_name: string | null;
    purchase_count: string;
    total_spend: string;
    avg_lead_days: string | null;
  }>(
    `SELECT s.id AS supplier_id, s.name AS supplier_name,
            count(*)::text AS purchase_count,
            sum(p.total)::text AS total_spend,
            avg(extract(epoch FROM (p.received_at - p.ordered_at)) / 86400.0)::text AS avg_lead_days
       FROM purchases p
       JOIN locations l ON l.id = p.location_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id AND s.location_id = p.location_id
      WHERE l.business_id = $1 AND p.status = 'received'
        AND p.received_at IS NOT NULL AND p.received_at::date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR p.location_id = $4)
      GROUP BY s.id, s.name
      ORDER BY sum(p.total) DESC`,
    [businessId, dateFrom, dateTo, locationId],
  );
  return {
    dateFrom,
    dateTo,
    suppliers: cap(
      rows.map((r) => ({
        supplierId: r.supplier_id,
        name: r.supplier_name ?? "بدون تأمین‌کننده مشخص",
        purchaseCount: Number(r.purchase_count),
        totalSpend: Number(r.total_spend),
        avgLeadDays: r.avg_lead_days === null ? null : Math.round(Number(r.avg_lead_days) * 10) / 10,
      })),
      30,
    ),
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — reservations & floor
// ---------------------------------------------------------------------------

async function reservationConflicts(businessId: string, locationId: string | null) {
  const { rows } = await query<{
    table_name: string;
    a_id: string;
    a_customer: string;
    a_at: string;
    b_id: string;
    b_customer: string;
    b_at: string;
  }>(
    `SELECT dt.name AS table_name,
            a.id AS a_id, a.customer_name AS a_customer, a.reserved_at::text AS a_at,
            b.id AS b_id, b.customer_name AS b_customer, b.reserved_at::text AS b_at
       FROM reservations a
       JOIN reservations b ON b.table_id = a.table_id AND b.location_id = a.location_id AND a.id < b.id
       JOIN locations l ON l.id = a.location_id
       JOIN dining_tables dt ON dt.id = a.table_id AND dt.location_id = a.location_id
      WHERE l.business_id = $1
        AND ($2::uuid IS NULL OR l.id = $2)
        AND a.status IN ('booked', 'seated') AND b.status IN ('booked', 'seated')
        AND a.reserved_at >= now() - interval '1 day'
        AND a.reserved_at < b.reserved_at + make_interval(mins => b.duration_minutes)
        AND b.reserved_at < a.reserved_at + make_interval(mins => a.duration_minutes)
      ORDER BY a.reserved_at`,
    [businessId, locationId],
  );
  return {
    conflictCount: rows.length,
    conflicts: cap(
      rows.map((r) => ({
        table: r.table_name,
        first: { id: r.a_id, customer: r.a_customer, reservedAt: r.a_at },
        second: { id: r.b_id, customer: r.b_customer, reservedAt: r.b_at },
      })),
      30,
    ),
  };
}

async function tableTurnoverRate(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args, 30, locationId);
  const { rows } = await query<{
    table_id: string | null;
    table_name: string | null;
    session_count: string;
    avg_duration_minutes: string;
    avg_revenue: string;
  }>(
    `SELECT table_id, table_name, count(*)::text AS session_count,
            avg(duration_minutes)::text AS avg_duration_minutes, avg(revenue)::text AS avg_revenue
       FROM v_table_turnover
      WHERE business_id = $1 AND closed_at::date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR location_id = $4)
      GROUP BY table_id, table_name
      ORDER BY count(*) DESC`,
    [businessId, dateFrom, dateTo, locationId]
  );
  return {
    dateFrom,
    dateTo,
    tables: cap(
      rows.map((r) => ({
        tableId: r.table_id,
        name: r.table_name ?? "—",
        sessionCount: Number(r.session_count),
        avgDurationMinutes: Math.round(Number(r.avg_duration_minutes)),
        avgRevenue: Math.round(Number(r.avg_revenue)),
      })),
      30,
    ),
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — delivery
// ---------------------------------------------------------------------------

async function courierPerformance(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args, 30, locationId);
  const { rows } = await query<{
    courier_id: string | null;
    courier_name: string | null;
    delivery_count: string;
    revenue: string;
    fees: string;
    avg_delivery_minutes: string | null;
  }>(
    `SELECT courier_id, courier_name, sum(delivery_count)::text AS delivery_count,
            sum(revenue)::text AS revenue, sum(fees)::text AS fees,
            avg(avg_delivery_minutes)::text AS avg_delivery_minutes
       FROM v_courier_performance
      WHERE business_id = $1 AND delivery_date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR location_id = $4)
      GROUP BY courier_id, courier_name
      ORDER BY sum(delivery_count) DESC`,
    [businessId, dateFrom, dateTo, locationId]
  );
  return {
    dateFrom,
    dateTo,
    couriers: cap(
      rows.map((r) => ({
        courierId: r.courier_id,
        name: r.courier_name ?? "نامشخص",
        deliveryCount: Number(r.delivery_count),
        revenue: Number(r.revenue),
        fees: Number(r.fees),
        avgDeliveryMinutes: r.avg_delivery_minutes === null ? null : Math.round(Number(r.avg_delivery_minutes)),
      })),
      30,
    ),
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — customers
// ---------------------------------------------------------------------------

/**
 * Issue #947 (TEAM-F01) — the assistant is a *reader* of the shared party record,
 * so it reads through the caller's own audience rather than the raw row. A member
 * whose grants stop at `parties.view` must not be able to ask the assistant for the
 * personnel fields their own directory withholds; a trusted internal caller (no
 * permission set at all, e.g. a scheduled job) keeps the full record.
 */
function aiPartyAudience(permissions?: ReadonlySet<Permission>): PartyReadAudience {
  return permissions === undefined
    ? FULL_PARTY_AUDIENCE
    : partyReadAudienceForPermissions([...permissions]);
}

async function customerProfile(
  businessId: string,
  args: Record<string, unknown>,
  locationId: string | null,
  audience: PartyReadAudience = FULL_PARTY_AUDIENCE,
) {
  const customerId = typeof args.customerId === "string" ? args.customerId : "";
  if (!customerId) return { error: "customerId لازم است." };
  const customer = await getCustomer(businessId, customerId, audience);
  if (!customer) return { error: "مشتری یافت نشد." };

  const { rows } = await query<{
    order_count: string;
    total_spent: string;
    first_order: string | null;
    last_order: string | null;
    avg_ticket: string | null;
  }>(
    `SELECT count(*)::text AS order_count, coalesce(sum(o.total), 0)::text AS total_spent,
            min(o.closed_at)::text AS first_order, max(o.closed_at)::text AS last_order,
            avg(o.total)::text AS avg_ticket
       FROM orders o
       JOIN locations l ON l.id = o.location_id
      WHERE l.business_id = $1 AND o.customer_id = $2 AND o.status = 'completed'
        AND ($3::uuid IS NULL OR o.location_id = $3)`,
    [businessId, customerId, locationId],
  );
  const stats = rows[0];

  return {
    scopeNote: "اطلاعات پایهٔ پرونده از CRM تجمیعی است؛ آمار خرید این پاسخ فقط برای شعبهٔ فعال شماست.",
    customer,
    orderCount: Number(stats?.order_count ?? 0),
    totalSpent: Number(stats?.total_spent ?? 0),
    firstOrderAt: stats?.first_order ?? null,
    lastOrderAt: stats?.last_order ?? null,
    avgTicket: stats?.avg_ticket ? Math.round(Number(stats.avg_ticket)) : null,
  };
}

async function atRiskCustomers(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const minOrders = Number.isFinite(Number(args.minOrders)) ? Math.max(1, Number(args.minOrders)) : 3;
  const lapsedDays = Number.isFinite(Number(args.lapsedDays)) ? Math.max(1, Number(args.lapsedDays)) : 30;

  const { rows } = await query<{
    id: string;
    name: string;
    phone: string | null;
    order_count: string;
    total_spent: string;
    last_order: string;
  }>(
    `SELECT c.id, c.name, c.phone, count(o.id)::text AS order_count,
            sum(o.total)::text AS total_spent, max(o.closed_at)::text AS last_order
       FROM parties c
       JOIN orders o ON o.customer_id = c.id AND o.status = 'completed'
       JOIN locations l ON l.id = o.location_id AND l.business_id = c.business_id
      WHERE c.business_id = $1 AND c.is_active
        AND ($4::uuid IS NULL OR o.location_id = $4)
      GROUP BY c.id, c.name, c.phone
      HAVING count(o.id) >= $2 AND max(o.closed_at) < now() - make_interval(days => $3::int)
      ORDER BY sum(o.total) DESC`,
    [businessId, minOrders, lapsedDays, locationId]
  );
  return {
    minOrders,
    lapsedDays,
    customers: cap(
      rows.map((r) => ({
        customerId: r.id,
        name: r.name,
        phone: r.phone,
        historicOrderCount: Number(r.order_count),
        historicTotalSpent: Number(r.total_spent),
        lastOrderAt: r.last_order,
      })),
      20,
    ),
  };
}

// ---------------------------------------------------------------------------
// Phase 36 — CRM read tools
//
// Four tools, and the shape of the set is the decision: the assistant may
// *look* at the customer base in the CRM's own terms (segments, one person's
// history, a search) and may not act on it beyond a tag and a note. Consent is
// the line. There is no tool that grants or revokes permission to contact
// someone, and no tool that merges two records, because both are irreversible
// judgements about a real person that must carry a human's name.
//
// `preview_customer_segment` deserves its own note: it takes the same JSON
// definition the builder writes, and it goes through `previewSegment`, so the
// consent filter is the *service's*, applied in SQL. The model cannot ask for
// an unfiltered audience by phrasing the request differently, because the
// unfiltered path does not exist above the service layer.
// ---------------------------------------------------------------------------

async function listCustomerSegmentsTool(businessId: string) {
  const segments = await listSegmentsWithCounts(businessId);
  return {
    scopeNote: "بخش‌های مشتریان و شمار اعضا متعلق به فهرست CRM تجمیعی کل کسب‌وکار هستند.",
    segments: cap(
      segments.map((segment) => ({
        segmentId: segment.id,
        name: segment.name,
        description: segment.description,
        memberCount: segment.memberCount,
        isBuiltin: segment.isBuiltin,
        // The rules in Persian, so the model can explain a segment without
        // having to interpret the raw JSON out loud at an owner.
        rules: describeSegment(segment.definition, (rial) => `${Math.round(rial / 10)} تومان`),
      })),
      30,
    ),
  };
}

async function previewCustomerSegmentTool(businessId: string, args: Record<string, unknown>) {
  const problems = validateSegmentDefinition(args.definition ?? {});
  if (problems.length > 0) return { error: `تعریف بخش نامعتبر است: ${problems.join("، ")}` };

  const requestedPurpose = args.purpose ?? "view";
  if (!isSegmentPurpose(requestedPurpose)) {
    return { error: "هدف بخش نامعتبر است؛ از view، sms یا email استفاده کن." };
  }
  const purpose: SegmentPurpose = requestedPurpose;

  const preview = await previewSegment(businessId, args.definition as SegmentDefinition, {
    purpose,
    sampleSize: 10,
  });

  return {
    scopeNote: "پیش‌نمایش مخاطب از CRM تجمیعی کل کسب‌وکار است، نه یک شعبه.",
    purpose,
    count: preview.count,
    totalBeforeConsent: preview.totalBeforeConsent,
    // Spelled out rather than left for the model to infer from two numbers: the
    // gap between them is the fact an owner most needs said plainly.
    consentNote:
      purpose === "view"
        ? "این عدد فیلتر رضایت ندارد و فقط برای دیدن است؛ برای ارسال، purpose را sms یا email بگذار."
        : `${preview.totalBeforeConsent} نفر با این شرط‌ها همخوانی دارند، اما تنها ${preview.count} نفرشان اجازهٔ دریافت داده‌اند. تفاوت این دو عدد را به کاربر بگو.`,
    sample: cap(
      preview.sample.map((member) => ({
        customerId: member.id,
        name: member.name,
        orderCount: member.orderCount,
        totalSpentRial: member.totalSpentRial,
        lastPurchaseDate: member.lastPurchaseDate,
        lifecycleStage: member.lifecycleStage,
      })),
      10,
    ),
  };
}

async function customerTimelineTool(
  businessId: string,
  args: Record<string, unknown>,
  /*
   * Issue #947 (TEAM-F01) — the timeline reads the same `parties` row the directory
   * does, so it answers through the same audience: a member of staff who is also a
   * customer keeps the assistant from showing the address and notes their own party
   * read withholds (`getCustomerFile`).
   */
  audience: PartyReadAudience = FULL_PARTY_AUDIENCE,
) {
  const customerId = typeof args.customerId === "string" ? args.customerId : "";
  if (!customerId) return { error: "customerId لازم است." };

  const file = await getCustomerFile(businessId, customerId, audience);
  if (!file) return { error: "مشتری یافت نشد." };

  const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Number(args.limit)) : 25;
  const events = await customerTimeline(businessId, customerId, { limit });

  return {
    scopeNote: "پرونده و رویدادهای CRM این مشتری تجمیعی بین همهٔ شعب کسب‌وکار هستند.",
    customer: {
      customerId: file.id,
      name: file.name,
      phone: file.phone,
      tags: file.tags,
      orderCount: file.stats.orderCount,
      totalSpentRial: file.stats.totalSpentRial,
      lastPurchaseDate: file.stats.lastPurchaseDate,
      daysSinceLastPurchase: file.stats.daysSinceLastPurchase,
      loyaltyPoints: file.stats.loyaltyPoints,
      openCases: file.stats.openCases,
      openDeals: file.stats.openDeals,
      lifecycleStage: file.rfm.stage,
      // Included so the model never suggests "پیامک بفرست" to someone who has
      // not agreed to be messaged.
      smsConsent: file.smsConsent,
      marketingConsent: file.marketingConsent,
    },
    events: cap(
      events.map((event) => ({
        at: event.at,
        kind: event.kind,
        kindLabel: event.kindLabel,
        summary: event.summary,
        amount: event.amount ?? null,
      })),
      limit,
    ),
  };
}

async function findCustomersTool(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const search = typeof args.query === "string" ? args.query.trim() : "";
  if (!search) return { error: "عبارت جست‌وجو خالی است." };

  // Search the canonical phone as well as the typed one: an owner reading
  // «۰۹۱۲…» off a receipt must find the customer stored as «+98912…».
  //
  // Phase 24 Wave 3 — three phone predicates now, in the order they will
  // outlive each other. `phoneMatchSql` is the exact match, on the blind index
  // where the row is encrypted and on `phone_e164` where it is not.
  // `phone_last4` is the last-four lookup, which is the one partial search
  // kept alive past step 3. `c.phone ILIKE` is arbitrary substring and dies
  // with the plaintext column — the same accepted loss recorded for
  // parties-service.ts, and the reason last-four is here at all.
  const keys = await phoneMatchKeys(businessId, search);

  const { rows } = await query<{
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    tags: string[] | null;
    is_active: boolean;
    merged_into_id: string | null;
    order_count: string;
    total_spent: string;
    last_order: string | null;
  }>(
    `SELECT c.id, c.name, c.phone, c.email, c.tags, c.is_active, c.merged_into_id,
            count(o.id)::text AS order_count,
            COALESCE(sum(o.total), 0)::text AS total_spent,
            max(o.closed_at)::text AS last_order
       FROM parties c
       LEFT JOIN orders o
         ON o.customer_id = c.id AND o.status = 'completed'
        AND ($6::uuid IS NULL OR o.location_id = $6)
        AND EXISTS (
          SELECT 1 FROM locations scoped_l
           WHERE scoped_l.id = o.location_id AND scoped_l.business_id = c.business_id
        )
      WHERE c.business_id = $1
        AND (c.name ILIKE $2 OR c.phone ILIKE $2 OR c.email ILIKE $2
             OR ${phoneMatchSql("c", "$3", "$4")}
             OR ($5::text IS NOT NULL AND c.phone_last4 = $5))
      GROUP BY c.id
      ORDER BY c.is_active DESC, sum(o.total) DESC NULLS LAST, c.name
      LIMIT 25`,
    [businessId, `%${search}%`, keys.bidx, keys.e164, keys.last4, locationId]
  );

  return {
    scopeNote: "جست‌وجو از دفتر مشتریان مشترک کل کسب‌وکار است؛ آمار سفارش و هزینه فقط از شعبهٔ فعال می‌آید.",
    query: search,
    customers: cap(
      rows.map((row) => ({
        customerId: row.id,
        name: row.name,
        phone: row.phone,
        email: row.email,
        tags: row.tags ?? [],
        orderCount: Number(row.order_count),
        totalSpentRial: Number(row.total_spent),
        lastOrderAt: row.last_order,
        isActive: row.is_active,
        // A merged record is kept, not deleted, so it can still be found —
        // saying so stops the model reporting a duplicate as a live customer.
        statusLabel: row.merged_into_id
          ? "ادغام‌شده در پروندهٔ دیگر"
          : row.is_active
            ? "فعال"
            : "بایگانی‌شده",
      })),
      25,
    ),
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — accounting suite
// ---------------------------------------------------------------------------

async function unreconciledBankLines(businessId: string) {
  // Same three accounts «تطبیق بانکی» itself reconciles — بانک included, since
  // a cheque clears into it (Phase 30) and its unreconciled movements were
  // invisible to the assistant while the screen could not reconcile them
  // either.
  const accountCodes: { code: string; label: ReconcilableAccount }[] = RECONCILABLE_ACCOUNTS.map((label) => ({
    code: RECONCILABLE_ACCOUNT_CODES[label],
    label,
  }));
  const results: Record<string, unknown>[] = [];
  for (const { code, label } of accountCodes) {
    const { rows } = await query<{
      journal_line_id: string;
      entry_date: string;
      memo: string | null;
      debit: string;
      credit: string;
    }>(
      `SELECT jl.id::text AS journal_line_id, je.entry_date::text AS entry_date, je.memo, jl.debit, jl.credit
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.entry_id
         JOIN accounts a ON a.id = jl.account_id
        WHERE je.business_id = $1 AND a.code = $2
          AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines brl WHERE brl.journal_line_id = jl.id)
        ORDER BY je.entry_date`,
      [businessId, code],
    );
    const lines = rows.map((r) => ({
      journalLineId: r.journal_line_id,
      entryDate: r.entry_date,
      memo: r.memo,
      debit: Number(r.debit),
      credit: Number(r.credit),
    }));
    results.push({
      account: label,
      accountLabel: labelFor(RECONCILABLE_ACCOUNT_LABELS, label),
      unreconciledCount: lines.length,
      netAmount: lines.reduce((sum, l) => sum + l.debit - l.credit, 0),
      lines: cap(lines, 20),
    });
  }
  return {
    scopeNote: "این گزارش ردیف‌های تطبیق‌نشدهٔ دفتر تجمیعی کل کسب‌وکار و همهٔ شعب را می‌خواند.",
    accounts: results,
  };
}

async function apUpcoming(businessId: string) {
  const aging = await getApAging(businessId);
  return {
    scopeNote: "این گزارش از دفتر پرداختنی تجمیعی کل کسب‌وکار و همهٔ شعب است.",
    asOfDate: aging.asOfDate,
    note: "این کسب‌وکار تاریخ سررسید فاکتور را ثبت نمی‌کند؛ فهرست بر اساس قدمت فاکتور (قدیمی‌ترین اول) مرتب شده تا اولویت پرداخت را نشان دهد.",
    totals: aging.totals,
    suppliers: cap(aging.rows, 30),
  };
}

// ---------------------------------------------------------------------------
// Wave 1 — cross-branch & forecasting
// ---------------------------------------------------------------------------

async function branchComparison(businessId: string, args: Record<string, unknown>) {
  const { dateFrom, dateTo } = await defaultRange(businessId, args);
  const branches = await listBranches(businessId);

  const { rows: sales } = await query<{
    location_id: string;
    order_count: string;
    revenue: string;
  }>(
    `SELECT location_id, sum(order_count)::text AS order_count, sum(total)::text AS revenue
       FROM v_sales_by_day
      WHERE business_id = $1 AND sale_date BETWEEN $2 AND $3
      GROUP BY location_id`,
    [businessId, dateFrom, dateTo],
  );
  const salesByLocation = new Map(
    sales.map((r) => [r.location_id, { orderCount: Number(r.order_count), revenue: Number(r.revenue) }]),
  );

  const { rows: wages } = await query<{ location_id: string; labor_cost: string }>(
    `SELECT location_id, coalesce(sum(monthly_wage), 0)::text AS labor_cost
       FROM users WHERE business_id = $1 AND is_active AND location_id IS NOT NULL
       GROUP BY location_id`,
    [businessId],
  );
  const laborByLocation = new Map(wages.map((r) => [r.location_id, Number(r.labor_cost)]));

  return {
    scopeNote: "مقایسهٔ تجمیعی همهٔ شعب؛ اجرای آن فقط با گزارش‌های business-wide مجاز است.",
    dateFrom,
    dateTo,
    note: "«هزینهٔ نیروی انسانی» برآورد حقوق ماهانهٔ کارکنان فعال هر شعبه است، نه هزینهٔ واقعی دورهٔ گزارش.",
    branches: branches.map((b) => ({
      branchId: b.id,
      name: b.name,
      isActive: b.isActive,
      orderCount: salesByLocation.get(b.id)?.orderCount ?? 0,
      revenue: salesByLocation.get(b.id)?.revenue ?? 0,
      estimatedMonthlyLaborCost: laborByLocation.get(b.id) ?? 0,
    })),
  };
}

async function forecastDemand(businessId: string, args: Record<string, unknown>, locationId: string | null) {
  const horizonDays = Number.isFinite(Number(args.horizonDays))
    ? Math.min(Math.max(1, Number(args.horizonDays)), 30)
    : 7;
  const lookbackDays = 28;
  // Same reason as defaultRange: the views this averages over are bucketed by
  // business date, so the window has to be expressed in them too.
  const dateTo = locationId
    ? await locationBusinessToday(businessId, locationId)
    : await businessToday(businessId);
  const dateFrom = shiftIsoDate(dateTo, -(lookbackDays - 1));
  const menuItemId = typeof args.menuItemId === "string" ? args.menuItemId : null;

  const disclaimer = "این یک تخمین است، نه یک پیش‌بینی قطعی — بر اساس میانگین فروش ۲۸ روز گذشته محاسبه شده است.";

  if (menuItemId) {
    const { rows } = await query<{ item_name: string | null; quantity: string }>(
      `SELECT max(item_name) AS item_name, coalesce(sum(quantity), 0)::text AS quantity
         FROM v_menu_item_performance
        WHERE business_id = $1 AND menu_item_id = $2 AND sale_date BETWEEN $3 AND $4
          AND ($5::uuid IS NULL OR location_id = $5)`,
      [businessId, menuItemId, dateFrom, dateTo, locationId],
    );
    const totalQty = Number(rows[0]?.quantity ?? 0);
    const dailyAvg = totalQty / lookbackDays;
    return {
      disclaimer,
      menuItemId,
      itemName: rows[0]?.item_name ?? null,
      lookbackDays,
      horizonDays,
      historicalDailyAverage: Math.round(dailyAvg * 100) / 100,
      estimatedQuantity: Math.round(dailyAvg * horizonDays),
    };
  }

  const { rows } = await query<{ order_count: string; revenue: string }>(
    `SELECT coalesce(sum(order_count), 0)::text AS order_count, coalesce(sum(total), 0)::text AS revenue
       FROM v_sales_by_day
      WHERE business_id = $1 AND sale_date BETWEEN $2 AND $3
        AND ($4::uuid IS NULL OR location_id = $4)`,
    [businessId, dateFrom, dateTo, locationId],
  );
  const dailyOrders = Number(rows[0]?.order_count ?? 0) / lookbackDays;
  const dailyRevenue = Number(rows[0]?.revenue ?? 0) / lookbackDays;
  return {
    disclaimer,
    lookbackDays,
    horizonDays,
    historicalDailyAverageOrders: Math.round(dailyOrders * 100) / 100,
    historicalDailyAverageRevenue: Math.round(dailyRevenue),
    estimatedOrders: Math.round(dailyOrders * horizonDays),
    estimatedRevenue: Math.round(dailyRevenue * horizonDays),
  };
}

// ---------------------------------------------------------------------------
// Wave 3 — cashier/waiter assistant (read-only, active location only)
// ---------------------------------------------------------------------------

function needsFloorScope(scope: FloorReadScope | undefined): scope is FloorReadScope {
  return Boolean(scope && (scope.role === "cashier" || scope.role === "waiter"));
}

type FloorMenuItemRow = {
  id: string;
  name: string;
  description: string | null;
  price: string;
  category_name: string | null;
  ingredients: unknown;
};

/**
 * Returns only ingredients explicitly recorded in the recipe. The data model
 * has no structured allergen field; that absence is deliberately surfaced to
 * the model instead of guessing from ingredient names.
 */
async function floorMenuItemDetails(scope: FloorReadScope, args: Record<string, unknown>) {
  const menuItemId = typeof args.menuItemId === "string" ? args.menuItemId.trim() : "";
  const search = typeof args.query === "string" ? args.query.trim().slice(0, 120) : "";
  if (!menuItemId && !search) {
    return { error: "برای جست‌وجوی منو، نام یا شناسهٔ آیتم لازم است." };
  }

  const itemCondition = menuItemId
    ? "mi.id = $2"
    : "mi.name ILIKE ('%' || $2 || '%')";
  const selector = menuItemId || search;
  const { rows } = await query<FloorMenuItemRow>(
    `SELECT mi.id, mi.name, mi.description, mi.price::text, mc.name AS category_name,
            COALESCE(
              jsonb_agg(
                jsonb_build_object(
                  'inventoryItemId', ii.id,
                  'name', ii.name,
                  'unit', ii.unit,
                  'quantity', mii.quantity::text
                )
                ORDER BY ii.name
              ) FILTER (WHERE ii.id IS NOT NULL),
              '[]'::jsonb
            ) AS ingredients
       FROM menu_items mi
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id AND mc.location_id = mi.location_id
       LEFT JOIN menu_item_ingredients mii ON mii.menu_item_id = mi.id
       LEFT JOIN inventory_items ii ON ii.id = mii.inventory_item_id AND ii.location_id = mi.location_id
      WHERE mi.location_id = $1 AND mi.is_active AND ${itemCondition}
      GROUP BY mi.id, mi.name, mi.description, mi.price, mc.name
      ORDER BY mi.name
      LIMIT 8`,
    [scope.locationId, selector],
  );

  return {
    locationId: scope.locationId,
    items: rows.map((row) => {
      const ingredients = Array.isArray(row.ingredients) ? row.ingredients : [];
      return {
        menuItemId: row.id,
        name: row.name,
        category: row.category_name,
        description: row.description,
        price: Number(row.price),
        ingredients,
        recipeAvailable: ingredients.length > 0,
        allergenData: {
          status: "not_recorded" as const,
          warning:
            "برای این آیتم فیلد آلرژن ساخت‌یافته ثبت نشده است. مواد اولیهٔ نمایش‌داده‌شده فقط دستور ثبت‌شده‌اند و ایمن‌بودن غذا را تأیید نمی‌کنند.",
        },
      };
    }),
  };
}

async function floorBillSplitPreview(scope: FloorReadScope, args: Record<string, unknown>) {
  const tableSessionId = typeof args.tableSessionId === "string" ? args.tableSessionId.trim() : "";
  const tableName = typeof args.tableName === "string" ? args.tableName.trim().slice(0, 120) : "";
  const guests = Math.trunc(Number(args.guests));
  if (!tableSessionId && !tableName) {
    return { error: "برای پیش‌نمایش تقسیم، نام میز یا شناسهٔ نشست میز لازم است." };
  }
  if (!Number.isFinite(guests) || guests < 1 || guests > 50) {
    return { error: "تعداد مهمان باید عددی بین ۱ تا ۵۰ باشد." };
  }

  const selectorSql = tableSessionId
    ? "ts.id = $2"
    : `EXISTS (
        SELECT 1
          FROM table_session_tables selector_link
          JOIN dining_tables selector_table ON selector_table.id = selector_link.table_id
         WHERE selector_link.session_id = ts.id
           AND selector_link.released_at IS NULL
           AND lower(selector_table.name) = lower($2)
      )`;

  const { rows } = await query<{ id: string; table_name: string | null }>(
    `SELECT ts.id,
            (
              SELECT dt.name
                FROM table_session_tables tst
                JOIN dining_tables dt ON dt.id = tst.table_id
               WHERE tst.session_id = ts.id AND tst.released_at IS NULL
               ORDER BY dt.sort_order, dt.name
               LIMIT 1
            ) AS table_name
       FROM table_sessions ts
      WHERE ts.location_id = $1
        AND ts.status = 'open'
        AND ${selectorSql}
        AND (
          $4::boolean
          OR EXISTS (
            SELECT 1
              FROM table_session_tables allowed_link
              JOIN dining_tables allowed_table ON allowed_table.id = allowed_link.table_id
              JOIN floor_sections allowed_section ON allowed_section.id = allowed_table.section_id
             WHERE allowed_link.session_id = ts.id
               AND allowed_link.released_at IS NULL
               AND allowed_section.assigned_waiter_id = $3
          )
        )
      LIMIT 2`,
    [scope.locationId, tableSessionId || tableName, scope.userId, scope.role === "cashier"],
  );
  const session = rows[0];
  if (!session) {
    return { error: "نشست بازِ قابل‌دسترسی برای این میز پیدا نشد." };
  }
  if (rows.length > 1) {
    return { error: "بیش از یک نشست باز پیدا شد؛ شناسهٔ نشست میز را مشخص کنید." };
  }

  const bill = await computeSessionBill(session.id);
  return {
    tableSessionId: session.id,
    tableName: session.table_name,
    guests,
    total: bill.total,
    equalShares: evenSplit(bill.total, guests),
    lines: cap(
      bill.lines.map((line) => ({
        name: line.name,
        amount: line.amount,
      })),
      50,
    ),
    notice:
      "این فقط پیش‌نمایش تقسیم برابر است و هیچ پرداخت یا تقسیم صورت‌حسابی ثبت نشده است؛ اجرای نهایی فقط از جریان عادی POS انجام می‌شود.",
  };
}

// ---------------------------------------------------------------------------

function websiteToolError(code: string): string {
  if (code === "not_connected") return "وب‌سایتی به این کسب‌وکار متصل نیست؛ از «اتصال‌ها ← وب‌سایت» می‌توان متصل کرد.";
  return (WEBSITE_ERROR_LABELS as Record<string, string>)[code] ?? code;
}

export async function runReadTool(
  name: string,
  args: Record<string, unknown>,
  businessId: string,
  floorScope?: FloorReadScope,
  /**
   * Phase G — the signed-in member, needed by the workspace tools and by
   * nothing else. It is the ONLY source of "mine": `list_workspace_tasks`
   * with `mine: true` means this user, never a user id the model wrote, which
   * is what keeps a prompt from reading somebody else's task list. Absent
   * (a platform turn, a scheduled job) the workspace tools decline rather
   * than falling back to "everyone".
   */
  actorUserId?: string,
  permissions?: ReadonlySet<Permission>,
  /** Set only by an authenticated connection whose credential is branch-pinned. */
  pinnedLocationId?: string,
  /**
   * Issue #883 §1 — when the caller is an MCP connection: the branches the
   * connection's owner consented to. Absent means "no branch restriction"
   * (in-app assistant, internal callers); for MCP server.ts always supplies
   * it from the connection's stored grants. A consented branch must still pass
   * the live authorizer's own branch access below — consent only narrows.
   */
  mcpScope?: McpReadScope,
): Promise<ToolResult> {
  // The provider-facing catalogue and production executor paths pass an
  // effective permission set. Keep the low-level executor compatible with
  // trusted legacy/internal callers that predate capability enforcement; the
  // explicit system-read wrapper supplies a full trusted set for background
  // jobs, while user-facing calls must never omit this argument.
  if (permissions && !canUseAiTool(name, permissions)) {
    return { ok: false, data: { error: "دسترسی لازم برای این ابزار را ندارید." } };
  }
  /**
   * External MCP tools (issue #1473) are dispatched before the domain switch:
   * their names are built from a tenant's registered server, so they have no
   * entry in the static catalogue. The permission gate above already applied
   * `ai.use` through `canUseAiTool`, and `callExternalMcpTool` re-checks the
   * server row, the per-tool allowlist and the tool's existence on every call —
   * a catalogue entry is never treated as authority.
   */
  if (isExternalMcpToolName(name)) {
    return callExternalMcpTool({
      actorUserId,
      args: args ?? {},
      businessId,
      name,
    });
  }
  /**
   * Whether a business-wide (branch-aggregating) answer may be given.
   * The MCP catalogue hides these tools from branch-pinned connections, and
   * the dispatcher refuses them; this is the executor-level fail close so a
   * future caller path cannot inherit the leak.
   */
  const businessWideOk = !mcpScope || mcpScope.allowedBranchIds === null;
  // Accounting/CX list reads take a model-supplied `limit`; clamp it so a
  // verbose prompt cannot ask the register for 10 000 rows in one call.
  const limitArg = (value: unknown, fallback = 50, max = 100): number => {
    const parsed = typeof value === "number" ? Math.trunc(value) : fallback;
    return Math.min(max, Math.max(1, parsed));
  };
  const businessWideRefusal = (toolFa: string): ToolResult => ({
    ok: false,
    data: {
      error:
        `ابزار «${toolFa}» پاسخ تجمیعی از همهٔ شعبه‌ها می‌سازد و این اتصال فقط به شعبه‌های مشخص ` +
        "اجازهٔ دیدن دارد. برای خواندن تجمیعی، اتصال را به «همهٔ شعبه‌ها» مجاز کنید.",
    },
  });
  const dateError = readToolDateError(name, args);
  if (dateError) return { ok: false, data: { error: dateError } };

  // Issue #799 §23 — the AEC read tools. Kept out of the switch below for the
  // same reason the workspace tools are: they share one executor, and that
  // executor needs the business's industry (an AEC question from a café must
  // be refused with a sentence, not answered with an empty list).
  if (isAecAiToolName(name)) {
    // The AEC reads go through the workspace services, which are scoped to the
    // signed-in member (#761), so they need the same owner the workspace tools
    // build below — and the same refusal when there is none.
    if (!actorUserId) {
      return { ok: false, data: { error: "این ابزار به کاربر وارد‌شده نیاز دارد." } };
    }
    // Issue #1110 — every AEC read rechecks the same Workspace availability at
    // execution time. Tool-list filtering is never the authorization.
    const access = await workspaceAccessFor(businessId, permissions ?? new Set());
    if (!access.available) {
      return {
        ok: false,
        data: {
          error: "workspace_not_available",
          reason: access.reason,
          message: "«میز کار من» برای این کسب‌وکار در دسترس نیست.",
        },
      };
    }
    const industry = await getBusinessIndustry(businessId);
    const result = await runAecReadTool(
      name,
      args,
      { businessId, actorUserId, access: workspaceAccessFlags(permissions ?? new Set()) },
      industry,
    );
    return result.ok
      ? { ok: true, data: result.data }
      : { ok: false, data: { error: result.error ?? "خطا در خواندن داده‌های پروژه" } };
  }

  // Phase G — «میز کار من». Kept out of the switch below because the four
  // tools share one executor and one extra gate (a caller identity).
  if (isWorkspaceToolName(name)) {
    if (!actorUserId) {
      return { ok: false, data: { error: "این ابزار به کاربر وارد‌شده نیاز دارد." } };
    }
    // Issue #1110 — execution-time revalidation: an ineligible/inactive/
    // unauthorized tenant cannot read project data through the assistant even if
    // an old conversation or a hand-crafted prompt names the tool.
    const access = await workspaceAccessFor(businessId, permissions ?? new Set());
    if (!access.available) {
      return {
        ok: false,
        data: {
          error: "workspace_not_available",
          reason: access.reason,
          message: "«میز کار من» برای این کسب‌وکار در دسترس نیست.",
        },
      };
    }
    const result = await runWorkspaceReadTool(name, args, {
      businessId,
      actorUserId,
      // Same access flags the screens use. No permission set (an internal
      // caller) means membership only — fail closed, never "everything".
      access: workspaceAccessFlags(permissions ?? new Set()),
    });
    return result.ok
      ? { ok: true, data: result.data }
      : { ok: false, data: { error: result.error ?? "خطا در خواندن میز کار" } };
  }

  // Trading, stock and branch operations are narrower than a business's
  // tenant scope. A user read resolves their current branch; an MCP credential
  // is pinned to the branch its issuer approved; trusted system callers with
  // neither identity keep their explicit tenant-wide system scope. `undefined`
  // is the fail-closed state (an identified member with no accessible branch).
  //
  // Issue #883 §1 adds a second, independent gate for MCP: the connection's
  // branch consent. A consent-restricted read resolves its branch from the
  // consent (primary / the one consented / the explicitly-named one) and the
  // authorizer must still reach that branch live — a read passes both.
  const consentRestricted = Boolean(mcpScope && mcpScope.allowedBranchIds !== null);
  let branchLocationPromise: Promise<string | null | undefined> | undefined;
  const branchLocationForRead = () => {
    branchLocationPromise ??= (async () => {
      if (consentRestricted) {
        const consented = await pinnedLocation(businessId, args, mcpScope);
        if (!consented.ok || !consented.locationId) return undefined;
        if (actorUserId) {
          const assigned = await resolveActiveLocationForUser(businessId, actorUserId, consented.locationId);
          if (assigned?.id !== consented.locationId) return undefined;
        }
        return consented.locationId;
      }
      if (pinnedLocationId !== undefined) {
        if (!pinnedLocationId.trim()) return undefined;
        if (actorUserId) {
          const assigned = await resolveActiveLocationForUser(businessId, actorUserId, pinnedLocationId);
          if (assigned?.id !== pinnedLocationId) return undefined;
        }
        return pinnedLocationId;
      }
      if (!actorUserId) return null;
      const assigned = await resolveActiveLocationForUser(businessId, actorUserId);
      return assigned?.id;
    })();
    return branchLocationPromise;
  };
  const noBranchAccess: ToolResult = {
    ok: false,
    data: { error: reportScopeDenialReasonText("no_accessible_branch") },
  };
  /**
   * The single branch a branch-only tool reads: the consent's own refusal
   * messages first (they tell the model what to pass), then the live branch
   * gate. A trusted system read with no pin or actor falls back to primary.
   */
  const consentedPin = async (): Promise<PinnedLocation> => {
    const consented = await pinnedLocation(businessId, args, mcpScope);
    if (!consented.ok) return consented;
    const location = await branchLocationForRead();
    if (location === undefined) {
      return { ok: false, error: reportScopeDenialReasonText("no_accessible_branch") };
    }
    return { ok: true, locationId: location ?? consented.locationId };
  };
  /** Whether a record's own branch is outside the consent or the live branch gate. */
  const branchOutOfScope = async (locationId: string): Promise<boolean> => {
    if (consentRestricted && !mcpScope!.allowedBranchIds!.includes(locationId)) return true;
    if (!consentRestricted && pinnedLocationId !== undefined && pinnedLocationId !== locationId) return true;
    if (actorUserId) {
      const assigned = await resolveActiveLocationForUser(businessId, actorUserId, locationId);
      if (assigned?.id !== locationId) return true;
    }
    return false;
  };
  const branchRead = async (
    read: (locationId: string | null) => Promise<unknown>,
  ): Promise<ToolResult> => {
    const locationId = await branchLocationForRead();
    if (locationId === undefined) return noBranchAccess;
    return { ok: true, data: await read(locationId) };
  };
  // ESH-249 / #1674 — the shared context of the operational catalogue/stock
  // reads: the Accounting app must be usable right now, the branch is the
  // connection's authorized branch (or the primary branch for a trusted
  // system read), and the industry selects the adapter.
  // ESH-249 follow-up (#1674): the vehicle permissions ride the same explicit
  // effective permission set the executor already enforces. `vehicles.view`
  // is required in addition to `inventory.view` for automotive reads (the
  // vehicle API's own gate); `vehicles.cost_view` decides the cost/margin
  // fields, and is fail-closed (redacted) unless explicitly granted.
  const canViewVehicles = permissions === undefined ? true : permissions.has(PERMISSIONS.vehiclesView);
  const canSeeVehicleCost = permissions !== undefined && permissions.has(PERMISSIONS.vehiclesCostView);
  const operationalReadContext = async (
    locationId?: string | null,
    catalogue: false | "list" | "detail" = false,
  ): Promise<{ ok: true; ctx: CatalogueReadContext } | { ok: false; result: ToolResult }> => {
    try {
      if (!(await isAppAvailable(businessId, "accounting"))) {
        return {
          ok: false,
          result: {
            ok: false,
            data: {
              error: "app_unavailable",
              app: "accounting",
              message: "برنامهٔ حسابداری در حال حاضر در دسترس نیست؛ خواندن کاتالوگ و موجودی عملیاتی ممکن نیست.",
            },
          },
        };
      }
    } catch {
      return {
        ok: false,
        result: { ok: false, data: { error: "app_availability_check_failed", app: "accounting" } },
      };
    }
    let resolved = locationId;
    if (resolved === undefined) {
      const branch = await branchLocationForRead();
      if (branch === undefined) {
        // Keep the consent refusal's specific message ("requested branch is
        // not in this connection's consented list") instead of collapsing it
        // into the generic "no branch assigned" sentence.
        if (consentRestricted) {
          const consented = await pinnedLocation(businessId, args, mcpScope);
          if (!consented.ok) return { ok: false, result: { ok: false, data: { error: consented.error } } };
        }
        return { ok: false, result: noBranchAccess };
      }
      resolved = branch ?? (await primaryLocationId(businessId));
    }
    if (!resolved) return { ok: false, result: noBranchAccess };
    const industry = await getBusinessIndustry(businessId);
    if (catalogue && permissions) {
      const service = Boolean(industry && isServiceInvoiceIndustry(industry));
      const required = service ? PERMISSIONS.ordersView : PERMISSIONS.inventoryView;
      // ESH-249: list_products keeps answering the explicit unsupported-catalogue
      // result to inventory.view callers even on a service trade. The service
      // template reads themselves still require orders.view (below in each case).
      const legacyListFallback = catalogue === "list" && service && permissions.has(PERMISSIONS.inventoryView);
      if (!permissions.has(required) && !legacyListFallback) {
        return { ok: false, result: { ok: false, data: { error: "missing_permission", permission: required } } };
      }
    }
    // The automotive adapter is the same industry gate the vehicle API applies
    // (`requireIndustryForApi(session, "automotive")`); a caller without
    // vehicles.view is refused before any vehicle query runs.
    if (operationalAdapterForIndustry(industry) === "automotive" && !canViewVehicles) {
      return {
        ok: false,
        result: {
          ok: false,
          data: {
            error: "MISSING_PERMISSION",
            permission: PERMISSIONS.vehiclesView,
            message: "برای خواندن کاتالوگ و موجودی خودرو مجوز «مشاهدهٔ خودرو» (vehicles.view) لازم است.",
          },
        },
      };
    }
    return {
      ok: true,
      ctx: {
        businessId,
        locationId: resolved,
        industry,
        access: { canViewVehicles, canSeeVehicleCost },
        canSeeCatalogueCost: permissions !== undefined && canSeeCatalogueCost(permissions),
      },
    };
  };

  switch (name) {
    case "find_dashboard_feature": {
      if (!actorUserId) return { ok: false, data: { error: "no_authenticated_actor" } };
      const query = typeof args.query === "string" ? args.query.trim().slice(0, 120) : "";
      if (!query) return { ok: false, data: { error: "empty_query" } };
      const candidates = await authorizedAiDestinations(businessId, actorUserId);
      return {
        ok: true,
        data: {
          results: findAuthorizedAiDestinations(candidates, query),
          note: "این شناسه‌ها از منوی مجاز فعلی آمده‌اند، نه از URL تولیدشده توسط مدل. اگر چند گزینه بود سؤال کن.",
        },
      };
    }
    case "get_feature_details": {
      if (!actorUserId) return { ok: false, data: { error: "no_authenticated_actor" } };
      const featureId = typeof args.featureId === "string" ? args.featureId : "";
      const allowed = await authorizedAiDestinations(businessId, actorUserId);
      const destination = allowed.find((item) => item.id === featureId);
      if (!destination) return { ok: false, data: { error: "destination_unavailable" } };
      const tours = AI_GUIDED_TOURS.filter((candidate) =>
        candidate.routePrefix && destination.href.startsWith(candidate.routePrefix) &&
        resolveAuthorizedAiGuide(candidate.id, allowed),
      );
      return {
        ok: true,
        data: { destination, guidedTours: tours.map((tour) => ({ id: tour.id, label: tour.label })) },
      };
    }
    case "start_guided_tour": {
      if (!actorUserId) return { ok: false, data: { error: "no_authenticated_actor" } };
      const allowed = await authorizedAiDestinations(businessId, actorUserId);
      const guide = resolveAuthorizedAiGuide(args.guideId, allowed);
      return guide
        ? { ok: true, data: { status: "ready", guideId: guide.id, label: guide.label } }
        : { ok: false, data: { error: "guide_unavailable" } };
    }
    case "recommend_learning": {
      // Issue #972, Phase F: the assistant may *name* an eligible tour or
      // learning path, never invent one and never launch it. The member still
      // presses the existing «آموزش» button (or the Learning Center's start
      // button), which is the only thing that starts a tour.
      if (!actorUserId) return { ok: false, data: { error: "no_authenticated_actor" } };
      const route = typeof args.route === "string" ? args.route.trim().slice(0, 200) : "";
      // Issue #1110 — no Workspace tour or path when the feature is unavailable.
      const excludeWorkspace = await workspaceUnavailableFor(businessId, permissions);
      const recommendations = await learningRecommendationsFor({
        businessId,
        userId: actorUserId,
        permissions: permissions ?? new Set(),
        route: route || null,
        excludeWorkspace,
      });
      return {
        ok: true,
        data: {
          recommendations,
          note:
            "این فهرست فقط از تورها و مسیرهای منتشرشده و مجاز همین کاربر ساخته شده است. تور را خودتان شروع نمی‌کنید؛ کاربر باید دکمهٔ آموزش همان صفحه را بزند.",
        },
      };
    }
    case "show_report_widget": {
      // The model names a registered source; the underlying read tool runs with
      // the same effective permissions, so a member who cannot read receivables
      // cannot see them drawn either. The blocks are built from its real data.
      const source = genUiSource(args.source);
      if (!source) return { ok: false, data: { error: "unknown_widget_source" } };
      const underlying = await runReadTool(
        source.tool, {}, businessId, floorScope, actorUserId, permissions, pinnedLocationId, mcpScope,
      );
      if (!underlying.ok) return underlying;
      const blocks = buildGenUiBlocks(source, underlying.data, args.title);
      return blocks.length
        ? { ok: true, data: { status: "ready", source: source.id, label: source.label, blocks } }
        : { ok: false, data: { error: "widget_has_no_data" } };
    }
    case "navigate_to_feature": {
      if (!actorUserId) return { ok: false, data: { error: "no_authenticated_actor" } };
      const id = typeof args.featureId === "string" ? args.featureId : "";
      const allowed = await authorizedAiDestinations(businessId, actorUserId);
      const destination = allowed.find((item) => item.id === id);
      return destination
        ? { ok: true, data: { status: "ready", destination } }
        : { ok: false, data: { error: "destination_unavailable" } };
    }
    case "get_setup_state": {
      // Setup is business-level metadata (settingsManage), not a branch's trading.
      const state = await computeSetupState(businessId);
      // Trim to what the model needs — drop nothing important but keep it compact.
      return {
        ok: true,
        data: {
          scopeNote: "این فقط فرادادهٔ راه‌اندازی تجمیعی کسب‌وکار است؛ شعبهٔ location، شعبهٔ اصلی تنظیم راه‌اندازی است نه گزارش عملیات شعبه.",
          business: state.business,
          location: state.location,
          prefs: state.prefs,
          costing: state.costing,
          tax: state.tax,
          counts: state.counts,
          completedSteps: Object.keys(state.progress.steps),
          completedAt: state.progress.completedAt,
          missingForCompletion: state.missingForCompletion,
          // ESH-249: counts above are setup readiness records (menu_items /
          // inventory_items). They are not the operational catalogue: watch
          // models, physical serial units, retail items and weighted pieces
          // live in other tables. Point callers at the scoped reads while
          // keeping every existing setup key unchanged.
          operationalReads: {
            note: "counts are setup-readiness records only (menu_items / inventory_items), not operational catalogue or stock totals.",
            catalogue: ["list_products", "get_product", "get_catalogue_summary"],
            stock: ["list_stock_levels", "get_stock_item", "get_stock_summary", "list_stock_movements"],
          },
        },
      };
    }

    // Scoped to this business's trade, like every other surface that lists
    // reports: offering a jeweller «چرخش میزها» would have the model run an
    // always-empty report and then explain the emptiness as a business fact.
    // ── POS operations reads (issue #883 package 2, batch B) ────────────────
    case "list_orders": {
      // Per-branch facts, exactly like the till screens. The branch resolves
      // the same way every pinned read does (primary / the one consented / the
      // explicitly-named one), and the orders answer always carries the branch
      // it lists so the model cannot confuse contexts.
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const status = typeof args.status === "string" && isOrderStatus(args.status) ? args.status : undefined;
      const limit = limitArg(args.limit);
      const orders = await listOrders(pinned.locationId, { status, limit });
      return { ok: true, data: { locationId: pinned.locationId, count: orders.length, orders } };
    }
    case "get_order": {
      const orderId = String(args.orderId ?? "").trim();
      if (!orderId) return { ok: false, data: { error: "invalid_arguments" } };
      const { rows } = await query<{ location_id: string }>(
        `SELECT location_id FROM orders WHERE id = $1`,
        [orderId],
      );
      const locationId = rows[0]?.location_id;
      if (!locationId) return { ok: false, data: { error: "order_not_found" } };
      // Branch consent: an order's branch must be inside the pin.
      if (await branchOutOfScope(locationId)) {
        return { ok: false, data: { error: "branch_out_of_consent" } };
      }
      const order = await getOrderDetail(locationId, orderId);
      if (!order) return { ok: false, data: { error: "order_not_found" } };
      return { ok: true, data: order };
    }
    case "list_shifts": {
      // Team-scoped register: mirrors /api/shifts GET (leader's view of the
      // whole register). A pinned consent restricts the branches the register
      // may show; an explicit branch outside the pin is refused.
      const limit = limitArg(args.limit);
      const filters: { employeeId?: string; locationId?: string; status?: "open" | "closed"; limit?: number; offset?: number } = {
        limit,
        offset: typeof args.offset === "number" && args.offset > 0 ? Math.trunc(args.offset) : 0,
      };
      if (typeof args.employeeId === "string") filters.employeeId = args.employeeId;
      if (args.status === "open" || args.status === "closed") filters.status = args.status;
      const pin = mcpScope?.allowedBranchIds ?? null;
      if (pin !== null) {
        if (typeof args.locationId === "string") {
          if (pin.length === 0 || !pin.includes(args.locationId)) {
            return { ok: false, data: { error: "branch_out_of_consent" } };
          }
          filters.locationId = args.locationId;
        } else if (pin.length === 1) {
          filters.locationId = pin[0];
        } else if (pin.length === 0) {
          return { ok: true, data: { shifts: [], hasMore: false, note: "سیم‌سیم مجازیی به هیچ شعبه‌ای اجازهٔ دیدن ندارد." } };
        } else {
          // Multi-branch consent without a named branch cannot be answered by
          // one service call without pulling every branch's register — which
          // would include branches outside the pin. The model must name one.
          return {
            ok: false,
            data: { error: `فهرست شیفت‌ها تجمیعی نیست و این اتصال به چند شعبه اجازه دارد — شعبهٔ موردنظر را با locationId مشخص کنید.` },
          };
        }
      } else if (pinnedLocationId !== undefined) {
        filters.locationId = typeof args.locationId === "string" ? args.locationId : pinnedLocationId;
      } else if (typeof args.locationId === "string") {
        filters.locationId = args.locationId;
      }
      if (filters.locationId && (await branchOutOfScope(filters.locationId))) {
        return { ok: false, data: { error: "branch_out_of_consent" } };
      }
      const page = await listShifts(businessId, filters);
      return { ok: true, data: page };
    }

    // Issue #883 package 2, batch C — menu catalogue + barcode hygiene reads.
    // Same pin rule as list_orders: the branch resolves the same way on every
    // screen, and the answer carries the branch id it speaks for.
    case "get_menu_tree": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const tree = await getMenuTree(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, tree } };
    }
    case "list_formulas": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const formulas = await listFormulas(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: formulas.length, formulas } };
    }
    case "list_production_runs": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const limit = limitArg(args.limit);
      const runs = await listRuns(pinned.locationId, limit);
      return { ok: true, data: { locationId: pinned.locationId, count: runs.length, runs } };
    }
    case "list_item_barcodes": {
      const inventoryItemId = String(args.inventoryItemId ?? "").trim();
      if (!inventoryItemId) return { ok: false, data: { error: "invalid_arguments" } };
      // Branch consent: the item's branch must be inside the pin, exactly like
      // get_order guards an order's branch.
      const { rows: itemBranch } = await query<{ location_id: string }>(
        `SELECT location_id FROM inventory_items WHERE id = $1 AND business_id = $2`,
        [inventoryItemId, businessId],
      );
      const itemBranchId = itemBranch[0]?.location_id;
      if (!itemBranchId) return { ok: false, data: { error: "item_not_found" } };
      if (await branchOutOfScope(itemBranchId)) {
        return { ok: false, data: { error: "branch_out_of_consent" } };
      }
      const barcodes = await listBarcodes(inventoryItemId);
      return { ok: true, data: { inventoryItemId, count: barcodes.length, barcodes } };
    }
    case "list_items_without_barcode": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const items = await listItemsWithoutBarcode(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: items.length, items } };
    }
    // Issue #883 package 2, batch D — CRM lists (business-scoped records;
    // the customer file is one list per business, not per branch).
    case "list_customer_notes": {
      const customerId = String(args.customerId ?? "").trim();
      if (!customerId) return { ok: false, data: { error: "invalid_arguments" } };
      const notes = await listCustomerNotes(businessId, customerId);
      return { ok: true, data: { customerId, count: notes.length, notes } };
    }
    case "list_crm_activities": {
      const activities = await listActivities(businessId, {
        customerId: typeof args.customerId === "string" && args.customerId.trim() ? args.customerId.trim() : undefined,
        openOnly: args.openOnly === true ? true : undefined,
        completedOnly: args.completedOnly === true ? true : undefined,
        limit: limitArg(args.limit),
      });
      return { ok: true, data: { count: activities.length, activities } };
    }
    case "list_crm_automations": {
      const automations = await listAutomations(businessId);
      return { ok: true, data: { count: automations.length, automations } };
    }
    // Issue #883 package 2, batch E — business shape: branches + staff.
    case "list_branches": {
      const branches = await listBranches(businessId);
      return { ok: true, data: { count: branches.length, branches } };
    }
    case "list_team_members": {
      const members = await listMembers(businessId);
      return { ok: true, data: { count: members.length, members } };
    }
    // Issue #883 package 2, batch F — growth reads.
    case "list_promotions": {
      const promotions = await listPromotions(businessId, args.includeInactive === true);
      return { ok: true, data: { count: promotions.length, promotions } };
    }
    case "get_gift_card_status": {
      const code = String(args.code ?? "").trim();
      if (!code) return { ok: false, data: { error: "invalid_arguments" } };
      const card = await getGiftCardByCode(businessId, code);
      if (!card) return { ok: false, data: { error: "gift_card_not_found" } };
      const [balance, history] = await Promise.all([
        giftCardBalance(businessId, code),
        giftCardHistory(businessId, code),
      ]);
      return { ok: true, data: { code: card.code, balance, isActive: card.isActive, expiresAt: card.expiresAt, history } };
    }
    // Issue #883 package 2, batch G — stock counts + suppliers directory.
    // Issue #883 package 2, batch AM — jewelry weight items, pinned-branch
    // scoped exactly like the vertical_jewelry items table route.
    case "list_jewelry_items": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const items = await listWeightItems(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: items.length, items } };
    }
    // Issue #883 package 2, batch AN — cosmetics board & brand directory plus
    // the accessories board; all pinned-branch, same polite industry refusal
    // as get_near_expiry_items.
    case "list_cosmetic_items": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "cosmetics") {
        return { ok: false, data: { error: "این ابزار فقط برای کسب‌وکارهای آرایشی و بهداشتی در دسترس است." } };
      }
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const board = await listCosmeticBoard(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: board.length, items: board } };
    }
    case "list_cosmetic_brands": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "cosmetics") {
        return { ok: false, data: { error: "این ابزار فقط برای کسب‌وکارهای آرایشی و بهداشتی در دسترس است." } };
      }
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const brands = await listBrands(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: brands.length, brands } };
    }
    case "list_accessory_items": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "accessories") {
        return { ok: false, data: { error: "این ابزار فقط برای کسب‌وکارهای لوازم‌جانبی در دسترس است." } };
      }
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const board = await listVariantBoard(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: board.length, items: board } };
    }
    // Issue #883 package 2, batch AO — one trade-goods board read bound to the
    // business's own industry (the routes do the same binding per namespace).
    case "list_trade_goods_items": {
      const requested = String(args.industry ?? "");
      if (!isTradeGoodsIndustry(requested)) return { ok: false, data: { error: "invalid_arguments" } };
      const industry = await getBusinessIndustry(businessId);
      if (industry !== requested) {
        return { ok: false, data: { error: "این ابزار فقط برای کسب‌وکارهای همین صنعت (عمده/ابزار/خرازی) در دسترس است." } };
      }
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const board = await listTradeGoodsBoard(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: board.length, items: board } };
    }
    // Issue #883 package 2, batch AP — data-transfer reads. The engine key is
    // the MCP capability; the entity's own key (the route's second key) is
    // re-checked here from the caller's effective permission set, and provider
    // (Holoo) jobs stay hidden unless the caller may see integrations.
    case "list_data_entities": {
      const granted = permissions ?? null;
      const industry = await getBusinessIndustry(businessId);
      const mayImport = granted ? granted.has(PERMISSIONS.dataImport) : true;
      const entities = entitiesForIndustry(industry)
        .filter((entity) => !granted || granted.has(entity.exportPermission))
        .map((entity) => ({
          key: entity.key,
          module: entity.module,
          moduleLabel: DATA_MODULE_LABELS[entity.module],
          label: entity.label,
          locationScoped: entity.locationScoped === true,
          canExport: true,
          canImport:
            mayImport && isImportable(entity) && Boolean(entity.importPermission && (!granted || granted.has(entity.importPermission))),
          defaultExportFields: defaultExportFields(entity),
        }));
      return { ok: true, data: { entities, canImport: mayImport } };
    }
    case "list_export_jobs": {
      const entityKey = String(args.entityKey ?? "").trim() || undefined;
      if (entityKey && !findEntity(entityKey)) return { ok: false, data: { error: "unknown_entity" } };
      const mayIntegrations = !permissions || permissions.has(PERMISSIONS.integrationsView);
      const jobs = (await listExportJobs(businessId, { entityKey })).filter(
        (job) => mayIntegrations || !job.providerMetadata,
      );
      return { ok: true, data: { count: jobs.length, jobs } };
    }
    case "get_export_job": {
      const id = String(args.id ?? "").trim();
      if (!id) return { ok: false, data: { error: "invalid_arguments" } };
      const job = await getExportJob(businessId, id);
      if (!job) return { ok: false, data: { error: "job_not_found" } };
      if (job.providerMetadata && permissions && !permissions.has(PERMISSIONS.integrationsView)) {
        return { ok: false, data: { error: "job_not_found" } };
      }
      const entity = findEntity(job.entityKey);
      if (entity?.exportPermission && permissions && !permissions.has(entity.exportPermission)) {
        return { ok: false, data: { error: "forbidden", requires: entity.exportPermission } };
      }
      return { ok: true, data: { job } };
    }
    case "list_import_jobs": {
      const entityKey = String(args.entityKey ?? "").trim() || undefined;
      if (entityKey && !findEntity(entityKey)) return { ok: false, data: { error: "unknown_entity" } };
      const jobs = await listImportJobs(businessId, { entityKey });
      return { ok: true, data: { count: jobs.length, jobs } };
    }
    case "get_import_job": {
      const id = String(args.id ?? "").trim();
      if (!id) return { ok: false, data: { error: "invalid_arguments" } };
      const job = await getImportJob(businessId, id);
      if (!job) return { ok: false, data: { error: "job_not_found" } };
      const entity = findEntity(job.entityKey);
      if (entity?.importPermission && permissions && !permissions.has(entity.importPermission)) {
        return { ok: false, data: { error: "forbidden", requires: entity.importPermission } };
      }
      return { ok: true, data: { job } };
    }
    case "list_data_schedules": {
      const schedules = await listScheduledExports(businessId);
      return { ok: true, data: { count: schedules.length, schedules } };
    }
    case "list_data_templates": {
      const kind = String(args.kind ?? "") === "export" ? "export" : "mapping";
      const entityKey = String(args.entity ?? "").trim() || undefined;
      if (entityKey && !findEntity(entityKey)) return { ok: false, data: { error: "unknown_entity" } };
      const templates =
        kind === "export" ? await listExportTemplates(businessId, entityKey) : await listMappingTemplates(businessId, entityKey);
      return { ok: true, data: { templates, kind } };
    }
    // Issue #883 package 2, batch AI — paired devices.
    case "list_devices": {
      // No device token exists in the chat channel — currentDeviceId is
      // deliberately null there, as the route reports for an unpaired caller.
      const [devices, currentDeviceId] = await Promise.all([
        listDevices(businessId),
        findActiveDeviceId(null, businessId),
      ]);
      return { ok: true, data: { devices, currentDeviceId } };
    }
    // Issue #883 package 2, batch AH — backup health + run history.
    case "get_backup_status": {
      const [health, runs] = await Promise.all([getBackupHealth(businessId), listBackupRuns(businessId)]);
      return { ok: true, data: { health, runs } };
    }
    case "list_stock_counts": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const counts = await listStockCounts(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: counts.length, counts } };
    }
    case "get_stock_count": {
      const countId = String(args.countId ?? "").trim();
      if (!countId) return { ok: false, data: { error: "invalid_arguments" } };
      // The detail service is keyed by (business, location, count); resolve the
      // count's own branch and then replay — mirroring get_order's consent hop.
      const { rows: countBranch } = await query<{ location_id: string }>(
        `SELECT location_id FROM stock_counts WHERE id = $1`,
        [countId],
      );
      const countLocationId = countBranch[0]?.location_id;
      if (!countLocationId) return { ok: false, data: { error: "stock_count_not_found" } };
      if (await branchOutOfScope(countLocationId)) {
        return { ok: false, data: { error: "branch_out_of_consent" } };
      }
      const client = await getPool().connect();
      try {
        const detail = await getStockCountDetail(client, { businessId, locationId: countLocationId, countId });
        if (!detail) return { ok: false, data: { error: "stock_count_not_found" } };
        return { ok: true, data: detail };
      } finally {
        client.release();
      }
    }
    case "list_suppliers": {
      const page = typeof args.page === "number" && Number.isInteger(args.page) && args.page >= 1 ? args.page : 1;
      const pageSize = typeof args.pageSize === "number" && Number.isInteger(args.pageSize)
        ? Math.min(Math.max(args.pageSize, 1), 50)
        : 20;
      const result = await listParties(businessId, {
        roles: ["Supplier"],
        includeInactive: args.includeInactive === true,
        q: typeof args.q === "string" ? args.q : undefined,
        page,
        pageSize,
      });
      return { ok: true, data: { total: result.total, page, pageSize, count: result.parties.length, suppliers: result.parties } };
    }
    // Issue #883 package 2, batch H — workspace projects list. The subject is
    // the actor only insofar as their workspace flags admit: a reader without
    // workspace.manage sees only their own projects, the screens filter the
    // same way (workspaceOwner flags).
    // Issue #883 package 2, batch N1 — the workspace overview lane. Each
    // service builds its OWN visibility from the owner (project membership,
    // contract access, financials) — constructed exactly like batch H's
    // list_workspace_projects case does.
    case "get_workspace_dashboard": {
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      const dashboard = await getWorkspaceDashboard(owner, {
        horizonDays: typeof args.horizonDays === "number" && args.horizonDays > 0 ? Math.min(args.horizonDays, 90) : undefined,
      });
      return { ok: true, data: dashboard };
    }
    case "get_workspace_insights": {
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      const insights = await workspaceInsights(owner);
      return { ok: true, data: insights };
    }
    case "get_workspace_project_report": {
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      const report = await projectReport(owner, {
        projectId: typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : undefined,
      });
      return { ok: true, data: { count: report.length, report } };
    }
    // Issue #883 package 2, batch N2a — calendar & comment threads. Subject
    // access is proven from the subject itself before listing, verbatim from
    // the route (never trusting an id in the payload).
    // Issue #883 package 2, batch N2b — document lane. listDocuments derives
    // visibility from the owner (the route's documentWhere), never a filter.
    case "list_workspace_documents": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 300) : 100;
      const offset = typeof args.offset === "number" && args.offset >= 0 ? Math.trunc(args.offset) : 0;
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      const documents = await listDocuments(owner, {
        projectId: typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : undefined,
        taskId: typeof args.taskId === "string" && args.taskId.trim() ? args.taskId.trim() : undefined,
        contractId: typeof args.contractId === "string" && args.contractId.trim() ? args.contractId.trim() : undefined,
        partyId: typeof args.partyId === "string" && args.partyId.trim() ? args.partyId.trim() : undefined,
        status: typeof args.status === "string" && args.status.trim() ? (args.status.trim() as never) : undefined,
        currentOnly: args.currentOnly !== false,
        search: typeof args.search === "string" && args.search.trim() ? args.search.trim() : undefined,
        limit,
        offset,
      });
      return { ok: true, data: { count: documents.length, offset, documents } };
    }
    case "get_workspace_document": {
      const documentId = typeof args.documentId === "string" ? args.documentId.trim() : "";
      if (!documentId) return { ok: false, data: { error: "invalid_arguments" } };
      const doc = await getDocument(businessId, documentId);
      if (!doc) return { ok: false, data: { error: "document_not_found" } };
      const versions = args.includeVersions === true ? await listDocumentVersions(businessId, documentId) : undefined;
      return { ok: true, data: { document: doc, ...(versions ? { versions } : {}) } };
    }
    case "list_workspace_calendar": {
      const from = typeof args.from === "string" ? args.from.trim() : "";
      const to = typeof args.to === "string" ? args.to.trim() : "";
      if (!from || !to) return { ok: false, data: { error: "invalid_arguments" } };
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      const projectId = typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : undefined;
      const entries = await listCalendar(owner, { from, to, projectId });
      return { ok: true, data: { count: entries.length, entries } };
    }
    case "list_workspace_comments": {
      const subjectType = typeof args.subjectType === "string" ? args.subjectType.trim() : "";
      const subjectId = typeof args.subjectId === "string" ? args.subjectId.trim() : "";
      if (!subjectType || !subjectId) return { ok: false, data: { error: "invalid_arguments" } };
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      await resolveWorkspaceSubject(owner, subjectType as never, subjectId, "view");
      const comments = await listComments(businessId, subjectType as never, subjectId);
      return { ok: true, data: { count: comments.length, comments } };
    }
    case "list_workspace_templates": {
      // Template keys come from the industry catalogue — the read the
      // project-create dialog runs before workspace.project.create.
      const templates = await listTemplates(businessId);
      return { ok: true, data: { count: templates.length, templates } };
    }
    case "list_workspace_projects": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 200) : 100;
      const offset = typeof args.offset === "number" && args.offset >= 0 ? Math.trunc(args.offset) : 0;
      const projects = await listWorkspaceProjects(
        { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) },
        { includeArchived: args.includeArchived === true, limit, offset },
      );
      return { ok: true, data: { count: projects.length, projects } };
    }
    // Issue #883 package 2, batch AQ — one contract's detail. The subject-view
    // gate is re-run from the actor's own access flags, exactly the route's
    // resolveWorkspaceSubject dance (not-found hides the contract's existence).
    case "get_workspace_contract": {
      const contractId = String(args.id ?? args.contractId ?? "").trim();
      if (!contractId) return { ok: false, data: { error: "invalid_arguments" } };
      const owner = { businessId, actorUserId: actorUserId ?? "", access: workspaceAccessFlags(permissions ?? new Set()) };
      try {
        await resolveWorkspaceSubject(owner, "contract", contractId, "view");
      } catch (err) {
        if (err instanceof WorkspaceError) return { ok: false, data: { error: err.code } };
        throw err;
      }
      const contract = await getContract(businessId, contractId);
      if (!contract) return { ok: false, data: { error: "contract_not_found" } };
      const canTransition = await resolveWorkspaceSubject(owner, "contract", contractId, "edit")
        .then(() => true)
        .catch(() => false);
      return { ok: true, data: { contract, canTransition } };
    }
    // Issue #883 package 2, batch AR — the CRM custom-field directory, grouped
    // per target exactly like the configurator's GET.
    case "list_custom_fields": {
      const targetArg = String(args.target ?? "").trim();
      const targets = targetArg
        ? ([targetArg] as CustomFieldTarget[]).filter((t) => (CUSTOM_FIELD_TARGETS as readonly string[]).includes(t))
        : [...CUSTOM_FIELD_TARGETS];
      if (targetArg && targets.length === 0) return { ok: false, data: { error: "custom_field_target_invalid" } };
      const groups = await Promise.all(
        targets.map(async (target) => ({
          target,
          fields: await listCustomFields(businessId, target, { includeArchived: args.includeArchived !== false }),
        })),
      );
      return { ok: true, data: { groups } };
    }
    // Issue #883 package 2, batch I — knowledge centre + media library reads.
    // Issue #883 package 2, batch O — the site's pages & media library.
    // WebsiteResult errors come back as data so a disconnected site explains
    // itself instead of throwing (the routes map the same codes to 4xx/503).
    case "list_cms_pages": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 100) : 50;
      const page = typeof args.page === "number" && args.page >= 1 ? Math.trunc(args.page) : 1;
      const result = await listCmsPages(businessId, { limit, page });
      if (!result.ok) return { ok: false, data: { error: result.error } };
      return { ok: true, data: { pages: result.data.pages, totalDocs: result.data.totalDocs, page } };
    }
    case "list_cms_media": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 100) : 24;
      const page = typeof args.page === "number" && args.page >= 1 ? Math.trunc(args.page) : 1;
      const result = await listCmsMedia(businessId, { limit, page });
      if (!result.ok) return { ok: false, data: { error: result.error } };
      return { ok: true, data: { media: result.data.media, totalDocs: result.data.totalDocs, page } };
    }
    case "list_kb_catalogue": {
      const catalogue = await listKbCatalogue();
      if (!(await workspaceUnavailableFor(businessId, permissions))) return { ok: true, data: catalogue };
      // Issue #1110 — no Workspace guides in the assistant's knowledge
      // catalogue for a business that does not have the feature.
      const hidden = new Set<string>(WORKSPACE_KNOWLEDGE_SECTION_KEYS);
      return {
        ok: true,
        data: {
          ...catalogue,
          articles: catalogue.articles.filter(
            (article) => !article.sectionKeys.some((key) => hidden.has(key)),
          ),
        },
      };
    }
    case "search_kb_articles": {
      const q = String(args.q ?? "").trim();
      if (!q) return { ok: false, data: { error: "invalid_arguments" } };
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 20) : 6;
      const unavailable = await workspaceUnavailableFor(businessId, permissions);
      const hits = await searchKbArticles(
        q,
        limit,
        unavailable ? { excludeSections: WORKSPACE_KNOWLEDGE_SECTION_KEYS } : undefined,
      );
      return { ok: true, data: { count: hits.length, hits } };
    }
    case "list_media_assets": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 50) : 12;
      const offset = typeof args.offset === "number" && args.offset >= 0 ? Math.trunc(args.offset) : 0;
      const result = await listMediaAssets(businessId, {
        search: typeof args.search === "string" && args.search.trim() ? args.search.trim() : undefined,
        kind: typeof args.kind === "string" && args.kind.trim() ? (args.kind.trim() as never) : undefined,
        limit,
        offset,
      });
      return { ok: true, data: result };
    }
    case "get_media_asset": {
      const assetId = String(args.assetId ?? "").trim();
      if (!assetId) return { ok: false, data: { error: "invalid_arguments" } };
      const asset = await getMediaAsset(businessId, assetId);
      if (!asset) return { ok: false, data: { error: "media_not_found" } };
      return { ok: true, data: asset };
    }
    // Issue #883 package 2, batch K1 — CRM sales workflow reads.
    case "list_crm_deals": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 200) : 100;
      const deals = await listDeals(businessId, {
        customerId: typeof args.customerId === "string" && args.customerId.trim() ? args.customerId.trim() : undefined,
        stageId: typeof args.stageId === "string" && args.stageId.trim() ? args.stageId.trim() : undefined,
        pipelineId: typeof args.pipelineId === "string" && args.pipelineId.trim() ? args.pipelineId.trim() : undefined,
        ownerUserId: typeof args.ownerUserId === "string" && args.ownerUserId.trim() ? args.ownerUserId.trim() : undefined,
        openOnly: args.openOnly === true,
        q: typeof args.q === "string" && args.q.trim() ? args.q.trim() : undefined,
        minValueRial: typeof args.minValueRial === "number" ? args.minValueRial : undefined,
        maxValueRial: typeof args.maxValueRial === "number" ? args.maxValueRial : undefined,
        limit,
      });
      return { ok: true, data: { count: deals.length, deals } };
    }
    // Issue #883 package 2, batch L — the two warehouse lanes' lists, via the
    // services the routes moved to since batch L (single SQL source of truth).
    // Issue #883 package 2, batch M — price lists (branch-pinned like the
    // other catalogue reads; the routes read on menuView).
    case "list_price_lists": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const priceLists = await listPriceLists(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: priceLists.length, priceLists } };
    }
    case "list_price_list_entries": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const entries = await listPriceEntries(pinned.locationId);
      return { ok: true, data: { locationId: pinned.locationId, count: entries.length, entries } };
    }
    case "list_inventory_transfers": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 100) : 100;
      const transfers = await listInventoryTransfers(businessId, { limit });
      return { ok: true, data: { count: transfers.length, transfers } };
    }
    case "list_warehouse_documents": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 500) : 100;
      const kind = typeof args.kind === "string" && isWarehouseDocumentKind(args.kind) ? args.kind : undefined;
      const locationId =
        typeof args.locationId === "string" && args.locationId.trim() ? args.locationId.trim() : undefined;
      const documents = await listWarehouseDocuments(businessId, { kind, locationId, limit });
      return { ok: true, data: { count: documents.length, documents } };
    }
    case "list_crm_cases": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 200) : 100;
      const cases = await listCases(businessId, {
        customerId: typeof args.customerId === "string" && args.customerId.trim() ? args.customerId.trim() : undefined,
        status: typeof args.status === "string" ? (args.status as "open") : undefined,
        priority: typeof args.priority === "string" ? (args.priority as "normal") : undefined,
        q: typeof args.q === "string" && args.q.trim() ? args.q.trim() : undefined,
        openOnly: args.openOnly === true,
        breachedOnly: args.breachedOnly === true,
        assigneeUserId: typeof args.assigneeUserId === "string" && args.assigneeUserId.trim() ? args.assigneeUserId.trim() : undefined,
        unowned: args.unowned === true,
        limit,
      });
      return { ok: true, data: { count: cases.length, cases } };
    }
    case "list_crm_leads": {
      const limit = typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), 100) : 50;
      const offset = typeof args.offset === "number" && args.offset >= 0 ? Math.trunc(args.offset) : 0;
      const { leads, total } = await listLeads(businessId, {
        status: typeof args.status === "string" ? (args.status as "open") : undefined,
        ownerUserId: typeof args.ownerUserId === "string" && args.ownerUserId.trim() ? args.ownerUserId.trim() : undefined,
        rating: typeof args.rating === "string" ? (args.rating as "warm") : undefined,
        source: typeof args.source === "string" && args.source.trim() ? args.source.trim() : undefined,
        search: typeof args.search === "string" && args.search.trim() ? args.search.trim() : undefined,
        dueOnly: args.dueOnly === true,
        limit,
        offset,
      });
      return { ok: true, data: { total, count: leads.length, offset, leads } };
    }
    // Issue #883 package 2, K2 addendum — the four CRM screens' read surfaces.
    case "get_crm_overview": {
      const overview = await crmOverview(businessId);
      return { ok: true, data: overview };
    }
    case "get_crm_data_quality": {
      const groups = await crmDataQuality(businessId);
      return { ok: true, data: { count: groups.length, groups } };
    }
    case "list_crm_members": {
      const members = await listAssignableMembers(businessId);
      return { ok: true, data: { count: members.length, members } };
    }
    case "get_crm_queue": {
      const queueKey = typeof args.queueKey === "string" ? args.queueKey.trim() : "";
      if (!queueKey) return { ok: false, data: { error: "invalid_arguments" } };
      const view = crmQueueView(queueKey as never);
      if (!view) return { ok: false, data: { error: "not_found" } };
      return { ok: true, data: { view, filters: crmQueueViewFilters(queueKey as never) } };
    }
    case "list_crm_pipelines": {
      const includeArchived = args.includeArchived === true;
      const pipelines = await listPipelines(businessId, { includeArchived });
      return { ok: true, data: { count: pipelines.length, pipelines } };
    }
    // Issue #883 package 2, batch J — saved reports.
    case "list_saved_reports": {
      const saved = await listSavedReports(businessId);
      return { ok: true, data: { count: saved.length, saved } };
    }
    case "list_reports": {
      const industry = await getBusinessIndustry(businessId);
      return {
        ok: true,
        data: standardReportsFor(industry).map((r) => ({
          key: r.key,
          label: r.label,
          group: r.group,
          description: r.description ?? null,
        })),
      };
    }

    case "run_report": {
      const key = typeof args.key === "string" ? args.key : "";
      const industry = await getBusinessIndustry(businessId);
      const available = standardReportsFor(industry);
      const def = available.find((r) => r.key === key);
      if (!def) {
        return {
          ok: false,
          data: {
            error: "کلید گزارش نامعتبر است. اول list_reports را صدا بزن.",
            validKeys: available.map((r) => r.key),
          },
        };
      }
      const dateFrom = readToolOptionalDate(args.dateFrom);
      const dateTo = readToolOptionalDate(args.dateTo);

      /*
       * Scope (issue #819). This tool used to call the reporting services with
       * no location at all, so «فروش امروز» answered a branch-pinned cashier
       * with the whole business's sales; the trade reports went through
       * `primaryLocationId`, i.e. whichever branch the business created first.
       * Both are the same bug the routes had, in a third front door.
       *
       * The scope now follows the member: `authorizedReportScopeForUser` resolves
       * the acting user's own branch. The consolidated form has to be asked for
       * by name *and* the member has to hold `reports.business_wide` — the model
       * cannot widen a read by choosing an argument, because the capability is
       * read from the resolved permission set, never from the tool call.
       */
      const requested = parseReportScope(typeof args.scope === "string" ? args.scope : undefined);
      if (requested === null) {
        return { ok: false, data: { error: "مقدار scope نامعتبر است؛ فقط branch یا business-wide." } };
      }
      // Issue #883 §1: a branch-restricted MCP consent never reads across
      // branches, and its report pin is the consented branch — which must
      // still pass the authorizer's live branch access below.
      let reportPin = pinnedLocationId;
      if (consentRestricted) {
        if (requested === "business-wide") return businessWideRefusal(def.label);
        const consented = await consentedPin();
        if (!consented.ok) return { ok: false, data: { error: consented.error } };
        if (!consented.locationId) return noBranchAccess;
        reportPin = consented.locationId;
      }
      // A pinned connection has an actor or a fixed location and can never
      // inherit this trusted path. Background/system reads retain their
      // explicit all-branch authority; ordinary user reads still resolve a
      // live assigned branch and must request elevated scope explicitly.
      const trustedSystemRead =
        !actorUserId && reportPin === undefined &&
        (permissions === undefined || permissions.has(PERMISSIONS.reportsBusinessWide));
      if (
        requested === "business-wide" &&
        !isConsolidatedStandardReport(key) &&
        !trustedSystemRead
      ) {
        return { ok: false, data: { error: "این گزارش فقط برای یک شعبه اجرا می‌شود." } };
      }
      const hasBusinessWide = Boolean(permissions?.has(PERMISSIONS.reportsBusinessWide)) || trustedSystemRead;
      const resolved = actorUserId
        ? await authorizedReportScopeForUser(businessId, actorUserId, {
            requested,
            hasBusinessWide,
            pinnedLocationId: reportPin,
          })
        : reportPin && requested !== "business-wide"
          ? { ok: true as const, scope: branchScope(reportPin) }
          : trustedSystemRead && requested !== "branch"
            ? { ok: true as const, scope: BUSINESS_WIDE_SCOPE }
            : await authorizedReportScopeForUser(businessId, undefined, { requested, hasBusinessWide });
      if (!resolved.ok) {
        return { ok: false, data: { error: reportScopeDenialReasonText(resolved.reason) } };
      }
      const scope = resolved.scope;
      const branchLocationId = scope.mode === "branch" ? scope.locationId : undefined;
      const scopeLocationName =
        "location" in scope &&
        typeof scope.location === "object" &&
        scope.location !== null &&
        "name" in scope.location &&
        typeof scope.location.name === "string"
          ? scope.location.name
          : undefined;
      const scopeNote =
        scope.mode === "business-wide"
          ? "این نتیجه برای همهٔ شعب کسب‌وکار است."
          : reportPin && !actorUserId
            ? "این نتیجه فقط برای شعبهٔ ثبت‌شدهٔ اتصال است."
            : `این نتیجه فقط برای شعبهٔ فعال شما (${scopeLocationName ?? "شعبه"}) است.`;

      // Issue #883 §1: with a branch-scoped MCP consent, the business-wide
      // statements (P&L, balance sheet) refuse, since their whole point is a
      // total across branches; branch-pinned trade reports resolve the
      // consented branch instead of primary.
      if (key === "profit_and_loss") {
        if (!businessWideOk) return businessWideRefusal("سود و زیان");
        return {
          ok: true,
          data: {
            scopeNote,
            report: await getProfitAndLoss(businessId, { dateFrom, dateTo }, scope),
          },
        };
      }
      if (key === "balance_sheet") {
        if (!businessWideOk) return businessWideRefusal("ترازنامه");
        return {
          ok: true,
          data: { scopeNote, report: await getBalanceSheet(businessId, dateTo, scope) },
        };
      }
      if (reportShape(def) !== "rows") {
        const report = await runTradeReport(key, {
          businessId,
          locationId: branchLocationId ?? null,
          industry: industry ?? "food_service",
          filters: { dateFrom, dateTo },
        });
        if (report) return { ok: true, data: { label: def.label, scopeNote, ...report } };
      }
      const rows = await runStandardReportRows(key, businessId, scope, { dateFrom, dateTo });
      return { ok: true, data: { label: def.label, scopeNote, rowCount: rows.length, rows: cap(rows) } };
    }

    case "get_menu_performance":
      return branchRead((locationId) => menuPerformance(businessId, args, locationId));

    case "get_void_pattern":
      return branchRead((locationId) => voidPattern(businessId, args, locationId));

    // Phase 33 — name→id resolution, so the assistant never asks an owner for
    // a UUID, and never reports "پیدا نشد" for an item that is merely disabled.
    case "find_items": {
      const allowed = mcpScope?.allowedBranchIds ?? null;
      // A multi-branch consent without a named branch searches every branch
      // the connection may see *and* its authorizer can still reach.
      if (allowed !== null && allowed.length > 1 && typeof args.locationId !== "string") {
        const reachable: string[] = [];
        for (const id of allowed) if (!(await branchOutOfScope(id))) reachable.push(id);
        return findItems(businessId, args, null, reachable);
      }
      const locationId = await branchLocationForRead();
      return locationId === undefined ? noBranchAccess : findItems(businessId, args, locationId, allowed);
    }

    // ESH-249 / #1674 — operational catalogue and stock reads. Every tool
    // re-checks the Accounting app availability, resolves the connection's
    // authorized branch, and dispatches to the shared read services.
    case "list_products": {
      const op = await operationalReadContext(undefined, "list");
      if (!op.ok) return op.result;
      const serviceCatalogue = Boolean(
        op.ctx.industry && isServiceInvoiceIndustry(op.ctx.industry) &&
        (!permissions || permissions.has(PERMISSIONS.ordersView)),
      );
      if (serviceCatalogue) return runServiceCatalogueRead(op.ctx, parseCatalogueListQuery(args));
      return { ok: true, data: await listOperationalProducts(op.ctx, parseCatalogueListQuery(args)) };
    }

    case "get_product": {
      const productId = typeof args.productId === "string" ? args.productId.trim() : "";
      if (!productId) return { ok: false, data: { error: "invalid_product_id" } };
      const op = await operationalReadContext(undefined, "detail");
      if (!op.ok) return op.result;
      if (op.ctx.industry && isServiceInvoiceIndustry(op.ctx.industry)) {
        return runServiceCatalogueRead(op.ctx, undefined, productId);
      }
      const outcome = await getOperationalProduct(op.ctx, productId);
      if (!outcome.ok) return { ok: false, data: { error: outcome.error, ...(outcome.message ? { message: outcome.message } : {}) } };
      const { industry, locationId } = op.ctx;
      const editFields = industry && isRetailCatalogueIndustry(industry)
        ? await readCatalogueEditFields({ ...op.ctx, industry }, productId)
        : {};
      return { ok: true, data: {
        adapter: outcome.adapter,
        definitions: outcome.definitions,
        scope: { locationId, branchScoped: true },
        product: { ...outcome.product, ...editFields },
      } };
    }

    case "get_catalogue_summary": {
      const op = await operationalReadContext(undefined, "detail");
      if (!op.ok) return op.result;
      if (op.ctx.industry && isServiceInvoiceIndustry(op.ctx.industry)) {
        return runServiceCatalogueRead(op.ctx);
      }
      return { ok: true, data: await getOperationalCatalogueSummary(op.ctx) };
    }

    case "list_stock_levels": {
      const op = await operationalReadContext();
      if (!op.ok) return op.result;
      return { ok: true, data: await listOperationalStockLevels(op.ctx, parseStockListQuery(args)) };
    }

    case "get_stock_item": {
      const productId = typeof args.productId === "string" ? args.productId.trim() : "";
      if (!productId) return { ok: false, data: { error: "invalid_product_id" } };
      const op = await operationalReadContext();
      if (!op.ok) return op.result;
      const outcome = await getOperationalStockItem(op.ctx, productId);
      return outcome.ok
        ? { ok: true, data: { adapter: outcome.adapter, definitions: outcome.definitions, item: outcome.item } }
        : { ok: false, data: { error: outcome.error, ...(outcome.message ? { message: outcome.message } : {}) } };
    }

    case "get_stock_summary": {
      const op = await operationalReadContext();
      if (!op.ok) return op.result;
      return { ok: true, data: await getOperationalStockSummary(op.ctx) };
    }

    case "list_stock_movements": {
      const op = await operationalReadContext();
      if (!op.ok) return op.result;
      const outcome = await listOperationalStockMovements(op.ctx, args);
      if ("error" in outcome) return { ok: false, data: { error: outcome.error } };
      return { ok: true, data: outcome };
    }

    case "get_waste_history": {
      const locationId = await branchLocationForRead();
      return locationId === undefined ? noBranchAccess : wasteHistory(businessId, args, locationId);
    }

    case "describe_app": {
      const locationId = await branchLocationForRead();
      return locationId === undefined ? noBranchAccess : describeApp(businessId, locationId);
    }

    case "get_stock_valuation":
      return branchRead((locationId) => stockValuation(businessId, locationId));

    case "get_supplier_performance":
      return branchRead((locationId) => supplierPerformance(businessId, args, locationId));

    case "get_reservation_conflicts":
      return branchRead((locationId) => reservationConflicts(businessId, locationId));

    case "get_table_turnover_rate":
      return branchRead((locationId) => tableTurnoverRate(businessId, args, locationId));

    case "get_courier_performance":
      return branchRead((locationId) => courierPerformance(businessId, args, locationId));

    case "get_customer_profile":
      return branchRead((locationId) =>
        customerProfile(businessId, args, locationId, aiPartyAudience(permissions)),
      );

    // Phase 38 — the website manager's three reads. The connected site and
    // product catalogue are business-level integration data, not POS branch
    // trading. A missing connection is an answer («وب‌سایتی متصل نیست»), not an exception.
    case "list_website_posts": {
      const result = await listWebsitePostsTool(businessId, {
        status: typeof args.status === "string" ? args.status : undefined,
        limit: typeof args.limit === "number" ? args.limit : undefined,
      });
      return result.ok
        ? {
            ok: true,
            data: {
              ...result.data,
              scopeNote: "این محتوا از وب‌سایت متصل به کل کسب‌وکار است و به شعبهٔ فعال POS محدود نمی‌شود.",
            },
          }
        : { ok: false, data: { error: websiteToolError(result.error) } };
    }

    case "list_website_products": {
      const result = await listWebsiteProductsTool(businessId, {
        limit: typeof args.limit === "number" ? args.limit : undefined,
      });
      return result.ok
        ? {
            ok: true,
            data: {
              ...result.data,
              scopeNote: "این فهرست از کاتالوگ وب‌سایت متصل به کل کسب‌وکار است و به شعبهٔ فعال POS محدود نمی‌شود.",
            },
          }
        : { ok: false, data: { error: websiteToolError(result.error) } };
    }

    case "get_website_status":
      return {
        ok: true,
        data: {
          ...(await websiteStatusTool(businessId)),
          scopeNote: "وضعیت اتصال و صف همگام‌سازی فرادادهٔ کل کسب‌وکار است، نه گزارش عملیات یک شعبه.",
        },
      };

    // Phase C — the two messaging reads that feed messaging.campaign.create.
    // Both list the business's own rows; the campaign create action still runs
    // through the role-guarded /api/messaging route when a human applies it.
    // Issue #883 package 2, batch Q — the sales-invoice screens' reads.
    // The route's filters are mirrored one-for-one (Latin digits, ISO date
    // bounds, enum guards) so the read answers with exactly what the screen
    // would list at the same office index.
    // Issue #883 package 2, batch S — the WooCommerce manager's reads.
    // Connection resolution mirrors the screens: an explicit connectionId is
    // honoured; otherwise the single active woocommerce connection answers,
    // and zero or many ask the model to name one.
    // Issue #883 package 2, batch T — website infra reads (DNS/CDN status).
    // Issue #883 package 2, batch V — product masters (branch-pinned reads).
    // Issue #883 package 2, batch W — the audit-trail screen's read.
    // The route rejects invalid cursors/filters rather than silently paging
    // wrong or reaching PostgreSQL casts; this case mirrors that contract
    // byte-for-byte so the gate answers the same way as the screen.
    // Issue #883 package 2, batch X — media library organisation reads.
    case "list_media_collections": {
      return { ok: true, data: { collections: await listMediaCollections(businessId) } };
    }
    case "list_media_folders": {
      return { ok: true, data: { folders: await listMediaFolders(businessId) } };
    }
    // Issue #883 package 2, batch Y — the account statement screen's read.
    // Same fail-soft shape as the routes: date format is rejected up front,
    // a missing account answers account_not_found rather than throwing.
    // Issue #883 package 2, batch Z4 — the close-readiness screen's read.
    case "get_fiscal_readiness": {
      return { ok: true, data: { readiness: await getFiscalReadiness(businessId) } };
    }
    case "get_account_statement": {
      const accountId = typeof args.accountId === "string" ? args.accountId : "";
      if (!accountId) return { ok: false, data: { error: "account_required" } };
      const isoDate = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
      const dateFrom = isoDate(args.dateFrom);
      const dateTo = isoDate(args.dateTo);
      if ((args.dateFrom !== undefined && !dateFrom) || (args.dateTo !== undefined && !dateTo)) {
        return { ok: false, data: { error: "invalid_date" } };
      }
      const statement = await getAccountStatement(businessId, accountId, { dateFrom, dateTo });
      if (!statement) return { ok: false, data: { error: "account_not_found" } };
      return { ok: true, data: { statement } };
    }
    case "list_audit_log": {
      const AUDIT_MAX_LIMIT = 200;
      const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const SAFE_FILTER = /^[a-z][a-z0-9_.-]{0,79}$/i;
      const entity = typeof args.entity === "string" && args.entity !== "" ? args.entity : undefined;
      const action = typeof args.action === "string" && args.action !== "" ? args.action : undefined;
      const actorId = typeof args.actorId === "string" && args.actorId !== "" ? args.actorId : undefined;
      const entityId = typeof args.entityId === "string" && args.entityId !== "" ? args.entityId : undefined;
      const before = typeof args.before === "number" && Number.isSafeInteger(args.before) ? args.before : undefined;
      const limit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) ? args.limit : undefined;
      if (before !== undefined && before < 1) return { ok: false, data: { error: "invalid_before" } };
      if (limit !== undefined && (limit < 1 || limit > AUDIT_MAX_LIMIT)) return { ok: false, data: { error: "invalid_limit" } };
      if ((entity && !SAFE_FILTER.test(entity)) || (action && !SAFE_FILTER.test(action))) {
        return { ok: false, data: { error: "invalid_filter" } };
      }
      if ((actorId && !UUID_RE.test(actorId)) || (entityId && entity === "account" && !UUID_RE.test(entityId))) {
        return { ok: false, data: { error: "invalid_identifier" } };
      }
      const entries = await listAuditLog(businessId, { entity, entityId, actorId, action, before, limit });
      return { ok: true, data: { entries } };
    }
    case "list_product_attributes": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: true, data: { definitions: [] } };
      return { ok: true, data: { definitions: await listAttributeDefinitions(pinned.locationId) } };
    }
    case "list_barcode_templates": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: true, data: { templates: [] } };
      return { ok: true, data: { templates: await listWeightBarcodeTemplates(pinned.locationId) } };
    }
    case "get_website_dns": {
      const result = await cmsWebsiteDns(businessId);
      if (!result.ok) return { ok: false, data: { error: result.error } };
      return { ok: true, data: result.data };
    }
    case "get_website_cdn": {
      const result = await cmsSiteCdn(businessId);
      if (!result.ok) return { ok: false, data: { error: result.error } };
      return { ok: true, data: result.data };
    }
    case "list_wp_queue": {
      const conn = await resolveWpConnection(businessId, args);
      if ("error" in conn) return { ok: false, data: { error: conn.error } };
      const rows = await wpQueue(businessId, conn.id, {
        status: typeof args.status === "string"
          ? (args.status as import("./integrations/wp-manager-service").WpQueueFilterOptions["status"])
          : undefined,
        direction: typeof args.direction === "string" ? (args.direction as "out" | "in" | "all") : undefined,
        search: typeof args.search === "string" ? args.search : undefined,
        limit: typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.min(500, Math.max(1, Math.floor(args.limit))) : undefined,
      });
      return { ok: true, data: { rows, connectionId: conn.id } };
    }
    case "get_wp_queue_summary": {
      const conn = await resolveWpConnection(businessId, args);
      if ("error" in conn) return { ok: false, data: { error: conn.error } };
      return { ok: true, data: { summary: await wpQueueSummary(businessId, conn.id), connectionId: conn.id } };
    }
    case "get_wp_overview": {
      const conn = await resolveWpConnection(businessId, args);
      if ("error" in conn) return { ok: false, data: { error: conn.error } };
      return { ok: true, data: { overview: await wpOverviewStats(businessId, conn.id), connectionId: conn.id } };
    }
    case "list_sales_invoices": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const locationId = pinned.locationId;
      const q = toLatinDigits(typeof args.q === "string" ? args.q : "").replace(/[٬,]/g, "").trim();
      const method = typeof args.method === "string" ? args.method : "";
      if (method && !["cash", "bank", "credit"].includes(method)) {
        return { ok: false, data: { error: "invalid_payment_method" } };
      }
      const rawStatus = typeof args.status === "string" ? args.status : "";
      if (rawStatus && !["completed", "voided"].includes(rawStatus)) return { ok: false, data: { error: "invalid_invoice_status" } };
      const isoDate = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
      const dateFrom = isoDate(args.dateFrom);
      const dateTo = isoDate(args.dateTo);
      if ((args.dateFrom !== undefined && !dateFrom) || (args.dateTo !== undefined && !dateTo)) {
        return { ok: false, data: { error: "invalid_date" } };
      }
      if (dateFrom && dateTo && dateFrom > dateTo) return { ok: false, data: { error: "invalid_date_range" } };
      const page = typeof args.page === "number" && Number.isSafeInteger(args.page) && args.page > 0 ? args.page : 1;
      const pageSize = typeof args.pageSize === "number" && Number.isSafeInteger(args.pageSize) && args.pageSize > 0
        ? Math.min(args.pageSize, 100)
        : 20;
      const result = await listRetailInvoices({
        businessId,
        locationId,
        q,
        method,
        status: rawStatus,
        dateFrom: dateFrom ?? "",
        dateTo: dateTo ?? "",
        installmentEligible: args.installmentEligible === true,
        page,
        pageSize,
      });
      return { ok: true, data: result };
    }
    case "get_sales_invoice": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const locationId = pinned.locationId;
      const invoiceId = typeof args.invoiceId === "string" ? args.invoiceId : "";
      if (!invoiceId) return { ok: false, data: { error: "invoice_required" } };
      const detail = await getRetailInvoiceDetail(businessId, locationId, invoiceId);
      return { ok: true, data: { invoice: detail } };
    }
    case "list_message_templates": {
      const channel =
        typeof args.channel === "string" && (CAMPAIGN_CHANNELS as readonly string[]).includes(args.channel)
          ? (args.channel as CampaignChannel)
          : undefined;
      const templates = await listMessageTemplates(businessId, channel);
      return {
        ok: true,
        data: {
          scopeNote: "قالب‌ها متعلق به کل کسب‌وکار هستند و به شعبهٔ فعال POS محدود نمی‌شوند.",
          templates: cap(
            templates.map((t) => ({
              templateId: t.id,
              channel: t.channel,
              name: t.name,
              subject: t.subject,
              body: t.body,
              createdAt: t.createdAt,
            })),
            50,
          ),
        },
      };
    }

    case "list_message_campaigns": {
      const campaigns = await listMessageCampaigns(businessId);
      return {
        ok: true,
        data: {
          scopeNote: "کمپین‌های پیام متعلق به کل کسب‌وکار هستند و شمار گیرندگان و ارسال‌ها بین شعب تجمیع شده است.",
          campaigns: cap(
            campaigns.map((c) => ({
              campaignId: c.id,
              name: c.name,
              channel: c.channel,
              status: c.status,
              templateId: c.templateId,
              segmentId: c.segmentId,
              totalRecipients: c.totalRecipients,
              sentCount: c.sentCount,
              deliveredCount: c.deliveredCount,
              failedCount: c.failedCount,
              createdAt: c.createdAt,
              startedAt: c.startedAt,
              completedAt: c.completedAt,
            })),
            50,
          ),
        },
      };
    }

    case "get_at_risk_customers":
      return branchRead((locationId) => atRiskCustomers(businessId, args, locationId));

    // Phase 36 — the CRM's four read tools.
    case "list_customer_segments":
      return { ok: true, data: await listCustomerSegmentsTool(businessId) };

    case "preview_customer_segment":
      return { ok: true, data: await previewCustomerSegmentTool(businessId, args) };

    case "get_customer_timeline":
      return { ok: true, data: await customerTimelineTool(businessId, args, aiPartyAudience(permissions)) };

    case "find_customers":
      return branchRead((locationId) => findCustomersTool(businessId, args, locationId));

    // ── Accounting module reads (issue #883 package 2, batch A) ─────────────
    // Everything below answers out of the same service the ledger routes use.
    // Account books, reconciliation ledgers and expense registers are the
    // ledger of one business — a branch pin does not subdivide them — so the
    // business-wide refusal matches what the branch-scoped reports do above.
    case "list_accounts": {
      const accounts = await listAccounts(businessId);
      const accountType = typeof args.accountType === "string" ? args.accountType : undefined;
      const includeInactive = args.includeInactive === true;
      const q = typeof args.q === "string" ? args.q : "";
      const rows = accounts
        .filter((account) => (accountType ? account.type === accountType : true))
        .filter((account) => account.isActive || includeInactive)
        .filter((account) => !q || account.name.includes(q) || account.code.includes(q));
      return { ok: true, data: { count: rows.length, accounts: rows } };
    }
    case "list_journal_entries": {
      if (!businessWideOk) return businessWideRefusal("اسناد دفتر روزنامه");
      const limit = limitArg(args.limit);
      const entryKind =
        args.entryKind === "manual" ? ("manual" as const) : args.entryKind === "system" ? ("system" as const) : ("any" as const);
      const reversalRaw = typeof args.reversalState === "string" ? args.reversalState : "any";
      const reversalState = (["any", "none", "reversal", "reversed"] as const).includes(
        reversalRaw as "any" | "none" | "reversal" | "reversed",
      )
        ? (reversalRaw as "any" | "none" | "reversal" | "reversed")
        : ("any" as const);
      const filters = {
        dateFrom: typeof args.dateFrom === "string" ? args.dateFrom : null,
        dateTo: typeof args.dateTo === "string" ? args.dateTo : null,
        sourceType: typeof args.sourceType === "string" ? args.sourceType : null,
        q: typeof args.q === "string" ? args.q : null,
        locationId: null,
        accountId: typeof args.accountId === "string" ? args.accountId : null,
        createdBy: null,
        projectId: null,
        entryId: null,
        reversalState,
        entryKind,
        amountMin: null,
        amountMax: null,
        dimensions: {},
        limit,
        cursor: (typeof args.cursor === "string" && decodeJournalCursor(args.cursor)) || null,
      };
      const page = await listJournalEntries(businessId, filters);
      return { ok: true, data: page };
    }
    case "list_manual_journal_drafts": {
      return { ok: true, data: { drafts: await listDrafts(businessId) } };
    }
    case "list_expenses": {
      if (!businessWideOk) return businessWideRefusal("دفتر هزینه‌ها");
      const status = parseExpenseRegisterStatus(typeof args.status === "string" ? args.status : null);
      const filters = {
        dateFrom: typeof args.dateFrom === "string" ? args.dateFrom : null,
        dateTo: typeof args.dateTo === "string" ? args.dateTo : null,
        accountId: typeof args.accountId === "string" ? args.accountId : null,
        paymentAccountId: null,
        locationId: null,
        status,
        q: typeof args.q === "string" ? args.q : null,
        limit: limitArg(args.limit),
        cursor: (typeof args.cursor === "string" && parseExpenseCursor(args.cursor)) || null,
      };
      const page = await listExpenses(businessId, filters);
      return {
        ok: true,
        data: { ...page, nextCursor: page.nextCursor ? encodeExpenseCursor(page.nextCursor) : null },
      };
    }
    case "get_expense": {
      const expense = await getExpense(businessId, String(args.expenseId ?? ""));
      if (!expense) return { ok: false, data: { error: "expense_not_found" } };
      return { ok: true, data: expense };
    }
    case "list_receipts": {
      const limit = limitArg(args.limit);
      const page = await listReceiptsPage(businessId, {
        q: typeof args.q === "string" ? args.q : undefined,
        limit,
      });
      return { ok: true, data: { receipts: page.rows, hasMore: page.hasMore } };
    }
    case "list_payments": {
      const limit = limitArg(args.limit);
      const page = await listPaymentsPage(businessId, {
        q: typeof args.q === "string" ? args.q : undefined,
        limit,
      });
      return { ok: true, data: { payments: page.rows, hasMore: page.hasMore } };
    }
    case "list_cheques": {
      const direction = args.direction === "payable" ? ("payable" as const) : args.direction === "receivable" ? ("receivable" as const) : undefined;
      const page = await listCheques(businessId, { direction, limit: 50 });
      return { ok: true, data: { count: page.total, hasMore: page.hasMore, summary: page.summary, cheques: page.cheques } };
    }
    case "list_fixed_assets": {
      const assets = await listFixedAssets(businessId);
      return { ok: true, data: { count: assets.length, assets: cap(assets) } };
    }
    case "list_installment_plans": {
      const direction = args.direction === "payable" ? ("payable" as const) : ("receivable" as const);
      const statusRaw = typeof args.status === "string" ? args.status : "open";
      const status = (["open", "settled", "overdue", "all"] as const).includes(
        statusRaw as "open" | "settled" | "overdue" | "all",
      )
        ? (statusRaw as "open" | "settled" | "overdue" | "all")
        : ("open" as const);
      const plans = await listInstallmentPlans(businessId, {
        direction,
        status,
        q: typeof args.q === "string" ? args.q : undefined,
      });
      return { ok: true, data: { count: plans.length, plans: cap(plans) } };
    }
    case "list_fiscal_years": {
      return { ok: true, data: { years: await listFiscalYears(businessId) } };
    }
    case "list_payroll_runs": {
      const limit = limitArg(args.limit, 6, 12);
      const { runs } = await listPayrollRuns(businessId, { limit, includeLines: false });
      return { ok: true, data: { runs } };
    }
    case "list_payroll_advances": {
      const advances = await listAdvances(businessId);
      return { ok: true, data: { advances: cap(advances) } };
    }
    case "list_reconciliations": {
      if (!businessWideOk) return businessWideRefusal("مغایرت‌گیری‌های بانکی");
      const accountCode = typeof args.accountCode === "string" ? args.accountCode.trim() : "";
      const summaries = [];
      const codes = accountCode
        ? RECONCILABLE_ACCOUNTS.filter((account) => account === accountCode)
        : [...RECONCILABLE_ACCOUNTS];
      for (const account of codes) {
        summaries.push(...(await listReconciliations(businessId, account as ReconcilableAccount)));
      }
      return { ok: true, data: { reconciliations: summaries } };
    }

    // Finance, accounting and payroll registers below deliberately follow
    // their business-level domain scope and own capability gates; they are not
    // operational `reports.view` reads and do not inherit a branch scope.
    case "get_ar_aging": {
      const asOfDate = readToolOptionalDate(args.asOfDate);
      const report = await getArAging(businessId, asOfDate);
      return {
        ok: true,
        data: {
          ...report,
          rows: cap(report.rows, 30),
          scopeNote: "این گزارش از دفتر مطالبات تجمیعی کل کسب‌وکار و همهٔ شعب است.",
        },
      };
    }

    // #1673 — tenant MCP parity: AR detail, recurring templates, currencies/rates.
    case "get_ar_details": {
      if (!businessWideOk) return businessWideRefusal("مانده‌های مطالبات مشتریان");
      if (args.view === "statement") {
        const customerId = typeof args.customerId === "string" ? args.customerId.trim() : "";
        if (!customerId) return { ok: false, data: { error: "customer_id_required" } };
        const lines = await getCustomerStatement(businessId, customerId);
        return { ok: true, data: { customerId, count: lines.length, lines: cap(lines) } };
      }
      if (args.view === "receipt") {
        const receiptId = typeof args.receiptId === "string" ? args.receiptId.trim() : "";
        if (!receiptId) return { ok: false, data: { error: "receipt_id_required" } };
        const receipt = await getReceiptDetail(businessId, receiptId);
        if (!receipt) return { ok: false, data: { error: "receipt_not_found" } };
        return { ok: true, data: receipt };
      }
      if (args.scope === "directory" && args.q === undefined) {
        const customers = await listCustomerDirectory(businessId);
        return { ok: true, data: { scope: "directory", count: customers.length, customers: cap(customers, 100) } };
      }
      const limit = limitArg(args.limit, 50);
      const offsetRaw = typeof args.offset === "number" ? Math.trunc(args.offset) : 0;
      const offset = Number.isSafeInteger(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
      const page = await listCustomerBalancePage(businessId, {
        q: typeof args.q === "string" ? args.q : undefined,
        limit,
        offset,
      });
      return { ok: true, data: { scope: "balances", ...page, customers: cap(page.customers, 100) } };
    }
    case "list_recurring_vouchers": {
      const templateId = typeof args.templateId === "string" ? args.templateId.trim() : "";
      if (templateId) {
        const template = await getRecurringTemplate(businessId, templateId);
        if (!template) return { ok: false, data: { error: "template_not_found" } };
        return { ok: true, data: template };
      }
      if (!businessWideOk) return businessWideRefusal("الگوهای سند تکرارشونده");
      const status = typeof args.status === "string" ? args.status : undefined;
      try {
        const templates = await listRecurringTemplates(businessId, {
          status: status as "active" | "paused" | "completed" | "cancelled" | null | undefined,
        });
        return { ok: true, data: { count: templates.length, templates: cap(templates) } };
      } catch (err) {
        if (err instanceof RecurringVoucherError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "list_currencies": {
      const [currencies, config] = await Promise.all([
        listCurrencies(true),
        getBusinessCurrencyConfig(businessId),
      ]);
      if (args.includeRates !== true) return { ok: true, data: { currencies, config } };
      const currency = typeof args.currency === "string" && args.currency.trim() ? args.currency.trim().toUpperCase() : null;
      const limit = limitArg(args.limit, 100, 200);
      try {
        const rates = await listRates(businessId, currency, limit);
        return { ok: true, data: { currencies, config, currency, count: rates.length, rates: cap(rates, 200) } };
      } catch (err) {
        if (err instanceof MulticurrencyError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "get_accounting_registers": {
      if (!businessWideOk) return businessWideRefusal("دفاتر کمکی حسابداری");
      const strArg = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
      const numArg = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : undefined);
      const extra = args.extra && typeof args.extra === "object" && !Array.isArray(args.extra)
        ? (args.extra as Record<string, unknown>)
        : {};
      const register = strArg(args.register);
      const view = strArg(args.view);
      const id = strArg(args.id);
      const kind = strArg(args.kind);
      const currency = strArg(args.currency)?.toUpperCase() ?? null;
      const q = strArg(args.q);
      const from = strArg(args.from);
      const to = strArg(args.to);
      const limit = numArg(args.limit);
      try {
        if (register === "multicurrency") {
          if (view === "lots") {
            const direction = extra.direction === "payable" ? "payable" : "receivable";
            const partyId = strArg(extra.partyId);
            if (!currency || !partyId) return { ok: false, data: { error: "bad_request" } };
            return { ok: true, data: { lots: await listOpenLots({ businessId, direction, currencyCode: currency, partyId }) } };
          }
          if (view === "preview") {
            const asOf = strArg(extra.asOf);
            if (!currency || !asOf) return { ok: false, data: { error: "bad_request" } };
            return { ok: true, data: await previewFxRevaluation({ businessId, currencyCode: currency, asOf, rateId: null }) };
          }
          const dateFrom = strArg(extra.dateFrom) ?? from;
          const dateTo = strArg(extra.dateTo) ?? to;
          switch (kind) {
            case "trial_balance":
              return { ok: true, data: await foreignTrialBalance(businessId, { dateFrom, dateTo }) };
            case "statement": {
              const accountId = strArg(extra.accountId) ?? id;
              if (!accountId) return { ok: false, data: { error: "account_id_required" } };
              return { ok: true, data: await multicurrencyAccountStatement(businessId, accountId, { currencyCode: currency, dateFrom, dateTo }) };
            }
            case "party_balances": {
              const direction = extra.direction === "receivable" || extra.direction === "payable" ? extra.direction : "both";
              return { ok: true, data: await foreignPartyBalances(businessId, { direction, currencyCode: currency }) };
            }
            case "gain_loss":
              return { ok: true, data: await gainLossReport(businessId, { dateFrom, dateTo }) };
            case "exposure":
              return { ok: true, data: await currencyExposure(businessId) };
            case "foreign_banks":
              return { ok: true, data: await foreignBankBalances(businessId) };
            default:
              return { ok: false, data: { error: "invalid_kind" } };
          }
        }
        if (register === "opening_balances") {
          if (view === "detail") {
            if (!id) return { ok: false, data: { error: "id_required" } };
            const set = await getOpeningSet(businessId, id);
            if (!set) return { ok: false, data: { error: "set_not_found" } };
            return { ok: true, data: set };
          }
          if (view === "reconciliation") {
            if (!id) return { ok: false, data: { error: "id_required" } };
            return { ok: true, data: await reconcileCarryForwardSet(businessId, id) };
          }
          const sets = await listOpeningSets(businessId);
          return { ok: true, data: { count: sets.length, sets: cap(sets) } };
        }
        if (register === "vouchers") {
          const v = view ?? "register";
          if (v === "gaps") {
            const fiscalYearLabel = strArg(extra.fiscalYearLabel) ?? from ?? "";
            const documentType = (strArg(extra.documentType) ?? kind ?? "journal") as never;
            return { ok: true, data: await voucherGapReport(businessId, { fiscalYearLabel, documentType }) };
          }
          if (v === "renumber_log") {
            return { ok: true, data: { rows: await listRenumberLog(businessId, Math.min(limit ?? 200, 500)) } };
          }
          if (v === "summary_vouchers") {
            const rows = await listSummaryVouchers(businessId);
            return { ok: true, data: { count: rows.length, vouchers: cap(rows) } };
          }
          if (v === "summary_voucher") {
            if (!id) return { ok: false, data: { error: "id_required" } };
            const voucher = await getSummaryVoucher(businessId, id);
            if (!voucher) return { ok: false, data: { error: "summary_voucher_not_found" } };
            return { ok: true, data: voucher };
          }
          const cursor = extra.cursor && typeof extra.cursor === "object" && !Array.isArray(extra.cursor)
            ? (extra.cursor as { voucherNumber: string | null; entryDate: string; id: string })
            : undefined;
          const page = await listVoucherRegister(businessId, {
            from,
            to,
            documentType: (strArg(extra.documentType) ?? kind) as never,
            sourceType: strArg(extra.sourceType),
            search: q ?? strArg(extra.search),
            cursor,
            limit,
          });
          return { ok: true, data: { ...page, rows: cap(page.rows, 100) } };
        }
        if (register === "dimensions") {
          const dview = view ?? "values";
          if (dview === "settings") {
            return { ok: true, data: { settings: await listDimensionSettings(businessId) } };
          }
          if (dview === "mappings") {
            const scope = strArg(extra.scope);
            const mappings = await listDimensionMappings(
              businessId,
              scope === "item" || scope === "product_category" || scope === "supplier" || scope === "sales_channel"
                ? { scope }
                : undefined,
            );
            return { ok: true, data: { count: mappings.length, mappings: cap(mappings) } };
          }
          if (dview === "report") {
            const reportKind = strArg(extra.report) ?? "matrix";
            const dateFrom = strArg(extra.dateFrom) ?? from;
            const dateTo = strArg(extra.dateTo) ?? to;
            if (!dateFrom || !dateTo) return { ok: false, data: { error: "invalid_report_scope" } };
            const dimensionKind = (strArg(extra.dimension) ?? kind ?? "") as never;
            if (reportKind === "profit") {
              return { ok: true, data: await getProfitAndLossByDimension(businessId, { kind: dimensionKind, dateFrom, dateTo }) };
            }
            if (reportKind === "rollup") {
              return { ok: true, data: await getDimensionRollup(businessId, { kind: dimensionKind, dateFrom, dateTo }) };
            }
            if (reportKind === "matrix") {
              const accountType = strArg(extra.accountType);
              return {
                ok: true,
                data: await getAccountDimensionMatrix(businessId, {
                  kind: dimensionKind,
                  dateFrom,
                  dateTo,
                  accountType: (accountType ?? null) as never,
                }),
              };
            }
            if (reportKind === "card") {
              const accountId = strArg(extra.accountId) ?? id;
              if (!accountId) return { ok: false, data: { error: "invalid_account_id" } };
              const filter = parseDimensionFilter(dimensionKind, strArg(extra.value));
              if (!filter.ok || !filter.filter) return { ok: false, data: { error: "invalid_dimension" } };
              const statement = await getAccountStatement(businessId, accountId, { dateFrom, dateTo }, filter.filter as never);
              if (!statement) return { ok: false, data: { error: "account_not_found" } };
              return { ok: true, data: { statement, dimension: filter.filter } };
            }
            return { ok: false, data: { error: "unknown_view" } };
          }
          const includeArchived = extra.includeArchived === true;
          if (q) {
            const hits = await searchDimensionValues(businessId, {
              q,
              kind: kind as never,
              postable: extra.postable !== false,
              locationId: null,
              effectiveDate: null,
              limit: Math.min(limit ?? 20, 50),
            });
            return { ok: true, data: { settings: await listDimensionSettings(businessId), values: cap(hits, 100) } };
          }
          const offsetRaw = numArg(extra.offset) ?? 0;
          const result = await listDimensionValues(businessId, {
            kind: kind as never,
            includeArchived,
            limit: limit !== undefined ? Math.min(limit, 200) : undefined,
            offset: Math.max(offsetRaw, 0),
          });
          return {
            ok: true,
            data: {
              settings: await listDimensionSettings(businessId),
              values: cap(result.values, 200),
              total: result.total,
              truncated: result.truncated,
            },
          };
        }
        if (register === "tax_invoices") {
          const tview = view ?? "register";
          if (tview === "detail") {
            if (!id) return { ok: false, data: { error: "id_required" } };
            const detail = await getTaxRecordDetail(businessId, id);
            if (!detail) return { ok: false, data: { error: "tax_record_not_found" } };
            return { ok: true, data: detail };
          }
          if (tview === "queue") {
            const queue = await listPendingQueue(businessId);
            return { ok: true, data: { count: queue.length, queue: cap(queue, 100) } };
          }
          if (tview === "unprepared") {
            const rows = await listUnpreparedSales(
              businessId,
              { from, to, locationId: strArg(extra.locationId), q },
              Math.min(limit ?? 200, 500),
            );
            return { ok: true, data: { count: rows.length, sales: cap(rows, 200) } };
          }
          if (tview === "reconciliation") {
            if (!from || !to) return { ok: false, data: { error: "from_and_to_required" } };
            return {
              ok: true,
              data: await getTaxReconciliation(businessId, {
                from,
                to,
                locationId: strArg(extra.locationId),
                customerId: strArg(extra.customerId),
              }),
            };
          }
          if (tview === "provider_errors") {
            return { ok: true, data: { rows: await getProviderErrorReport(businessId, { from, to }) } };
          }
          if (tview === "settings") {
            return { ok: true, data: await getTaxSettings(businessId) };
          }
          if (tview === "item_codes") {
            const rows = await listProductsWithoutCodes(businessId, Math.min(limit ?? 200, 500));
            return { ok: true, data: { count: rows.length, products: cap(rows, 200) } };
          }
          const page = await listTaxRegister(
            businessId,
            {
              view: (strArg(extra.filterView) ?? "all") as never,
              status: strArg(extra.status) as never,
              kind: (strArg(extra.kind) ?? kind) as never,
              from,
              to,
              locationId: strArg(extra.locationId),
              customerId: strArg(extra.customerId),
              q,
            },
            { limit: Math.min(limit ?? 50, 200), cursor: strArg(extra.cursor) },
          );
          const customers = extra.includeCustomers === true ? await listTaxCustomers(businessId) : undefined;
          return { ok: true, data: { ...page, rows: cap(page.rows, 100), ...(customers ? { customers } : {}) } };
        }
        return { ok: false, data: { error: "invalid_register" } };
      } catch (err) {
        if (
          err instanceof MulticurrencyError ||
          err instanceof OpeningBalanceError ||
          err instanceof VoucherError ||
          err instanceof AccountingDimensionError ||
          err instanceof TaxServiceError ||
          err instanceof RangeError
        ) {
          return { ok: false, data: { error: err.message } };
        }
        throw err;
      }
    }
    case "get_client_briefs": {
      const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
      try {
        if (id) return { ok: true, data: { brief: await loadAgencyBrief(businessId, id) } };
        const limitRaw = typeof args.limit === "number" ? Math.trunc(args.limit) : undefined;
        const briefs = await listAgencyBriefs(businessId, {
          partyId: typeof args.partyId === "string" ? args.partyId : undefined,
          dealId: typeof args.dealId === "string" ? args.dealId : undefined,
          projectId: typeof args.projectId === "string" ? args.projectId : undefined,
          status: (typeof args.status === "string" ? args.status : undefined) as never,
          openOnly: args.openOnly === true,
          q: typeof args.q === "string" ? args.q : undefined,
          limit: limitRaw,
        });
        return { ok: true, data: { count: briefs.length, briefs: cap(briefs, 100) } };
      } catch (err) {
        if (err instanceof AgencyBriefError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "get_client_proposals": {
      const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
      try {
        if (id) return { ok: true, data: { proposal: await loadAgencyProposal(businessId, id) } };
        const limitRaw = typeof args.limit === "number" ? Math.trunc(args.limit) : undefined;
        const proposals = await listAgencyProposals(businessId, {
          partyId: typeof args.partyId === "string" ? args.partyId : undefined,
          briefId: typeof args.briefId === "string" ? args.briefId : undefined,
          dealId: typeof args.dealId === "string" ? args.dealId : undefined,
          projectId: typeof args.projectId === "string" ? args.projectId : undefined,
          contractId: typeof args.contractId === "string" ? args.contractId : undefined,
          status: (typeof args.status === "string" ? args.status : undefined) as never,
          openOnly: args.openOnly === true,
          lapsedOnly: args.lapsedOnly === true,
          q: typeof args.q === "string" ? args.q : undefined,
          limit: limitRaw,
        });
        return { ok: true, data: { count: proposals.length, proposals: cap(proposals, 100) } };
      } catch (err) {
        if (err instanceof AgencyProposalError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "get_client_campaigns": {
      const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
      try {
        if (id) {
          const campaign = await loadAgencyCampaign(businessId, id);
          if (!campaign) return { ok: false, data: { error: "campaign_not_found" } };
          return { ok: true, data: { campaign } };
        }
        const limitRaw = typeof args.limit === "number" ? Math.trunc(args.limit) : undefined;
        const campaigns = await listAgencyCampaigns(businessId, {
          status: (typeof args.status === "string" ? args.status : undefined) as never,
          partyId: typeof args.partyId === "string" ? args.partyId : undefined,
          openOnly: args.openOnly === true,
          currentOnly: args.currentOnly === true,
          q: typeof args.q === "string" ? args.q : undefined,
          limit: limitRaw,
        });
        return { ok: true, data: { count: campaigns.length, campaigns: cap(campaigns, 100) } };
      } catch (err) {
        if (err instanceof AgencyCampaignError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "get_reimbursable_costs": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "advertising_agency") return { ok: false, data: { error: "not_agency" } };
      const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : null;
      const view = typeof args.view === "string" ? args.view : id ? "detail" : "list";
      try {
        if (view === "policy") {
          return { ok: true, data: { policy: await loadAgencyCostPolicy(businessId) } };
        }
        if (view === "detail" || id) {
          if (!id) return { ok: false, data: { error: "id_required" } };
          const cost = await loadAgencyReimbursableCost(businessId, id);
          if (!cost) return { ok: false, data: { error: "cost_not_found" } };
          return { ok: true, data: { cost } };
        }
        const limitRaw = typeof args.limit === "number" ? Math.trunc(args.limit) : undefined;
        const costs = await listAgencyReimbursableCosts(businessId, {
          q: typeof args.q === "string" ? args.q : undefined,
          partyId: typeof args.partyId === "string" ? args.partyId : null,
          projectId: typeof args.projectId === "string" ? args.projectId : null,
          presentation: typeof args.presentation === "string" ? args.presentation : null,
          posted: typeof args.posted === "boolean" ? args.posted : null,
          limit: limitRaw,
        });
        return { ok: true, data: { count: costs.length, costs: cap(costs, 100) } };
      } catch (err) {
        if (err instanceof AgencyReimbursableCostError) return { ok: false, data: { error: err.message } };
        throw err;
      }
    }
    case "get_vendor_purchases": {
      if (!actorUserId) return { ok: false, data: { error: "user_required" } };
      const access = await workspaceAccessFor(businessId, permissions ?? new Set());
      if (!access.available) return { ok: false, data: { error: "workspace_not_available" } };
      const owner = {
        businessId,
        actorUserId,
        actorName: "",
        access: workspaceAccessFlags(permissions ?? new Set()),
      };
      const projectId = typeof args.projectId === "string" ? args.projectId : "";
      try {
        const purchases = await listVendorPurchases(owner, projectId);
        return { ok: true, data: { count: purchases.length, purchases: cap(purchases, 100) } };
      } catch (err) {
        if (err instanceof VendorPurchaseError) return { ok: false, data: { error: err.code } };
        if (err instanceof WorkspaceError) return { ok: false, data: { error: err.code } };
        throw err;
      }
    }
    case "get_agency_commercial": {
      if (!actorUserId) return { ok: false, data: { error: "user_required" } };
      const access = await workspaceAccessFor(businessId, permissions ?? new Set());
      if (!access.available) return { ok: false, data: { error: "workspace_not_available" } };
      const owner = {
        businessId,
        actorUserId,
        actorName: "",
        access: workspaceAccessFlags(permissions ?? new Set()),
      };
      try {
        const milestoneId = typeof args.milestoneId === "string" && args.milestoneId.trim() ? args.milestoneId.trim() : null;
        const changeRequestId =
          typeof args.changeRequestId === "string" && args.changeRequestId.trim() ? args.changeRequestId.trim() : null;
        if (milestoneId) {
          return { ok: true, data: { milestone: await loadAgencyMilestone(owner, milestoneId) } };
        }
        if (changeRequestId) {
          return { ok: true, data: { changeRequest: await loadAgencyChangeRequest(owner, changeRequestId) } };
        }
        const projectId = typeof args.projectId === "string" ? args.projectId.trim() : "";
        if (!projectId) return { ok: false, data: { error: "project_id_required" } };
        return { ok: true, data: await loadAgencyCommercial(owner, projectId) };
      } catch (err) {
        if (err instanceof AgencyCommercialError) return { ok: false, data: { error: err.code } };
        if (err instanceof WorkspaceError) return { ok: false, data: { error: err.code } };
        throw err;
      }
    }
    case "get_automotive_overview": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "automotive") return { ok: false, data: { error: "industry_mismatch" } };
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      try {
        const onDate = await locationBusinessToday(businessId, pinned.locationId);
        const summary = await summarizeVehicles(businessId, { locationId: pinned.locationId, onDate });
        const canSeeCost = permissions?.has(PERMISSIONS.vehiclesCostView) ?? false;
        return {
          ok: true,
          data: {
            ok: true,
            onDate,
            canSeeCost,
            summary: canSeeCost ? summary : redactVehicleCostSensitive({ ...summary }),
          },
        };
      } catch (err) {
        if (err instanceof VehicleError) return { ok: false, data: { error: err.code } };
        throw err;
      }
    }
    case "get_vehicle_detail": {
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "automotive") return { ok: false, data: { error: "industry_mismatch" } };
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: false, data: { error: "branch_unavailable" } };
      const vehicleId = typeof args.vehicleId === "string" ? args.vehicleId.trim() : "";
      if (!vehicleId) return { ok: false, data: { error: "vehicle_id_required" } };
      const locationIds = [pinned.locationId];
      try {
        const vehicle = await getVehicle(businessId, vehicleId, undefined, { locationIds });
        if (!vehicle) return { ok: false, data: { error: "vehicle_not_found" } };
        const canSeeCost = permissions?.has(PERMISSIONS.vehiclesCostView) ?? false;
        const canSeePriceHistory = canSeeCost || (permissions?.has(PERMISSIONS.vehiclesPriceEdit) ?? false);
        const [priceHistory, transfers] = await Promise.all([
          canSeePriceHistory
            ? listVehiclePriceHistory(businessId, vehicleId, undefined, { locationIds })
            : Promise.resolve([]),
          listVehicleTransfers(businessId, { serialId: vehicleId, locationIds, limit: 20 }),
        ]);
        const payload = {
          vehicle: canSeeCost ? vehicle : redactVehicleCostSensitive(vehicle),
          canSeeCost,
          canSeePriceHistory,
          priceHistory: canSeeCost
            ? priceHistory
            : priceHistory.map((entry) => redactVehicleCostSensitive(entry)),
          transfers,
        };
        return { ok: true, data: payload };
      } catch (err) {
        if (err instanceof VehicleError) return { ok: false, data: { error: err.code } };
        throw err;
      }
    }
    case "get_ap_upcoming":
      return { ok: true, data: await apUpcoming(businessId) };

    case "get_unreconciled_bank_lines":
      return { ok: true, data: await unreconciledBankLines(businessId) };

    case "get_payroll_summary": {
      // Neither payroll register attributes overtime to a branch. Never treat a
      // cost allocation or a till clock-in as the location of the hours worked.
      // MCP always passes the credential's active location, even when its
      // stored consent explicitly covers all branches. A lone pin isn't that.
      if (!businessWideOk || (mcpScope && !actorUserId) || (!mcpScope && pinnedLocationId !== undefined) || floorScope) {
        return businessWideRefusal("حقوق و اضافه‌کاری");
      }
      const scope = getTenantScope();
      if (!permissions || scope.kind !== "business" || scope.businessId !== businessId ||
          (scope.locationId && (!mcpScope || scope.locationId !== pinnedLocationId)) ||
          (scope.userId && scope.userId !== actorUserId)) {
        return { ok: false, data: { error: "دسترسی لازم برای این ابزار را ندارید." } };
      }
      if (actorUserId) {
        const member = await loadMembership({ businessId, sub: actorUserId } as SessionPayload);
        if (!member?.isActive || member.locationScope !== "all" || !canUseAiTool(name, member.permissions)) {
          return businessWideRefusal("حقوق و اضافه‌کاری");
        }
      }
      if (!(await isAppAvailable(businessId, "accounting"))) {
        return { ok: false, data: { error: "app_unavailable", app: "accounting" } };
      }
      const industry = await getBusinessIndustry(businessId);
      if (!industry || !hasModule(industry, "ledger") || !(await isFeatureEnabled(businessId, "ledger"))) {
        return { ok: false, data: { error: "ledger_unavailable" } };
      }
      // The six newest runs with their lines (a bounded read — the history is
      // paginated now), and the wage bill summed exactly: amounts are integer
      // Rial text, so a large payroll cannot round on its way to the model.
      // #1724 — payroll-engine-runs.priorTotals: supplemental slips carry
      // signed deltas. Sum once per standing period, never draft/cancelled
      // runs, and don't multiply hours by the number of earning lines.
      const [{ runs }, wages, overtime, unit] = await Promise.all([
        listPayrollRuns(businessId, { limit: 6, includeLines: true }),
        listStaffWages(businessId),
        query<{ period_key: string; hours: string; amount: string }>(
          `SELECT r.period_key, sum(p.overtime_hours)::text AS hours,
                  COALESCE(sum((SELECT sum((entry->>'amount')::bigint)
                                  FROM jsonb_array_elements(p.lines) entry
                                 WHERE entry->>'systemKey' = 'overtime')), 0)::text AS amount
             FROM payroll_engine_runs r
             JOIN payroll_payslips p ON p.run_id = r.id AND p.business_id = r.business_id
            WHERE r.business_id = $1 AND r.status IN ('approved', 'posted', 'paid', 'closed')
            GROUP BY r.period_key ORDER BY r.period_key DESC LIMIT 6`,
          [businessId],
        ),
        resolveBusinessMoneyUnit(businessId),
      ]);
      const staffWithWage = wages.filter((w) => w.monthlyWage !== null);
      return {
        ok: true,
        data: {
          scopeNote: "این خلاصهٔ حقوق، جمع کارکنان کل کسب‌وکار و همهٔ شعب است.",
          recentRuns: runs.map((run) => ({
            ...run,
            overtime: run.status === "voided" || !run.lines?.length
              ? null
              : exactMoneyFields(sumRialText(run.lines.map((line) => line.overtimeRial)), unit),
          })),
          overtimeByPeriod: overtime.rows.map((row) => {
            const period = resolvePayrollPeriodKey(row.period_key);
            return {
              period: period.ok ? period.period.label : row.period_key,
              hours: row.hours,
              amount: exactMoneyFields(row.amount, unit),
            };
          }),
          overtimeNote: "اضافه‌کار ثبت‌شده در فیش‌های تأییدشدهٔ موتور حقوق با احتساب اصلاحات است، نه تخمین از شیفت‌ها. اجراهای قدیمی فقط مبلغ اضافه‌کار دارند و جداگانه گزارش می‌شوند.",
          staffCount: wages.length,
          staffWithWageCount: staffWithWage.length,
          totalMonthlyWageBill: sumRialText(staffWithWage.map((w) => w.monthlyWage as string)),
        },
      };
    }

    case "get_vat_liability": {
      const dateFrom = readToolOptionalDate(args.dateFrom);
      const dateTo = readToolOptionalDate(args.dateTo);
      const report = await getVatReport(businessId, { dateFrom, dateTo });
      // VAT control accounts are part of the business-level ledger; ledger.view
      // is the accounting capability that permits the consolidated read.
      return {
        ok: true,
        data: {
          ...report,
          scopeNote: "این گزارش از دفتر مالیاتی تجمیعی کل کسب‌وکار و همهٔ شعب است.",
        },
      };
    }

    case "get_branch_comparison":
      return { ok: true, data: await branchComparison(businessId, args) };

    case "forecast_demand":
      return branchRead((locationId) => forecastDemand(businessId, args, locationId));

    case "get_menu_item_details":
      return needsFloorScope(floorScope)
        ? { ok: true, data: await floorMenuItemDetails(floorScope, args) }
        : { ok: false, data: { error: "این ابزار فقط برای دستیار صندوق/گارسون مجاز است." } };

    case "get_bill_split_preview":
      return needsFloorScope(floorScope)
        ? { ok: true, data: await floorBillSplitPreview(floorScope, args) }
        : { ok: false, data: { error: "این ابزار فقط برای دستیار صندوق/گارسون مجاز است." } };

    case "get_near_expiry_items": {
      const scope = getTenantScope();
      if (floorScope || (mcpScope && !actorUserId) || scope.kind === "bypass" ||
          (scope.kind === "business" && scope.locationId && pinnedLocationId !== undefined && pinnedLocationId !== scope.locationId) ||
          (scope.kind === "business" && (scope.businessId !== businessId || (scope.userId && scope.userId !== actorUserId))) ||
          ((actorUserId || mcpScope || pinnedLocationId !== undefined) && (!permissions || scope.kind !== "business"))) {
        return { ok: false, data: { error: "دسترسی لازم برای این ابزار را ندارید." } };
      }
      if (!(await isAppAvailable(businessId, "accounting"))) {
        return { ok: false, data: { error: "app_unavailable", app: "accounting" } };
      }
      const industry = await getBusinessIndustry(businessId);
      if (industry !== "cosmetics") {
        return { ok: false, data: { error: "این ابزار فقط برای کسب‌وکارهای آرایشی و بهداشتی در دسترس است." } };
      }
      // Keep the caller's ambient RLS and actor scope. Resolve the live
      // assignment before the report; a stale pin must not silently fall back
      // to the member's default branch. MCP 'all' still uses its active branch.
      const pin = pinnedLocationId ?? (scope.kind === "business" ? scope.locationId : null);
      if (pin != null && (!pin.trim() || await branchOutOfScope(pin))) return noBranchAccess;
      const locationId = pin ?? (await branchLocationForRead());
      if (locationId === undefined) return noBranchAccess;
      const branch = locationId ?? await primaryLocationId(businessId);
      if (!branch) return { ok: true, data: [] };
      const batches = await nearExpiryBatches(branch);
      const bucketLabels = { expired: "منقضی", under30: "تا ۳۰ روز", under90: "کمتر از ۹۰ روز" };
      return {
        ok: true,
        data: batches.map((batch) => ({
          ...batch,
          expiryDate: batch.expiryDate ? formatJalali(batch.expiryDate) : null,
          bucketLabel: bucketLabels[batch.bucket],
        })),
      };
    }

    case "get_staff_commission": {
      const dateFrom = readToolOptionalDate(args.dateFrom);
      const dateTo = readToolOptionalDate(args.dateTo);
      // The central commission screen remains business-wide; the assistant
      // follows the source sale's branch unless this is a trusted system read.
      return branchRead((locationId) =>
        staffCommissionReport(businessId, { from: dateFrom, to: dateTo }, locationId),
      );
    }

    case "get_repurchase_candidates": {
      const pinned = await consentedPin();
      if (!pinned.ok) return { ok: false, data: { error: pinned.error } };
      if (!pinned.locationId) return { ok: true, data: [] };
      const today = await locationBusinessToday(businessId, pinned.locationId);
      return { ok: true, data: await customersDueForRepurchase(businessId, pinned.locationId, today) };
    }

    // Phase 32 — the coworker's two read tools. Both are deterministic: the
    // review is a rule engine (see accounting-review.ts on why an LLM must not
    // be the thing that finds a bookkeeping error), and the job list is the
    // owner's own standing instructions read back to them.
    case "run_accounting_review": {
      const asOfDate = readToolOptionalDate(args.asOfDate);
      const review = await runAccountingReview(businessId, { asOfDate });
      return {
        ok: true,
        data: {
          scopeNote: "این بررسی روی دفتر تجمیعی کل کسب‌وکار و همهٔ شعب اجرا شده است.",
          asOfDate: review.asOfDate,
          windowDays: review.windowDays,
          // The degraded checks travel with the headline. Without them the
          // model was handed "اشکالی پیدا نشد" for a review that had failed to
          // run three of its checks, and would tell the owner their books were
          // clean on the strength of it.
          headline: summarizeFindings(review.findings, review.unavailableChecks),
          unavailableChecks: review.unavailableChecks,
          findings: cap(review.findings, 15),
        },
      };
    }

    case "list_coworker_jobs": {
      const jobs = await listCoworkerJobs(businessId);
      const pendingCount = await countPendingCoworkerRuns(businessId);
      return {
        ok: true,
        data: {
          pendingApprovalCount: pendingCount,
          jobs: cap(
            jobs.map((job) => ({
              id: job.id,
              title: job.title,
              templateKey: job.templateKey,
              trigger: job.triggerKind,
              event: job.eventKind,
              scheduleHour: job.scheduleHour,
              approvalMode: job.approvalMode,
              enabled: job.enabled,
              lastRunAt: job.lastRunAt,
            })),
            30,
          ),
        },
      };
    }

    default:
      return { ok: false, data: { error: `ابزار ناشناخته: ${name}` } };
  }
}

export const READ_TOOL_NAMES = new Set([
  "get_setup_state",
  "list_reports",
  "run_report",
  "get_menu_performance",
  "get_void_pattern",
  "get_stock_valuation",
  "get_supplier_performance",
  "get_reservation_conflicts",
  "get_table_turnover_rate",
  "get_courier_performance",
  "get_customer_profile",
  "get_at_risk_customers",
  "list_customer_segments",
  "preview_customer_segment",
  "get_customer_timeline",
  "find_customers",
  "get_ar_aging",
  "get_ap_upcoming",
  "get_unreconciled_bank_lines",
  "get_payroll_summary",
  "get_vat_liability",
  "get_branch_comparison",
  "forecast_demand",
  "get_menu_item_details",
  "get_bill_split_preview",
  "get_near_expiry_items",
  "get_staff_commission",
  "get_repurchase_candidates",
  "run_accounting_review",
  "list_coworker_jobs",
  "find_items",
  "get_waste_history",
  "describe_app",
  "list_website_posts",
  "list_website_products",
  "get_website_status",
  "list_message_templates",
  "list_message_campaigns",
  // Phase G — «میز کار من».
  ...WORKSPACE_TOOL_NAMES,
  // Issue #799 §23 — the AEC reads.
  ...AEC_AI_TOOL_NAMES,
]);
