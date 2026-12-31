/**
 * Phase 17 — per-tenant export/restore needs the same "every tenant table"
 * enumeration `integration/tenant-isolation.integration.test.ts` needs for its
 * RLS coverage check, plus a safe INSERT order (a table must follow every
 * table its foreign keys point to). `EXEMPT_TABLES` lives here as the single
 * copy — that test imports it rather than keeping a second one, so the two
 * can't drift apart the way they did before (migration 0130 updated the
 * test's list but not this one, so a tenant export silently included global
 * billing catalogue rows and a restore of it collided with the same rows the
 * migration itself seeds).
 */
import { query } from "./db";

/**
 * Tables omitted from per-tenant exports/restores (migration 0021 + platform
 * additions). Some platform-owned tables keep `business_id` for attribution
 * and are separately protected by RLS.
 */
export const EXEMPT_TABLES = new Set([
  "schema_migrations",
  // Demo credentials and lifecycle state are platform-owned, with forced RLS.
  "platform_demo_sessions",
  "feature_flags",
  // Migration 0128 — app availability's global half. Same reasoning as
  // feature_flags: a catalogue of deployment-wide states with no business_id.
  // Its per-business counterpart, business_app_availability, is deliberately
  // absent from this list and is RLS-protected like every other tenant table.
  "app_availability",
  // Migration 0216 — multicurrency's global half (issue #863). Same shape as
  // app_availability: a deployment-wide catalogue (ISO code, name, symbol,
  // minor-unit precision) every business reads, with no business_id column —
  // the tenant halves (business_currencies, exchange_rates and the rest) are
  // RLS-protected like every other table and stay in the export.
  "currencies",
  // Migration 0228 — issue #984's global half. Same shape as currencies: a
  // deployment-wide signed repair-recipe catalogue every business reads, with
  // no business_id column. It carries no tenant data and no secrets (recipe
  // definitions only; execution authority comes from the ticket-bound run
  // chain), and writes are platform-capability enforced at the API layer —
  // the tenant half, support_repair_runs, is RLS-protected and stays in the
  // export.
  "support_repair_catalog",
  // Issue #1041 — the service activation layer's global halves, same shape as
  // app_availability and currencies: a deployment-wide tariff catalogue and a
  // deployment-wide retention policy, neither with a business_id. Their tenant
  // halves (activations, intervals, charges, wizard state, overrides, purge
  // queue and journal) are RLS-protected and stay in the tenant export.
  "service_price_schedules",
  "service_retention_policies",
  "platform_admins",
  // Platform-owned audit history stays out of tenant exports. Its optional
  // business_id is attribution only; migration 0228 applies FORCE RLS with the
  // standard tenant_isolation policy, while platform reads use the bypass.
  "platform_audit_log",
  // Phase 24 — Login lockout for password, platform and directory realms. The attempt
  // happens before any business is known, so it has no business_id. It belongs to
  // the login identity across the platform.
  "auth_login_attempts",
  "auth_password_resets",
  "auth_admin_sessions",
  "mfa_enrolments",
  // `mfa_challenges` is deliberately NOT here any more. It used to be exempt on
  // the reasoning that a login challenge exists before any business is known,
  // but migration 0215 gave the row `business_id` and `destination` (a member's
  // phone number) so a phone-OTP code could be bound to the tenant it was
  // issued for. That made it tenant data, and an exempt table is readable from
  // any tenant-scoped connection — so business A could reach business B's
  // challenge rows. Migration 0216 gives it the standard tenant policy
  // instead. The platform realms leave `business_id` NULL and are reached only
  // through `withoutTenantScope("platform", …)`, which bypasses the policy, so
  // they are unaffected; the `employee_phone` realm reads under
  // `withTenant(businessId, …)`, where the row's business is the one checked.
  "mfa_recovery_codes",
  "mfa_grace_periods",
  "platform_sms_config",
  // Phase 24 Wave 5 — the durable rate-limit counter (migration 0074). Its
  // keys are IP addresses and hashed bearer tokens, counted before any
  // business is known: the login bucket exists precisely for requests that
  // have no session yet, so there is no business_id to scope by. The row is a
  // key, a count and a window start — no tenant data at all.
  "rate_limits",
  // Migration 0176 retired the 0034 `plans` limits catalogue into
  // `billing_plans` (one plan domain: limits + pricing + lifecycle). The
  // exempt entry for `plans` is gone with the table; `billing_plans` (below)
  // remains the one exempt plan catalogue.
  // Migration 0187 — deployment-wide Desktop release catalogue. Installer
  // storage credentials are deliberately absent; per-device runtime/update
  // telemetry lives in RLS-protected site_device_* tables.
  "platform_releases",
  // Migration 0227 — deployment-wide Desktop update policy defaults (singleton,
  // no business_id). Per-business/location/device layers are RLS-protected in
  // business_desktop_update_policies.
  "platform_desktop_update_policy",
  // Migration 0190 — this database's hybrid-logical-clock node id and floor.
  // A singleton describing the install, not any business: every business on
  // it stamps edits with the same node.
  "sync_hlc_state",
  // Phase J dropped the legacy AI credit catalogues (ai_credit_packages,
  // ai_subscription_plans) with the rest of the Phase 18 billing schema
  // (migration 0164); the singleton provider config platform_ai_gateway is
  // listed below on its own.
  // Phase 35 — one deployment-wide VAPID key pair for Web Push (migration
  // 0102). Same shape as platform_ai_gateway: a singleton with no business_id,
  // and rotating it would invalidate every business's registered devices at
  // once, which is exactly why it is not per-tenant. The five notification_*
  // tables that DO carry business data are deliberately not in this list.
  "platform_push_config",
  // Phase 35 — platform-wide prompt-fragment overrides for the assistant
  // (migration 0112). Same shape: no business_id / location_id column,
  // nothing to scope by.
  "ai_prompt_templates",
  // Knowledge base (migration 0117): the super-admin-maintained learning page
  // (a URL) per dashboard section.
  "knowledge_base_entries",
  // Phase 37 & Phase 39 — deployment-wide LLM gateway settings.
  "platform_ai_gateway",
  // Platform billing (migration 0130) — global catalogues/config with no
  // business_id, same shape as feature_flags/plans: the gateway config
  // singleton, the credit-package catalogue and the plan-builder tables.
  // Every business-owned billing table (business_wallets, wallet_ledger,
  // billing_payments, business_entitlements, feature_usage) is RLS-protected
  // and deliberately NOT listed here.
  "platform_payment_config",
  "credit_packages",
  "billing_plans",
  "billing_plan_features",
  // Issue #812 — the Superadmin AI control plane's global half. `platform_ai_modes`
  // (runtime mode → LiteLLM alias), `ai_prompt_versions` (the one published
  // prompt store) and `ai_system_agents` (system-wide agents) are deployment-wide
  // catalogues with no business_id, exactly like `ai_prompt_templates` above:
  // a platform admin owns them and every business reads the same published rows.
  // Their tenant-facing counterparts are deliberately absent from this list —
  // `ai_agent_assignments` (business-scoped), `ai_memory`, `ai_research_runs`
  // and `ai_research_sources` are RLS-protected like every other tenant table.
  "platform_ai_modes",
  "ai_prompt_versions",
  "ai_system_agents",
  // Migration 0177 — commercial catalogues with no business_id. Tenant
  // tables (usage events, ratings, rollups, spend policy, vendor cost,
  // adjustments, entitlement projections) are FORCE RLS and stay out of
  // this set.
  "billing_meters",
  "billing_plan_meter_allowances",
  "billing_price_versions",
  // Migration 0304 — the coupon catalogue. Deployment-wide codes with no
  // business_id, like the plan catalogue above. The tenant halves
  // (billing_quotes, billing_coupon_redemptions) are FORCE RLS and stay in
  // the export.
  "billing_coupons",
  // Migration 0309 — the resolver's global catalogues (ESH-193): reviewed
  // policy versions, approved plan benefits and the published prepaid service
  // term offers. None carries a business_id, like billing_plans. Their tenant
  // halves (business_commercial_policies, business_service_terms) are FORCE RLS
  // and stay in the export.
  "billing_policy_versions",
  "billing_plan_benefits",
  "service_term_offers",
  "billing_invoice_counters",
  "billing_commercial_settings",
  "billing_service_credentials",
  "billing_service_nonces",
  "billing_service_replays",
  // Migration 0257 — credit lease settings and the offline meter registry
  // (issue #998). Global catalogues with no business_id, like billing_meters.
  "credit_lease_defaults",
  "credit_lease_plan_overrides",
  "credit_offline_meters",
  // Phase 37 (SMS/email marketing) — the platform's own message config
  // (singleton, credentials encrypted at rest) and its global credit-package
  // catalogue: neither carries a business_id, the same shape as
  // platform_ai_gateway. Every business-owned messaging
  // table (message_business_billing, message_credit_ledger,
  // message_top_up_requests, message_templates, message_campaigns,
  // message_recipients, message_outbox) is RLS-protected in its migration and
  // deliberately NOT listed here.
  "platform_message_config",
  "message_credit_packages",
  // Migration 0131 — the in-product knowledge base (categories, tags, articles
  // and the article↔tag join). Platform-maintained content in exactly the
  // shape of knowledge_base_entries: the same category tree and the same
  // published articles teach every business, so there is no business_id to
  // scope by. Written only through /api/platform/knowledge/*; tenant routes
  // read published rows through /api/knowledge/*.
  // Migration 0138 — the website-service plan catalogue («مدیریت وب‌سایت»).
  // The same shape as billing_plans: one deployment-wide price list the
  // super-admin maintains, with no business_id to scope by. Its two tenant
  // counterparts (website_service_subscriptions, website_service_charges) and
  // the wizard state (website_setup) are RLS-protected in that migration and
  // deliberately NOT listed here.
  "website_service_plans",
  "knowledge_categories",
  "knowledge_tags",
  "knowledge_articles",
  "knowledge_article_tags",
  // Migration 0288 — the authored guided-tour catalogue (issue #972), the same
  // shape again: one published set of tours teaches every business, so there is
  // no business_id to scope by. Member progress is NOT here: it is per member
  // and per business in tour_member_progress (migration 0259), which is
  // RLS-protected and deliberately absent from this list.
  "knowledge_tours",
  "knowledge_tour_revisions",
  // Migration 0352 — persisted Superadmin Template Studio governance over the
  // canonical playbook catalogue (issue #1590). Deployment-wide platform
  // rows with no business_id; writes are `/api/platform/template-studio/*`
  // only and tenant galleries read the validated live published revision.
  "playbook_templates",
  "playbook_template_revisions",
  // Migration 0132 — the super-admin console's whole-system backup: its config,
  // its run history, the hashed tokens that let another server pull artifacts,
  // the peers this install may restore from, and the restore log. All of it
  // belongs to the *deployment*, not to a tenant — no business_id to scope by,
  // and a business must never read (let alone prune) the platform's backup
  // history. The tenant export skips them for the same reason it skips
  // platform_payment_config: they are not that business's rows.
  "platform_backup_config",
  "platform_backup_runs",
  "platform_backup_tokens",
  "platform_backup_peers",
  "platform_restore_runs",
  // Migration 0139 — the console's CMS control plane: the eshobe-cms address and
  // its `role: "platform"` key (encrypted), the mirror of every site on that
  // deployment, and the log of every sync in either direction. The CMS mirror
  // carries business_id for attribution and migration 0228 protects those rows
  // with FORCE RLS; platform console/sync work uses the documented bypass. These
  // platform-owned rows are still omitted from tenant exports. The per-business
  // connection table (eshobe_cms_connections, migration 0122) remains separately
  // RLS-protected and is deliberately NOT in this list.
  "platform_cms_config",
  "platform_cms_sites",
  "platform_cms_sync_runs",
  // Migration 0149 — the deployment-wide media/object-storage connection and
  // its storage price policy: one S3 bucket (Parspack et al.) every tenant's
  // media lands in, isolated by per-business key prefixes rather than
  // per-tenant buckets. Same shape as platform_backup_config: no business_id,
  // and a tenant must never read the credential that opens every business's
  // files. The three tenant tables (media_folders, media_assets,
  // media_usage_charges) are RLS-protected in that migration and deliberately
  // NOT listed here.
  "platform_media_config",
  "platform_media_migrations",
  "platform_media_orphan_scans",
  // Issue #883 wave 3 — the SUPERADMIN console's MCP credentials (/`pospmcp_`
  // tokens): console-side authority over the whole deployment, hashed at rest,
  // keyed on platform_admins rather than any business. Carrying no
  // business_id is the point of the design — this platform-only table must
  // never be reachable through a tenant connection.
  // Its tenant counterpart (mcp_connections) IS RLS-protected.
  "platform_mcp_connections",
  // Migration 0258 — the console realm's OAuth stores (registered clients,
  // single-use authorization codes, access/refresh token hashes). Same reasoning
  // as platform_mcp_connections: keyed on platform_admins, no business_id, never
  // reachable through a tenant connection. The tenant counterparts
  // (mcp_oauth_clients/codes/tokens) ARE RLS-protected.
  "platform_mcp_oauth_clients",
  "platform_mcp_oauth_codes",
  "platform_mcp_oauth_tokens",
  // Issue #902 — the managed-SMS service's platform tables. Every one of them is
  // `platform_only` under FORCE RLS (no tenant policy at all), so a tenant
  // connection reads nothing from them; but a per-tenant export runs its
  // `SELECT *` as the owner, and an owner is exactly what FORCE RLS stops only
  // for non-superusers. On a superuser connection these rows therefore *were*
  // exported, and migration 0264's seeded library made a restore collide on its
  // own keys — the drift this list exists to prevent (see the header: 0130 did
  // the same thing with the billing catalogue).
  //
  //   * `kavenegar_account_credentials` — the encrypted child API key. Never in
  //     an export, by §0's own rule: a credential is not tenant data, and
  //     ciphertext is meaningless on any install without this business's key.
  //   * `kavenegar_retail_price_versions` / `_slabs` / `_overrides` (§4) — the
  //     platform's commercial policy: the markup a business is charged. Its
  //     exception rows target a business through `scope_business_id`, which is a
  //     targeting key, not a tenant column.
  //   * `kavenegar_service_alerts` (§3) — the operator's attention ledger. It
  //     names a business at most as the *subject* of an internal condition.
  //   * `kavenegar_master_templates` (§5) — the platform's approved message
  //     library, with its trade/plan rules and its own seeded rows.
  //
  // The tenant halves of the same feature (kavenegar_business_accounts,
  // _provisioning_jobs, _credit_transfers, _lookup_templates,
  // _reconciliation_runs) are RLS-protected and stay in the export.
  "kavenegar_account_credentials",
  "kavenegar_master_templates",
  "kavenegar_retail_price_overrides",
  "kavenegar_retail_price_slabs",
  "kavenegar_retail_price_versions",
  "kavenegar_service_alerts",
  // Issue #903 — the managed tenant-backup service's platform half. Same shape
  // as the managed-SMS fleet above: `platform_only` under FORCE RLS, so no
  // tenant connection reads them, but an export's `SELECT *` as the owner would.
  //
  //   * `platform_tenant_backup_service` — the fleet policy singleton every
  //     business's cadence and retention ceiling are derived from.
  //   * `backup_key_versions` — the platform's key custody: each business's
  //     artifact secret **wrapped** under the platform KEK. Ciphertext, but
  //     nobody else's export has any business carrying the material that wraps
  //     it, and §0's rule (a credential is not tenant data) covers it too.
  //   * `tenant_backup_business_policy` — the Superadmin override of that
  //     policy. A business is subject to it and must never read or infer it,
  //     which is why its ownership column is `subject_business_id`, not
  //     `business_id` (the convention `backup_key_versions` and
  //     `kavenegar_service_alerts` already use).
  //   * `tenant_backup_restore_approvals` — the named, expiring, single-use
  //     consent for one destructive restore, same `subject_business_id` shape.
  //
  // The tenant halves (tenant_backup_artifacts, _drills, _restore_jobs,
  // _site_heartbeat, _storage_samples, _upload_sessions, _upload_queue) are
  // RLS-protected and stay in the export.
  "platform_tenant_backup_service",
  // Migration 0303 — global identity with no business_id: the one-live-token
  // email proofs and the append-only identity-PII audit. Membership rows stay
  // in `users`, which remains tenant-protected and exported.
  "platform_email_verifications",
  "platform_identity_events",
  // Migration 0312 — a phone-first signup proof in flight (#1385). It exists
  // before any identity or business does, so it has no `business_id`; it is
  // `platform_only` under FORCE RLS and must never ride in a tenant export.
  "platform_signup_requests",
  // Migration 0320 — issue #1388's runtime registration control (a singleton
  // with no tenant column) and its facts-only funnel ledger, whose optional
  // business attribution is scoped like platform_audit_log. Neither is part of
  // a tenant export.
  "platform_signup_settings",
  "platform_signup_events",
  // Migration 0341 — issue #1578's per-business-type visibility for public
  // signup. A type is offered to everybody or to nobody; the table has no
  // tenant column, is `platform_only` under FORCE RLS, and never rides in a
  // tenant export. Absence of a row means visible.
  "platform_signup_industry_visibility",
  // Migration 0316 — the short onboarding draft (#1387). Keyed on the global
  // person before a business exists, so it has no tenant column; a draft is the
  // person's own progress and must not appear in any tenant export.
  "platform_onboarding_drafts",
  "backup_key_versions",
  "tenant_backup_business_policy",
  "tenant_backup_restore_approvals",
  // Migration 0280 — the per-plan half of that policy: schedule, retention,
  // capacity, alert thresholds and DR objectives keyed by `billing_plans.key`.
  // A global catalogue row like `billing_plans` itself (no business_id at all),
  // `platform_only` under FORCE RLS. A business is *subject* to its plan's
  // policy; the plan row is never tenant data and never rides in an export.
  "tenant_backup_plan_policy",
  // Issue #902 §9 item 3 — the supplier's statement and what we paid against it.
  // `billing_supplier_invoices` is the wholesale half of billing: a provider's
  // name, what it charged us, and the margin between that and the retail price a
  // business sees. DoD #3 keeps every one of those off a tenant surface, so the
  // table is `platform_only` under FORCE RLS — and, for the same reason as the
  // retail catalogue above, it must not ride along in a tenant export either.
  "billing_supplier_invoices",
]);

export interface ForeignKeyEdge {
  table: string;
  column: string;
  foreignTable: string;
}

/** Every live base table in the public schema, in no particular order. */
export async function listAllTables(): Promise<string[]> {
  const { rows } = await query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      WHERE c.relkind = 'r'
      ORDER BY c.relname`,
  );
  return rows.map((r) => r.relname);
}

/** Every table that carries tenant data — everything except EXEMPT_TABLES. */
export async function listTenantTables(): Promise<string[]> {
  const all = await listAllTables();
  return all.filter((name) => !EXEMPT_TABLES.has(name));
}

/**
 * Every foreign key in the public schema, as (table, column) -> foreignTable
 * triples. Reads pg_constraint/pg_class directly rather than
 * information_schema.constraint_column_usage — that view hides rows the
 * current role lacks certain privileges on (it's designed for introspecting
 * your *own* objects), which silently drops edges when queried as the
 * unprivileged app role rather than the table owner. pg_catalog carries no
 * such filtering, the same reason tenant-isolation.integration.test.ts reads
 * pg_policy/pg_class directly instead of an information_schema equivalent.
 */
export async function listForeignKeys(): Promise<ForeignKeyEdge[]> {
  const { rows } = await query<{ table_name: string; column_name: string; foreign_table_name: string }>(
    `SELECT tc.relname AS table_name, a.attname AS column_name, fc.relname AS foreign_table_name
       FROM pg_constraint c
       JOIN pg_class tc ON tc.oid = c.conrelid
       JOIN pg_class fc ON fc.oid = c.confrelid
       JOIN pg_namespace n ON n.oid = tc.relnamespace AND n.nspname = 'public'
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f'`,
  );
  return rows.map((r) => ({ table: r.table_name, column: r.column_name, foreignTable: r.foreign_table_name }));
}

/**
 * Topologically sorts `tables` so every table appears after every other
 * table (within `tables`) that its foreign keys point to — a safe order to
 * INSERT rows in without hitting a dangling FK. Self-referencing edges
 * (a table pointing at itself, e.g. accounts.parent_id) are ignored here;
 * see `sortRowsByParent` for ordering rows *within* such a table. Falls back
 * to appending anything left over (a genuine cross-table cycle, which
 * doesn't exist in this schema today) rather than looping forever.
 */
export function topoSortTables(tables: string[], edges: ForeignKeyEdge[]): string[] {
  const tableSet = new Set(tables);
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]));
  for (const edge of edges) {
    if (edge.table === edge.foreignTable) continue; // self-reference — row-level concern, not table-level
    if (tableSet.has(edge.table) && tableSet.has(edge.foreignTable)) {
      deps.get(edge.table)!.add(edge.foreignTable);
    }
  }

  const emitted = new Set<string>();
  const visiting = new Set<string>();
  const order: string[] = [];

  function visit(table: string) {
    if (emitted.has(table) || visiting.has(table)) return;
    visiting.add(table);
    for (const dep of deps.get(table) ?? []) visit(dep);
    visiting.delete(table);
    emitted.add(table);
    order.push(table);
  }

  for (const table of tables) visit(table);
  return order;
}

/** listTenantTables() + listForeignKeys(), sorted into a safe INSERT order. */
export async function tenantTablesInDependencyOrder(): Promise<string[]> {
  const [tables, edges] = await Promise.all([listTenantTables(), listForeignKeys()]);
  return topoSortTables(tables, edges);
}

/**
 * Sorts `rows` so a row never precedes the row its `parentKey` points to
 * (e.g. accounts.parent_id) — the row-level counterpart to `topoSortTables`
 * for a self-referencing table. Safe against cycles (shouldn't occur, but a
 * "visiting" guard means a malformed one degrades to insertion order instead
 * of an infinite loop).
 */
export function sortRowsByParent<T extends Record<string, unknown>>(
  rows: T[],
  idKey: string,
  parentKey: string,
): T[] {
  const byId = new Map(rows.map((r) => [r[idKey], r]));
  const emitted = new Set<unknown>();
  const visiting = new Set<unknown>();
  const out: T[] = [];

  function emit(row: T) {
    const id = row[idKey];
    if (emitted.has(id) || visiting.has(id)) return;
    visiting.add(id);
    const parent = row[parentKey];
    if (parent !== null && parent !== undefined && byId.has(parent)) {
      emit(byId.get(parent)!);
    }
    visiting.delete(id);
    emitted.add(id);
    out.push(row);
  }

  for (const row of rows) emit(row);
  return out;
}

/** Self-referencing FK columns among `tables` (table -> its own parent-pointer column), from listForeignKeys(). */
export function selfReferencingColumns(edges: ForeignKeyEdge[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const edge of edges) {
    if (edge.table === edge.foreignTable) out.set(edge.table, edge.column);
  }
  return out;
}
