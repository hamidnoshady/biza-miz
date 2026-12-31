/**
 * Issue #883 (package 1) — the coverage map: one typed source from which
 * `docs/mcp/coverage-matrix.md` is generated.
 *
 * Each row is a domain entity (tenant realm) or a console surface (platform
 * realm). The generator walks every `src/app/api/** /route.ts`, matches
 * routes to rows by prefix, derives the operation columns from the verbs and
 * path shapes the route files actually export, and joins the rows with the
 * MCP capability registries:
 *
 *   - tenant reads  → `MCP_READ_REGISTRY` (./registry.ts)
 *   - tenant writes → `MCP_WRITE_REGISTRY`
 *   - platform      → `PLATFORM_MCP_TOOLS` (./platform-mcp.ts)
 *
 * `ops` lists the MCP verbs serving each operation column TODAY. An empty
 * list against a column the API supports is the gap the issue is closing —
 * add the verb to the registry and update the row in the same commit; the
 * drift test regenerates the matrix and rejects the divergence.
 *
 * Unmatched route files are not silently dropped: the generator prints them
 * into an "unclassified" section of the matrix, so extending the API without
 * touching this map makes the incompleteness visible in the same review.
 */

export interface CoverageOps {
  /** list/search/detail cell — read verbs, or empty when only the HTTP route exists. */
  listDetail?: string[];
  create?: string[];
  update?: string[];
  lifecycle?: string[];
  /** bulk / import / export cell */
  bulk?: string[];
}

export interface CoverageEntity {
  id: string;
  module: string;
  entity: string;
  /** Route prefixes, e.g. "ledger/accounts". Prefixed "platform/" for the console realm. */
  routes: string[];
  note?: string;
  ops?: CoverageOps;
  /** The integration/unit test that proves the row. */
  test?: string;
  /**
   * Explicit status when derivation cannot express it:
   *  - `"backend gap"` — the domain (service) supports the operation but the
   *    API does not (and neither does MCP): missing on both sides.
   *  - `"n/a (infra)"` — transport/sync/pairing/session machinery that is not
   *    a business operation (an AI client has no use for it).
   *  - `"duplicate surface"` — legacy alias routes already covered elsewhere.
   *  - `"route-only (by design)"` — the route-only remainder is a recorded,
   *    evidence-backed decision (see `note`), not an unclosed gap.
   * Absent ⇒ status is derived from the ops columns.
   */
  status?: "backend gap" | "n/a (infra)" | "duplicate surface" | "route-only (by design)";
}

/**
 * Tenant realm (posmcp_) — grouped in the module order the matrix prints.
 * `module` is the report bucket, `routes` are prefix-matched route dirs.
 */
export const TENANT_COVERAGE: CoverageEntity[] = [
  {
    id: "integrations.telegram-ingress",
    module: "Integrations",
    entity: "Telegram identity exchange and webhook ingress",
    routes: ["telegram/session", "telegram/webhook"],
    note: "authentication and delivery infrastructure only; no business operation or MCP tool surface",
    status: "n/a (infra)",
  },
  {
    id: "integrations.mcp-outbound",
    module: "Integrations",
    entity: "External MCP servers (outbound)",
    routes: ["integrations/mcp-servers"],
    note: "issue #1473: a tenant admin registers an external MCP server its assistant may call. Route-only by design — exposing registration as an MCP tool would let one connected client register another and turn Bizamiz into a proxy",
    status: "route-only (by design)",
    test: "integration/mcp-outbound.integration.test.ts",
  },
  // ============================ Accounting (ledger + banking) ============================
  {
    id: "accounting.cash-forecast",
    module: "Accounting",
    entity: "Branch cash-flow forecast and payment promises",
    routes: ["ledger/cash-forecast"],
    note: "Branch-scoped projections stay in the accounting workspace; promise edits are planning-only, require ledger.view and ledger.post, and record an audit event without posting to the ledger. No MCP tool is exposed.",
    status: "route-only (by design)",
    test: "src/app/api/ledger/cash-forecast/route.test.ts",
  },
  {
    id: "accounting.historical-invoices",
    module: "Accounting",
    entity: "Historical external sales invoice archive",
    routes: ["accounting/historical-invoices"],
    note: "Read-only, branch-scoped source evidence is separate from posted sales and the official ledger; no MCP tool is exposed yet.",
    status: "route-only (by design)",
    test: "integration/historical-invoice-archive.integration.test.ts",
  },
  {
    id: "accounting.shareholders",
    module: "Accounting",
    entity: "Shareholder ownership, capital, distributions & GL reconciliation",
    routes: ["accounting/shareholders"],
    note: "cloud-authoritative legal ownership and financial facts; sensitive Party data and legally consequential posting remain in the permissioned human UI, with mirror journals for corrections",
    status: "route-only (by design)",
    test: "integration/shareholder-accounting.integration.test.ts",
  },
  {
    id: "accounting.accounts",
    module: "Accounting",
    entity: "Chart of accounts",
    routes: ["ledger/accounts"],
    note: "account history rides list_audit_log {entity: account} — same service, stricter gate is the audit screen's own teamManage",
    ops: { listDetail: ["list_accounts", "get_account_statement"], create: ["account.create"], update: ["account.update", "account.disable"], lifecycle: ["account.delete"] },
    test: "integration/chart-of-accounts.integration.test.ts",
  },
  {
    id: "accounting.entries",
    module: "Accounting",
    entity: "Journal entries",
    routes: ["ledger/entries"],
    note: "manual drafts are intentionally one lane — humans and the assistant both draft through the same parseManualDraftPayload pipeline (journal.manual.propose); reversal makes a new mirrored entry, never an edit",
    ops: { listDetail: ["list_journal_entries", "list_manual_journal_drafts"], create: ["journal.manual.propose"], lifecycle: ["journal.draft.approve", "journal.draft.reject", "journal.entry.reverse"] },
    test: "integration/ledger-reports.integration.test.ts",
  },
  {
    id: "accounting.journal-evidence",
    module: "Accounting",
    entity: "Journal evidence attachments",
    routes: ["ledger/evidence/[target]/[id]"],
    status: "route-only (by design)",
    note: "Evidence metadata and file access stay in the permissioned human flow with separate ledger and media permissions; no MCP verbs.",
    test: "src/app/api/ledger/evidence/[target]/[id]/route.test.ts",
  },
  {
    id: "accounting.recurring-vouchers",
    module: "Accounting",
    entity: "Recurring journal voucher templates",
    routes: ["ledger/recurring"],
    ops: {
      listDetail: ["list_recurring_vouchers"],
      create: ["recurring_voucher.manage"],
      update: ["recurring_voucher.manage"],
    },
    note: "read and draft-only parity: list/detail (list_recurring_vouchers) and one grouped verb recurring_voucher.manage (save create/edit, pause/resume/cancel, retry/skip an occurrence, generate due occurrences). Every generation only materializes manual-journal drafts; approving a draft stays the human journal.draft.approve step and nothing here can post an entry",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.period-adjustments",
    module: "Accounting",
    entity: "Period-end adjustments (accruals, prepayments & deferred revenue)",
    routes: ["ledger/period-adjustments"],
    status: "route-only (by design)",
    note: "issue #1321: register, preview and lifecycle stay in the permissioned accounting workspace. Unlike recurring vouchers, generation posts real journal entries, not drafts; settlement records a reference to an actual document without posting another journal. No MCP tool is exposed",
    test: "src/lib/period-adjustments.test.ts",
  },
  {
    id: "accounting.currencies",
    module: "Accounting",
    entity: "Currencies and exchange rates",
    routes: ["currencies"],
    ops: {
      listDetail: ["list_currencies"],
      create: ["currency.rate.manage"],
      lifecycle: ["currency.rate.manage"],
    },
    status: "route-only (by design)",
    note: "shared currency-catalogue writes (POST /api/currencies, PATCH /api/currencies/[code]) require requirePlatformAdmin and stay platform-only; the append-only manual rate book is exposed (currency.rate.manage, step-up because a rate prices the next foreign posting). Replacing the business's base/transaction currency settings (PUT /api/currencies/settings) stays route-only by design: it re-denominates every balance sheet and report and is an owner settings act (settings.manage) confirmed in-app",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.multicurrency",
    module: "Accounting",
    entity: "Multi-currency entries, settlements and revaluations",
    routes: ["ledger/multicurrency"],
    ops: {
      listDetail: ["get_accounting_registers"],
      create: ["multicurrency.manage"],
      lifecycle: ["multicurrency.manage"],
    },
    note: "reads via get_accounting_registers register=multicurrency (lots and the six FX reports: trial_balance/statement/party_balances/gain_loss/exposure/foreign_banks); writes via multicurrency.manage (post_entry/reverse_entry/settle, ledger.post step-up). Revaluation preview, posting and run history stay in the app's business-wide review flow; the foreign-entry audit listing remains route-only",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.opening-balances",
    module: "Accounting",
    entity: "Opening balances & fiscal carry-forward",
    routes: ["ledger/opening-balances"],
    ops: {
      listDetail: ["get_accounting_registers"],
      create: ["opening_balance.manage"],
      update: ["opening_balance.manage"],
    },
    status: "route-only (by design)",
    note: "reads (list/detail/reconciliation) via get_accounting_registers; draft create/update/submit and carry-forward proposal via opening_balance.manage (ledger.post, never posts an entry). Approving, posting and reversing an opening document remain human acts on ledger.approve per the row's decision; import preview and CSV/XLSX export are file/bytes flows",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.vouchers",
    module: "Accounting",
    entity: "Voucher numbering, gaps, renumbering & summary vouchers",
    routes: ["ledger/vouchers", "ledger/summary-vouchers"],
    ops: { listDetail: ["get_accounting_registers"] },
    status: "route-only (by design)",
    note: "reads via get_accounting_registers register=vouchers (register, gaps, renumber log, summary vouchers and detail). Renumbering is a fiscal-year act for a person (ledger.approve with a mandatory reason); summary-voucher generation is a year-end accounting document act and register CSV/XLSX export is a bytes flow, so writes stay route-only by design",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.dimensions",
    module: "Accounting",
    entity: "Accounting dimensions (cost/profit centres, departments) & dimension reports",
    routes: ["ledger/dimensions", "ledger/dimension-reports"],
    ops: {
      listDetail: ["get_accounting_registers"],
      create: ["dimension.manage"],
      update: ["dimension.manage"],
      lifecycle: ["dimension.manage"],
    },
    status: "route-only (by design)",
    note: "reads via get_accounting_registers register=dimensions (values, settings, mappings, and matrix/profit/rollup/card reports); dimension values, trading mappings and settings writes via dimension.manage (accounts.edit master data; postings stamp their own values). Bulk assignment of dimensions onto drafts stays route-only because it is an accounting-authority (ledger.approve) bulk mutation with dry-run semantics",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.tax_invoices",
    module: "Accounting",
    entity: "Taxpayer invoices (سامانه مودیان)",
    routes: ["ledger/tax-invoices"],
    ops: { listDetail: ["get_accounting_registers"] },
    status: "route-only (by design)",
    note: "reads via get_accounting_registers register=tax_invoices (register, detail, pending queue, unprepared sales, reconciliation, provider errors, settings, item codes). Every tax write stays a human act: records are append-only legal submissions and prepare/send/amend/cancel/resubmit/retry/inquiry either create a legal record or talk to the authority; settings/item codes manage taxable identity; export and archive downloads are bytes/secrets flows",
    test: "src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.tax_invoices_webhook",
    module: "Accounting",
    entity: "Taxpayer provider callback",
    routes: ["integrations/tax-invoices/webhook"],
    note: "signed provider callback, not a business operation",
    status: "n/a (infra)",
  },
  {
    id: "automotive.vehicles",
    module: "Automotive",
    entity: "Vehicles, leads, reservations and transfers",
    routes: ["automotive"],
    ops: {
      // ESH-249 follow-up (#1674): the shared operational catalogue/stock
      // reads cover automotive vehicle models and physical cars through the
      // same listVehicles/getVehicle services the vehicle routes use, with
      // vehicles.view + inventory.view and vehicles.cost_view redaction.
      listDetail: [
        "list_products",
        "get_product",
        "get_catalogue_summary",
        "list_stock_levels",
        "get_stock_item",
        "get_stock_summary",
        "list_stock_movements",
        "get_automotive_overview",
        "get_vehicle_detail",
      ],
    },
    status: "route-only (by design)",
    note: "ESH-249 follow-up (#1674): catalogue, stock and derived movement reads plus the branch-pinned automotive overview and one-vehicle detail (price history/transfers) are exposed with the vehicle API's own industry gate, vehicles.view, branch consent and vehicles.cost_view redaction. All vehicle mutations stay route-only by design: they carry layered AND-gates the single-permission MCP model cannot express faithfully (e.g. trade-ins need vehicles.trade_in + vehicles.sell + vehicles.create + vehicles.cost_edit; price overrides need vehicles.override_min_price; initial costs need vehicles.expense_record), active-branch mutation checks, cloud-only/paired-site constraints and ledger/stock postings",
    test: "integration/accounting-operational-reads.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "accounting.ar",
    module: "Accounting",
    entity: "Receivables (receipts, aging, customers)",
    routes: ["ledger/ar"],
    ops: {
      listDetail: ["get_ar_aging", "list_receipts", "get_ar_details"],
      create: ["ar.receipt.record"],
      lifecycle: ["ar.receipt.reverse"],
    },
    note: "customer balances/directory and statements, receipt detail, and the append-only receipt reversal (step-up under ledger.approve) ride the same ar-service functions the routes call; CSV receipt export stays route-only because it streams bytes",
    test: "integration/expense.integration.test.ts",
  },
  {
    id: "accounting.ap",
    module: "Accounting",
    entity: "Payables (payments, aging, suppliers)",
    routes: ["ledger/ap"],
    ops: { listDetail: ["get_ap_upcoming", "list_payments"], create: ["ap.payment.record"], lifecycle: ["ap.payment.reverse"] },
    test: "integration/expense.integration.test.ts",
  },
  {
    id: "accounting.cheques",
    module: "Accounting",
    entity: "Cheques (receivable/payable)",
    routes: ["ledger/cheques"],
    ops: { listDetail: ["list_cheques"], create: ["cheque.create"], lifecycle: ["cheque.transition"] },
  },
  {
    id: "accounting.financial-accounts",
    module: "Accounting",
    entity: "Financial accounts (bank/cash/petty/POS)",
    routes: ["ledger/financial-accounts"],
    note: "master data for the business's own money containers, each linked to exactly one postable GL account; balances are sums over journal_lines, never stored. Route-only by design: registering a container or moving money between two of them is an in-app act with a journal preview and a confirmation, and an assistant moving money is a follow-up decision, not an oversight",
    status: "route-only (by design)",
    test: "integration/financial-accounts.integration.test.ts",
  },
  {
    id: "accounting.order-payment-sources",
    module: "Accounting",
    entity: "Order payment routing",
    routes: ["ledger/order-payment-sources"],
    note: "Branch activation and verified website routes require in-app review.",
    status: "route-only (by design)",
    test: "src/lib/order-payment-routing-service.test.ts",
  },
  {
    id: "accounting.petty-cash",
    module: "Accounting",
    entity: "Petty cash funds and operations",
    routes: ["ledger/petty-cash"],
    note: "Custodian receipts and approval decisions stay in the permissioned app.",
    status: "route-only (by design)",
    test: "integration/petty-cash.integration.test.ts",
  },
  {
    id: "accounting.psp-settlements",
    module: "Accounting",
    entity: "PSP settlement batches",
    routes: ["ledger/psp-settlements"],
    note: "Confirmed settlement movements post through the permissioned app.",
    status: "route-only (by design)",
    test: "integration/financial-transfers.integration.test.ts",
  },
  {
    id: "accounting.financial-transfers",
    module: "Accounting",
    entity: "Internal transfers",
    routes: ["ledger/transfers"],
    note: "one document per movement, posting through the ordinary journal path in the same transaction; append-only (a correction is a reversal, never an edit). Route-only by design for the same reason as the accounts above",
    status: "route-only (by design)",
    test: "integration/financial-transfers.integration.test.ts",
  },
  {
    id: "accounting.expenses",
    module: "Accounting",
    entity: "Expenses",
    routes: ["ledger/expenses"],
    ops: { listDetail: ["list_expenses", "get_expense"], create: ["expense.categorize"], lifecycle: ["expense.reverse"] },
    test: "integration/expense.integration.test.ts",
  },
  {
    id: "accounting.fixed-assets",
    module: "Accounting",
    entity: "Fixed assets (register, depreciate, dispose, transfer)",
    routes: ["ledger/fixed-assets"],
    ops: { listDetail: ["list_fixed_assets"], create: ["fixed-asset.create"], update: ["fixed-asset.set_acquisition"], lifecycle: ["fixed-asset.depreciate", "fixed-asset.dispose"] },
    test: "integration/fixed-assets.integration.test.ts",
  },
  {
    id: "accounting.intangible-assets",
    module: "Accounting",
    entity: "Intangible assets (register, amortize, impair, dispose)",
    routes: ["ledger/intangible-assets"],
    note: "no MCP verbs yet: the register is API-only until its reporting surface lands, so an AI client cannot amortize or impair an asset behind the tenant's back (#1326 tracks the verbs)",
    status: "route-only (by design)",
    test: "integration/intangible-assets.integration.test.ts",
  },
  {
    id: "accounting.payroll",
    module: "Accounting",
    entity: "Payroll (settings, staff, runs, advances)",
    routes: ["ledger/payroll"],
    ops: { listDetail: ["get_payroll_summary", "list_payroll_runs", "list_payroll_advances"], create: ["payroll.run.accrue", "payroll.advance.record"], update: ["payroll.settings.update", "payroll.staff.terms"], lifecycle: ["payroll.run.pay", "payroll.run.void", "payroll.advance.void"] },
    note: "settings and pay terms are always_approve by parity with the rest of the money-shaping payroll verbs (settings govern every future run; terms change somebody's pay)",
    test: "integration/payroll.integration.test.ts",
  },
  {
    id: "accounting.reconciliation",
    module: "Accounting",
    entity: "Bank reconciliation",
    routes: ["ledger/reconciliations"],
    ops: { listDetail: ["get_unreconciled_bank_lines", "list_reconciliations"], create: ["reconciliation.create"], update: ["reconciliation.line.clear"], lifecycle: ["reconciliation.complete"] },
    note: "line clearance rides the shared parseLineClearanceRequest parser — boolean required, batch wins, a malformed batch is refused whole, never partly applied",
    test: "integration/reconciliation.integration.test.ts",
  },
  {
    id: "accounting.fiscal",
    module: "Accounting",
    entity: "Fiscal years & periods (open/close), readiness",
    routes: ["ledger/fiscal-years", "ledger/fiscal-periods", "ledger/fiscal-readiness"],
    ops: { listDetail: ["list_fiscal_years", "get_fiscal_readiness"], create: ["fiscal.year.create"], update: ["fiscal.period.set_status"], lifecycle: ["fiscal.year.close"] },
    note: "all three calendar verbs are always_approve: a reopened period takes postings again, a locked one freezes them, a closed year builds its closing entries under the year lock (unwind is console-only, no MCP verb)",
    test: "integration/fiscal-readiness.integration.test.ts",
  },  {
    id: "accounting.vat",
    module: "Accounting",
    entity: "VAT & trial balance",
    routes: ["ledger/vat", "ledger/trial-balance"],
    ops: { listDetail: ["get_vat_liability", "run_report"] },
    test: "integration/ledger.integration.test.ts",
  },
  {
    id: "accounting.installments",
    module: "Accounting",
    entity: "Installment contracts",
    routes: ["ledger/installments"],
    ops: { listDetail: ["list_installment_plans"], create: ["installment.plan.create"], lifecycle: ["installment.item.pay"] },
    test: "integration/installments.integration.test.ts",
  },
  {
    id: "accounting.misc-ledger",
    module: "Accounting",
    entity: "Ledger overview / settings / shift sales",
    routes: ["ledger/overview", "ledger/settings", "ledger/shift-sales"],
    ops: { listDetail: ["run_accounting_review"] },
  },

  // ============================ POS (orders / payments / shifts) ============================
  {
    id: "pos.orders",
    module: "POS",
    entity: "Orders (open, amend, pay, refund/returns)",
    routes: ["orders"],
    note: "batch BJ: amend/re-settle and customer returns ride the extracted order-amendment/customer-return services with the route's outbox + broadcast + notification behaviour intact — always_approve/high like every posting lane; the discount lens maps the PATCH update column; pay/settle itself stays route-only for now: its orchestration (COGS layers, outbox, loyalty, platform commissions, store-credit difference) is still inline in the route handler and moves to a shared service as an #883 package-2 follow-up",
    ops: {
      listDetail: ["get_void_pattern", "list_orders", "get_order"],
      create: ["order.create"],
      update: ["order.discount.apply"],
      lifecycle: ["order.amend.apply", "order.return.create"],
    },
    test: "integration/orders.integration.test.ts",
  },
  {
    id: "pos.shifts",
    module: "POS",
    entity: "Shifts (start/end/close, active)",
    routes: ["shifts"],
    ops: { listDetail: ["list_shifts"], create: ["shift.start"], lifecycle: ["shift.end", "shift.close"] },
    test: "integration/shifts.integration.test.ts",
  },
  {
    id: "pos.kitchen-floor",
    module: "POS",
    entity: "Kitchen display / floor / waiter queues",
    routes: ["kitchen", "floor", "waiter"],
    status: undefined,
    ops: {
      listDetail: ["get_table_turnover_rate"],
      create: ["floor.section.create"],
      update: ["floor.section.update", "kitchen.item.status"],
      lifecycle: ["floor.section.delete", "kitchen.item.status"],
    },
    note: "batch AX: section config rides tablesEdit; the bump lane keeps the board's role gates (kitchen roles bump, waiter/cashier serve) checked against the author's membership role, with the ready coworker event firing only when the final unready line lands",
  },
  {
    id: "pos.reservations",
    module: "POS",
    entity: "Reservations",
    routes: ["reservations"],
    ops: {
      listDetail: ["get_reservation_conflicts"],
      create: ["reservation.create"],
      update: ["reservation.edit"],
      lifecycle: ["reservation.lifecycle", "reservation.delete"],
    },
    note: "batch AW: the overlap-checked create/edit keep the advisory table lock sequencing; seat opens the table session with the same broadcast the floor emits; the physical delete steps up (business-record erasure) — cancel is the normal path",
    test: "integration/reservation-concurrency.integration.test.ts",
  },
  {
    id: "pos.tables",
    module: "POS",
    entity: "Dining tables & table sessions",
    routes: ["tables", "table-sessions"],
    ops: {
      listDetail: ["get_table_turnover_rate"],
      create: ["table.session.open", "table.edit"],
      update: ["table.session.update", "table.edit", "table.status"],
      lifecycle: ["table.status", "table.delete"],
    },
    note: "batch AF: session open/update verbs broadcast table_session.updated exactly like the routes (the executor runs server-side, where the realtime hub lives), and setSessionGuests was extracted verbatim into the service so route and verb share the guest rules; batch AV closes the floor-plan lanes — structural edits keep tablesEdit, status keeps tablesManage, and the broadcast + refusal codes are word-for-word the routes'",
  },

  // ============================ Menu & pricing ============================
  {
    id: "pos.menu",
    module: "Menu",
    entity: "Menu categories, items, modifier groups, modifiers, reorder",
    routes: ["menu"],
    ops: {
      // Batch C (#883) put the whole menu-designer surface on the catalogue:
      // categories + items create/update through the shared services, the
      // full menu tree as a read, modifier groups still as they were.
      listDetail: ["find_items", "get_menu_performance", "get_menu_tree"],
      create: ["menu.category.create", "menu.item.create"],
      lifecycle: ["menu.item.disable"],
      update: ["menu.category.update", "menu.item.update", "menu.item.priceUpdate", "product.menu.update"],
    },
    test: "integration/menu.integration.test.ts",
  },

  // ============================ Inventory / stock ============================
  {
    id: "inventory.items",
    module: "Inventory",
    entity: "Stock items & stock levels",
    routes: ["inventory/items", "inventory/stock-levels", "inventory", "inventory/low-stock", "inventory/location-items"],
    ops: {
      // ESH-249 / #1674 — operational catalogue and stock parity reads cover
      // the retail `items`/`item_stock` model (and the watch/jewellery/F&B
      // adapters) instead of only the legacy inventory_items valuation view.
      listDetail: [
        "get_stock_valuation",
        "forecast_demand",
        "list_products",
        "get_product",
        "get_catalogue_summary",
        "list_stock_levels",
        "get_stock_item",
        "get_stock_summary",
        "list_stock_movements",
      ],
      create: ["inventory.adjustment.propose", "inventory.item.save"],
      update: ["inventory.item.save"],
      lifecycle: ["inventory.item.delete"],
      bulk: ["barcode.bulkMint"],
    },
    note: "batch BG: item masters close the row; the delete mirrors the screen's reference check (a referenced item deactivates instead, deactivated:true comes back); the stock reads and adjustment-propose lanes were already covered, and the bulk column the bare inventory prefix pulls in (inventory/barcodes/bulk) rides barcode.bulkMint like the barcodes row. ESH-249 adds the shared operational catalogue/stock reads (retail/variant, watch models vs serial units, jewellery pieces, F&B inventory, automotive models vs physical cars) through the same service the UI APIs use; list_stock_movements reads F&B stock_movements and derives retail/watch/jewellery/automotive movement history from their immutable source documents, naming unsupported movement classes explicitly; trades with no sellable catalogue answer explicitly unsupported",
    test: "integration/inventory-barcodes.integration.test.ts + inventory-visual-count.integration.test.ts + integration/accounting-operational-reads.integration.test.ts",
  },
  {
    id: "inventory.warehouses-transfers",
    module: "Inventory",
    entity: "Warehouses, transfers, warehouse documents",
    routes: ["inventory/warehouses", "inventory/transfers", "inventory/warehouse-documents"],
    ops: {
      listDetail: ["list_inventory_transfers", "list_warehouse_documents"],
      create: ["transfer.create", "warehouseDocument.create"],
      lifecycle: ["transfer.ship", "transfer.receive", "transfer.cancel"],
    },
    note: "the warehouses screen itself is the branch/location directory — covered by list_branches and the branch.* writes; transfer ship/receive/cancel and the posting document are always_approve (priced layers move), transfer.create is a draft",
    test: "integration/warehouse-document.integration.test.ts + retail-warehouse-document",
  },
  {
    id: "inventory.counts",
    module: "Inventory",
    entity: "Stock counts / periodic closings / visual count scans",
    routes: ["inventory/stock-counts", "inventory/periodic-closings", "inventory/visual-count-scans", "inventory/visual-profiles"],
    ops: {
      // Batch G (#883): the list detail share one service (the route's GET was
      // extracted into listStockCounts verbatim); the count-create lane is the
      // adjustment's own verb (same /stock-counts POST); batch AA added the
      // correct/reverse pair as client-transaction services like batch L.
      listDetail: ["list_stock_counts", "get_stock_count"],
      create: ["inventory.adjustment.propose"],
      update: ["inventory.count.edit"],
      lifecycle: ["inventory.count.reverse"],
    },
    note: "periodic closings and visual count scans (image upload/AI scan) stay route-only: a closing is an accounting period operation with no service-level undo, and the scan is a bytes flow",
    test: "integration/item-stock-counts.integration.test.ts",
  },
  {
    id: "inventory.purchases-suppliers",
    module: "Inventory",
    entity: "Purchases, supplier returns, suppliers",
    routes: ["inventory/purchases", "inventory/supplier-returns", "inventory/suppliers"],
    ops: {
      // Batch G (#883): suppliers directory read + the supplier-return voucher
      // (stock-out + settlement posting, same tx as the route).
      // Batch AT (#883): draft edit, ordered/cancelled transitions, receive
      // (stock + ledger), draft delete, and the supplier edit/archive pair.
      listDetail: ["get_supplier_performance", "list_suppliers"],
      create: ["inventory.reorder.draftPO", "supplier.return.create"],
      update: ["purchase.update", "supplier.update"],
      lifecycle: ["purchase.lifecycle", "purchase.receive", "purchase.delete", "supplier.archive"],
    },
    note: "AT closes the [id] lanes: receive posts stock+ledger and delete erases a business record, so both are always_approve like the supplier-return voucher",
    test: "integration/purchase-invoice-asset.integration.test.ts",
  },
  {
    id: "inventory.production",
    module: "Inventory",
    entity: "Production formulas & runs, modifier recipes",
    routes: ["inventory/production", "inventory/recipes", "inventory/modifier-recipes"],
    ops: {
      listDetail: ["list_formulas", "list_production_runs"],
      create: ["production.formula.create", "production.formulaInput.set"],
      update: ["production.formula.update", "inventory.production.run"],
      lifecycle: ["production.formula.deactivate", "production.formulaInput.delete"],
    },
    note: "the run itself is inventory.production.run (reversible via its own undo); formula shell/lines/edit/deactivate close the CRUD ring around it; modifier recipe assignment stays route-only (menu-screen layout, covered by recipe.assign elsewhere)",
    test: "integration/production-runs.integration.test.ts",
  },
  {
    id: "inventory.barcodes",
    module: "Inventory",
    entity: "Barcodes (lookup, bulk)",
    routes: ["inventory/barcodes", "barcodes"],
    ops: {
      listDetail: ["list_item_barcodes", "list_items_without_barcode"],
      create: ["barcode.assign"],
      bulk: ["barcode.bulkMint"],
    },
    note: "AS closes the bulk column — the idempotent whole-branch mint",
    test: "integration/inventory-barcodes.integration.test.ts",
  },
  {
    id: "inventory.waste-writedowns",
    module: "Inventory",
    entity: "Waste & write-downs",
    routes: ["inventory/waste", "inventory/write-downs"],
    ops: {
      listDetail: ["get_waste_history"],
      create: ["waste.record", "writeDown.create"],
      lifecycle: ["writeDown.reverse"],
    },
    note: "batch AY: every lane posts ledgers — explicit approval on all three like the supplier-return voucher; NRV lanes keep the idempotency-key requirement",
    test: "integration/stock.integration.test.ts",
  },
  {
    id: "inventory.stock-module",
    module: "Inventory",
    entity: "stock/* routes",
    routes: ["stock"],
    status: "duplicate surface",
    note: "legacy alias of the inventory/* surface",
  },

  // ============================ CRM / parties ============================
  {
    id: "crm.inbox",
    module: "CRM",
    entity: "Customer conversation inbox, identity review and proposed orders",
    routes: ["crm/inbox"],
    note: "issue #1087: a reading of channel events joined to `parties` and `orders`. Route-only by design — every route is scoped to the CRM management tier, confirmation needs `orders.create`, and the two acts that must stay human (linking a customer identity and turning an inquiry into a real order) must not become MCP verbs",
    status: "route-only (by design)",
    test: "integration/crm-inbox.integration.test.ts",
  },
  {
    id: "crm.customers",
    module: "CRM",
    entity: "Customers (profile, notes, tags, relationships, organisation structure, merge, duplicates, consent)",
    routes: ["crm/customers", "parties", "crm/external-profiles"],
    // `customers/[id]/organization` (issue #1128 §A) lands here rather than in a
    // row of its own, and belongs here: it is a *reading* of the relationship
    // edges this row already owns — `parent_organization` and `branch_of` —
    // collapsed into one direction and walked into a group/brand tree with the
    // work each brand carries. No new entity, no new write path, no new
    // permission.
    note: "The organisation structure has no MCP verb, and unlike the deliberately excluded acts elsewhere in this map that is a real gap rather than a decision: an assistant asked «which brands does this group have?» or «has anybody priced مهر کیمیا yet?» can currently only answer from the flat relationship list, which does not distinguish a brand from a contact. A read verb over the resolved tree would be safe — it exposes nothing `/relationships` does not already return. What must never become a verb is a *write*: re-parenting a client rewrites an identity graph, and the two rules that keep it honest (a cycle is reported rather than resolved, and the newest of two claimed parents wins while the superseded claim is surfaced) are the kind of judgement §F reserves for a human at the screen",
    ops: {
      // Batch D (#883): notes reads + lifecycle (delete/pin), consent as a
      // logged legal event — both live behind the same services the CRM file
      // of the business uses (parties.view/manage on notes & activities and
      // crm.consent_manage on consent, exactly the routes' gates).
      listDetail: ["get_customer_profile", "find_customers", "get_customer_timeline", "get_at_risk_customers", "list_customer_notes", "list_crm_activities"],
      create: ["party.customer.create", "party.supplier.create", "customer.note.add", "crm.customer.note"],
      update: ["crm.customer.tag", "crm.note.pin"],
      lifecycle: ["crm.note.delete"],
    },
    test: "integration/parties.integration.test.ts",
  },
  {
    id: "crm.deals-leads",
    module: "CRM",
    entity: "Deals & leads (handoff, convert)",
    routes: ["crm/deals", "crm/leads"],
    ops: {
      listDetail: ["list_crm_deals", "list_crm_leads"],
      create: ["crm.lead.save", "crm.deal.save"],
      update: ["crm.deal.move_stage"],
      lifecycle: ["crm.deal.delete"],
    },
    note: "the services are upserts (optional id), matching the routes' create-vs-update split; convert is transactional and duplicate-guarded, exactly the screen button",
    test: "integration/crm.integration.test.ts",
  },
  {
    // Issue #1590 / ESH-233 ready-to-run playbooks. Not a second automation
    // engine: CRM playbooks create canonical CRM tasks/queues/saved views;
    // Growth playbooks reuse canonical Growth services. No MCP verbs; every
    // launch re-checks member permission + consent + preflight + idempotency.
    id: "crm.playbooks",
    module: "CRM",
    entity: "Adaptive ready-to-run playbooks (discovery, preflight, launch, instances, preferences)",
    routes: ["playbooks"],
    ops: {},
    status: "route-only (by design)",
    note: "no MCP verb: playbook discovery/launch is a human, permission-checked, idempotent flow (requiresApproval templates refuse without explicit approval; launch executes canonical CRM tasks/queue entries or Growth campaign services, each already a classified write elsewhere); per-member preferences are screen state and the route also carries the desktop staged-runtime size gate. No new engine, no money, no consent bypass.",
  },
  {
    id: "crm.cases-activities",
    module: "CRM",
    entity: "Cases & activities",
    routes: ["crm/cases", "crm/activities"],
    ops: {
      listDetail: ["list_crm_cases", "list_crm_activities"],
      create: ["crm.case.save", "crm.activity.create"],
      update: ["crm.activity.update", "crm.case.set_status"],
      lifecycle: ["crm.case.delete"],
    },
    note: "writes gate on partiesManage like their routes (the CRM screens share the parties lane); setCaseStatus drives the SLA clock identical to the screen button",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "crm.pipelines",
    module: "CRM",
    entity: "Pipelines & stages",
    routes: ["crm/pipelines"],
    ops: {
      listDetail: ["list_crm_pipelines"],
      create: ["crm.pipeline.create"],
      update: ["crm.pipeline.update"],
    },
    note: "stage set edits (savePipelineStages) stay route-only: structural rework belongs to the settings screen, not a chat turn",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "crm.client_briefs",
    module: "CRM",
    entity: "Client briefs (record what the client asked for, send it, record their confirmation)",
    routes: ["crm/briefs"],
    // No overlap with crm.pipelines or crm.deals-leads: a brief hangs off a deal
    // and a client but is its own entity with its own chain, and neither row's
    // prefix reaches these files.
    ops: {
      listDetail: ["get_client_briefs"],
      create: ["crm.client_brief.save"],
      update: ["crm.client_brief.save"],
    },
    status: "route-only (by design)",
    note: "issue #1128 §A (agency module): reading and drafting are exposed through get_client_briefs and crm.client_brief.save (create/edit a draft only; a confirmed brief stays frozen by the service/trigger and nothing prices or posts). The status acts stay route-only by design: `confirm`/`supersede` record or retire the client's decision with a name attached (human attestation only), `send`/`withdraw`/`reopen` are workflow transitions on the same status route, and draft deletion is crm.delete — the draft save keeps the §A stakeholder rule that an approver must be a contact of that brief's own client.",
    test: "integration/agency-client-briefs.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "crm.client_proposals",
    module: "CRM",
    entity: "Proposals and quotes (price a brief, send the offer, record the client's decision)",
    routes: ["crm/proposals"],
    // No overlap with crm.client_briefs or crm.deals-leads: a proposal prices a
    // brief and hangs off a deal but is its own entity with its own chain and its
    // own lines, and neither row's prefix reaches these files.
    ops: {
      listDetail: ["get_client_proposals"],
      create: ["crm.client_proposal.save"],
      update: ["crm.client_proposal.save"],
    },
    status: "route-only (by design)",
    note: "issue #1128 §A + §D (agency module): reading (get_client_proposals) and drafting (crm.client_proposal.save, create/edit a draft only) are exposed and keep the service's rules — a sent offer and its lines stay frozen, a discount above the subtotal is refused, and nothing prices a receivable or posts. The read serves the member's internal shape (costRial/margin/passThrough) under the same crm.view gate as the route's own GET; the client-facing projection stays route-side. `accept`/`decline`/`expire` stay route-only because they record the client's decision with a name attached (and expiry needs the current date); `send`/`withdraw`/`reopen` and draft deletion (crm.delete) stay on the status route by design.",
    test: "integration/agency-proposals.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "crm.client_campaigns",
    module: "CRM",
    entity: "Client campaigns (the window, the channels, the media spend and the figures that came back)",
    routes: ["crm/client-campaigns"],
    // Not `growth/campaign-builder`, which is #901's retail cashback automation and
    // is classified under Growth. No overlap with crm.client_briefs or
    // crm.client_proposals either: a campaign runs *after* the offer is accepted and
    // is its own entity with its own chain, and neither row's prefix reaches these
    // files.
    ops: {
      listDetail: ["get_client_campaigns"],
      create: ["crm.client_campaign.save", "crm.client_campaign.lifecycle"],
      update: ["crm.client_campaign.save", "crm.client_campaign.lifecycle"],
    },
    status: "route-only (by design)",
    note: "issue #1128 §A + §C (agency module): list/detail via get_client_campaigns, create/edit via crm.client_campaign.save, and the member's own lifecycle (start/pause/resume/complete/cancel) via crm.client_campaign.lifecycle — these are the member's claims, not client attestations. The tool keeps the campaign's figure rules: metrics_source is only manual|imported, metrics_note records attribution method, derived ratios are null on zero denominators, and nothing posts to the ledger. Period reports under [id]/reports (immutable evidence snapshots + manual reconciliation attestation) and the bounded calendar (layered CRM + Workspace + project-role scope filtering in SQL) stay route-only by design, as does browser-local CSV preparation; no automatic reporting/attestation tool is exposed.",
    test: "integration/agency-client-campaigns.integration.test.ts + integration/agency-campaign-reports.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "crm.segments-views",
    module: "CRM",
    entity: "Segments, saved views, queues, RFM",
    routes: ["crm/segments", "crm/saved-views", "crm/queues", "crm/rfm"],
    ops: {
      // Batch D (#883): segments beyond read-only — create/update/archive all
      // ride the crm-segments service the screens use.
      listDetail: ["list_customer_segments", "preview_customer_segment", "get_repurchase_candidates"],
      create: ["crm.segment.create"],
      update: ["crm.segment.update"],
      lifecycle: ["crm.segment.archive"],
    },
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "crm.appointments",
    module: "CRM",
    entity: "Branch appointments, services and resources",
    routes: ["crm/appointments"],
    status: "route-only (by design)",
    note: "Staff use the branch schedule and settings screens for capacity-sensitive booking and service configuration. No appointment tools are exposed.",
    test: "integration/crm-appointments.integration.test.ts",
  },
  {
    id: "crm.public-booking",
    module: "CRM",
    entity: "Customer booking link",
    routes: ["book/[token]"],
    status: "route-only (by design)",
    note: "The public visitor presents an opaque service link and a separate private receipt for existing bookings, not an assistant session.",
    test: "integration/crm-appointments.integration.test.ts",
  },
  {
    id: "crm.config",
    module: "CRM",
    entity: "CRM automations, custom fields, audit",
    routes: ["crm/automations", "crm/custom-fields", "crm/audit"],
    // Batch D reads the rules and toggles each rule's on/off; rule-shape
    // editing stays on the screen (the rule DSL is screen-owned).
    ops: {
      listDetail: ["list_crm_automations", "list_custom_fields"],
      create: ["crm.customField.save"],
      update: ["crm.automation.toggle", "crm.customField.save"],
      lifecycle: ["crm.customField.archive"],
    },
    note: "AR close-out: automation create/rule DSL stays screen-owned by design (batch D decision); custom fields fully covered — save is the route's single create-or-edit POST, archive its soft delete",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "crm.overview",
    module: "CRM",
    entity: "CRM overview, members, consent state, data quality",
    routes: ["crm/overview", "crm/members", "crm/consent", "crm/quality"],
    ops: {
      listDetail: ["get_crm_overview", "get_crm_data_quality", "list_crm_members", "get_crm_queue"],
      update: ["crm.customer.tag"],
    },
    note: "consent changes stay route-only by design (a human act, see crm-app-boundaries.test.ts); quality/merge POST stays route-only (mass mutation identity merge)",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "crm.loyalty",
    module: "CRM",
    entity: "Loyalty programs, store credit, redemptions",
    routes: ["loyalty"],
    ops: {
      listDetail: ["get_repurchase_candidates"],
      create: ["loyalty.program.upsert"],
      lifecycle: ["loyalty.points.redeem", "loyalty.store_credit.issue", "loyalty.store_credit.use"],
    },
    note: "every wallet lane (redeem / issue / payout) steps up forever — points and store credit are the customer's money; loyalty reports and the repurchase feed stay read lanes",
    test: "integration/loyalty.integration.test.ts",
  },

  // ============================ Growth / marketing / messaging ============================
  {
    id: "growth.settings-campaigns",
    module: "Growth",
    entity: "Growth overview, settings, campaign audience, accounting",
    routes: ["growth"],
    status: "route-only (by design)",
    ops: { listDetail: ["list_message_templates", "list_message_campaigns"], lifecycle: ["messaging.campaign.pause", "messaging.campaign.resume", "messaging.campaign.launch"] },
    note: "growth settings screen (channels, tariffs, attribution windows) stays route-only — Twilio/SMS sender configuration is credential-shaped and never crosses the chat channel; campaign draft creation is proposal-only by design (see growth.messaging)",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "settings.managed-services",
    module: "Settings",
    entity: "Managed-service readiness (messaging, AI, payments, media)",
    routes: ["managed-services"],
    status: "route-only (by design)",
    note:
      "issue #902 §9 item 5: the payload is the tenant contract's view (a first-party label, four states, a Persian sentence, a first-party link) and nothing else — no supplier, account id, key hint or wholesale price. There is nothing here an assistant could act on, and the whole reason the shape exists is that a chat channel is another surface a supplier name must not reach. A verb that reported 'the AI service is unavailable' without saying why would be worse than the console card that shows the action.",
    test: "integration/managed-services.integration.test.ts",
  },
  {
    id: "growth.messaging",
    module: "Growth",
    entity: "Messaging rules & templates",
    routes: ["messaging", "notifications/rules"],
    ops: { listDetail: ["list_message_templates"], create: ["messaging.template.save"], lifecycle: ["crm.customer.note", "messaging.campaign.pause", "messaging.campaign.resume", "messaging.campaign.launch"] },
    note: "campaign DRAFT creation stays proposal-only (the assistant writes the campaign card, the browser sends it) — same design class as website.post.publish; notification rules live on their own screen with their own route",
    test: "integration/crm.integration.test.ts",
  },
  {
    id: "growth.promotions",
    module: "Growth",
    entity: "Promotions & gift cards (issue, expire, redeem)",
    routes: ["promotions"],
    ops: {
      // Batch F (#883): promotion create/toggle, gift-card issue (liability
      // posting rides the route's transaction), card balance+history by code.
      // Batch AC: standalone redeem + the deliberate expiry tick — the
      // spend side outside a sale, always_approve both.
      listDetail: ["list_promotions", "get_gift_card_status"],
      create: ["promotion.upsert", "gift_card.issue"],
      update: ["promotion.toggle"],
      lifecycle: ["gift_card.redeem", "gift_card.expire_run"],
    },
    test: "integration/promotions.integration.test.ts",
  },

  // ============================ Website / CMS / WooCommerce ============================
  {
    id: "cms.posts-products",
    module: "Website / CMS",
    entity: "Posts & products (publish, update)",
    routes: ["cms/website/posts", "cms/website/products", "cms/website/catalog"],
    ops: {
      listDetail: ["list_website_posts", "list_website_products"],
      create: ["website.post.draft", "website.product.create"],
      update: ["website.post.update", "website.product.upsert", "website.product.update"],
      lifecycle: ["website.product.delete", "website.post.delete"],
    },
    note: "batch BD: the content-record verbs close the row; the deletes step up (public-surface data records) and the publish buttons stay off-MCP per the standing rule in tools.ts",
    test: "integration/website.integration.test.ts",
  },
  {
    id: "cms.status",
    module: "Website / CMS",
    entity: "Website overview & state",
    routes: ["cms/website/overview", "cms/website/state"],
    ops: { listDetail: ["get_website_status"] },
    test: "integration/website.integration.test.ts",
  },
  {
    id: "cms.order-web",
    module: "Website / CMS",
    entity: "Order events, revalidate, public website connector endpoints (leads, managers, billing)",
    routes: ["cms/order-events", "cms/revalidate", "website/leads", "website/managers", "website/billing"],
    status: "n/a (infra)",
  },
  {
    id: "cms.table-qr",
    module: "Website / CMS",
    entity: "Printed table QR identity (scan → the table that printed it)",
    routes: ["public/table-qr"],
    status: "route-only (by design)",
    note: "ESH-147: the scan is a customer's phone with no session; it resolves one opaque table token to a display name and the CMS site id, so there is no tenant operation an assistant could perform on it. The staff generate/rotate/revoke/print routes are part of the `tables` row above",
    test: "integration/table-qr-identity.integration.test.ts",
  },
  {
    id: "cms.drafts-pages-media",
    module: "Website / CMS",
    entity: "Drafts, pages, website media",
    routes: ["cms/website/drafts", "cms/website/pages", "cms/website/media"],
    ops: {
      listDetail: ["list_website_posts", "list_cms_pages", "list_cms_media"],
      create: ["website.post.draft"],
      update: ["website.post.update", "website.media.update"],
      lifecycle: ["website.media.delete"],
    },
    note: "batch BD: alt-text edit and media delete close the row (media delete steps up; force/ in-use envelope kept). Page/draft publish stays a human-confirmed action off-MCP — the same rule website.post.publish already documents in tools.ts; media upload is bytes-in-flight, not a JSON envelope",
    test: "integration/website-sync.integration.test.ts",
  },
  {
    id: "cms.setup-design-domain",
    module: "Website / CMS",
    entity: "Connection, setup/build, design, domain/DNS, CDN",
    routes: ["cms/website/setup", "cms/website/connect", "cms/website/connection", "cms/website/design", "cms/website/domain", "cms/website/dns", "cms/website/cdn"],
    status: "route-only (by design)",
    ops: {
      listDetail: ["get_website_status", "get_website_dns", "get_website_cdn"],
      create: ["website.design.theme.save"],
      update: ["website.domain.set", "website.setup.save"],
      lifecycle: ["website.cdn.purge"],
    },
    note: "batch BC: the secretless ops are live (setup answers, theme tokens, CDN purge). Credential paths (connect/disconnect keys, sync-switch toggles), the domain PURCHASE flow (wallet spend), and the publish-family buttons (site build/deploy, page-publish) stay route-only: secrets never cross the chat channel and publishing a public surface stays a human-confirmed action off-MCP, the same rule website.post.publish documents in tools.ts",
    test: "integration/website-sync.integration.test.ts",
  },
  {
    id: "cms.orders",
    module: "Website / CMS",
    entity: "Website orders",
    routes: ["cms/website/orders"],
    ops: { update: ["website.order.status"] },
    note: "orders are read on the connected site itself — this lane owns only the status PATCH (pending/paid/cancelled/refunded), always_approve because it publishes customer-visible money state and the CMS hooks settle stock",
    test: "integration/website-sync.integration.test.ts",
  },
  {
    id: "cms.woocommerce",
    module: "Website / CMS",
    entity: "WooCommerce manager (posts, queue, syncs)",
    routes: ["integrations/wp-manager"],
    ops: {
      listDetail: ["list_wp_queue", "get_wp_queue_summary", "get_wp_overview"],
      create: ["wp.post.save", "wp.media.create"],
      bulk: ["wp.queue.retry", "wp.queue.retry_all_failed", "wp.queue.flush"],
      lifecycle: ["wp.content.sync"],
    },
    note: "batch BE: content sync mirrors the integrations syncs; post save and media create keep the routes' plugin-capability rules (post_upsert / media_create refused honestly past an older plugin), the outbox coalescing keys and the operation-id idempotency; retry/flush only re-pend events the shop already approved or wake the drainer early — connection resolution follows the screens",
    test: "integration/website-sync.integration.test.ts",
  },

  // ============================ Projects (My Workspace) ============================
  {
    id: "workspace.projects",
    module: "Workspace",
    entity: "Projects, members, phases",
    routes: ["workspace/projects"],
    ops: {
      // Batch H (#883): project CRUD through the workspace service with the
      // owner's access flags rebuilt for the authorizing user.
      listDetail: ["get_workspace_project_status", "list_workspace_projects"],
      create: ["project.create", "project.member.set", "project.phase.create"],
      update: ["project.update"],
      lifecycle: ["project.member.remove"],
    },
    note: "AQ close-out: member/phase lanes re-run requireProjectCapability exactly like their routes; last-owner removal is refused in service",
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "workspace.tasks",
    module: "Workspace",
    entity: "Tasks, checklist, dependencies",
    routes: ["workspace/tasks"],
    ops: {
      // Batch H (#883): task create/update/status — the kanban screen's verbs,
      // with open/done transitions staying service-signed.
      listDetail: ["list_workspace_tasks"],
      create: ["task.create"],
      update: ["task.update"],
      lifecycle: ["task.status"],
    },
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "workspace.calendar-comments",
    module: "Workspace",
    entity: "Calendar, comments, documents, templates",
    routes: ["workspace/calendar", "workspace/comments", "workspace/documents", "workspace/templates"],
    ops: {
      listDetail: ["list_workspace_calendar", "list_workspace_comments", "list_workspace_templates", "list_workspace_documents", "get_workspace_document"],
      create: ["workspace.event.create", "workspace.comment.add", "workspace.document.create"],
      update: ["workspace.event.update", "workspace.document.update", "workspace.template.save"],
      lifecycle: ["workspace.event.delete", "workspace.document.delete", "workspace.template.archive"],
    },
    note: "document links are validated against the calling owner (validateDocumentLinks); revisions inherit version numbers server-side via supersedesId; template apply is workspace.project.create's templateKey, not a standalone verb",
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "workspace.contracts",
    module: "Workspace",
    entity: "Contracts & lifecycle",
    // Exact `!` on the register itself: the document/signing subroutes belong to
    // `workspace.contract-documents` below, and the DOCX/PDF import route there
    // must not be read as a bulk operation on the contract register (it writes
    // nothing — the editor saves through the ordinary document PUT).
    routes: [
      "workspace/contracts!",
      "workspace/contracts/[id]!",
      "workspace/contracts/[id]/lifecycle!",
    ],
    ops: {
      listDetail: ["list_expiring_contracts", "get_workspace_contract"],
      create: ["contract.create"],
      update: ["contract.update", "contract.lifecycle"],
      lifecycle: ["contract.delete"],
    },
    note: "AQ close-out: every lane re-runs resolveWorkspaceSubject(contract, id, edit) on the authorizing user's rebuilt flags; delete is a business-record erasure so it steps up on every call",
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "workspace.contract-documents",
    module: "Workspace",
    entity: "Contract documents, reusable templates & multi-party e-signing",
    routes: [
      "workspace/contract-templates",
      "workspace/contracts/[id]/document",
      "workspace/contracts/[id]/signing",
      "workspace/contracts/[id]/final-pdf",
      "sign",
    ],
    note:
      "Issue #908: authoring a legal document, freezing a version and collecting " +
      "external signatures are human acts with legal consequence — route-only by " +
      "design (no MCP verb), and the public /api/sign surface is a per-recipient " +
      "capability credential that must never be reachable by an assistant session",
    status: "route-only (by design)",
    test: "src/lib/contracts/signing.test.ts",
  },
  {
    id: "workspace.approvals",
    module: "Workspace",
    entity: "Approvals",
    routes: ["workspace/approvals"],
    ops: {
      listDetail: ["list_workspace_approvals"],
      create: ["workspace.approval.request"],
      lifecycle: ["workspace.approval.decide"],
    },
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "workspace.aec",
    module: "Workspace",
    entity: "AEC registers (RFIs, change orders, payment certificates, submittals, site issues, procurement)",
    routes: ["aec"],
    ops: {
      listDetail: [
        "list_pending_rfis", "list_change_orders", "list_payment_certificates",
        "list_pending_submittals", "list_site_issues", "list_procurement_delays",
        "get_aec_project_financial_health", "get_boq_variance", "get_latest_drawing_revision",
        "list_project_commercial_risks", "list_delayed_project_activities", "list_upcoming_milestones",
      ],
      create: ["aec.record.create", "aec.participant.add"],
      update: ["aec.record.update", "aec.contract.commercial.save", "aec.boq.version.save", "aec.profile.save", "aec.projectProfile.save", "aec.participant.update"],
      lifecycle: ["aec.record.action", "aec.record.review", "aec.record.delete", "aec.participant.remove"],
    },
    note: "batch BH: four grouped verbs dispatch the 54 uniform lanes entity-by-entity with the exact route capability gates (workspaceManage, workspaceApprove for review-side status actions like the routes, settingsManage for the org profile); record deletes and participant removal are always_approve/high (data-record deletes); review actions likewise (money-state decisions); the field photo upload carries media bytes and stays route-only by design, like the other media lanes",
    test: "integration/aec-rfi.integration.test.ts + aec-boq + aec-commercial + aec-document-control + aec-procurement + aec-site",
  },
  {
    // Its own row rather than being absorbed by `workspace.agency` below, whose
    // `["agency"]` prefix would otherwise claim these silently — the symptom being
    // nothing but a stale route count, which is how a new entity goes undocumented.
    // It is a different entity with a different story: those are workspace documents
    // a project member writes on `workspace.manage`; these are accounting records that
    // post to the ledger on `finance.expenses_manage`.
    id: "agency.reimbursable_costs",
    module: "Accounting",
    entity: "Reimbursable client costs (media, print and production spent on a client's behalf)",
    routes: ["agency/reimbursable-costs"],
    ops: { listDetail: ["get_reimbursable_costs"] },
    status: "route-only (by design)",
    note: "issue #1128 §D (agency module): reads (cost register, one cost, and the business's gross/net presentation policy) are exposed via get_reimbursable_costs, so a tool can read the adopted policy and pre-fill. Every write stays route-only by design: creating a cost posts to 1270/5197 through the domain-event engine and requires an explicit presentation (never inferred from spend); `vendorPartyId` adds a parties.view AND-gate the single-permission MCP model cannot express; posting a frozen row is corrected by reversal; recharge needs BOTH orders.create and finance.expenses_manage and issues a sales invoice; settle/reverse move payables (finance.payables_manage); saving the policy is an audited accounting-policy write",
    test: "integration/agency-reimbursable-costs.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "agency.vendor_purchases", module: "Accounting", entity: "Agency supplier quotes and approved project purchases",
    routes: ["agency/vendor-purchases"],
    ops: { listDetail: ["get_vendor_purchases"], lifecycle: ["workspace.approval.decide"] },
    status: "route-only (by design)",
    note: "#1128 §D (agency module): the per-project supplier quote/purchase register is readable via get_vendor_purchases under the same workspace access + project role check as the route, and the shared approval queue rides workspace.approval.decide. Creating/submitting quotes stays route-only by design: creation carries a workspace.manage + parties.view AND-gate and the route is register-only; booking requires workspace.manage + finance.expenses_manage + project-manager capability and creates exactly one payable cost from the presentation policy; approved/unbooked cancellation needs workspace.manage + workspace.approve and records immutable reason/actor/time — none fits the single-permission MCP write model, and no create/book/payment tool is added",
    test: "integration/agency-vendor-purchases.integration.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },
  {
    id: "agency.vendor_settlements",
    module: "Accounting",
    entity: "Agency vendor payments and exact journal reversals",
    routes: ["agency/vendor-settlements"],
    status: "route-only (by design)",
    note: "Issue #1128 §D: payments on POST agency/reimbursable-costs/settle and reversals here both require finance.payables_manage. No MCP verbs by design: moving money is not inferred from spend; reversals mirror the original posted journal, preserving accounts, dimensions and project, and cost paid state is derived from the payment reversal stamp. Quote and purchase documents remain separate work.",
    test: "integration/agency-vendor-settlements.integration.test.ts",
  },
  {
    id: "workspace.agency",
    module: "Workspace",
    entity: "Agency commercial registers (billing schedule & milestones, change requests)",
    routes: ["agency"],
    ops: { listDetail: ["get_agency_commercial"] },
    status: "route-only (by design)",
    note: "issue #1128 §D (agency module): project commercial viewing — billing schedule, milestones, change requests and one milestone/change request by id — is exposed via get_agency_commercial under the same workspace access + project-role check as the routes. All writes remain route-only by design: milestone/change-request save, submit, approve/reject and invoice follow §F's draft-then-human-approve rule (approval decisions ride workspace.approve; approving a milestone does NOT bill it — invoicing separately needs paymentsTake + ordersCreate); an approved change request moves only the revised engagement value. Manual actual time and planned resource reservations are append-only self-reported/manager-authorized registers with no AI write/attestation tool; campaign expense allocation preview requires ledger.view + ledger.approve + crm.view + workspace.manage layered and persists nothing, so it stays route-only too.",
    test: "src/lib/agency-commercial.test.ts + src/lib/mcp/tenant-parity-tools.test.ts",
  },

  // ============================ Business configuration ============================
  {
    id: "config.settings",
    module: "Business config",
    entity: "Business profile & settings (accounts, pricing, tax, logo, MFA policy, print rules/templates/printers, payment methods, online platforms)",
    routes: ["settings"],
    ops: {
      listDetail: ["get_setup_state"],
      create: ["paymentMethod.create", "printer.create", "printTemplate.save"],
      update: [
        "settings.business.save",
        "settings.pricing.save",
        "settings.tax.save",
        "settings.onlinePlatforms.save",
        "settings.mfaPolicy.save",
        "settings.accounts.save",
        "paymentMethod.update",
        "paymentMethod.reorder",
        "printer.update",
        "printTemplate.save",
        "settings.printRules.save",
      ],
      lifecycle: ["paymentMethod.delete", "printer.delete", "printTemplate.delete"],
    },
    note: "BA-1 doc saves + BA-2 registry lanes close the row: every guard from the route stays (built-in settlement locks, in-use veto, last-active guard, compatible-printer checks, the printer default flip in one transaction); only the logo upload stays route-only (multipart binary)",
    test: "integration/pricing.integration.test.ts + printing + payments lanes",
  },
  {
    id: "config.team",
    module: "Business config",
    entity: "Staff, roles & permissions, invitations, credentials, site access",
    routes: ["team", "staff"],
    status: "route-only (by design)",
    // Reads landed with batch E (#883); membership create/role/permission
    // writes stay screen-owned — access/identity writes carry a step-up
    // policy beyond the approval queue: granting permissions through a chat
    // conversation is an identity-handoff the connection's own approval can
    // never verify. Same tier as config.billing and config.devices.
    ops: { listDetail: ["list_team_members"] },
    test: "integration/team.integration.test.ts",
  },
  {
    id: "config.branches",
    module: "Business config",
    entity: "Branches & locations",
    routes: ["branches", "locations"],
    ops: {
      // Batch E (#883) — the full branch CRUD of the locations screen,
      // reusing createBranch/updateBranch/deactivateBranch/reactivateBranch.
      listDetail: ["list_branches", "get_branch_comparison"],
      create: ["branch.create"],
      update: ["branch.update"],
      lifecycle: ["branch.lifecycle"],
    },
    test: "integration/branch-management.integration.test.ts",
  },
  {
    id: "config.integrations",
    module: "Business config",
    entity: "Integration connections & syncs (Holoo etc.)",
    routes: ["integrations/connections", "integrations/overview"],
    status: "route-only (by design)",
    ops: {
      listDetail: ["describe_app"],
      lifecycle: ["integrations.sync.products", "integrations.sync.orders", "integrations.sync.customers", "integrations.sync.inventory", "integrations.connection.test"],
    },
    note: "batch BB: the row splits in two — the operational half (syncs + connection test) is live and mirrors the routes' provider/toggle/paused guards plus plugin-queue vs REST-inline behaviour; provisioning stays route-only by design because connection creation, link tokens, companion/direct-sql keys, migration cutovers and WooCommerce's inbound store-webhook payloads carry SQL/API credentials, not business state — same tier as config.data's provider lanes and growth's integrations settings",
    test: "integration/connections.integration.test.ts",
  },
  {
    id: "config.integration-hooks",
    module: "Business config",
    entity: "WooCommerce webhooks / WordPress event bridges / connections management planes (API keys, desktop, MCP, website)",
    routes: [
      "integrations/woocommerce/webhook",
      "integrations/wordpress",
      "connections",
      "connection/status",
      "host/resolve",
      "host/redirect",
      "host/landing",
      "internal/rate-limit",
      "internal/billing",
    ],
    status: "n/a (infra)",
    note: "inbound webhooks and the token-management planes of the API connector families (the panel hosts the UI); the MCP management plane itself is expressly out of scope",
  },
  {
    id: "config.ai",
    module: "Business config",
    entity: "AI config, automations, coworker jobs/templates/review, widgets, memory, conversations, research",
    routes: ["ai"],
    ops: {
      listDetail: ["list_coworker_jobs", "get_setup_state"],
      create: ["ai.automation.save", "coworker.job.save", "memory.add"],
      update: ["ai.automation.save", "coworker.job.save"],
      lifecycle: ["ai.automation.delete", "ai.automation.run", "coworker.job.delete", "coworker.job.run", "memory.delete"],
    },
    note: "batch AZ: automations/coworker jobs/memory are the centre's config records; the owner-only-auto rule re-checks the author's membership role exactly like the routes; manual runs carry high-risk visibility; ai.config PUT stays route-only by design (LLM provider keys are credential-shaped); chat/vision/OCR/research/proposals are compute lanes that never map onto MCP",
    test: "integration/ai-autopilot.integration.test.ts",
  },
  {
    id: "config.data",
    module: "Business config",
    entity: "Data transfer: entities, exports, imports, schedules, templates, Holoo provider",
    routes: ["data"],
    ops: {
      listDetail: ["list_data_entities", "list_export_jobs", "get_export_job", "list_import_jobs", "get_import_job", "list_data_schedules", "list_data_templates"],
      create: ["data.schedule.create", "data.template.create"],
      update: ["data.schedule.update", "data.template.update", "data.schedule.run"],
      lifecycle: ["data.schedule.delete", "data.template.delete"],
      bulk: ["data.import.run"],
    },
    note: "AP — executors re-run the route's two-key rule (engine key already the MCP capability; entity key + mapping-kind engine re-checked from the caller's membership). Export/import CREATE stay browser-bound on purpose (export streams a file download, import needs an uploaded file); Holoo provider lanes follow in their own batch; historical-invoice staging, branch-scoped history, customer review and confirmation are route-only and do not execute imports; generic history excludes these jobs; reconciliation review, cutover and apply are route-only",
    test: "integration/data-transfer.integration.test.ts",
  },
  {
    id: "config.backup",
    module: "Business config",
    entity: "Backup & restore (tenant scope)",
    routes: ["backup"],
    ops: {
      listDetail: ["get_backup_status"],
      lifecycle: ["backup.restore.apply"],
    },
    status: "route-only (by design)",
    note: "Issue #903 §3 removed the create/update verbs: backup creation, scheduling and retention are Superadmin-only, so the tenant lane is status (get_backup_status returns health + recent runs) + verified restore (backup.restore.apply, Owner-only, always-approve). Everything else stays route-only by design: health/config/artifacts/manifest reads either duplicate status or expose inventory/restore plumbing; recovery-kit exposes the desktop master key (credential-shaped); artifact download mints a short-lived ticket and streams bytes; export streams the whole tenant (SQL/XLSX/encrypted); restore upload/import are chunked file byte flows, restore preview binds a fresh session re-authentication fact, and the raw restore endpoint is a physical whole-DB replacement that must stay a deliberate in-app act",
    test: "integration/backup.integration.test.ts",
  },
  {
    id: "config.services",
    module: "Business config",
    entity: "Service activation (setup fee, hourly availability, retention)",
    routes: ["services"],
    status: "route-only (by design)",
    note:
      "issue #1041: enabling a service spends the business wallet (a one-time setup fee plus a per-enabled-hour tariff) and disabling it starts a Superadmin retention countdown — both are explicit customer-consent flows a chat-side verb must not complete on the user's behalf. The quote, wizard, enable/disable/re-enable and retention deadline are served by these routes; the settlement worker and the destruction worker run in the billing tick.",
    test: "integration/service-activation.integration.test.ts",
  },
  {
    id: "config.billing",
    module: "Business config",
    entity: "Tenant billing (plans/packages, wallet, payments)",
    routes: ["billing"],
    status: "route-only (by design)",
    note: "tenant billing lanes (initiate payment → gateway redirect → verify) are browser-bound: the gateway returns a redirect the user's browser must follow, and verifyPayment expects the PSP callback params — no chat-side verb can complete the dance; wallet top-up/purchase design note stands (route-owned), see billing-service fulfilPurchasedPayment",
    test: "integration/billing.integration.test.ts",
  },
  {
    id: "config.devices",
    module: "Business config",
    entity: "Devices & printing config, pairing",
    routes: ["devices", "printing", "payment-methods"],
    status: "route-only (by design)",
    ops: {
      listDetail: ["list_devices"],
      update: ["device.rename"],
      lifecycle: ["device.revoke"],
    },
    note: "device PAIRING stays route-only by design: the POST returns a plaintext device token exactly once, meant for the calling browser's local storage — a chat-initiated pair would mint an orphaned credential; printing jobs/test lanes drive physical printers on a branch's own runtime (route-owned); payment-method edits are Owner-side POS settings rides",
    test: "integration/printing.integration.test.ts",
  },
  {
    id: "config.setup-flow",
    module: "Business config",
    entity: "Onboarding wizard routes",
    routes: ["setup"],
    status: "n/a (infra)",
    note: "first-run wizard flow — UI-only; nothing to operate once a business exists",
  },

  // ============================ Knowledge / media / reports ============================
  {
    id: "media.assets",
    module: "Media",
    entity: "Media assets, folders, collections, AI transforms",
    routes: ["media"],
    // Batch I (#883): library read + single-asset detail; batch X added the
    // organisation lanes (folders/collections reads + collection CRUD,
    // membership, and the recoverable soft trash). Upload stays screen-side:
    // the upload is a presign/PUT byte flow rather than a JSON verb, the HARD
    // delete removes the storage object for good, and AI transforms cost
    // metered credits (see the ai-media endpoints).
    ops: {
      listDetail: ["list_media_assets", "get_media_asset", "list_media_collections", "list_media_folders"],
      create: ["media.collection.create"],
      update: ["media.collection.rename", "media.asset.set_collection"],
      lifecycle: ["media.collection.delete", "media.asset.trash", "media.asset.restore"],
    },
    test: "integration/media-library.integration.test.ts",
  },
  {
    id: "media.client_review",
    module: "Media",
    entity: "Client review rounds (assemble a batch, send it, collect the client's decisions)",
    routes: ["media/review-rounds"],
    // Overlaps media.assets by design: that row's "media" prefix already matched
    // these files, and leaving them silently absorbed there would have a reader
    // believe list_media_assets covers them. It does not — a review round is a
    // different entity with a different state machine.
    status: "route-only (by design)",
    note: "issue #1128 §E: the agency's side of client review. A round, and not an asset, is the unit of approval — agencies assemble a batch, send it, collect decisions and revise; approving requires every item decided AND approved, and a sent round is frozen so the client never finds the batch changed underneath them. Kept route-only by design: every step exists to feed a human send to the client and the token-authorised client door (/api/media/review/[token], where the client — not a member — decides); minting a link returns a plaintext external-access credential exactly once (unrecoverable, so a poor fit for a request/response MCP verb), and the whole flow posts nothing to the ledger",
    test: "src/lib/media-review.test.ts",
  },
  {
    id: "media.client_review_links",
    module: "Media",
    entity: "Scoped client review links — the external token door and its byte stream",
    routes: ["media/review"],
    status: "route-only (by design)",
    note: "issue #1128 §E: the client's door, addressed by token alone. Route-only by design and not by omission — there is no session here and there must never be one. §B asks for revocable scoped external review links without a new staff identity system, so the client is authorised by holding a short-lived token, never by a tenant role, and there is deliberately no approve-style media permission (the party who approves is not a member and must not become one). An MCP connection cannot hold that token: minting one for an agent would hand a credential that opens a tenant's files to a party outside it, when the entire point of the link is that a human at the client decides. The byte route is also not a JSON envelope, for the same reason media.assets keeps upload screen-side. Bytes stream through the app rather than a presigned URL so revocation takes effect on the next request and every fetch is counted against the link",
    test: "src/app/api/media/review-guard.test.ts",
  },
  {
    id: "knowledge.articles",
    module: "Knowledge base",
    entity: "Knowledge articles & search",
    routes: ["knowledge!", "knowledge/articles", "knowledge/catalogue", "knowledge/search"],
    ops: { listDetail: ["search_kb_articles", "list_kb_catalogue"] },
    note: "authoring (articles/categories/tags) lives under the platform console by design — the tenant exposes the help it reads, not the help it writes",
    test: "src/lib/knowledge.test.ts",
  },
  {
    id: "knowledge.tours",
    module: "Knowledge base",
    entity: "Guided tours — lookup and the caller's own learning progress (issue #972)",
    routes: ["knowledge/tours", "knowledge/tours/session", "knowledge/learning-progress", "knowledge/recommendations", "knowledge/tours/[tourId]/assignments"],
    note: "a member's own walk-through state on the page they are looking at, written only by the browser overlay; aggregate tour + learning-path progress across apps plus current device pairing/trust state; staff can assign a tour to a team member (issue #972 item 9); it moves no business data, so an AI client has nothing to operate",
    status: "n/a (infra)",
    test: "integration/tours.integration.test.ts + src/app/api/knowledge/learning-progress/route.test.ts + src/app/api/knowledge/tours/[tourId]/assignments/route.test.ts",
  },
  {
    id: "knowledge.learning-paths",
    module: "Knowledge base",
    entity: "Learning paths — curated step sequences and the member's completion progress (issue #972 item 3)",
    routes: ["knowledge/learning-paths", "knowledge/learning-assignments", "knowledge/learning-analytics", "knowledge/learning-paths/[pathId]/assignments"],
    note: "a member's own completion state for curated learning steps; a path's tour steps are confirmed through tour progress, article and page steps through the member's own mark-complete event; staff can assign a path to a team member (issue #972 item 9) — no business data moves, so an AI client has nothing to operate",
    status: "n/a (infra)",
    test: "src/app/api/knowledge/learning-paths/route.test.ts + src/app/api/knowledge/learning-paths/[pathId]/assignments/route.test.ts",
  },
  {
    id: "reports.reports",
    module: "Reports",
    entity: "Reports (standard, saved, export, query, drill-down, views)",
    routes: ["reports"],
    ops: {
      listDetail: ["list_reports", "run_report", "list_saved_reports"],
      create: ["report.saved.create"],
      update: ["report.saved.update"],
      lifecycle: ["report.saved.delete"],
    },
    status: "route-only (by design)",
    note: "the bulk column is the POST /reports/export lane — XLSX/PDF byte export stays route-only (binary payloads aren't JSON envelopes, so no MCP verb can ever fill it honestly); dashboard-widget layout save stays UI-only",
    test: "integration/ledger-reports.integration.test.ts + aec-reports/industry-reports/vat-report",
  },
  {
    id: "misc.audit-orders",
    module: "Cross-cutting",
    entity: "Audit log, dashboard, commission, deliveries, couriers, business-day, business-info, bug report, industry, security, watch/sessions/rollup",
    routes: ["audit-log", "dashboard", "commission", "deliveries", "couriers", "business-day", "business-info", "bug-report", "industry", "security", "watch", "sessions", "rollup"],
    ops: {
      listDetail: ["get_setup_state", "describe_app", "list_audit_log"],
      create: ["commission.rule.save", "courier.create", "businessDay.config.save"],
      update: [
        "commission.rule.setActive",
        "courier.setActive",
        "businessDay.config.save",
        "rollup.location.setActive",
      ],
      lifecycle: [
        "delivery.assign",
        "delivery.status.set",
        "businessDay.close",
        "businessDay.reopen",
        "rollup.push",
      ],
    },
    note: "batch BF: the misc row's plain ops are live; still route-only by design — session revocation/self-deletes (identity-bound, same class as config.team), security lockout clears (access state), rollup config/token + per-location token issuance (credential-shaped, generateRollupToken returns a one-time secret), dashboard widget layouts (UI-only), bug-report POST (chat-side, not a business write), the watch prefix (its own batch), and audit-log/deliveries reads already ride list_* verbs",
    test: "integration/business-day.integration.test.ts + commission.integration.test.ts",
  },
  {
    id: "misc.support",
    module: "Cross-cutting",
    entity: "Support tickets (tenant side)",
    routes: ["support", "support-access"],
    status: "n/a (infra)",
  },
  {
    id: "misc.support-companion",
    module: "Cross-cutting",
    entity: "Windows support companion API — enrollment, sessions, diagnostics, repairs, assistance (issue #984)",
    routes: ["support-companion"],
    status: "route-only (by design)",
    note: "installed-device API authenticated by support-device credentials or ticket-bound support sessions (never tenant MCP grants); MCP/AI clients must not mint repair or remote-assistance authority, so no MCP verbs by design",
    test: "integration/support-companion.integration.test.ts",
  },
  {
    id: "misc.service_templates",
    module: "Products (services)",
    entity: "Service, package and retainer templates",
    routes: ["sales/service-templates"],
    ops: {
      listDetail: ["list_products", "get_product", "get_catalogue_summary"],
      create: ["product.service.create"],
      update: ["product.service.update"],
    },
    test: "lib/ai-product-catalogue.test.ts",
  },
  {
    id: "misc.products",
    module: "Products (retail)",
    entity: "Product items, attributes, barcode templates",
    routes: ["products/items", "products/attributes", "products/barcode-templates"],
    ops: {
      listDetail: ["list_products", "get_product", "get_catalogue_summary", "list_product_attributes", "list_barcode_templates"],
      create: ["product.item.create", "product.attribute.create", "barcode.template.create"],
      update: ["product.item.update", "product.item.media", "product.vehicle.update", "product.vehicle.media", "product.attribute.update"],
      lifecycle: ["product.attribute.delete", "barcode.template.delete"],
    },
    note: "Branch-scoped simple creation and catalogue metadata/media changes require explicit approval. Stock, prices, serial units, vehicle documents/VIN, weights and POS recipes remain on their native flows.",
    test: "integration/generic-items.integration.test.ts",
  },
  {
    id: "misc.product-woo-links",
    module: "Products (retail)",
    entity: "Per-store WooCommerce product links and sync status",
    routes: ["products/woo-links"],
    status: "route-only (by design)",
    note: "read-only branch-scoped status for the Accounting product list; requires inventory.view and integrations.view, and intentionally exposes no separate MCP capability for store linkage details",
    test: "src/app/api/products/woo-links/route.test.ts",
  },
  {
    id: "misc.product-woo-publications",
    module: "Products (retail)",
    entity: "Reviewed product publication and linkage to selected Woo stores",
    routes: ["products/publications"],
    status: "route-only (by design)",
    note: "explicit human-reviewed cross-store publication; inventory and integration management permissions required; creates mappings only after store acknowledgement",
    test: "src/lib/integrations/product-publication-service.test.ts",
  },
  {
    id: "misc.product-duplicates",
    module: "Products (retail)",
    entity: "Duplicate-SKU review and safe creation-race orphan archive (issue #1207)",
    routes: ["products/duplicates"],
    status: "route-only (by design)",
    note: "the same report and guarded archive the operator scripts run, behind inventory.view + integrations.view to read and inventory.adjust + integrations.manage to decide; only two decisions exist (record «keep separate» in the audit log, or archive an unreferenced race orphan), both behind a review token and an explicit confirmation, and neither merges rows, moves a mapping or aggregates stock — so no MCP/AI verb may offer a merge",
    test: "src/app/api/products/duplicates/route.test.ts",
  },
  {
    id: "misc.tailoring",
    module: "Tailoring (fashion)",
    entity: "Alteration / made-to-measure jobs and encrypted body measurements (GH #1567 6A)",
    routes: ["tailoring"],
    status: "route-only (by design)",
    note: "customer body measurements are sensitive personal data: encrypted at rest, every access logged with a purpose, retention/export/erase — and never an AI input, so no MCP/AI read tool or write verb may reach these routes (tailoring.measurements is excluded from system AI read permissions); the job workflow stays a human desk until an approval-gated verb is designed",
    test: "integration/tailoring.integration.test.ts",
  },
  {
    id: "misc.fashion-production",
    module: "Production (fashion)",
    entity: "Fashion production orders, BOMs, stages, WIP costing and finished-goods receipt (GH #1567 6B)",
    routes: ["production-orders", "production-boms"],
    status: "route-only (by design)",
    note: "every step moves stock and posts to WIP 1310 / the trade inventory account, behind inventory.view to read and inventory.adjust (+ ledger.approve for a WIP write-off) to act; idempotent and version-checked; no MCP/AI write verb until an approval-gated design exists (GH #1567 F7) — the advisory merchandising AI (6E) may only read the report",
    test: "integration/fashion-production.integration.test.ts",
  },
  {
    id: "misc.fashion-size-packs",
    module: "Size packs (fashion)",
    entity: "Virtual size packs: variant compositions with wholesale prices, derived availability and sale snapshots (GH #1567 6C)",
    routes: ["size-packs"],
    status: "route-only (by design)",
    note: "a pack owns no stock — selling one goes through POST /api/sales/invoices (a size_pack line expanded into per-variant lines in the sale transaction); definitions need inventory.adjust; no MCP/AI write verb until an approval-gated design exists (GH #1567 F7)",
    test: "integration/fashion-size-packs.integration.test.ts",
  },
  {
    id: "misc.fashion-consignment",
    module: "Consignment (fashion)",
    entity: "Consignment-by-contract (کالای امانی): owners, contracts with owner-price/commission terms, receipts, returns to owner, settlements (GH #1567 6D)",
    routes: ["consignment-contracts"],
    status: "route-only (by design)",
    note: "consigned units are sold through POST /api/sales/invoices (owner share → 2110, commission → 4700, no COGS); receipts and returns to the owner move quantity only; settlement posts Dr 2110 / Cr cash or bank and needs inventory.adjust + ledger.post; idempotent and version-checked; no MCP/AI write verb until an approval-gated design exists (GH #1567 F7)",
    test: "integration/fashion-consignment.integration.test.ts",
  },
  {
    id: "misc.product-embedded-media",
    module: "Products (retail)",
    entity: "Legacy embedded-media report (GH #1567 F5)",
    routes: ["products/embedded-media"],
    status: "route-only (by design)",
    note: "read-only list of catalogue/menu rows written before the embedded-media rule that still inline image bytes; nothing is modified — the owner fixes each row through the guarded product/menu form, so there is no write verb to expose",
    test: "integration/fashion-omnichannel.integration.test.ts",
  },
  {
    id: "misc.price-lists",
    module: "Products (retail)",
    entity: "Price lists & entries (bulk quick-update)",
    routes: ["products/price-lists"],
    ops: {
      listDetail: ["list_price_lists", "list_price_list_entries"],
      create: ["priceList.create"],
      update: ["priceList.rename", "priceList.entries.save", "priceList.quick_update"],
      lifecycle: ["priceList.delete"],
    },
    note: "entries save carries expectedVersion optimistic-lock conflicts back to the caller exactly like the screen; quick_update is always_approve (mass price mutation), everything else mode",
    test: "integration/products.integration.test.ts",
  },
  {
    id: "misc.price-history",
    module: "Products (retail)",
    entity: "Product price history (immutable audit)",
    routes: ["products/price-history"],
    status: "route-only (by design)",
    note: "append-only audit read behind the pricing screens (issue #924 F07); history rows are written as part of an authorized price save inside the same transaction, never through a separate API or MCP verb, so there is nothing for an AI client to write here",
    test: "integration/product-price-hardening.integration.test.ts",
  },
  {
    id: "misc.invoices",
    module: "Sales",
    entity: "Sales invoices & voids",
    routes: ["sales/invoices"],
    status: "route-only (by design)",
    ops: {
      listDetail: ["list_sales_invoices", "get_sales_invoice"],
      lifecycle: ["sales.invoice.void"],
    },
    note: "creating an invoice stays register-only: the checkout path coordinates tender queue, loyalty, COGS and outbox in the route — same registered design note as the pos.orders lane; void (the reversal mirror) is service-backed and runs under explicit approval with the service's obstacle codes (batches, dismissed sessions, fiscal locks) verbatim",
    test: "integration/retail-invoice.integration.test.ts",
  },
  {
    id: "wire.workspace-overview",
    module: "Workspace",
    entity: "Workspace dashboard, insights, lookups, reports, search",
    routes: ["workspace/dashboard", "workspace/insights", "workspace/lookups", "workspace/reports", "workspace/search"],
    ops: {
      listDetail: ["get_workspace_dashboard", "get_workspace_insights", "get_workspace_project_report"],
    },
    note: "each service derives visibility from the real member row (exactly the screens' owner shape); lookup/search picker endpoints stay route-only (they exist to feed the screens' keyboards, not a conversation)",
    test: "integration/workspace.integration.test.ts",
  },
  {
    id: "misc.sync-infra",
    module: "Cross-cutting",
    entity: "server-sync, sync, peer, pairing, browser desktop enrollment, v1, desktop releases/update, mcp management APIs",
    routes: ["server-sync", "sync", "peer", "pairing", "local-activation", "desktop-enroll", "v1", "desktop-releases", "desktop-update", "mcp", "notifications/devices", "native-devices", "notifications/inbox", "notifications/preferences", "notifications/public-key", "notifications/test", "iam", "cloud-exceptions"],
    status: "n/a (infra)",
  },
  {
    id: "misc.liveness",
    module: "Cross-cutting",
    entity: "unauthenticated liveness probe (api/health)",
    routes: ["health"],
    status: "n/a (infra)",
    note: "session-/DB-less liveness; listed in PUBLIC_PATHS so middleware doesn't bounce probes into host resolution. Not an AI-callable surface.",
  },
  {
    id: "misc.csp-reports",
    module: "Cross-cutting",
    entity: "Content-Security-Policy violation reports (api/csp-report)",
    routes: ["csp-report"],
    status: "n/a (infra)",
    note: "browser-posted CSP violation reports (issue #1003): session-less, logs a sanitized line and answers 204. Not an AI-callable surface.",
  },
  {
    id: "misc.auth-infra",
    module: "Cross-cutting",
    entity: "tenant auth/session endpoints (login, MFA, OTP, webauthn, step-up, switch business) + OAuth discovery metadata",
    routes: ["auth", "well-known"],
    status: "n/a (infra)",
    note: "credential exchange surface — never an AI-callable verb",
  },
  {
    id: "misc.short-onboarding",
    module: "Cross-cutting",
    entity: "Short post-signup business onboarding (industry, basics, logo, optional profile, confirmation)",
    routes: ["onboarding"],
    status: "route-only (by design)",
    note: "ESH-202 / #1387 — a verified person has no tenant yet, so the encrypted onboarding continuation is the only credential. It creates the first business through the canonical provisioning service and hands off to the existing /setup wizard; it selects no app and charges nothing, and no tenant AI client can reach it.",
    test: "integration/short-onboarding.integration.test.ts",
  },
  {
    id: "misc.cms-embed",
    module: "Cross-cutting",
    entity: "CMS edit-modal sign-in (one-time CMS admin address for the iframe)",
    routes: ["cms/website/embed"],
    status: "n/a (infra)",
    note: "mints a browser sign-in for a human editor; an AI client has no iframe to open",
  },

  // ============================ Vertical modules ============================
  {
    id: "vertical_jewelry",
    module: "Verticals",
    entity: "Jewelry (items, stones, custom orders, buy-back, layaway, consignors, prices, reports)",
    routes: ["jewelry"],
    ops: {
      listDetail: ["list_jewelry_items"],
      create: ["jewelry.item.create", "jewelry.stone.add", "jewelry.buyback.create", "jewelry.layaway.create", "jewelry.price.record", "jewelry.consignor.create"],
      update: ["jewelry.item.update", "jewelry.item.consign", "jewelry.layaway.pay"],
      lifecycle: ["jewelry.stone.delete", "jewelry.item.sell", "jewelry.layaway.complete", "jewelry.consignor.payout"],
    },
    note: "AL1 catalog + AL2 money lanes + AM directory close-out: every money verb (sale / buy-back / installment / payout / settle / gold price record) steps up on every call — the whole vertical deals in gold and cash; consignor directory is create-only in the UI too (no PATCH/DELETE routes exist), so the MCP surface matches it exactly",
    test: "integration/jewelry.integration.test.ts",
  },
  {
    id: "vertical_cosmetics",
    module: "Verticals",
    entity: "Cosmetics (rot management, suppliers, reports)",
    routes: ["cosmetics"],
    ops: {
      listDetail: ["get_near_expiry_items", "list_cosmetic_items", "list_cosmetic_brands"],
      create: ["cosmetics.brand.create", "cosmetics.item.create", "cosmetics.matrix.create", "cosmetics.batch.receive"],
      update: ["cosmetics.stock.update", "cosmetics.profile.update", "cosmetics.tester.open"],
    },
    note: "AN closes the write surface except expired-batch write-offs: those destroy value deliberately and stay in-app like inventory.waste.log (no MCP verb anywhere for value-destructive writedowns)",
    test: "integration/cosmetics.integration.test.ts",
  },
  {
    id: "vertical_haberdashery",
    module: "Verticals",
    entity: "Haberdashery (models, measurements, work orders)",
    routes: ["haberdashery"],
    ops: {
      listDetail: ["list_trade_goods_items"],
      create: ["haberdashery.item.create", "haberdashery.stock.update"],
      lifecycle: ["haberdashery.item.sell"],
    },
    note: "AO — shared trade-goods implementation (one route builder bound per namespace); sale rides ordersCreate with the ledger_account_missing envelope; variant-sales report stays report-surface only",
    test: "integration/haberdashery.integration.test.ts",
  },
  {
    id: "vertical_tools",
    module: "Verticals",
    entity: "Tools & fittings (rentals, deposits, reports)",
    routes: ["tools-fittings"],
    ops: {
      listDetail: ["list_trade_goods_items"],
      create: ["tools_fittings.item.create", "tools_fittings.stock.update"],
      lifecycle: ["tools_fittings.item.sell"],
    },
    note: "AO — shared trade-goods implementation (one route builder bound per namespace); sale rides ordersCreate with the ledger_account_missing envelope; variant-sales report stays report-surface only",
    test: "integration/tools-fittings.integration.test.ts",
  },
  {
    id: "vertical_accessories",
    module: "Verticals",
    entity: "Accessories (mobile/PC sale & repair)",
    routes: ["accessories"],
    ops: {
      listDetail: ["list_accessory_items"],
      create: ["accessories.item.create", "accessories.stock.update"],
      lifecycle: ["accessories.item.sell"],
    },
    note: "AN close-out: sale rides ordersCreate like checkout and mirrors the MissingLedgerAccountError envelope; specialized variant-sales report route stays report-surface only (no MCP analytics reads)",
    test: "integration/accessories.integration.test.ts",
  },
  {
    id: "vertical_merch",
    module: "Verticals",
    entity: "Merchandising (displays, perishables)",
    routes: ["merchandising"],
    status: "n/a (infra)",
  },
  {
    id: "vertical_wholesale",
    module: "Verticals",
    entity: "Wholesale (files, payments, reports)",
    routes: ["wholesale"],
    ops: {
      listDetail: ["list_trade_goods_items"],
      create: ["wholesale.item.create", "wholesale.stock.update"],
      lifecycle: ["wholesale.item.sell"],
    },
    note: "AO — shared trade-goods implementation (one route builder bound per namespace); sale rides ordersCreate with the ledger_account_missing envelope; variant-sales report stays report-surface only",
    test: "integration/wholesale.integration.test.ts",
  },
  {
    // Issue #1567 — the fashion trade's namespace is the same shared
    // trade-goods route builder bound per namespace, exactly like the four
    // verticals above, so its verbs are the same three lanes plus the
    // trade-goods board read.
    id: "vertical_fashion",
    module: "Verticals",
    entity: "Fashion apparel (styles, size/colour variants, stock)",
    routes: ["fashion"],
    ops: {
      listDetail: ["list_trade_goods_items"],
      create: ["fashion_apparel.item.create", "fashion_apparel.stock.update"],
      lifecycle: ["fashion_apparel.item.sell"],
    },
    note: "1567 — shared trade-goods implementation (one route builder bound per namespace); sale rides ordersCreate with the ledger_account_missing envelope; variant-sales report stays report-surface only",
    test: "integration/trade-goods.integration.test.ts",
  },
];

/**
 * Platform realm (pospmcp_) — the Superadmin console. `ops` cell entries are
 * names in `PLATFORM_MCP_TOOLS` (./platform-mcp.ts).
 */
export const PLATFORM_COVERAGE: CoverageEntity[] = [
  {
    id: "platform.biz-directory",
    module: "Platform — Tenants",
    entity: "Business directory (search, identity, usage, reports)",
    routes: ["platform/businesses"],
    ops: {
      listDetail: ["list_businesses", "get_business_identity"],
      create: ["provision_business"],
      update: ["update_business", "rename_business_subdomain"],
      lifecycle: ["reset_business", "hard_delete_business"],
    },
    note: "batch BM: provisioning mirrors the console form (subdomain required in English, owner activation on, industry wizard rule via issue #840, AI key attempt audited on success) with the credential's admin as createdBy; owner-profile edits ride the access/identity tier and stay console-side. Issue #1430: list_businesses exposes the console's full directory filter set (search/status/plan/industry/created range/activity/sort/pagination) through queryBusinesses, and rejects invalid arguments rather than silently widening them",
    test: "integration/platform-mcp.integration.test.ts",
  },
  {
    id: "platform.biz-reporting",
    module: "Platform — Tenants",
    entity: "Per-business usage and reporting families",
    routes: ["platform/businesses"],
    ops: {
      listDetail: [
        "get_business_usage",
        "list_business_reports",
        "get_business_report_day",
        "get_business_report_overview",
        "run_business_report",
        "get_business_report_branches",
        "get_business_report_crm",
        "get_business_report_growth",
        "get_business_report_websites",
        "get_business_report_cms",
        "get_business_report_health",
      ],
      create: ["run_business_report_query"],
      // The shared `platform/businesses` prefix also carries the console's
      // tenant write routes; those operations are served by the
      // platform.biz-directory / platform.biz-lifecycle rows, listed here so
      // the prefix-derived matrix does not read this read-only row as partial.
      update: ["update_business", "rename_business_subdomain"],
      lifecycle: [
        "set_business_status",
        "archive_business",
        "restore_archived_business",
        "reset_business",
        "hard_delete_business",
      ],
    },
    note:
      "issue #1429: read-only MCP exposure of the console's usage snapshot and reporting families " +
      "(catalog discovery, day, overview, standard reports, validated custom query, branches, CRM, " +
      "growth, websites/CMS, health) through the existing tenant-scoped reporting boundary with " +
      "business.reports.read; one explicit business per call, strict family-scoped options, bounded " +
      "date ranges/limits, explicit Rial storage + display-unit currency metadata. The POST column is " +
      "the custom-query read route (platform-report-route kind=query) — it writes nothing; report " +
      "creation, raw SQL and cross-tenant unscoped reads stay out of scope. The write columns belong " +
      "to the shared platform/businesses prefix (platform.biz-directory / platform.biz-lifecycle), " +
      "not to this reporting row.",
    test:
      "integration/platform-mcp-reporting.integration.test.ts + src/lib/mcp/platform-reporting-tools.test.ts",
  },
  {
    id: "platform.biz-lifecycle",
    module: "Platform — Tenants",
    entity: "Tenant lifecycle (provision, status, suspend, delete)",
    routes: ["platform/businesses"],
    ops: {
      listDetail: ["list_businesses", "get_business_identity"],
      create: ["provision_business"],
      update: ["update_business", "rename_business_subdomain"],
      lifecycle: [
        "set_business_status",
        "archive_business",
        "restore_archived_business",
        "reset_business",
        "hard_delete_business",
        "list_provision_devices",
      ],
    },
    note: "batch BM + issue #1431: reset/delete keep the console's typed-confirmation protocol (businessDestructivePhrase) and the protected-internal-business guard, stepUp-marked, owner-only like the routes; suspend/reactivate keep their historic active<->suspended behavior but can no longer cross the archive boundary; archive/restore reuse the console transition table and conditional status setter, require exactly one explicit businessId, a stale-state expectedStatus, a target-specific typed phrase, confirm:true and an idempotencyKey (a replay returns the original outcome), and audit actor/connection/before/after/correlation id. The DELETE lane's audit payload snapshots the dying tenant like the console's",
    test: "integration/platform-mcp.integration.test.ts",
  },
  {
    id: "platform.biz-owner",
    module: "Platform — Tenants",
    entity: "Owner & manager profiles; impersonation",
    routes: ["platform/businesses", "platform/impersonation"],
    ops: {
      listDetail: ["get_business_owner_profile"],
    },
    status: "route-only (by design)",
    note: "issue #1430 + issue #1673 decision (verified route by route): the profile READ rides the console's own GET/route gate (businesses.read) and returns the same DTO — name, email, membership state, safe MFA state and cross-business reach, never a credential — with otherBusinesses filtered to the credential's bridge list. Every remaining route is the access/identity tier and stays console-side by design: PATCH /businesses/[id]/owner (business.edit, owner-only; edits the login email/phone/name/active state, cross-business confirmation required, audited); POST /businesses/[id]/impersonate (impersonate.readOnly/controlled/full; full requires recent auth + MFA; mints the tenant session or one-time handoff credential); DELETE /impersonation/[id] (impersonate.revoke, or ending one's own session); POST /impersonation/[id]/resume (re-mints a handoff into the same grant). The grant list GET /impersonation is the support-session audit view (operator identity, reason, ticket, mode, expiry); its started/resumed/ended/revoked/expired events are already readable through list_audit_log, so no separate grant-list verb is added. Same tier as config.team; no new MCP verb.",
    test: "integration/platform-mcp.integration.test.ts + integration/platform-business-management.integration.test.ts",
  },
  {
    id: "platform.biz-features",
    module: "Platform — Tenants",
    entity: "Features & app availability",
    routes: ["platform/businesses", "platform/app-availability", "platform/feature-flags"],
    ops: {
      listDetail: ["list_feature_flags", "list_business_features", "list_business_app_availability"],
      create: ["set_business_feature"],
      update: ["set_business_app_availability"],
      lifecycle: ["set_business_feature"],
    },
    test: "integration/platform-mcp.integration.test.ts",
  },
  {
    id: "platform.biz-devices",
    module: "Platform — Tenants",
    entity: "Tenant devices (site devices, pairing codes/locations, local installations)",
    routes: ["platform/businesses"],
    ops: { listDetail: ["list_provision_devices"] },
    status: "route-only (by design)",
    note: "issue #1432: list_provision_devices is the read half and now keeps the four device kinds apart — site devices, pairing codes, pairing locations and local/offline installations (status, masked id, versions, last seen, lease, credential-rotation pending) — so its fields match what the console shows and it never returns a secret. The write column stays console-side: the key-maker POST lane mints device-pairing links, enrollment codes and local-installation credentials/rotations — short-lived ops credentials into the business — same doctrine as the other connection-provisioning tiers",
  },
  {
    id: "platform.signup-controls",
    module: "Platform — Growth",
    entity: "Public registration controls, authentication SMS and signup funnel",
    routes: ["platform/signup"],
    status: "route-only (by design)",
    note: "issue #1388: flipping public registration or pausing it for maintenance is a consequential platform control that must be a named human act with an audit row carrying the old and new values; the account inspector returns a person's contact details — masked by default, unmasked only for an owner and audited. No MCP verb: an assistant must not open public registration, pause it, or unmask an identity, and the funnel it would read is already available to the console's operators.",
    test: "src/lib/iam/signup-controls.test.ts + src/app/api/platform/signup/route.test.ts",
  },
  {
    id: "platform.billing-plans",
    module: "Platform — Billing",
    entity: "Plans & packages (features, rates, settings)",
    routes: ["platform/billing/plans", "platform/billing/packages", "platform/billing/rates", "platform/billing/settings", "platform/plans"],
    ops: {
      listDetail: ["list_billing_plans", "list_plan_features", "list_entitlements", "get_commercial_settings"],
      create: ["save_billing_plan", "save_plan_feature", "save_credit_package", "save_commercial_settings", "save_billing_rates"],
      update: ["save_billing_plan", "set_plan_status", "save_plan_feature", "delete_plan_feature", "save_commercial_settings", "save_billing_rates"],
      lifecycle: ["set_plan_status", "delete_draft_plan", "delete_plan_feature", "grant_entitlement", "revoke_entitlement"],
    },
    note: "batch BL: the console's own services with the routes' capabilities; price-policy writes (plan save/rates/commercial settings/package) carry the stepUp marker, entitlements are bridged per business with the credential's admin as grantedBy; the messaging/media/ai rate groups audit before/after like the route; PSP gateway credentials stay route-only (billing-config row)",
    test: "integration/platform-billing-overrides.integration.test.ts",
  },
  {
    id: "platform.billing-runtime",
    module: "Platform — Billing",
    entity: "Subscriptions, invoices, payments, meters, manual review, spend, credits/overrides",
    routes: ["platform/billing/subscriptions", "platform/billing/invoices", "platform/billing/payments", "platform/billing/meters", "platform/billing/manual-review", "platform/billing/spend", "platform/billing/businesses", "platform/billing/overview"],
    ops: {
      listDetail: ["list_billing_invoices", "list_billing_payments", "list_billing_subscriptions", "list_spend_policies"],
      create: ["review_manual_payment", "adjust_business_wallet"],
      update: ["act_billing_invoice", "save_spend_policy"],
      lifecycle: ["run_subscription_action", "act_billing_invoice", "adjust_business_wallet", "review_manual_payment"],
    },
    note: "batch BL: subscription verbs, wallet adjustments and manual-payment review are bridged per-business money postings — stepUp, audited with wallet before/after and the credential's admin id; the LiteLLM spend-sync action pulls gateway state on demand and stays console-side with the rest of the AI control plane (platform.ai row)",
    test: "integration/platform-billing-overrides.integration.test.ts",
  },
  {
    id: "platform.billing-config",
    module: "Platform — Billing",
    entity: "Billing config, gateway credentials, audit",
    routes: ["platform/billing/config", "platform/billing/credentials", "platform/billing/audit"],
    status: "route-only (by design)",
    note: "PSP gateway credentials ride gateways.manage — owner-only, and the lanes handle real merchant secrets; billing audit records live inside the platform-billing integration lane, not an MCP verb",
    test: "integration/platform-billing-overrides.integration.test.ts",
  },
  {
    id: "platform.billing-retail-pricing",
    module: "Platform — Billing",
    entity: "Managed-message retail pricing versions, slabs and exceptions",
    routes: ["platform/billing/retail-pricing"],
    status: "route-only (by design)",
    note: "the operator's price policy for managed messaging (markup, surcharge, volume slabs, per-business exceptions) is published only through billing.manage with a platform audit before/after, and it reveals the platform's margin over the supplier — the console's own commercial surface, never a chat-channel verb",
    test: "integration/kavenegar-retail-pricing.integration.test.ts",
  },
  {
    id: "platform.billing-supplier-invoices",
    module: "Platform — Billing",
    entity: "Supplier statements reconciled against the wholesale cost ledger",
    routes: ["platform/billing/supplier-invoices"],
    status: "route-only (by design)",
    note:
      "issue #902 §9 item 3: recording a supplier statement, comparing it with billing_vendor_cost_events and accepting a difference with a reason are audited billing.manage actions on wholesale data — the supplier name and the margin never reach a chat channel, same rule as the retail price catalogue row.",
    test: "integration/billing-supplier-invoices.integration.test.ts",
  },
  {
    id: "platform.billing-usage-invoices",
    module: "Platform — Billing",
    entity: "Usage invoices emitted from the rating ledger",
    routes: ["platform/billing/usage-invoices"],
    status: "route-only (by design)",
    note:
      "issue #902 §9 item 3: turning a month's ratings into an invoice line (and citing the price version that produced each line) is a money action with a platform audit, and the read half is a preview of what a month would bill. Both stay on the console: a chat-channel verb that issues invoices would post a receivable on someone else's word.",
    test: "integration/billing-usage-invoice.integration.test.ts",
  },
  {
    id: "platform.billing-grants",
    module: "Platform — Billing",
    entity: "Per-business complimentary grants (free coverage windows)",
    routes: ["platform/billing/grants"],
    status: "route-only (by design)",
    note:
      "issue #1579: extending or revoking a complimentary grant changes what a business is charged, so it stays a named operator act with a reason and a platform audit row — never a chat-channel verb. The read half names one tenant's commercial exception, which the console's billing page already shows.",
    test: "src/lib/complimentary-grants.test.ts",
  },
  {
    id: "platform.billing-coupons",
    module: "Platform — Billing",
    entity: "Coupon catalogue, redemptions and conflict-safe lifecycle",
    routes: ["platform/billing/coupons"],
    status: "route-only (by design)",
    note:
      "issue #1382: Superadmin coupon catalogue create/edit/pause/resume/retire with recent-auth step-up and platform audit; discount policy prices every tenant's subscription and redemption history exposes commercial campaigns, so these lanes stay console-side with no chat-channel verb.",
    test: "src/app/api/platform/billing/coupons/route.test.ts + src/app/api/platform/billing/coupons/detail/route.test.ts",
  },
  {
    id: "platform.billing-policy-versions",
    module: "Platform — Billing",
    entity: "Deployment commercial policy versions and tenant enrolment",
    routes: ["platform/billing/policy-versions"],
    status: "route-only (by design)",
    note:
      "issue #1379: publishing and retiring immutable commercial policy versions and enrolling tenants changes prices fleet-wide and is an audited Superadmin act with recent-auth step-up; no chat-channel write verb may publish commercial policy.",
    test: "src/app/api/platform/billing/policy-versions/route.test.ts",
  },
  {
    id: "platform.billing-price-history",
    module: "Platform — Billing",
    entity: "Commercial price history and affected-business preview",
    routes: ["platform/billing/price-history"],
    status: "route-only (by design)",
    note:
      "issue #1379: the Superadmin price-preview lane reads current and historical price versions together with the businesses each change affects; that commercial catalogue stays in the console with the rest of platform pricing.",
    test: "src/app/api/platform/billing/price-history/route.test.ts",
  },
  {
    id: "platform.billing-simulator",
    module: "Platform — Billing",
    entity: "Read-only commercial quote simulator",
    routes: ["platform/billing/simulator"],
    status: "route-only (by design)",
    note:
      "issue #1379: the simulator evaluates arbitrary cart, coupon and term combinations against draft and unpublished commercial policy to preview what a quote would cost; exposing unpublished pricing proposals outside the Superadmin console is not a chat-channel operation.",
    test: "src/app/api/platform/billing/simulator/route.test.ts",
  },
  {
    id: "platform.demo-sessions",
    module: "Platform — Growth",
    entity: "Demo deployment sessions and maintenance controls",
    routes: ["platform/demo/sessions"],
    status: "route-only (by design)",
    note:
      "issue #1343: demo session credentials, expiry and cleanup run only on the guarded demo deployment under demo.read/demo.manage with recent-auth step-up and platform audit; the controls mint session secrets and reset demo state, so they stay console-side.",
    test: "src/app/api/platform/demo/sessions/route.test.ts",
  },
  {
    id: "platform.services",
    module: "Platform — Billing",
    entity: "Per-service setup/hourly tariffs and data-retention policy",
    routes: ["platform/services", "platform/businesses/[id]/services"],
    ops: { listDetail: ["get_business_service_status", "list_service_catalogue"] },
    status: "route-only (by design)",
    note:
      "issue #1041 + issue #1432 + issue #1673 decision: issue #1432's get_business_service_status is the per-business read (live activation state, setup-paid flag, retention deadline/purge state, running intervals with settled/upcoming charges and the audited per-business overrides — it cannot quote, enable, disable, hold, settle, charge, purge or start consent). Issue #1673 adds the missing safe platform read, list_service_catalogue (billing.view): the same composition GET /platform/services returns — every service identity with its current published tariff, setup fee, retention policy and eligibility, plus every price version — and the retention policies via the same canonical services. Every write stays console-side by design because it decides money or data destruction and is audited with before/after: POST /platform/services/pricing and POST/GET /platform/services/monthly-pricing (billing.manage price-policy versioning; monthly-pricing also needs recent auth and exposes unpublished versions), PUT /platform/services/retention (owner-only retention.manage — no chat-side verb may arm a purge), PUT /platform/services/signup-access (billing.manage commercial signup-app offer policy; same commercial-exception doctrine as platform.billing-grants), and PATCH /platform/businesses/[id]/services activation/hold/retry/settle/purge lanes (consent, money and destruction).",
    test: "integration/service-activation.integration.test.ts + integration/platform-mcp.integration.test.ts",
  },
  {
    id: "platform.ai",
    module: "Platform — AI",
    entity: "AI config: models, gateway (LiteLLM), modes, prompts, agents, research, widgets",
    routes: ["platform/ai"],
    status: "route-only (by design)",
    note: "the AI control plane is ai.config.manage (owner-only): the LiteLLM gateway lanes carry provider API keys, and the prompts/agents/widgets lanes edit the mind every tenant's assistant runs on — both are the console's own secret-and-identity surface and stay out of the chat channel",
    test: "integration/platform-ai.integration.test.ts",
  },
  {
    id: "platform.integrations",
    module: "Platform — Integrations",
    entity: "Cloud exceptions, messaging, notification/SMS config",
    routes: ["platform/cloud-exceptions", "platform/messaging", "platform/sms", "platform/mfa"],
    ops: { listDetail: ["list_cloud_exceptions"] },
    status: "route-only (by design)",
    note: "batch BN2: the support/bug-report inbox rides support.manage read-side; every other lane under these prefixes mints or rotates provider credentials — cloud-exception install keys (the one-time plaintext POST), messaging/sms provider configs, the platform MFA provisioning pair — the connection-provisioning tier, same doctrine as the device key-maker",
    test: "integration/platform-cloud-exceptions.integration.test.ts",
  },
  {
    id: "platform.cms-sites",
    module: "Platform — CMS",
    entity: "CMS sites, deployments, targets, keys",
    routes: ["platform/cms/sites", "platform/cms/deploy-targets", "platform/cms/keys"],
    ops: {
      listDetail: ["list_cms_sites", "list_cms_deploy_targets"],
      create: ["create_cms_site"],
    },
    status: "route-only (by design)",
    note: "batch BN: fleet reads + create_cms_site (provisionSite mirrors the console exactly and returns the one-time site key with the same warning); the lifecycle column stays console-side — key rotation lanes (cms/keys) and the site's own update/delete return or rotate site credentials",
    test: "integration/platform-cms.integration.test.ts",
  },
  {
    id: "platform.cms-ops",
    module: "Platform — CMS",
    entity: "CMS config, runs, sync, infrastructure, theme packages, self tests, billing sync",
    routes: ["platform/cms/config", "platform/cms/runs", "platform/cms/sync", "platform/cms/infrastructure", "platform/cms/theme-packages", "platform/cms/self-tests", "platform/cms/billing-sync", "platform/cms/overview"],
    ops: {
      listDetail: ["list_cms_sync_runs", "get_cms_infrastructure", "list_cms_theme_packages"],
    },
    status: "route-only (by design)",
    note: "batch BN: the diagnostic reads are verb-covered; the write columns hold credential/config lanes (platform CMS keys under cms.manage) and the console's run-trigger surfaces (sync/self-tests/billing-schedulers) — the config-as-secrets tier",
    test: "integration/platform-cms.integration.test.ts",
  },
  {
    id: "platform.deploy-ops",
    module: "Platform — Ops",
    entity: "Updates/releases, system, observability, overview",
    routes: ["platform/updates", "platform/system", "platform/observability", "platform/overview"],
    ops: { listDetail: ["get_system_status", "get_observability_health"] },
    status: "route-only (by design)",
    note: "batch BN: the read dials are verb-covered; the updates/release lanes under updates.manage are owner-only and hold real platform secrets (release channels, signing keys per the role table) — same tier as the PSP gateways",
    test: "integration/platform-admin.integration.test.ts",
  },
  {
    id: "platform.backup",
    module: "Platform — Ops",
    entity: "Backup config, run, status, peers, tokens, restore",
    routes: ["platform/backup"],
    ops: {
      listDetail: [
        "list_backup_runs",
        "get_backup_health",
        "get_business_backup_diagnostics",
        "get_tenant_backup_service_health",
        "verify_backup_cloud_object",
        "get_backup_config",
        "get_backup_status",
        "get_tenant_backup_service_config",
        "list_tenant_backup_plan_policies",
      ],
      lifecycle: ["run_backup_now"],
    },
    status: "route-only (by design)",
    note: "batch BN + issue #1432 + issue #1673 decision. Safe reads ride their console read capabilities: backup.read → list_backup_runs, get_backup_health, get_backup_config (masked: passphrase/S3 secret blanked, hasPassphrase/hasSecretAccessKey carry presence), get_backup_status (health + runs + local/cloud artifacts + recent restore runs + schema snapshot; no secret) and verify_backup_cloud_object (read-only HEAD/sha256 proof); tenant_backup.read → get_business_backup_diagnostics (per-business managed-backup diagnosis: destination/custody availability, artifact counts by state, drill result, RPO standing and operator codes — no object keys, URLs, credentials, bytes, retention change or restore), get_tenant_backup_service_health, get_tenant_backup_service_config (destination flags, region/bucket/prefix, access-key hint — never a sealed secret) and list_tenant_backup_plan_policies (fleet + per-plan policy view); backup.run → run_backup_now (stepUp, admin-audited). Remaining lanes stay console-side by design because they change custody or spend real egress: PUT /backup/config (backup.configure + recent auth; embeds the encryption passphrase/S3 secret), POST /backup/retry (upload spend is an operator decision), GET/POST /backup/restore (verify/apply restore; apply is owner-only + recent auth and replaces the whole database), peers CRUD/check (backup.peer.manage + recent auth), tokens list/mint/revoke (backup.share + recent auth; token custody), PUT /backup/service and POST /backup/service/check (tenant_backup.policy owner-only), GET /backup/service/margin (commercial figure, tenant_backup.policy), and PUT/DELETE /backup/service/plans policy writes (tenant_backup.policy).",
    test: "integration/platform-system-backup.integration.test.ts + integration/platform-backup-cloud.integration.test.ts + integration/tenant-backup-service.integration.test.ts + integration/platform-mcp.integration.test.ts",
  },
  {
    id: "platform.template-studio",
    module: "Platform — Content",
    entity: "Superadmin Template Studio governance (read, edit, preview, publish, rollback, audit)",
    routes: ["platform/template-studio"],
    status: "route-only (by design)",
    note: "issue #1590: Studio saves, publishes, rolls back and previews localized playbook governance over existing canonical playbook keys only. It is an owner/engineer console workflow with server-side validation, recent-auth publish gating, immutable append-only revisions and platform audit; no new execution engine or MCP verb is exposed, and tenant playbooks still execute only their canonical bindings.",
    test: "src/app/api/platform/template-studio/route.test.ts + src/lib/playbooks/studio-service.test.ts",
  },
  {
    id: "platform.security",
    module: "Platform — Security",
    entity: "Audit log, support tickets, admins, platform sessions, pairing",
    routes: ["platform/audit", "platform/support", "platform/local-support-sessions", "platform/admins", "platform/auth", "platform/pairing", "platform/bug-reports"],
    ops: {
      listDetail: ["list_audit_log", "list_bug_reports", "get_bug_report", "list_support_tickets", "get_support_ticket"],
      create: ["reply_support_ticket"],
      update: ["triage_support_ticket"],
      lifecycle: ["set_platform_admin_active"],
    },
    note: "batch BK: the audit log rides audit.read, bug reports ride audit.read like the route, the support desk rides support.manage with the credential's own admin stamped on replies (never a payload-claimed id). Batch BN2: platform-admin deactivation/reactivation rides admins.manage (same console PATCH service and guards, including the no-self-deactivate rule). The rest of the auth/pairing/admins surface stays route-only by design — those lanes require the console's recent-auth step-up or mint access",
    status: "route-only (by design)",
    test: "integration/platform-admin.integration.test.ts",
  },
  {
    id: "platform.knowledge",
    module: "Platform — Content",
    entity: "Knowledge base (platform), media config",
    routes: ["platform/knowledge", "platform/media"],
    ops: {
      listDetail: ["list_kb_articles"],
      create: ["save_kb_category", "save_kb_tag", "save_kb_article"],
      update: ["save_kb_category", "save_kb_tag", "save_kb_article"],
      lifecycle: ["delete_kb_category", "delete_kb_tag", "delete_kb_article"],
    },
    note: "batch BN: builder verbs write through knowledge-service exactly like the console (same delete guards, create-or-update by presence of a passed id); media stays on the credential-shaped register (provider config)",
    test: "integration/platform-knowledge.integration.test.ts",
  },
  {
    id: "platform.mcp-self",
    module: "Platform — MCP",
    entity: "MCP connections management (console UI + management API)",
    routes: ["platform/mcp-connections", "platform/mcp"],
    status: "n/a (infra)",
    note: "the management plane of this very feature; mint/list/revoke exist as HTTP+UI, not MCP verbs",
  },
  {
    id: "platform.knowledge-tours",
    module: "Platform — Content",
    entity: "Tour Studio authoring, publication and revision history",
    routes: ["platform/knowledge/tours"],
    ops: {
      listDetail: ["list_guided_tours", "get_guided_tour", "get_guided_tour_authoring_options"],
      create: ["save_guided_tour"],
      update: ["save_guided_tour"],
      lifecycle: ["publish_guided_tour", "rollback_guided_tour", "archive_guided_tour", "delete_draft_guided_tour"],
    },
    note: "platform-owned tours are managed through the existing Tour Studio service; tools require knowledge.manage, validate content and versions server-side, and audit every mutation",
    test: "src/app/api/platform/knowledge/tours/route.test.ts + src/lib/mcp/platform-mcp.tours.test.ts",
  },
  {
    id: "platform.company",
    module: "Platform — Company",
    entity: "Platform's own company surfaces (CRM, growth, workspace, websites, reports, setup)",
    routes: ["platform/company"],
    status: "n/a (infra)",
    note: "the operator-of-record business; its rows use the *tenant* suite, not the platform realm",
  },
  {
    id: "platform.cross-business",
    module: "Platform — Search & reports",
    entity: "Cross-business search/reporting",
    routes: ["platform/businesses"],
    ops: { listDetail: ["list_businesses", "get_business_identity"] },
    status: "route-only (by design)",
    note: "the read half is the row's whole purpose; the write columns the shared platform/businesses prefix pulls in belong to the platform.biz-directory and platform.biz-lifecycle rows (batch BB-style split, same as config.data)",
  },
];
