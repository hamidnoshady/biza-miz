/**
 * Shared #1118 entry-point, first-contact, webhook-deferral, and outbound
 * publication guards across Data Transfer, Holoo, WooCommerce, and WordPress.
 */

import { query, withTenantTransaction } from "../db";
import { remoteEditFingerprint } from "./field-authority";
import { canPublishOutbound } from "./lifecycle";
import { normalizeEmailKey, normalizePhoneKey, normalizeSkuKey } from "./normalize";
import { isRemoteEditSuppressed } from "./service";
import { duplicateStockConflictForRemote } from "../integrations/product-authority-guard";
import type { ReconciliationDomain, ReconciliationRunStatus } from "./types";

function canonicalFieldValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = (typeof value === "string" ? value : String(value)).trim();
  if (!raw) return "";
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
    const [intPart, decPart] = raw.split(".");
    const cleanDec = decPart ? decPart.replace(/0+$/, "") : "";
    return cleanDec ? `${intPart}.${cleanDec}` : intPart;
  }
  return raw;
}

export interface ActiveRunRef {
  id: string;
  domain: ReconciliationDomain;
  status: ReconciliationRunStatus;
}

/**
 * Any non-terminal reconciliation run on a connection+domain blocks blind
 * mutations and defers overlapping inbound webhooks until reviewed.
 */
export async function findActiveRunForConnection(
  businessId: string,
  connectionId: string,
  domain?: ReconciliationDomain,
): Promise<ActiveRunRef | null> {
  const params: unknown[] = [businessId, connectionId];
  const domainClause = domain ? `AND domain = $3` : "";
  if (domain) params.push(domain);
  const { rows } = await query<{ id: string; domain: ReconciliationDomain; status: ReconciliationRunStatus }>(
    `SELECT id::text AS id, domain, status
       FROM import_reconciliation_runs
      WHERE business_id = $1
        AND connection_id::text = $2
        ${domainClause}
        AND status IN ('discovering', 'staged', 'in_review', 'applying', 'partially_applied', 'stale')
      ORDER BY created_at DESC
      LIMIT 1`,
    params,
  );
  return rows[0] ?? null;
}

/**
 * Checks whether canonical rows already exist in the tenant for a given domain.
 */
export async function hasCanonicalOverlapForDomain(
  businessId: string,
  domain: ReconciliationDomain,
  locationId?: string | null,
): Promise<boolean> {
  if (domain === "product") {
    const { rows } = await query<{ exists: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1 FROM items i
            JOIN locations l ON l.id = i.location_id
           WHERE l.business_id = $1
             AND ($2::uuid IS NULL OR i.location_id = $2::uuid)
         )
         OR EXISTS (
           SELECT 1 FROM menu_items m
            JOIN locations l ON l.id = m.location_id
           WHERE l.business_id = $1
             AND ($2::uuid IS NULL OR m.location_id = $2::uuid)
         )
       ) AS exists`,
      [businessId, locationId ?? null],
    );
    return rows[0]?.exists === true;
  }
  if (domain === "party") {
    const { rows } = await query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM parties
          WHERE business_id = $1 AND merged_into_id IS NULL
       ) AS exists`,
      [businessId],
    );
    return rows[0]?.exists === true;
  }
  if (domain === "inventory") {
    const { rows } = await query<{ exists: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1 FROM item_stock s
            JOIN items i ON i.id = s.item_id
            JOIN locations l ON l.id = i.location_id
           WHERE l.business_id = $1 AND s.quantity <> 0
         )
         OR EXISTS (
           SELECT 1 FROM stock_movements sm
            JOIN locations l ON l.id = sm.location_id
           WHERE l.business_id = $1
         )
       ) AS exists`,
      [businessId],
    );
    return rows[0]?.exists === true;
  }
  const { rows } = await query<{ exists: boolean }>(
    `SELECT (
       EXISTS (
         SELECT 1 FROM orders o
          JOIN locations l ON l.id = o.location_id
         WHERE l.business_id = $1
       )
       OR EXISTS (
         SELECT 1 FROM journal_entries WHERE business_id = $1
       )
     ) AS exists`,
    [businessId],
  );
  return rows[0]?.exists === true;
}

export async function hasCanonicalOverlapForImportEntity(
  businessId: string,
  entityKey: string,
  locationId?: string | null,
): Promise<boolean> {
  if (entityKey === "inventory.items") {
    /*
     * The anbar entity writes `inventory_items` for every trade — a retail
     * business can keep its warehouse catalogue there too. A populated anbar is
     * therefore canonical overlap even when the retail `items` catalogue is
     * still empty, or the import would skip the review it needs.
     */
    const { rows } = await query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM inventory_items ii
           JOIN locations l ON l.id = ii.location_id
          WHERE l.business_id = $1
            AND ($2::uuid IS NULL OR ii.location_id = $2::uuid)
       ) AS exists`,
      [businessId, locationId ?? null],
    );
    if (rows[0]?.exists === true) return true;
    return hasCanonicalOverlapForDomain(businessId, "product", locationId);
  }
  if (entityKey === "pos.products") {
    return hasCanonicalOverlapForDomain(businessId, "product", locationId);
  }
  if (entityKey === "crm.customers" || entityKey === "crm.companies") {
    return hasCanonicalOverlapForDomain(businessId, "party", locationId);
  }
  return false;
}

/**
 * Checks whether a product/customer/order webhook topic should be deferred
 * because an active reconciliation run is open for that connection & domain.
 */
export function webhookTopicDomain(topic: string): ReconciliationDomain | null {
  if (/(?:^|\.)(?:product|catalogue)\.[^.]+$/.test(topic)) return "product";
  if (/(?:^|\.)(?:customer\.[^.]+|customers\.sync_completed)$/.test(topic)) return "party";
  if (/(?:^|\.)(?:(?:order|refund)\.[^.]+|orders\.sync_completed)$/.test(topic)) return "financial_document";
  return null;
}

const DOMAIN_EVENT_PATTERNS: Record<ReconciliationDomain, string[]> = {
  product: ["product.created", "product.updated", "catalogue.sync_completed"],
  party: ["customer.created", "customer.updated", "customers.sync_completed"],
  financial_document: ["order.created", "order.updated", "order.restored", "refund.created", "orders.sync_completed"],
  inventory: [],
};

/**
 * True when the source sent a relevant event after this run's preview was
 * staged. The durable inbox is the source's own version signal: applying a
 * review while a newer product/customer/order event is unread would mean
 * approving a snapshot that is no longer what the source says.
 */
export async function hasNewSourceEventsForRun(run: {
  businessId: string;
  domain: ReconciliationDomain;
  connectionId: string | null;
  stagedAt: string | null;
}): Promise<boolean> {
  if (!run.connectionId || !run.stagedAt) return false;
  const patterns = DOMAIN_EVENT_PATTERNS[run.domain];
  if (patterns.length === 0) return false;
  const { rows } = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2::uuid
          AND created_at > $3::timestamptz
          AND (event_topic = ANY($4::text[]) OR event_topic LIKE ANY($5::text[]))
     ) AS exists`,
    [run.businessId, run.connectionId, run.stagedAt, patterns, patterns.map((topic) => `%.${topic}`)],
  );
  return Boolean(rows[0]?.exists);
}

/** Why a financial webhook is waiting, in a form the queue can show verbatim. */
export type WebhookReconciliationHoldReason =
  | "reconciliation_scope_active"
  | "reconciliation_financial_dependency"
  | "reconciliation_product_dependency"
  | "reconciliation_customer_dependency"
  | "reconciliation_stock_dependency";

export interface WebhookReconciliationHold extends ActiveRunRef {
  reason: WebhookReconciliationHoldReason;
}

interface OrderDependencyLine {
  /** Every remote id the line could resolve through: its variation before its parent. */
  remoteIds: string[];
  /** Normalised SKU keys, for a product run staged before the mapping exists. */
  skuKeys: string[];
}

interface OrderDependencyContext {
  lines: OrderDependencyLine[];
  customerRemoteId: string | null;
  customerPhoneKeys: string[];
  customerEmail: string | null;
}

function orderDependencyContext(
  topic: string,
  payload: Record<string, unknown>,
): OrderDependencyContext | null {
  if (!/(?:^|\.)(?:order|refund)\./.test(topic)) return null;
  const rawLines = Array.isArray(payload.line_items) ? payload.line_items : [];
  const lines: OrderDependencyLine[] = rawLines.map((raw) => {
    const line = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const variationId = Number(line.variation_id ?? 0) || 0;
    const productId = Number(line.product_id ?? 0) || 0;
    const remoteIds = [...new Set(
      [variationId > 0 ? String(variationId) : "", productId > 0 ? String(productId) : ""]
        .filter(Boolean),
    )];
    const sku = normalizeSkuKey(typeof line.sku === "string" ? line.sku : null);
    return { remoteIds, skuKeys: sku ? [`sku:${sku}`] : [] };
  });
  const billing = payload.billing && typeof payload.billing === "object"
    ? (payload.billing as Record<string, unknown>)
    : {};
  const customerRemoteId = Number(payload.customer_id ?? 0) > 0
    ? String(Number(payload.customer_id))
    : null;
  const phone = normalizePhoneKey(typeof billing.phone === "string" ? billing.phone : null);
  const email = normalizeEmailKey(typeof billing.email === "string" ? billing.email : null);
  return {
    lines,
    customerRemoteId,
    customerPhoneKeys: phone ? [`phone:${phone}`] : [],
    customerEmail: email,
  };
}

/** True when an active run still has an unsettled item for one of these keys. */
async function runHasUnsettledOrderItem(
  businessId: string,
  runId: string,
  domain: "product" | "party" | "inventory",
  ctx: OrderDependencyContext,
): Promise<boolean> {
  const remoteIds = [...new Set(ctx.lines.flatMap((line) => line.remoteIds))];
  if (domain === "party") {
    if (!ctx.customerRemoteId && ctx.customerPhoneKeys.length === 0 && !ctx.customerEmail) return false;
    const { rows } = await query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM import_reconciliation_items i
          WHERE i.run_id = $1 AND i.business_id = $2
            AND i.status NOT IN ('applied', 'skipped')
            AND (
              i.external_key = $3
              OR i.identity_keys && $4::text[]
              OR ($5::text IS NOT NULL AND lower(i.snapshot->>'email') = lower($5))
            )
       ) AS exists`,
      [runId, businessId, ctx.customerRemoteId ?? "", ctx.customerPhoneKeys, ctx.customerEmail],
    );
    return rows[0]?.exists === true;
  }

  if (remoteIds.length === 0) return false;
  if (domain === "inventory") {
    const { rows } = await query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM import_reconciliation_items i
          WHERE i.run_id = $1 AND i.business_id = $2
            AND i.status NOT IN ('applied', 'skipped')
            AND i.snapshot->>'productExternalId' = ANY($3::text[])
       ) AS exists`,
      [runId, businessId, remoteIds],
    );
    return rows[0]?.exists === true;
  }

  const skuKeys = [...new Set(ctx.lines.flatMap((line) => line.skuKeys))];
  const { rows } = await query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM import_reconciliation_items i
        WHERE i.run_id = $1 AND i.business_id = $2
          AND i.status NOT IN ('applied', 'skipped')
          AND (
            i.external_key = ANY($3::text[])
            OR (cardinality($4::text[]) > 0 AND i.identity_keys && $4::text[])
          )
     ) AS exists`,
    [runId, businessId, remoteIds, skuKeys],
  );
  return rows[0]?.exists === true;
}

/** A line with no verified product mapping is not safe to import while its run is open. */
async function orderHasUnmappedProductLine(
  businessId: string,
  connectionId: string,
  ctx: OrderDependencyContext,
): Promise<boolean> {
  const candidates = [...new Set(ctx.lines.flatMap((line) => line.remoteIds))];
  if (candidates.length === 0) return ctx.lines.length > 0;
  const { rows } = await query<{ remote_id: string }>(
    `SELECT remote_id FROM integration_mappings
      WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'product'
        AND remote_id = ANY($3::text[])`,
    [businessId, connectionId, candidates],
  );
  const mapped = new Set(rows.map((row) => row.remote_id));
  return ctx.lines.some((line) => !line.remoteIds.some((id) => mapped.has(id)));
}

/**
 * A financial event waits only for the dependencies it actually references.
 *
 * The previous rule held every order behind *any* active run on the connection:
 * one catalogue item in review stopped every unrelated paid sale, and a refund
 * could not resolve its parent order while any product/party run was open. That
 * is a connection-wide outage caused by a single disputed row. The dependencies
 * checked here are the order's own: a financial run (the first-sync safeguard),
 * then a product/customer/stock item that the order itself names.
 */
async function findOrderDependencyHold(
  businessId: string,
  connectionId: string,
  ctx: OrderDependencyContext,
): Promise<WebhookReconciliationHold | null> {
  const product = await findActiveRunForConnection(businessId, connectionId, "product");
  if (product) {
    if (await runHasUnsettledOrderItem(businessId, product.id, "product", ctx)) {
      return { ...product, reason: "reconciliation_product_dependency" };
    }
    if (await orderHasUnmappedProductLine(businessId, connectionId, ctx)) {
      return { ...product, reason: "reconciliation_product_dependency" };
    }
  }

  const party = await findActiveRunForConnection(businessId, connectionId, "party");
  if (party && await runHasUnsettledOrderItem(businessId, party.id, "party", ctx)) {
    return { ...party, reason: "reconciliation_customer_dependency" };
  }

  const inventory = await findActiveRunForConnection(businessId, connectionId, "inventory");
  if (inventory && await runHasUnsettledOrderItem(businessId, inventory.id, "inventory", ctx)) {
    return { ...inventory, reason: "reconciliation_stock_dependency" };
  }

  return null;
}

/**
 * The run that owns an inbound webhook, if any. Product/customer topics still
 * wait on their own domain. Financial events check their own run first and then
 * only the order-specific dependencies, never the whole connection.
 */
export async function findReconciliationRunForWebhook(
  businessId: string,
  connectionId: string,
  topic: string,
  payload?: Record<string, unknown>,
): Promise<WebhookReconciliationHold | null> {
  const domain = webhookTopicDomain(topic);
  if (!domain) return null;
  const exact = await findActiveRunForConnection(businessId, connectionId, domain);
  if (exact) {
    return {
      ...exact,
      reason: domain === "financial_document"
        ? "reconciliation_financial_dependency"
        : "reconciliation_scope_active",
    };
  }
  if (domain !== "financial_document" || !payload) return null;
  const ctx = orderDependencyContext(topic, payload);
  if (!ctx) return null;
  return findOrderDependencyHold(businessId, connectionId, ctx);
}

export async function shouldDeferWebhookForReconciliation(
  businessId: string,
  connectionId: string,
  topic: string,
  payload?: Record<string, unknown>,
): Promise<boolean> {
  return (await findReconciliationRunForWebhook(businessId, connectionId, topic, payload)) !== null;
}

/**
 * Lists all rejected/canonical-locked remote edit fingerprints for a connection so
 * outbox refresh can suppress re-proposing/re-pushing values in a single query.
 */
export async function listSuppressedRemoteEditsForConnection(
  businessId: string,
  connectionId: string,
): Promise<Set<string>> {
  const { rows } = await query<{
    external_id: string;
    field: string;
    fingerprint: string;
  }>(
    `SELECT DISTINCT re.external_id, re.field, re.fingerprint
       FROM import_reconciliation_rejected_edits re
      WHERE re.business_id = $1
        AND re.domain = 'product'
        AND (
          re.source_key IN ($2, 'woo:' || $2, 'woocommerce:' || $2)
          OR EXISTS (
            SELECT 1 FROM import_reconciliation_runs r
             WHERE r.business_id = re.business_id
               AND r.connection_id::text = $2
               AND r.source_key = re.source_key
          )
        )`,
    [businessId, connectionId],
  );
  const suppressed = new Set<string>();
  for (const row of rows) {
    suppressed.add(`${row.external_id}\0${row.fingerprint}`);
    const eqIdx = row.fingerprint.indexOf("=");
    if (eqIdx !== -1) {
      const rawVal = row.fingerprint.slice(eqIdx + 1);
      const norm = canonicalFieldValue(rawVal);
      if (norm) suppressed.add(`${row.external_id}\0${row.field}\0${norm}`);
    }
  }
  return suppressed;
}

export function isOutboxFieldSuppressed(
  suppressedSet: ReadonlySet<string>,
  remoteId: string,
  field: "stock_quantity" | "regular_price",
  value: unknown,
): boolean {
  if (suppressedSet.size === 0) return false;
  if (suppressedSet.has(`${remoteId}\0${remoteEditFingerprint(field, value)}`)) return true;
  const aliasField = field === "regular_price" ? "price" : "stock";
  if (suppressedSet.has(`${remoteId}\0${remoteEditFingerprint(aliasField, value)}`)) return true;
  const norm = canonicalFieldValue(value);
  if (!norm) return false;
  if (suppressedSet.has(`${remoteId}\0${field}\0${norm}`)) return true;
  if (suppressedSet.has(`${remoteId}\0${aliasField}\0${norm}`)) return true;
  return false;
}

export async function canPublishConnectionOutbound(
  businessId: string,
  connection: { id: string; source_of_truth?: string | null },
): Promise<{ allowed: boolean; reason?: string }> {
  if (connection.source_of_truth === "store") {
    return { allowed: false, reason: "source_of_truth_store" };
  }
  const activeRun = await findActiveRunForConnection(businessId, connection.id, "product");
  if (activeRun) {
    return { allowed: false, reason: "reconciliation_active" };
  }
  return { allowed: true };
}

/**
 * Accounting-document channels (the Holoo push queue) must wait for *any* run
 * on the connection to finish, not only a product run: a sale, receipt or
 * purchase may depend on inventory/ledger ownership still under review.
 */
export async function canPublishAnyConnectionOutbound(
  businessId: string,
  connection: { id: string; source_of_truth?: string | null },
): Promise<{ allowed: boolean; reason?: string }> {
  if (connection.source_of_truth === "store") {
    return { allowed: false, reason: "source_of_truth_store" };
  }
  const activeRun = await findActiveRunForConnection(businessId, connection.id);
  if (activeRun) {
    return { allowed: false, reason: "reconciliation_active" };
  }
  return { allowed: true };
}

/**
 * Checks if a specific mapped product is safe to queue for manual outbound push.
 */
export async function checkManualProductOutboundGuard(
  businessId: string,
  connection: { id: string; source_of_truth?: string | null },
  remoteId: string,
  patch: Record<string, unknown>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const connGate = await canPublishConnectionOutbound(businessId, connection);
  if (!connGate.allowed) {
    return { ok: false, reason: connGate.reason ?? "outbound_blocked" };
  }
  // Issue #1592: a stocked, unmapped twin means the local stock snapshot this
  // patch was prepared from is not the whole physical quantity. Refuse the
  // manual push too, with its own reason, until the duplicate review resolves
  // which row owns the stock.
  if ("stock_quantity" in patch || "regular_price" in patch || "sale_price" in patch) {
    const conflict = await duplicateStockConflictForRemote(businessId, connection.id, remoteId);
    if (conflict) return { ok: false, reason: "duplicate_stock_conflict" };
  }
  // Check any latest run item for this remoteId to honour `canPublishOutbound`
  const { rows: itemRows } = await query<{
    run_status: ReconciliationRunStatus;
    item_status: string;
    canonical_id: string | null;
    cutover_authority: string | null;
    ownership_confirmed: boolean;
  }>(
    `SELECT r.status AS run_status,
            i.status AS item_status,
            COALESCE(i.resolved_canonical_id, i.canonical_id)::text AS canonical_id,
            r.cutover_authority,
            (r.cutover_authority IS NOT NULL OR COALESCE((r.policy_snapshot->>'ownershipConfirmed')::boolean, false)) AS ownership_confirmed
       FROM import_reconciliation_items i
       JOIN import_reconciliation_runs r ON r.id = i.run_id
      WHERE i.business_id = $1 AND r.business_id = $1 AND r.connection_id::text = $2
        AND r.domain = 'product' AND i.external_key = $3
      ORDER BY r.created_at DESC, i.id DESC
      LIMIT 1`,
    [businessId, connection.id, remoteId],
  );
  const latest = itemRows[0];
  if (latest && latest.run_status !== "cancelled" && latest.run_status !== "applied") {
    const allowed = canPublishOutbound({
      mappingCommitted: Boolean(latest.canonical_id),
      ownershipConfirmed: latest.ownership_confirmed,
      itemStatus: latest.item_status as never,
      runStatus: latest.run_status,
    });
    if (!allowed) return { ok: false, reason: "reconciliation_unapplied" };
  }
  const suppressedSet = await listSuppressedRemoteEditsForConnection(businessId, connection.id);
  for (const field of ["regular_price", "stock_quantity"] as const) {
    if (field in patch) {
      if (isOutboxFieldSuppressed(suppressedSet, remoteId, field, patch[field])) {
        return { ok: false, reason: "rejected_edit_suppressed" };
      }
      const suppressedDirect = await isRemoteEditSuppressed(
        businessId,
        connection.id,
        "product",
        "product",
        remoteId,
        field,
        patch[field],
      );
      if (suppressedDirect) return { ok: false, reason: "rejected_edit_suppressed" };
    }
  }
  return { ok: true };
}

/**
 * Ensures first-contact WooCommerce plugin connections on businesses with
 * existing canonical data open a staged reconciliation gate rather than blind
 * unreviewed imports.
 */
export async function ensureFirstContactReconciliationGate(
  businessId: string,
  connectionId: string,
  locationId: string | null,
  enabled: { product?: boolean; party?: boolean } = {},
): Promise<{ gatedDomains: ReconciliationDomain[] }> {
  const gatedDomains: ReconciliationDomain[] = [];
  for (const domain of ["product", "party"] as const) {
    if (enabled[domain] === false) continue;
    const overlap = await hasCanonicalOverlapForDomain(businessId, domain, locationId);
    if (!overlap) continue;
    const { rows: existing } = await query<{ id: string }>(
      `SELECT id::text AS id FROM import_reconciliation_runs
        WHERE business_id = $1 AND connection_id = $2::uuid AND domain = $3
          AND status IN ('discovering', 'staged', 'in_review', 'applying', 'partially_applied', 'applied')
        LIMIT 1`,
      [businessId, connectionId, domain],
    );
    if (existing.length > 0) {
      const active = await findActiveRunForConnection(businessId, connectionId, domain);
      if (active) gatedDomains.push(domain);
      continue;
    }
    await withTenantTransaction(businessId, async (client) => {
      await client.query(
        `INSERT INTO import_reconciliation_runs
           (business_id, location_id, domain, source_kind, provider, source_key, connection_id,
            import_mode, source_fingerprint, policy_version, scope, cursor, evidence,
            created_by_name)
         VALUES ($1, $2, $3, 'provider', 'woocommerce', $4, $5::uuid,
                 'live_link', $6, 1, '{}'::jsonb, '{}'::jsonb, $7::jsonb, 'سامانه')
         ON CONFLICT DO NOTHING`,
        [
          businessId,
          locationId,
          domain,
          connectionId,
          connectionId,
          `first_contact:${connectionId}:${domain}`,
          JSON.stringify({ firstContact: true, reason: "canonical_overlap" }),
        ],
      );
    });
    gatedDomains.push(domain);
  }
  return { gatedDomains };
}
