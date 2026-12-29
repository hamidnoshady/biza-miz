/**
 * Canonical AI capability policy.
 *
 * The model is never an authorization boundary. This registry is the single
 * intersection between the provider-facing catalogue and the effective
 * permissions resolved by `authorize()`. It is intentionally separate from
 * `ai.ts` so the catalogue stays framework-free and future tools fail closed
 * until somebody assigns them a real domain permission.
 */
import { ALL_PERMISSIONS, PERMISSIONS, type Permission } from "./permissions";
import type { ActionType, OpenAiTool } from "./ai";

/** Every dashboard read tool must have an entry here. Unknown tools are denied. */
export const AI_TOOL_PERMISSION_MAP: Readonly<Record<string, Permission>> = {
  find_dashboard_feature: PERMISSIONS.aiUse,
  navigate_to_feature: PERMISSIONS.aiUse,
  get_feature_details: PERMISSIONS.aiUse,
  start_guided_tour: PERMISSIONS.aiUse,
  recommend_learning: PERMISSIONS.aiUse,
  show_report_widget: PERMISSIONS.aiUse,
  // Issue #1546 — the knowledge tool was declared, routed and named in the
  // system prompt but had no permission entry, so the fail-closed filter removed
  // it from every tenant turn. Searching the tenant's own configured knowledge
  // namespace is an assistant read, exactly like navigation/learning above.
  search_business_knowledge: PERMISSIONS.aiUse,
  get_setup_state: PERMISSIONS.settingsManage,
  // GitHub #1586 — the wizard field-patch protocol tool is a setup edit draft, gated like the wizard.
  propose_setup_fields: PERMISSIONS.settingsManage,
  list_reports: PERMISSIONS.reportsView,
  run_report: PERMISSIONS.reportsView,
  get_menu_performance: PERMISSIONS.menuView,
  get_void_pattern: PERMISSIONS.ordersView,
  get_stock_valuation: PERMISSIONS.inventoryView,
  get_supplier_performance: PERMISSIONS.inventoryView,
  get_reservation_conflicts: PERMISSIONS.reservationsView,
  get_table_turnover_rate: PERMISSIONS.reportsView,
  get_courier_performance: PERMISSIONS.deliveryManage,
  get_customer_profile: PERMISSIONS.crmView,
  get_at_risk_customers: PERMISSIONS.crmView,
  find_customers: PERMISSIONS.crmView,
  get_customer_timeline: PERMISSIONS.crmView,
  list_customer_segments: PERMISSIONS.crmView,
  preview_customer_segment: PERMISSIONS.crmView,
  get_ar_aging: PERMISSIONS.financeReceivablesManage,
  get_ap_upcoming: PERMISSIONS.financePayablesManage,
  get_unreconciled_bank_lines: PERMISSIONS.financeReconciliationManage,
  get_payroll_summary: PERMISSIONS.payrollView,
  get_vat_liability: PERMISSIONS.ledgerView,
  // ── Accounting module reads (issue #883 package 2, batch A) ────────────────
  // The route handlers gate the same data on the same keys; the tool map is a
  // mirror, not a second policy. Module writes exist where the *manage* key
  // implies the view (see permission implications in permissions.ts).
  list_accounts: PERMISSIONS.ledgerView,
  list_journal_entries: PERMISSIONS.ledgerView,
  list_manual_journal_drafts: PERMISSIONS.ledgerPropose,
  list_expenses: PERMISSIONS.ledgerView,
  get_expense: PERMISSIONS.ledgerView,
  list_receipts: PERMISSIONS.ledgerView,
  list_payments: PERMISSIONS.ledgerView,
  list_cheques: PERMISSIONS.ledgerView,
  list_fixed_assets: PERMISSIONS.ledgerView,
  list_installment_plans: PERMISSIONS.ledgerView,
  list_fiscal_years: PERMISSIONS.ledgerView,
  list_payroll_runs: PERMISSIONS.payrollView,
  list_payroll_advances: PERMISSIONS.payrollView,
  list_reconciliations: PERMISSIONS.financeReconciliationManage,
  // #1673 — tenant MCP parity accounting reads.
  get_ar_details: PERMISSIONS.ledgerView,
  list_recurring_vouchers: PERMISSIONS.ledgerView,
  list_currencies: PERMISSIONS.ledgerView,
  get_accounting_registers: PERMISSIONS.ledgerView,
  get_client_briefs: PERMISSIONS.crmView,
  get_client_proposals: PERMISSIONS.crmView,
  get_client_campaigns: PERMISSIONS.crmView,
  get_reimbursable_costs: PERMISSIONS.ledgerView,
  get_vendor_purchases: PERMISSIONS.workspaceView,
  get_agency_commercial: PERMISSIONS.workspaceView,
  get_automotive_overview: PERMISSIONS.vehiclesView,
  get_vehicle_detail: PERMISSIONS.vehiclesView,
  list_orders: PERMISSIONS.ordersView,
  get_order: PERMISSIONS.ordersView,
  // The shifts register lists *other people's* clock-ins; per shift-service's
  // own read gate it is a leader's view, never a till's.
  // Issue #933 — the register view carries every cashier's cash-up, so it
  // follows the supervisory shift capability rather than the roster read.
  list_shifts: PERMISSIONS.shiftsManage,
  // Consolidated across the business's own branches — the AI's view of the
  // branch-comparison report, so it is gated by the same business-wide
  // reporting capability as that screen and its export (issue #819). With just
  // `reports.view` a branch-scoped member could ask the assistant for every
  // other branch's revenue.
  get_branch_comparison: PERMISSIONS.reportsBusinessWide,
  forecast_demand: PERMISSIONS.inventoryView,
  get_menu_item_details: PERMISSIONS.menuView,
  // Batch C reads (issue #883): menu tree + barcodes mirror the screens'
  // gates; production lists gate on inventory.view like waste/stock reports.
  get_menu_tree: PERMISSIONS.menuView,
  // Batch D reads — the same gates the CRM screens answer with.
  list_customer_notes: PERMISSIONS.partiesView,
  list_crm_activities: PERMISSIONS.partiesView,
  // list_customer_segments was already mapped; automations is the new read.
  list_crm_automations: PERMISSIONS.crmView,
  // Batch E reads — the routes use locations.manage on branches and
  // team.view on the member list.
  list_branches: PERMISSIONS.locationsManage,
  list_team_members: PERMISSIONS.teamView,
  // Batch F reads — campaigns.view on promotions, giftCards.view on cards.
  list_promotions: PERMISSIONS.campaignsView,
  list_devices: PERMISSIONS.settingsManage,
  // Batch AM read — jewelry weight items table (vertical_jewelry list detail),
  // same gate as every other inventory listing.
  list_jewelry_items: PERMISSIONS.inventoryView,
  // Batch AN reads — vertical boards + brand directory, same inventory gate
  // the screens use on GET.
  list_cosmetic_items: PERMISSIONS.inventoryView,
  list_cosmetic_brands: PERMISSIONS.inventoryView,
  list_accessory_items: PERMISSIONS.inventoryView,
  // Batch AO read — trade-goods board, same inventory gate as its GET routes.
  list_trade_goods_items: PERMISSIONS.inventoryView,
  // Batch AP reads — the data-transfer screens' own gates, engine key copied
  // from each route's dataOwner().
  list_data_entities: PERMISSIONS.dataExport,
  list_export_jobs: PERMISSIONS.dataExport,
  get_export_job: PERMISSIONS.dataExport,
  list_import_jobs: PERMISSIONS.dataImport,
  get_import_job: PERMISSIONS.dataImport,
  list_data_schedules: PERMISSIONS.dataExport,
  list_data_templates: PERMISSIONS.dataExport,
  // Batch AQ read — contract detail, same gate as its GET route.
  get_workspace_contract: PERMISSIONS.workspaceView,
  // Batch AR read — the CRM configurator's field directory.
  list_custom_fields: PERMISSIONS.crmConfigure,
  get_backup_status: PERMISSIONS.backupManage,
  get_gift_card_status: PERMISSIONS.giftCardsView,
  // Batch G reads — inventory.view on counts (the screen's GET gate), the
  // parties directory needs suppliersPage-style inventory view like its route
  // (/api/inventory/purchases tenant-of-purchases-view; here suppliers read
  // mirrors parties.view from the party screens).
  list_stock_counts: PERMISSIONS.inventoryView,
  get_stock_count: PERMISSIONS.inventoryView,
  list_suppliers: PERMISSIONS.partiesView,
  // Batch H — workspace.view on the project list (the screen's GET gate).
  list_workspace_projects: PERMISSIONS.workspaceView,
  // Batch K1 — the routes' own gates: deals/leads read on crmView, writes on
  // crmManage, pipeline configuration on crmConfigure.
  // Batch K3 — the cases route checks partiesView, its writes partiesManage.
  // Batch L — both routes read on inventoryView, write on inventoryAdjust.
  // Batch M — exactly the routes; retail pricing moved to inventoryView/Adjust (issue #924 F02).
  // Batch N1 — every one of these routes checks workspaceView.
  get_workspace_dashboard: PERMISSIONS.workspaceView,
  get_workspace_insights: PERMISSIONS.workspaceView,
  get_workspace_project_report: PERMISSIONS.workspaceView,
  list_workspace_templates: PERMISSIONS.workspaceView,
  // Batch N2a — routes: calendar/comments read on workspaceView, write on
  // workspaceManage.
  // Batch N2b
  list_workspace_documents: PERMISSIONS.workspaceView,
  get_workspace_document: PERMISSIONS.workspaceView,
  list_workspace_calendar: PERMISSIONS.workspaceView,
  list_workspace_comments: PERMISSIONS.workspaceView,
  // Pricing reads follow the price routes (F02): inventoryView, not menuView.
  list_price_lists: PERMISSIONS.inventoryView,
  list_price_list_entries: PERMISSIONS.inventoryView,
  list_inventory_transfers: PERMISSIONS.inventoryView,
  list_warehouse_documents: PERMISSIONS.inventoryView,
  list_crm_cases: PERMISSIONS.partiesView,
  list_crm_deals: PERMISSIONS.crmView,
  list_crm_leads: PERMISSIONS.crmView,
  list_crm_pipelines: PERMISSIONS.crmConfigure,
  // K2 addendum — every one of these routes checks crmView itself.
  get_crm_overview: PERMISSIONS.crmView,
  // GET /api/crm/quality checks crmView (merge-level power is only for
  // POST /quality/merge, which is not exposed).
  get_crm_data_quality: PERMISSIONS.crmView,
  list_crm_members: PERMISSIONS.crmView,
  get_crm_queue: PERMISSIONS.crmView,
  // Batch J — reports.view, the gate POST /api/reports/saved itself enforces.
  list_saved_reports: PERMISSIONS.reportsView,
  // Batch O — the CMS content screens' read gates.
  list_cms_pages: PERMISSIONS.cmsView,
  list_cms_media: PERMISSIONS.cmsView,
  // Product attribute masters follow the retail catalogue's inventory scope.
  list_product_attributes: PERMISSIONS.inventoryView,
  // Batch X — mirrors the media library screens' gates.
  list_media_collections: PERMISSIONS.mediaView,
  list_media_folders: PERMISSIONS.mediaView,
  // Batch W — the audit-trail screen's own gate (who did what, business-wide).
  list_audit_log: PERMISSIONS.teamManage,
  // Batch Y — the chart-of-accounts statement screen's gate.
  get_account_statement: PERMISSIONS.ledgerView,
  // Batch Z4 — what the close-readiness screen needs to answer first.
  get_fiscal_readiness: PERMISSIONS.ledgerView,
  list_barcode_templates: PERMISSIONS.menuView,
  // Batch Q — the sales-invoice screens' read gate.
  list_sales_invoices: PERMISSIONS.ordersView,
  get_sales_invoice: PERMISSIONS.ordersView,
  // Batch S — the WooCommerce manager screens' read gates.
  list_wp_queue: PERMISSIONS.woocommerceView,
  get_wp_queue_summary: PERMISSIONS.woocommerceView,
  get_wp_overview: PERMISSIONS.woocommerceView,
  // Batch T — the website infra reads.
  get_website_dns: PERMISSIONS.cmsView,
  get_website_cdn: PERMISSIONS.cmsView,
  // Batch I — the KB centre is member-wide (requireMember): the ai.use key
  // is the connection's own "may read assistant-side material" baseline, and
  // the same gate that lets the assistant itself read the centre. Media
  // library mirrors the library screen (media.view).
  search_kb_articles: PERMISSIONS.aiUse,
  list_kb_catalogue: PERMISSIONS.aiUse,
  list_media_assets: PERMISSIONS.mediaView,
  get_media_asset: PERMISSIONS.mediaView,
  list_formulas: PERMISSIONS.inventoryView,
  list_production_runs: PERMISSIONS.inventoryView,
  list_item_barcodes: PERMISSIONS.inventoryView,
  list_items_without_barcode: PERMISSIONS.inventoryView,
  get_bill_split_preview: PERMISSIONS.ordersView,
  get_near_expiry_items: PERMISSIONS.inventoryView,
  get_staff_commission: PERMISSIONS.commissionView,
  get_repurchase_candidates: PERMISSIONS.crmView,
  run_accounting_review: PERMISSIONS.ledgerView,
  list_coworker_jobs: PERMISSIONS.aiAutomationsManage,
  find_items: PERMISSIONS.menuView,
  // ESH-249 / #1674 — operational catalogue and stock reads all require the
  // same inventory.view permission the UI-facing read APIs gate on.
  list_products: PERMISSIONS.inventoryView,
  get_product: PERMISSIONS.inventoryView,
  get_catalogue_summary: PERMISSIONS.inventoryView,
  list_stock_levels: PERMISSIONS.inventoryView,
  get_stock_item: PERMISSIONS.inventoryView,
  get_stock_summary: PERMISSIONS.inventoryView,
  list_stock_movements: PERMISSIONS.inventoryView,
  get_waste_history: PERMISSIONS.inventoryView,
  describe_app: PERMISSIONS.aiUse,
  list_website_posts: PERMISSIONS.cmsView,
  list_website_products: PERMISSIONS.cmsView,
  get_website_status: PERMISSIONS.websiteView,
  list_message_templates: PERMISSIONS.campaignsView,
  list_message_campaigns: PERMISSIONS.campaignsView,
  get_workspace_project_status: PERMISSIONS.workspaceView,
  list_workspace_tasks: PERMISSIONS.workspaceView,
  list_expiring_contracts: PERMISSIONS.workspaceView,
  list_workspace_approvals: PERMISSIONS.workspaceView,
  // Issue #799 §23 (AEC reads). Both sit on the same key the workspace module
  // and its financial report use — the cost figures they quote are already
  // visible to `workspace.view` on the project screen, so the assistant adds no
  // reach. When §24's dedicated commercial keys arrive (project financial view,
  // payment certificates), these move with them rather than staying broader.
  get_aec_project_financial_health: PERMISSIONS.workspaceView,
  list_delayed_project_activities: PERMISSIONS.workspaceView,
  // The BOQ variance quotes an approved estimate (the project's working budget)
  // and the ledger's actual cost — both of which `workspace.view` already shows
  // on the project page, so the assistant adds no reach here either.
  get_boq_variance: PERMISSIONS.workspaceView,
  // The drawing register is the documents tab the same member already opens, so
  // this read adds no reach either — it answers «آخرین رویژن…» from those rows.
  get_latest_drawing_revision: PERMISSIONS.workspaceView,
  // The two pending registers (issue #799 §23, Wave 6) are the RFI and submittal
  // tabs the same member already opens, so these reads add no reach: like the
  // drawing read above they sit on `workspace.view`.
  list_pending_rfis: PERMISSIONS.workspaceView,
  // Issue #799 §23/§24 (Wave 8) — the commercial reads. They quote the same
  // contract, change-order and certificate rows the «تغییرات» and
  // «صورت‌وضعیت و پرداخت» tabs show to a member with `workspace.view`, and the
  // ledger's actual cost exactly as `projectReport` gives it (null without
  // `ledger.view`), so the assistant adds no reach the screen does not already
  // have. §24's high-risk split is about *writing* a commercial action, which
  // these tools never do.
  list_change_orders: PERMISSIONS.workspaceView,
  list_payment_certificates: PERMISSIONS.workspaceView,
  list_project_commercial_risks: PERMISSIONS.workspaceView,
  // Wave 9's procurement read is the «تأمین و خرید» tab's own data (the awards
  // past their delivery date and the requests nobody has picked up), so like the
  // commercial three above it adds no reach beyond `workspace.view` — the
  // service gates it on the `procurement` capability on top.
  list_procurement_delays: PERMISSIONS.workspaceView,
  list_upcoming_milestones: PERMISSIONS.workspaceView,
  list_pending_submittals: PERMISSIONS.workspaceView,
  // The site and quality queue (issue #799 §23, Wave 7) is the register the same
  // member opens on the project page, so this read adds no reach either.
  list_site_issues: PERMISSIONS.workspaceView,
  draft_expense_from_receipt: PERMISSIONS.financeExpensesManage,
  get_accounting_review: PERMISSIONS.ledgerView,
};

/** Permission required before a proposed action can be shown to the model. */
/** Explicit context for trusted tenant-scoped background/MCP reads. The
 * caller has already passed its own job/connection scope; this set is never
 * exposed to browser turns, which always use effective member permissions. */
/**
 * GH #1567 6A: a customer's body measurements are never an AI input. No tool,
 * action or MCP verb maps to them, and the system AI read set excludes the key
 * so a future tool gated on it is denied by construction.
 */
export const AI_EXCLUDED_PERMISSIONS: ReadonlySet<Permission> = new Set([PERMISSIONS.tailoringMeasurements]);
export const SYSTEM_AI_READ_PERMISSIONS: ReadonlySet<Permission> =
  new Set(ALL_PERMISSIONS.filter(permission => !AI_EXCLUDED_PERMISSIONS.has(permission)));

export const AI_ACTION_PERMISSION_MAP: Readonly<Partial<Record<ActionType, Permission>>> = {
  "menu.item.priceUpdate": PERMISSIONS.menuEdit,
  "menu.item.disable": PERMISSIONS.menuEdit,
  "order.discount.apply": PERMISSIONS.ordersDiscount,
  "order.amend.apply": PERMISSIONS.ordersAmendClosed,
  "order.return.create": PERMISSIONS.paymentsRefund,
  "inventory.reorder.draftPO": PERMISSIONS.purchasesManage,
  "inventory.adjustment.propose": PERMISSIONS.inventoryAdjust,
  "reservation.create": PERMISSIONS.reservationsManage,
  "table.merge": PERMISSIONS.tablesManage,
  "courier.assign": PERMISSIONS.deliveryManage,
  "customer.note.add": PERMISSIONS.crmManage,
  "crm.customer.tag": PERMISSIONS.crmManage,
  // Batch D — notes activities follow the notes screen (parties manage),
  // consent the consent drawer (crm.consent_manage), segments/automechanics
  // the configure gate the routes themselves use.
  // Batch H — workspace.manage, the gate the project/task screens share.
  "project.create": PERMISSIONS.workspaceManage,
  "project.update": PERMISSIONS.workspaceManage,
  "task.create": PERMISSIONS.workspaceManage,
  "task.update": PERMISSIONS.workspaceManage,
  "task.status": PERMISSIONS.workspaceManage,
  // Batch D — the production routes all gate on inventoryAdjust.
  "production.formula.create": PERMISSIONS.inventoryAdjust,
  "production.formula.update": PERMISSIONS.inventoryAdjust,
  "production.formula.deactivate": PERMISSIONS.inventoryAdjust,
  "production.formulaInput.set": PERMISSIONS.inventoryAdjust,
  "production.formulaInput.delete": PERMISSIONS.inventoryAdjust,
  "workspace.document.create": PERMISSIONS.workspaceManage,
  "workspace.document.update": PERMISSIONS.workspaceManage,
  "workspace.document.delete": PERMISSIONS.workspaceManage,
  "workspace.template.save": PERMISSIONS.workspaceManage,
  "workspace.template.archive": PERMISSIONS.workspaceManage,
  "workspace.event.create": PERMISSIONS.workspaceManage,
  "workspace.approval.request": PERMISSIONS.workspaceManage,
  "workspace.approval.decide": PERMISSIONS.workspaceApprove,
  "jewelry.item.create": PERMISSIONS.inventoryAdjust,
  "jewelry.item.update": PERMISSIONS.inventoryAdjust,
  "jewelry.stone.add": PERMISSIONS.inventoryAdjust,
  "jewelry.stone.delete": PERMISSIONS.inventoryAdjust,
  "jewelry.item.consign": PERMISSIONS.inventoryAdjust,
  "jewelry.item.sell": PERMISSIONS.ordersCreate,
  "jewelry.buyback.create": PERMISSIONS.inventoryAdjust,
  "jewelry.layaway.create": PERMISSIONS.inventoryAdjust,
  "jewelry.layaway.pay": PERMISSIONS.inventoryAdjust,
  "jewelry.layaway.complete": PERMISSIONS.inventoryAdjust,
  "jewelry.consignor.payout": PERMISSIONS.inventoryAdjust,
  "jewelry.price.record": PERMISSIONS.inventoryAdjust,
  // Batch AM — consignor directory creation rides the same inventory gate as
  // the rest of the jewelry write surface.
  "jewelry.consignor.create": PERMISSIONS.inventoryAdjust,
  // Batch AN — the vertical write gates, copied from the routes.
  "cosmetics.brand.create": PERMISSIONS.inventoryAdjust,
  "cosmetics.item.create": PERMISSIONS.inventoryAdjust,
  "cosmetics.batch.receive": PERMISSIONS.inventoryAdjust,
  "cosmetics.stock.update": PERMISSIONS.inventoryAdjust,
  "cosmetics.tester.open": PERMISSIONS.inventoryAdjust,
  "cosmetics.profile.update": PERMISSIONS.inventoryAdjust,
  "cosmetics.matrix.create": PERMISSIONS.inventoryAdjust,
  "accessories.item.create": PERMISSIONS.inventoryAdjust,
  // The sale lane is gated like the sell screen, not the stock room.
  "accessories.item.sell": PERMISSIONS.ordersCreate,
  "accessories.stock.update": PERMISSIONS.inventoryAdjust,
  // Batch AO — the trade-goods write guards, copied from trade-goods-routes.ts
  // callers: stock lanes inventoryAdjust, the sale lanes ordersCreate.
  "wholesale.item.create": PERMISSIONS.inventoryAdjust,
  "wholesale.stock.update": PERMISSIONS.inventoryAdjust,
  "wholesale.item.sell": PERMISSIONS.ordersCreate,
  "tools_fittings.item.create": PERMISSIONS.inventoryAdjust,
  "tools_fittings.stock.update": PERMISSIONS.inventoryAdjust,
  "tools_fittings.item.sell": PERMISSIONS.ordersCreate,
  "haberdashery.item.create": PERMISSIONS.inventoryAdjust,
  "haberdashery.stock.update": PERMISSIONS.inventoryAdjust,
  "haberdashery.item.sell": PERMISSIONS.ordersCreate,
  // Issue #1567 — fashion's lanes are the same shared trade-goods routes,
  // so they carry the same guards.
  "fashion_apparel.item.create": PERMISSIONS.inventoryAdjust,
  "fashion_apparel.stock.update": PERMISSIONS.inventoryAdjust,
  "fashion_apparel.item.sell": PERMISSIONS.ordersCreate,
  // Batch AP — data-transfer writes. The engine key is copied from the
  // routes' dataOwner(); the executor additionally re-enforces the route's
  // second key (the entity's own permission + the mapping kind's engine).
  "data.schedule.create": PERMISSIONS.dataExport,
  "data.schedule.update": PERMISSIONS.dataExport,
  "data.schedule.run": PERMISSIONS.dataExport,
  "data.schedule.delete": PERMISSIONS.dataExport,
  "data.template.create": PERMISSIONS.dataExport,
  "data.template.update": PERMISSIONS.dataExport,
  "data.template.delete": PERMISSIONS.dataExport,
  "data.import.run": PERMISSIONS.dataImport,
  // Batch AQ — workspace lanes, each behind the route's own engine key.
  "project.member.set": PERMISSIONS.workspaceManage,
  "project.member.remove": PERMISSIONS.workspaceManage,
  "project.phase.create": PERMISSIONS.workspaceManage,
  "contract.create": PERMISSIONS.workspaceContractsManage,
  "contract.update": PERMISSIONS.workspaceContractsManage,
  "contract.delete": PERMISSIONS.workspaceContractsManage,
  "contract.lifecycle": PERMISSIONS.workspaceContractsManage,
  // Batch AR — CRM custom fields, the route's crmConfigure gate.
  "crm.customField.save": PERMISSIONS.crmConfigure,
  "crm.customField.archive": PERMISSIONS.crmConfigure,
  // Batch AS — barcode bulk mint, the route's inventoryAdjust gate.
  "barcode.bulkMint": PERMISSIONS.inventoryAdjust,
  // Batch AT — purchases & suppliers all sit behind purchasesManage.
  "purchase.update": PERMISSIONS.purchasesManage,
  "purchase.lifecycle": PERMISSIONS.purchasesManage,
  "purchase.receive": PERMISSIONS.purchasesManage,
  "purchase.delete": PERMISSIONS.purchasesManage,
  "supplier.update": PERMISSIONS.purchasesManage,
  "supplier.archive": PERMISSIONS.purchasesManage,
  // Batch AV — floor-plan structure vs operational status, the routes' two keys.
  "table.edit": PERMISSIONS.tablesEdit,
  "table.delete": PERMISSIONS.tablesEdit,
  "table.status": PERMISSIONS.tablesManage,
  // Batch AW — every reservation lane rides the same key the routes use;
  // create/reschedule joined the map earlier (the legacy autopilot entries);
  // reschedule stays mapped because the Wave-2 prompt still lists it.
  "reservation.reschedule": PERMISSIONS.reservationsManage,
  "reservation.edit": PERMISSIONS.reservationsManage,
  "reservation.lifecycle": PERMISSIONS.reservationsManage,
  "reservation.delete": PERMISSIONS.reservationsManage,
  // Batch AX — sections are floor-plan config; bumps stay behind kitchenView.
  "floor.section.create": PERMISSIONS.tablesEdit,
  "floor.section.update": PERMISSIONS.tablesEdit,
  "floor.section.delete": PERMISSIONS.tablesEdit,
  "kitchen.item.status": PERMISSIONS.kitchenView,
  // Batch AY — waste & write-downs are ledger postings behind inventoryAdjust.
  "waste.record": PERMISSIONS.inventoryAdjust,
  "writeDown.create": PERMISSIONS.inventoryAdjust,
  "writeDown.reverse": PERMISSIONS.inventoryAdjust,
  // Batch AZ — the AI centre; each route family keeps its own key.
  "ai.automation.save": PERMISSIONS.aiAutomationsManage,
  "ai.automation.delete": PERMISSIONS.aiAutomationsManage,
  "ai.automation.run": PERMISSIONS.aiAutomationsManage,
  "coworker.job.save": PERMISSIONS.aiManage,
  "coworker.job.delete": PERMISSIONS.aiManage,
  "coworker.job.run": PERMISSIONS.aiManage,
  "memory.add": PERMISSIONS.aiManage,
  "memory.delete": PERMISSIONS.aiManage,
  // Batch BA — settings manages its own key; only the chart-of-accounts swap
  // rides accounting's edit key.
  "settings.business.save": PERMISSIONS.settingsManage,
  "settings.pricing.save": PERMISSIONS.settingsManage,
  "settings.tax.save": PERMISSIONS.settingsManage,
  "settings.onlinePlatforms.save": PERMISSIONS.settingsManage,
  "settings.mfaPolicy.save": PERMISSIONS.settingsManage,
  "settings.accounts.save": PERMISSIONS.accountsEdit,
  "paymentMethod.create": PERMISSIONS.settingsManage,
  "paymentMethod.update": PERMISSIONS.settingsManage,
  "paymentMethod.delete": PERMISSIONS.settingsManage,
  "paymentMethod.reorder": PERMISSIONS.settingsManage,
  "printer.create": PERMISSIONS.settingsManage,
  "printer.update": PERMISSIONS.settingsManage,
  "printer.delete": PERMISSIONS.settingsManage,
  "printTemplate.save": PERMISSIONS.settingsManage,
  "printTemplate.delete": PERMISSIONS.settingsManage,
  "settings.printRules.save": PERMISSIONS.settingsManage,
  "integrations.sync.products": PERMISSIONS.integrationsManage,
  "integrations.sync.orders": PERMISSIONS.integrationsManage,
  "integrations.sync.customers": PERMISSIONS.integrationsManage,
  "integrations.sync.inventory": PERMISSIONS.integrationsManage,
  "integrations.connection.test": PERMISSIONS.integrationsManage,
  "website.setup.save": PERMISSIONS.cmsConfigure,
  "website.design.theme.save": PERMISSIONS.cmsConfigure,
  "website.cdn.purge": PERMISSIONS.cmsConfigure,
  "website.product.create": PERMISSIONS.cmsContentManage,
  "website.product.update": PERMISSIONS.cmsContentManage,
  "website.product.delete": PERMISSIONS.cmsContentManage,
  "website.post.delete": PERMISSIONS.cmsContentManage,
  "website.media.update": PERMISSIONS.cmsContentManage,
  "website.media.delete": PERMISSIONS.cmsContentManage,
  "wp.content.sync": PERMISSIONS.woocommerceManage,
  "wp.post.save": PERMISSIONS.woocommerceManage,
  "wp.media.create": PERMISSIONS.woocommerceManage,
  "commission.rule.save": PERMISSIONS.commissionManage,
  "commission.rule.setActive": PERMISSIONS.commissionManage,
  "courier.create": PERMISSIONS.deliveryConfigure,
  "courier.setActive": PERMISSIONS.deliveryManage,
  "delivery.assign": PERMISSIONS.deliveryManage,
  "delivery.status.set": PERMISSIONS.deliveryManage,
  "businessDay.close": PERMISSIONS.ledgerClosePeriod,
  "businessDay.reopen": PERMISSIONS.ledgerClosePeriod,
  "businessDay.config.save": PERMISSIONS.settingsManage,
  "rollup.push": PERMISSIONS.rollupManage,
  "rollup.location.setActive": PERMISSIONS.rollupManage,
  "inventory.item.save": PERMISSIONS.inventoryAdjust,
  "inventory.item.delete": PERMISSIONS.inventoryAdjust,
  // Batch BH — every AEC lane rides workspaceManage except the review-side
  // status actions (workspaceApprove) and the org profile (settingsManage),
  // exactly like the routes' aecOwner() calls.
  "aec.record.create": PERMISSIONS.workspaceManage,
  "aec.record.update": PERMISSIONS.workspaceManage,
  "aec.record.delete": PERMISSIONS.workspaceManage,
  "aec.record.action": PERMISSIONS.workspaceManage,
  "aec.record.review": PERMISSIONS.workspaceApprove,
  "aec.contract.commercial.save": PERMISSIONS.workspaceManage,
  "aec.boq.version.save": PERMISSIONS.workspaceManage,
  "aec.profile.save": PERMISSIONS.settingsManage,
  "aec.projectProfile.save": PERMISSIONS.workspaceManage,
  "aec.participant.add": PERMISSIONS.workspaceManage,
  "aec.participant.update": PERMISSIONS.workspaceManage,
  "aec.participant.remove": PERMISSIONS.workspaceManage,
  "workspace.event.update": PERMISSIONS.workspaceManage,
  "workspace.event.delete": PERMISSIONS.workspaceManage,
  "workspace.comment.add": PERMISSIONS.workspaceManage,
  "priceList.create": PERMISSIONS.inventoryAdjust,
  "priceList.rename": PERMISSIONS.inventoryAdjust,
  "priceList.delete": PERMISSIONS.inventoryAdjust,
  "priceList.entries.save": PERMISSIONS.inventoryAdjust,
  "sales.invoice.void": PERMISSIONS.ordersAmendClosed,
  "website.order.status": PERMISSIONS.cmsContentManage,
  "website.domain.set": PERMISSIONS.cmsConfigure,
  "product.vehicle.update": PERMISSIONS.vehiclesEdit,
  "product.vehicle.media": PERMISSIONS.vehiclesEdit,
  "product.menu.update": PERMISSIONS.menuEdit,
  "product.item.create": PERMISSIONS.inventoryAdjust,
  "product.item.update": PERMISSIONS.menuEdit,
  "product.item.media": PERMISSIONS.menuEdit,
  "product.service.create": PERMISSIONS.ordersCreate,
  "product.service.update": PERMISSIONS.ordersCreate,
  "product.attribute.create": PERMISSIONS.inventoryAdjust,
  "barcode.template.create": PERMISSIONS.menuEdit,
  "media.collection.create": PERMISSIONS.mediaManage,
  "account.delete": PERMISSIONS.accountsEdit,
  "fixed-asset.set_acquisition": PERMISSIONS.financeAssetsManage,
  "payroll.settings.update": PERMISSIONS.payrollManage,
  "payroll.staff.terms": PERMISSIONS.payrollManage,
  "reconciliation.line.clear": PERMISSIONS.financeReconciliationManage,
  "fiscal.year.create": PERMISSIONS.ledgerClosePeriod,
  "fiscal.period.set_status": PERMISSIONS.ledgerClosePeriod,
  "fiscal.year.close": PERMISSIONS.ledgerClosePeriod,
  // Same trust as approving a draft — the route's own comment; the screen
  // gates its button on ledger.approve too.
  "journal.entry.reverse": PERMISSIONS.ledgerApprove,
  "inventory.count.edit": PERMISSIONS.inventoryAdjust,
  "inventory.count.reverse": PERMISSIONS.inventoryAdjust,
  "messaging.template.save": PERMISSIONS.campaignsManage,
  "messaging.campaign.pause": PERMISSIONS.campaignsManage,
  "messaging.campaign.resume": PERMISSIONS.campaignsManage,
  "messaging.campaign.launch": PERMISSIONS.campaignsManage,
  "gift_card.redeem": PERMISSIONS.giftCardsRedeem,
  "gift_card.expire_run": PERMISSIONS.giftCardsIssue,
  "crm.deal.move_stage": PERMISSIONS.crmManage,
  "crm.deal.delete": PERMISSIONS.crmManage,
  "crm.case.delete": PERMISSIONS.crmDelete,
  "loyalty.points.redeem": PERMISSIONS.loyaltyRedeem,
  "loyalty.store_credit.issue": PERMISSIONS.storeCreditIssue,
  "loyalty.store_credit.use": PERMISSIONS.storeCreditPayout,
  "loyalty.program.upsert": PERMISSIONS.loyaltyManage,
  "backup.restore.apply": PERMISSIONS.backupRestore,
  "device.rename": PERMISSIONS.settingsManage,
  "device.revoke": PERMISSIONS.settingsManage,
  "product.attribute.update": PERMISSIONS.inventoryAdjust,
  "product.attribute.delete": PERMISSIONS.inventoryAdjust,
  "barcode.template.delete": PERMISSIONS.menuEdit,
  "table.session.open": PERMISSIONS.tablesManage,
  "table.session.update": PERMISSIONS.tablesManage,
  "media.collection.rename": PERMISSIONS.mediaManage,
  "media.collection.delete": PERMISSIONS.mediaManage,
  "media.asset.set_collection": PERMISSIONS.mediaManage,
  "media.asset.trash": PERMISSIONS.mediaManage,
  "media.asset.restore": PERMISSIONS.mediaManage,
  "wp.queue.retry": PERMISSIONS.woocommerceSync,
  "wp.queue.retry_all_failed": PERMISSIONS.woocommerceSync,
  "wp.queue.flush": PERMISSIONS.woocommerceSync,
  "priceList.quick_update": PERMISSIONS.inventoryAdjust,
  "transfer.create": PERMISSIONS.inventoryAdjust,
  "transfer.ship": PERMISSIONS.inventoryAdjust,
  "transfer.receive": PERMISSIONS.inventoryAdjust,
  "transfer.cancel": PERMISSIONS.inventoryAdjust,
  "warehouseDocument.create": PERMISSIONS.inventoryAdjust,
  "crm.case.save": PERMISSIONS.partiesManage,
  "crm.case.set_status": PERMISSIONS.partiesManage,
  "crm.activity.create": PERMISSIONS.partiesManage,
  "crm.activity.update": PERMISSIONS.partiesManage,
  "crm.lead.save": PERMISSIONS.crmManage,
  "crm.deal.save": PERMISSIONS.crmManage,
  "crm.pipeline.create": PERMISSIONS.crmConfigure,
  "crm.pipeline.update": PERMISSIONS.crmConfigure,
  "report.saved.create": PERMISSIONS.reportsView,
  "report.saved.update": PERMISSIONS.reportsView,
  "report.saved.delete": PERMISSIONS.reportsView,
  "supplier.return.create": PERMISSIONS.purchasesManage,
  "promotion.upsert": PERMISSIONS.campaignsManage,
  "promotion.toggle": PERMISSIONS.campaignsManage,
  "gift_card.issue": PERMISSIONS.giftCardsIssue,
  "branch.create": PERMISSIONS.locationsManage,
  "branch.update": PERMISSIONS.locationsManage,
  "branch.lifecycle": PERMISSIONS.locationsManage,
  "crm.note.delete": PERMISSIONS.partiesManage,
  "crm.note.pin": PERMISSIONS.partiesManage,
  "crm.segment.create": PERMISSIONS.crmConfigure,
  "crm.segment.update": PERMISSIONS.crmConfigure,
  "crm.segment.archive": PERMISSIONS.crmConfigure,
  "crm.automation.toggle": PERMISSIONS.crmConfigure,
  "crm.customer.note": PERMISSIONS.crmManage,
  "journal.manual.propose": PERMISSIONS.ledgerPropose,
  "expense.categorize": PERMISSIONS.financeExpensesManage,
  "inventory.waste.log": PERMISSIONS.inventoryAdjust,
  "inventory.production.run": PERMISSIONS.inventoryAdjust,
  "menu.item.create": PERMISSIONS.menuEdit,
  "website.post.draft": PERMISSIONS.cmsContentManage,
  "website.post.update": PERMISSIONS.cmsContentManage,
  "website.product.upsert": PERMISSIONS.cmsContentManage,
  "website.post.publish": PERMISSIONS.cmsPublish,
  "messaging.campaign.trigger": PERMISSIONS.campaignsManage,
  "party.customer.create": PERMISSIONS.partiesManage,
  "party.supplier.create": PERMISSIONS.partiesManage,
  "messaging.campaign.create": PERMISSIONS.campaignsManage,
  "ar.receipt.record": PERMISSIONS.financeReceivablesManage,
  "project.memory.add": PERMISSIONS.workspaceManage,
  "project.task.add": PERMISSIONS.workspaceManage,
  // Issue #883 package 2, batch A — accounting writes. Each is the same
  // permission its route handler enforces on POST/PATCH.
  "account.create": PERMISSIONS.accountsEdit,
  "account.update": PERMISSIONS.accountsEdit,
  "account.disable": PERMISSIONS.accountsEdit,
  "journal.draft.approve": PERMISSIONS.ledgerApprove,
  "journal.draft.reject": PERMISSIONS.ledgerApprove,
  "expense.reverse": PERMISSIONS.financeExpensesManage,
  "ap.payment.record": PERMISSIONS.financePayablesManage,
  "ap.payment.reverse": PERMISSIONS.ledgerApprove,
  "cheque.create": PERMISSIONS.financeChequesManage,
  "cheque.transition": PERMISSIONS.financeChequesManage,
  "installment.plan.create": PERMISSIONS.financeInstallmentsManage,
  "installment.item.pay": PERMISSIONS.financeInstallmentsManage,
  "reconciliation.create": PERMISSIONS.financeReconciliationManage,
  "reconciliation.complete": PERMISSIONS.financeReconciliationManage,
  "payroll.run.accrue": PERMISSIONS.payrollManage,
  "payroll.run.pay": PERMISSIONS.payrollManage,
  "payroll.run.void": PERMISSIONS.payrollManage,
  "payroll.advance.record": PERMISSIONS.payrollManage,
  "payroll.advance.void": PERMISSIONS.payrollManage,
  "fixed-asset.create": PERMISSIONS.financeAssetsManage,
  "fixed-asset.depreciate": PERMISSIONS.financeAssetsManage,
  "fixed-asset.dispose": PERMISSIONS.financeAssetsManage,
  // #1673 — tenant MCP parity accounting writes. Each mirrors its route gate.
  "ar.receipt.reverse": PERMISSIONS.ledgerApprove,
  "recurring_voucher.manage": PERMISSIONS.ledgerPropose,
  "currency.rate.manage": PERMISSIONS.ledgerPost,
  "multicurrency.manage": PERMISSIONS.ledgerPost,
  "opening_balance.manage": PERMISSIONS.ledgerPost,
  "dimension.manage": PERMISSIONS.accountsEdit,
  "crm.client_brief.save": PERMISSIONS.crmManage,
  "crm.client_proposal.save": PERMISSIONS.crmManage,
  "crm.client_campaign.save": PERMISSIONS.crmManage,
  "crm.client_campaign.lifecycle": PERMISSIONS.crmManage,
  // Batch B — POS operations; the same key the route handler requires.
  "order.create": PERMISSIONS.ordersCreate,
  // Issue #933 — attendance is `shifts.self`; closing somebody else's shift is
  // the supervisory `shifts.manage`, not `team.manage` (credential admin).
  "shift.start": PERMISSIONS.shiftsSelf,
  "shift.end": PERMISSIONS.shiftsSelf,
  "shift.close": PERMISSIONS.shiftsManage,
  // Batch C — same key as the route gates. Categories/items follow the menu
  // designer (menu.edit); barcode assignment follows the barcode screen
  // (inventory.uniforms → inventory.manage on the route) — permissions.ts
  // comment block at inventoryManage is the authority here.
  "menu.category.create": PERMISSIONS.menuEdit,
  "menu.category.update": PERMISSIONS.menuEdit,
  "menu.item.update": PERMISSIONS.menuEdit,
  // Route /api/inventory/barcodes POST gates on inventory.adjust.
  "barcode.assign": PERMISSIONS.inventoryAdjust,
};

export function aiToolPermission(name: string): Permission | null {
  return AI_TOOL_PERMISSION_MAP[name] ?? null;
}

export function aiActionPermission(type: ActionType): Permission | null {
  return AI_ACTION_PERMISSION_MAP[type] ?? null;
}

export function canUseAiTool(name: string, permissions: ReadonlySet<Permission>): boolean {
  // External MCP tools (#1473) are built per tenant, so they cannot have a static
  // entry in the map. `ai.use` is the floor; whether the *server* is enabled, and
  // whether the tool is in its allowlist, is decided by the dispatcher against the
  // database — the capability registry must not become the only check.
  if (name.startsWith("mcp_") && name.includes("__")) return permissions.has(PERMISSIONS.aiUse);
  const required = aiToolPermission(name);
  // The canonical authorization is industry-specific. The executor requires
  // orders.view for services, and inventory.view for physical catalogues.
  if ((name === "list_products" || name === "get_product" || name === "get_catalogue_summary") &&
      permissions.has(PERMISSIONS.ordersView)) return true;
  // #1724 — payroll overtime is recorded at business scope, not per branch.
  if (name === "get_payroll_summary" && !permissions.has(PERMISSIONS.reportsBusinessWide)) return false;
  // The canonical near-expiry report requires reports.view in addition to
  // the existing inventory.view gate for reading batches.
  if (name === "get_near_expiry_items" && !permissions.has(PERMISSIONS.reportsView)) return false;
  return required !== null && permissions.has(required);
}

export function allowedAiActions(
  actionTypes: readonly ActionType[],
  permissions: ReadonlySet<Permission>,
): ActionType[] {
  return actionTypes.filter((type) => {
    const required = aiActionPermission(type);
    return required !== null && permissions.has(required);
  });
}

/**
 * Remove domain tools before the request reaches the provider. `propose_action`
 * and `request_input` are protocol tools and are retained here; action enum
 * filtering happens in `runAgentTurn` using AI_ACTION_PERMISSION_MAP.
 */
export function filterAiToolsByPermissions(
  tools: readonly OpenAiTool[],
  permissions: ReadonlySet<Permission>,
): OpenAiTool[] {
  return tools.filter((tool) => {
    const name = tool.function.name;
    if (name === "propose_action" || name === "request_input" || name === "propose_setup_fields") return true;
    return canUseAiTool(name, permissions);
  });
}

/** A small, serializable summary for diagnostics and UI capability payloads. */
export function aiCapabilitySnapshot(permissions: ReadonlySet<Permission>) {
  return {
    canUse: permissions.has(PERMISSIONS.aiUse),
    canManage: permissions.has(PERMISSIONS.aiManage),
    canManageAutomations: permissions.has(PERMISSIONS.aiAutomationsManage),
    canViewUsage: permissions.has(PERMISSIONS.aiUsageView),
  };
}
