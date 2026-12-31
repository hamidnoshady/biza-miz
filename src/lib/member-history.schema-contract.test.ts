/**
 * Issue #1007 — the completeness contract for the hard-delete history sweep.
 *
 * The code review on this branch found that a member whose only business
 * activity was booking a reservation passed the gate: `POST /api/reservations`
 * stores the member in `reservations.created_by` and writes no `audit_log`
 * row, and the FK is `ON DELETE SET NULL` — so the hard delete would have
 * silently erased who booked it. The same shape (author attribution to
 * `users(id)`, `ON DELETE SET NULL`/`CASCADE`, no audit row) exists wherever a
 * business operation records who did it: purchases, stock movements, expenses,
 * returns, transfers, closings, cheques, the vertical modules' documents. The
 * fix gates them from the catalogues in `member-history.ts` (the
 * `reservations` and `records` flags), and this test pins the sweep so it can
 * never silently regress.
 *
 * The rule: every column in `migrations/` that references `users(id)` or
 * `platform_users(id)` must be in exactly one bucket —
 *
 *   1. `FLAGGED_ATTRIBUTIONS` — probed by the six hand-written tests in
 *      `team-service.ts` (`memberHistorySql`);
 *   2. the catalogues — probed by the two generated sweeps in
 *      `member-history.ts`;
 *   3. `UNCHECKED_ATTRIBUTIONS` — deliberately not probed, with a stated
 *      reason (account identity, sign-in security, personal UI, platform
 *      billing, tooling, standing configuration, plain assignments).
 *
 * A migration that adds an attribution column without classifying it fails
 * here — that is the point: the sweep is a decision, and unclassified
 * attribution is where the reservation hole came from.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MEMBER_HISTORY_RECORD_ATTRIBUTIONS,
  MEMBER_HISTORY_RESERVATION_ATTRIBUTIONS,
  type MemberHistoryFlags,
} from "./member-history";

const MIGRATIONS_DIR = join(__dirname, "..", "..", "migrations");

/**
 * The attribution columns the six hand-written tests in `team-service.ts`
 * (`memberHistorySql`) already probe, and the flag each feeds.
 */
const FLAGGED_ATTRIBUTIONS: Record<string, keyof MemberHistoryFlags> = {

  'orders.opened_by': 'orders',
  'orders.closed_by': 'orders',
  'payments.received_by': 'orders',
  'employee_shifts.closed_by': 'shifts',
  'journal_entries.created_by': 'journal',
  'payroll_runs.created_by': 'payroll',
  'payroll_run_lines.user_id': 'payroll',
  'payroll_payslips.user_id': 'payroll',
  'payroll_run_allocations.user_id': 'payroll',
  'payroll_advances.user_id': 'payroll',
  'payroll_advances.created_by': 'payroll',
  'payroll_advances.voided_by': 'payroll',
  'audit_log.user_id': 'audit',
  'parties.employee_user_id': 'file',

};

/**
 * Deliberately not probed — a member delete must not be blocked by these. The
 * map is a decision record: every entry is a real attribution column, and the
 * value says why it is safe to let its foreign key do its
 * `ON DELETE SET NULL`/`CASCADE` work.
 */
const UNCHECKED_ATTRIBUTIONS: Record<string, string> = {
  'platform_email_verifications.platform_user_id': 'sign-in security (email proof token)',
  'platform_identity_events.platform_user_id': 'identity PII audit',
  'platform_identity_events.actor_platform_user_id': 'identity PII audit',
  'platform_signup_requests.platform_user_id':
    'pending signup proof; the resolved identity is not member history',
  'platform_onboarding_drafts.platform_user_id':
    'short onboarding progress for a person who has no tenant yet; not member history',
  'platform_onboarding_drafts.provisioned_user_id':
    'the membership this draft created once; the membership row itself is the member history',
  'platform_signup_events.platform_user_id':
    'signup funnel fact for issue #1388 — ids and counters only, not member history',

  'accounting_dimension_settings.updated_by': 'dimension config',
  // Issue #1323 — recurring journal voucher templates. A template is a
  // scheduling rule, not a financial record: deleting a member nulls the
  // attribution and leaves the template, its versions and its occurrence
  // history intact (the drafts and posted entries it produced are separate,
  // already-classified records).
  'recurring_journal_templates.owner_user_id': 'recurring voucher template setup',
  'recurring_journal_templates.created_by': 'recurring voucher template setup',
  'recurring_journal_template_versions.actor_user_id': 'recurring voucher template history',
  'recurring_journal_occurrence_events.actor_user_id': 'recurring voucher scheduler audit',
  // Issue #1321 — schedule metadata and audit events survive member removal;
  // posted journal entries are separate records and already gated above.
  'period_adjustment_schedules.owner_user_id': 'period-end adjustment schedule ownership',
  'period_adjustment_schedules.created_by': 'period-end adjustment schedule setup',
  'period_adjustment_events.actor_user_id': 'period-end adjustment audit; the action and details survive actor removal',
  'aec_project_profiles.project_manager_user_id': 'project staffing assignment',
  // GH #1567 6B — who is working a production stage now. A live assignment,
  // not history: the append-only item_production_order_actions log keeps the
  // actor of every stage report, so SET NULL on member delete loses nothing.
  'item_production_order_stages.assignee_user_id': 'production stage assignment',
  'ai_automations.authorized_by': 'AI automation setup',
  'ai_automations.created_by': 'AI automation setup',
  'ai_autopilot_activity_seen.user_id': 'AI read-state',
  'ai_autopilot_settings.authorized_by': 'AI autopilot setup',
  'ai_coworker_jobs.authorized_by': 'AI job setup',
  'ai_coworker_jobs.created_by': 'AI job setup',
  'ai_credit_ledger.created_by_user_id': 'platform AI credits',
  'ai_custom_agents.created_by': 'AI agent setup',
  'ai_project_tasks.assignee_user_id': 'workspace collab module',
  'ai_projects.owner_user_id': 'workspace collab module',
  'ai_wallet_settlements.created_by_user_id': 'platform AI billing',
  'api_keys.created_by': 'platform API credentials',
  'auth_password_resets.membership_id': 'account security lifecycle',
  'billing_payments.created_by_user_id': 'platform billing',
  // ESH-193 — the resolver's two attribution columns. Both name the global
  // person who made a commercial decision; the financial record is the wallet
  // ledger row, so a member delete must not be blocked by either.
  'business_commercial_policies.enrolled_by': 'commercial policy enrolment decision',
  'business_service_terms.purchased_by': 'prepaid service term purchase attribution',
  'business_day_closures.reopened_by': 'business-day window state; the close/reopen itself is in audit_log and shift authorship is flagged on employee_shifts',
  'business_service_wizard_state.updated_by':
    'service setup wizard authorship; the activation itself is audited in service_activation_events and the platform audit log',
  'bug_reports.user_id': 'account support channel',
  'commission_rules.employee_id': 'commission config',
  'crm_activities.assignee_user_id': 'activity assignment',
  // Issue #1590 playbooks: attribution on a non-financial playbook record; member delete nulls it.
  'playbook_instances.initiator_user_id': 'playbook launch attribution (non-financial)',
  'playbook_instances.approver_user_id': 'playbook approval attribution (non-financial)',
  'playbook_preferences.user_id': 'per-member UI preference row; member delete removes it (cascade)',
  'crm_audit_events.actor_user_id': 'module audit log (business audit lives in audit_log)',
  'crm_cases.assignee_user_id': 'case assignment',
  'crm_deals.owner_user_id': 'deal ownership assignment',
  'crm_leads.owner_user_id': 'lead ownership assignment',
  'crm_saved_views.owner_user_id': 'personal UI layout',
  'dashboard_widgets.user_id': 'personal UI layout',
  'data_export_jobs.created_by': 'data-transfer tooling',
  'data_export_templates.created_by': 'data-transfer tooling',
  'data_import_jobs.created_by': 'data-transfer tooling',
  'data_mapping_templates.created_by': 'data-transfer tooling',
  'data_scheduled_exports.created_by': 'data-transfer tooling',
  'desktop_login_codes.user_id': 'sign-in security',
  // Issue #1115 §A.3 — browser enrollment: the approving member is a device
  // decision on the pairing/credential plane, like desktop_login_codes above,
  // not an authored business record that must keep its name after a delete.
  'desktop_enrollment_requests.approved_by': 'device enrollment decision',
  'employees.id': 'employee identity row is the membership identity (0042)',
  'financial_accounts.archived_by': 'financial account configuration (movement lives in financial_transfers)',
  'financial_accounts.created_by': 'financial account configuration (movement lives in financial_transfers)',
  'financial_accounts.updated_by': 'financial account configuration (movement lives in financial_transfers)',
  'floor_sections.assigned_waiter_id': 'floor assignment config',
  'growth_campaign_versions.created_by': 'campaign builder draft authorship; every change is also written to audit_log',
  'growth_campaigns.created_by': 'campaign builder draft authorship; every change is also written to audit_log',
  // Issue #901 — the cashback ledger's actors. Approving a campaign and paying
  // a reward out are audited acts (audit_log / the immutable reward events),
  // not authored business records that must keep a member's name after delete.
  'growth_campaigns.approved_by': 'campaign approval decision; the act is written to audit_log and the locked version',
  'growth_reward_events.actor_id': 'reward ledger event actor; the event itself is immutable and carries the act',
  'growth_reward_redemptions.created_by': 'reward payout actor; the redemption row and its journal entry are the record',
  'growth_settings.updated_by': 'feature settings',
  'holoo_connection_settings.direct_sql_armed_by': 'integration setup',
  'holoo_import_runs.created_by': 'integration tooling',
  'iam_commands.actor_user_id': 'IAM control plane log',
  'service_activation_events.actor_user_id':
    'module audit log for service activation/disable/suspension/purge steps (the business-wide audit lives in audit_log)',
  'iam_events.actor_user_id': 'IAM control plane log',
  'impersonation_grants.user_id': 'super-admin impersonation',
  'import_reconciliation_decisions.decided_by': 'import reconciliation tooling; every decision is also written to audit_log',
  'import_reconciliation_rejected_edits.rejected_by': 'import reconciliation tooling; rejected_by_name snapshots the actor and decisions are audited',
  'import_reconciliation_runs.created_by': 'import reconciliation tooling; the run open is also written to audit_log',
  'install_pairing_codes.issued_by': 'installer pairing',
  'integration_connections.created_by': 'integration setup',
  'integration_reconciliations.created_by': 'integration tooling',
  'item_supplier_return_attachments.created_by': 'support-file link metadata; the media asset remains independently owned',
  // Issue #1073 — warehouse-voucher supporting files. As with supplier-return
  // attachments, this is link metadata: the media asset stays independently
  // owned and the document itself is immutable.
  'warehouse_document_attachments.created_by': 'support-file link metadata; the media asset remains independently owned',
  'retail_warehouse_document_attachments.created_by': 'support-file link metadata; the media asset remains independently owned',
  'inventory_item_visual_profiles.created_by': 'inventory view config',
  'invitations.accepted_user_id': 'team invitation lifecycle',
  'invitations.invited_by': 'team invitation lifecycle',
  // Issue #1005 — a recovery invitation belongs to the offboarded membership
  // it restores; lifecycle state, not business work authorship.
  'invitations.recovery_user_id': 'team invitation lifecycle',
  'local_remote_support_sessions.approved_by_user_id': 'account support channel',
  'mcp_connections.authorized_by': 'integration setup',
  'mcp_connections.created_by': 'integration setup',
  'mcp_grant_events.actor_user_id': 'integration grant log',
  'mcp_oauth_codes.user_id': 'integration OAuth',
  'media_assets.created_by': 'media library tooling',
  'media_collection_items.added_by': 'media library tooling',
  'media_collections.created_by': 'media library tooling',
  'media_folders.created_by': 'media library tooling',
  // Issue #1128 §E — the client review round. Three of its four attribution
  // columns are excused here; the fourth, media_review_links.created_by, is
  // catalogued into the sweep instead, because issuing a link hands an external
  // party a door to the tenant's files and that column keeps no name snapshot.
  'media_review_rounds.created_by': 'media library tooling; created_by_name snapshots the author',
  'media_review_round_items.added_by': 'media library tooling; the shape of media_collection_items.added_by',
  'media_review_events.actor_user_id': 'the review trail itself; actor_label is NOT NULL, so the actor outlives the member',
  'message_credit_ledger.created_by_user_id': 'platform messaging credits',
  'native_app_devices.reactivated_by': 'device registry for the account',
  'native_app_devices.revoked_by': 'device registry for the account',
  'native_app_devices.user_id': 'device registry for the account',
  'notification_deliveries.user_id': 'notification delivery log',
  'notification_devices.user_id': 'notification prefs',
  'notification_preferences.user_id': 'notification prefs',
  'notification_recipients.user_id': 'notification prefs',
  'notification_rules.user_id': 'notification prefs',
  'owner_activations.platform_user_id': 'owner activation lifecycle',
  'platform_demo_sessions.platform_user_id': 'temporary demo sign-in binding, removed with its session',
  'owner_activations.user_id': 'owner activation lifecycle',
  'item_stock_counts.assigned_to': 'inventory assignment — count session ownership, not business work authorship',
  'parties.crm_owner_user_id': 'CRM ownership assignment, not work authorship',
  'payroll_component_changes.changed_by': 'payroll config history',
  'payroll_employee_item_changes.changed_by': 'payroll config history',
  'payroll_employee_items.created_by': 'payroll config (member compensation setup goes with the member)',
  'payroll_employee_items.user_id': 'payroll config (member compensation setup goes with the member)',
  'payroll_employee_profiles.user_id': 'payroll config (goes with the member)',
  'payroll_profile_changes.changed_by': 'payroll config history',
  'payroll_profile_changes.user_id': 'payroll config history',
  'payroll_rule_sets.created_by': 'payroll config',
  'personnel_file_drift.user_id': 'personnel-link housekeeping',
  'platform_company_customers.account_owner_user_id': 'platform company workspace',
  'platform_company_handoffs.user_id': 'platform company workspace',
  'platform_company_members.user_id': 'platform company workspace',
  'platform_company_site_credentials.created_by': 'platform company workspace',
  'pos_devices.paired_by': 'device pairing',
  'production_formulas.created_by': 'production formula config',
  'saved_reports.created_by': 'personal saved reports',
  'shift_cashups.closed_by': 'cash-up authorship mirrors employee_shifts.closed_by, which is flagged against the shifts history',
  'shift_cash_movements.created_by': 'shift cash ledger event; the shift itself is flagged and every movement is audited',
  'shift_cashup_adjustments.created_by': 'cash-up correction event; the shift itself is flagged and every correction is audited',
  'shareholder_ownership_policies.updated_by': 'shareholder policy config',
  'support_diagnostic_requests.member_user_id': 'account support channel',
  'support_ticket_messages.user_id': 'account support channel',
  'support_tickets.user_id': 'account support channel',
  'sync_event_dead_letters.resolved_by': 'sync infra housekeeping',
  'table_qr_tokens.created_by': 'printed-QR issuance; the action itself is in audit_log as table.qr_generated',
  'table_qr_tokens.rotated_by': 'printed-QR rotation; audited as table.qr_rotated',
  'table_qr_tokens.revoked_by': 'printed-QR revocation; audited as table.qr_revoked',
  'tax_invoice_profiles.updated_by': 'tax profile config',
  'source_identities.linked_by': 'import reconciliation tooling; the owning run and its decisions are audited',
  'tenant_roles.created_by': 'role configuration',
  // Issue #894 — who connected the channel, not an act the member did on a
  // reservation or a record. The audit trail carries the real attribution.
  'torob_shops.created_by': 'channel connection setup',
  'torob_feed_runs.created_by': 'channel feed build (an operational act, not a record write)',
  // Wave 4's per-product decision: which products a channel publishes is channel
  // configuration, and the audit row says who changed it. The table keeps the
  // decision, not a work record.
  'torob_shop_products.created_by': 'channel publication config',
  'tenant_roles.updated_by': 'role configuration',
  'tour_member_progress.user_id': 'personal learning progress (guided tours)',
  'learning_path_progress.user_id': 'personal learning progress (learning paths)',
  // Issue #972 phase 2 — one row per member and verifier counting business
  // actions the member performed. It is credited by the member's own request
  // and scoped to them; the action itself is attributable where it happened
  // (orders.opened_by, journal_entries.created_by, audit_log, …), and the row
  // cascades away with the member or the business.
  'tour_action_evidence.user_id': 'personal learning evidence (guided tours)',
  'trusted_devices.user_id': 'sign-in security',
  // Issue #1585 — a remembered-login family is a sign-in credential, not a work
  // record: it is written during authentication, names the member (and the
  // global identity) it was issued to, and cascades away with either. What the
  // renewed session then does is attributable where it happens, exactly as with
  // `trusted_devices` above.
  'remembered_login_families.user_id': 'sign-in security',
  'remembered_login_families.platform_user_id': 'sign-in security',
  'telegram_identity_links.platform_user_id': 'global account-link security; not business activity',
  'telegram_link_challenges.platform_user_id': 'short-lived account-link authentication state',
  'user_locations.user_id': 'access grants — removed with the membership',
  'users.platform_user_id': 'identity link the hard delete itself removes',
  'wallet_ledger.created_by_user_id': 'platform billing',
  'workspace_activity.actor_id': 'workspace collab module',
  'workspace_approvals.approver_user_id': 'workspace collab module',
  'workspace_approvals.decided_by': 'workspace collab module',
  'workspace_approvals.requested_by': 'workspace collab module',
  // POS #1461 — the order-change approval queue records who asked and who
  // decided; the same facts live in audit_log and the row is removed with the
  // business, like the workspace approval rows above.
  'order_change_approvals.decided_by': 'order-change approval queue; audit_log holds the same attribution',
  'order_change_approvals.requested_by': 'order-change approval queue; audit_log holds the same attribution',
  'workspace_comments.author_id': 'workspace collab module',
  'workspace_members.user_id': 'workspace module membership',
  'workspace_project_links.created_by': 'workspace collab module',

};

/** Tables scoped to a business only through a parent row that carries it. */
const PARENT_JOIN: Record<string, { table: string; on: string }> = {
  fixed_asset_depreciation_entries: { table: "fixed_assets", on: "fixed_asset_id" },
  fixed_asset_estimate_changes: { table: "fixed_assets", on: "fixed_asset_id" },
  fixed_asset_transfers: { table: "fixed_assets", on: "fixed_asset_id" },
  intangible_asset_amortization_entries: { table: "intangible_assets", on: "intangible_asset_id" },
  intangible_asset_estimate_changes: { table: "intangible_assets", on: "intangible_asset_id" },
  intangible_asset_impairments: { table: "intangible_assets", on: "intangible_asset_id" },
  payroll_run_lines: { table: "payroll_runs", on: "run_id" },
};

// ---------------------------------------------------------------------------
// Deliberately minimal migration parser: it only needs to find attribution
// columns and know which columns each table declares. It mirrors this repo's
// DDL shapes: `CREATE TABLE`/`ALTER TABLE` blocks, column-level
// `uuid REFERENCES users(id)`, table-level `FOREIGN KEY (…) REFERENCES
// users(id)`, and multi-line `ADD COLUMN` statements.

const TYPE_WORD = "(?:uuid|text|timestamptz|bigint|integer|boolean|jsonb|numeric|date)";
const CREATE_RE = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(\w+)"?/i;
const ALTER_RE = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?"?(\w+)"?/i;
const COLUMN_FK_RE = new RegExp(
  String.raw`^\s*(?:ADD\s+(?:COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?)?)?"?(\w+)"?\s+${TYPE_WORD}\b[^;\n]*?\bREFERENCES\s+(?:users|platform_users)\s*\(\s*id\s*\)`,
  "gi",
);
const PLAIN_COLUMN_RE = new RegExp(
  String.raw`^\s*(?:ADD\s+(?:COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?)?)?"?(\w+)"?\s+${TYPE_WORD}\b`,
  "gi",
);
const TABLE_FK_RE = /FOREIGN\s+KEY\s*\(\s*"?(\w+)"?\s*\)\s*REFERENCES\s+(?:users|platform_users)\s*\(\s*id\s*\)/gi;

interface ParsedMigrations {
  /** Every "table.column" attribution, de-duplicated. */
  attributionKeys: string[];
  /** Each table's declared columns (for business-scope resolution). */
  tableColumns: Map<string, Set<string>>;
}

function parseMigrations(): ParsedMigrations {
  const keys = new Set<string>();
  const tableColumns = new Map<string, Set<string>>();
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    let current: string | null = null;
    for (const line of readFileSync(join(MIGRATIONS_DIR, file), "utf8").split("\n")) {
      const tableMatch = line.match(CREATE_RE) ?? line.match(ALTER_RE);
      if (tableMatch) current = tableMatch[1];
      if (current === null) continue;
      for (const fk of line.matchAll(COLUMN_FK_RE)) keys.add(`${current}.${fk[1]}`);
      for (const fk of line.matchAll(TABLE_FK_RE)) keys.add(`${current}.${fk[1]}`);
      for (const col of line.matchAll(PLAIN_COLUMN_RE)) {
        if (!tableColumns.has(current)) tableColumns.set(current, new Set());
        tableColumns.get(current)!.add(col[1]);
      }
    }
  }
  return { attributionKeys: [...keys].sort(), tableColumns };
}

function catalogKeys(): Set<string> {
  const keys = new Set<string>();
  for (const attribution of [
    ...MEMBER_HISTORY_RESERVATION_ATTRIBUTIONS,
    ...MEMBER_HISTORY_RECORD_ATTRIBUTIONS,
  ]) {
    for (const column of attribution.columns) keys.add(`${attribution.table}.${column}`);
  }
  return keys;
}

describe("attribution sweep completeness (issue #1007, code-review P1)", () => {
  const parsed = parseMigrations();

  it("finds the attribution columns, so the sweep is not vacuous", () => {
    expect(parsed.attributionKeys.length).toBeGreaterThanOrEqual(200);
  });

  it("classifies every users/platform_users attribution column", () => {
    const catalog = catalogKeys();
    const unclassified = parsed.attributionKeys.filter(
      (key) =>
        !(key in FLAGGED_ATTRIBUTIONS) &&
        !catalog.has(key) &&
        !(key in UNCHECKED_ATTRIBUTIONS),
    );
    expect(unclassified, "every attribution column must be flagged, catalogued, or excused").toEqual([]);
  });

  it("catalogues only real attribution columns, each with a resolvable business scope", () => {
    for (const attribution of [
      ...MEMBER_HISTORY_RESERVATION_ATTRIBUTIONS,
      ...MEMBER_HISTORY_RECORD_ATTRIBUTIONS,
    ]) {
      for (const column of attribution.columns) {
        expect(
          parsed.attributionKeys,
          `catalog entry ${attribution.table}.${column} must be a real users/platform_users FK`,
        ).toContain(`${attribution.table}.${column}`);
      }
      const columns = parsed.tableColumns.get(attribution.table);
      if (attribution.scope?.kind === "join") {
        const parent = PARENT_JOIN[attribution.table];
        expect(parent, `join scope for ${attribution.table} must be registered in PARENT_JOIN`).toBeDefined();
        expect(parsed.tableColumns.get(parent.table)?.has("business_id"), `${parent.table} must carry business_id`).toBe(true);
        expect(columns?.has(parent.on), `${attribution.table} must have the ${parent.on} join column`).toBe(true);
      } else if (attribution.scope?.kind === "location") {
        expect(columns?.has("location_id"), `${attribution.table} must be branch-scoped (location_id)`).toBe(true);
      } else {
        expect(columns?.has("business_id"), `${attribution.table} must carry business_id`).toBe(true);
      }
    }
  });

  it("the six hand-written flags only cover real attribution columns", () => {
    for (const key of Object.keys(FLAGGED_ATTRIBUTIONS)) {
      expect(parsed.attributionKeys, key).toContain(key);
    }
  });

  it("every UNCHECKED entry is a real attribution column with a reason", () => {
    for (const [key, reason] of Object.entries(UNCHECKED_ATTRIBUTIONS)) {
      expect(parsed.attributionKeys, key).toContain(key);
      expect(reason.trim(), `${key} needs a reason`).not.toBe("");
    }
  });

  it("pins the code-review P1: reservations.created_by is gated", () => {
    const reservations = MEMBER_HISTORY_RESERVATION_ATTRIBUTIONS.find((a) => a.table === "reservations");
    expect(reservations?.columns).toContain("created_by");
  });
});
