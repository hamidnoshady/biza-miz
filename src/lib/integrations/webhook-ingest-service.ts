/**
 * Phase 23 (issue #118) — Wave 2 (orders) and Wave 5 (refunds): inbound
 * WooCommerce webhooks become local orders/payments and balanced journal
 * entries. DB-touching (not unit-tested directly; the signature verification
 * and money conversion it leans on are covered by their own tests).
 *
 * Idempotency has two layers: the inbox's UNIQUE (connection_id, delivery_id)
 * dedups a replayed delivery, and integration_mappings' UNIQUE
 * (connection_id, entity_type, remote_id) means an `order.updated`/`restored`
 * that arrives after `order.created` is a no-op at the order level too.
 */
import Decimal from "decimal.js";
import { allocateProportionally, parseSaleMerchSnapshot, recordSaleReturnFact } from "../sale-return-facts";
import { restoreFungibleStock } from "../item-stock-valuation";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getPool, query, withoutTenantScope, withTenant } from "../db";
import { notifyPaymentReceived } from "../kavenegar/lookup-triggers";
import { readOrderPaymentRouting, routeWebsitePayment, type OrderPaymentSourceSnapshot } from "../order-payment-routing-service";
import { allocateOrderNumber, resolveOrderNumberSource } from "../order-number-service";
import { WELL_KNOWN_CODES } from "../coa-template";
import { accountIdsByCode, postExactCogsEntry, postExactJournalEntry } from "../ledger-service";
import { deductForOrder } from "../inventory-service";
import { createCustomerReturn, type ReturnLine } from "../customer-return-service";
import { RETAIL_ACCOUNT_CODES } from "../retail-account-codes";
import { INDUSTRY_NOT_STOREFRONT, hasSellableCatalogue, isRetailCatalogueIndustry } from "../industries";
import { quantityText, type RialText } from "../inventory-exact";
import { recordUntrackedOnlineLine, sellOnlineRetailLine } from "../retail-online-sale-service";
import { isProvisionalCost, parseRemoteInstant, planOnlineLineReturn } from "../online-sale-policy";
import { recordOnlineOrderDocument, resolveOnlineChronology } from "../online-order-document-service";
import { restoreOrderItemBatchStock } from "../retail-batch-inventory";
import { getPrimaryLocation } from "../setup-state";
import {
  CONNECTION_COLUMNS,
  webhookSecretFor,
  type ConnectionRow,
} from "./connections-service";
import {
  WOO_DELIVERY_ID_HEADER,
  WOO_SIGNATURE_HEADER,
  verifyWooWebhookSignature,
} from "./webhook-signature";
import { wooAmountToRial } from "./woo-money";
import { writeIntegrationAudit } from "./audit";
import { insertNewMappingOnClient, lockRemoteIdentity } from "./mapping-service";
import {
  findLocalSkuMatches,
  isAmbiguousLocalMatch,
  lockProductSkuIdentity,
  PRODUCT_IDENTITY_REVIEW_REQUIRED,
} from "./product-identity-guard";
import { getBusinessIndustry } from "../industry-guard";
import {
  completePluginCustomerSync,
  connectionLocationId,
  recordPluginCustomerSyncItem,
  resolveOrderCustomerId,
  upsertCustomerFromWoo,
  upsertProductFromWoo,
  wooProductToIncoming,
} from "./sync-service";
import { markWooCustomerDeleted, partyForExternalCustomer } from "../crm-external-identity";
import { recordWooOrderConversationEvent } from "../conversations/conversation-service";
import { isUuid } from "../uuid";
import { wooLineCandidateIds, shouldImportWooOrder } from "./woo-catalogue";
import { deleteWpContent, upsertWpContent, type WpContentPayload } from "./wp-content-service";
import { applyMediaSnapshot } from "./wp-media-snapshot";
import { applyWpAttachmentEvent } from "./wp-attachment-events";
import { replaceTerms, stageTaxonomySnapshotChunk } from "./woo-taxonomy-service";
import { parseTaxonomySnapshotEvent } from "./woo-taxonomy-snapshot";
import type { WooCustomer, WooOrder, WooOrderLineItem, WooProduct, WooRefund } from "./woocommerce-client";
import type { Industry } from "../industries";
import { refundRestockIntent } from "./woo-refund-policy";
import { findReconciliationRunForWebhook } from "../import-reconciliation/entry-guards";
import {
  completePartyDiscovery,
  completeProductDiscovery,
  stageParties,
  stageProducts,
} from "../import-reconciliation/service";
import type { IncomingParty } from "../import-reconciliation/types";

const zero = "0" as RialText;

/** A refund waits durably until its parent order has a local mapping. */
export const REFUND_PARENT_ORDER_PENDING = "refund_parent_order_pending";

/** The reconciliation engine's view of a WooCommerce customer webhook. */
export function wooCustomerToIncomingParty(customer: WooCustomer): IncomingParty {
  const name =
    [customer.first_name, customer.last_name].filter(Boolean).join(" ").trim() ||
    [customer.billing?.first_name, customer.billing?.last_name].filter(Boolean).join(" ").trim() ||
    customer.email ||
    `#${customer.id}`;
  return {
    domain: "party",
    externalId: String(customer.id),
    name,
    phone: customer.billing?.phone ?? null,
    email: customer.email ?? customer.billing?.email ?? null,
    role: "customer",
    fields: {
      woo_customer_id: customer.id,
      orders_count: customer.orders_count ?? null,
      is_paying_customer: customer.is_paying_customer ?? null,
    },
  };
}

/**
 * A first-handshake export finishes *after* its records have been queued. The
 * records wait in the durable inbox while the reconciliation run owns the
 * scope, so the completion marker is the point at which they can be staged in
 * one bounded batch and handed to review. Nothing canonical is written here.
 */
export async function stageDeferredInboxForRun(
  connection: ConnectionRow,
  run: { id: string; domain: string; status: string },
): Promise<{ staged: number; total: number }> {
  if (run.status !== "discovering") return { staged: 0, total: 0 };
  const topics =
    run.domain === "product"
      ? ["product.created", "product.updated"]
      : run.domain === "party"
        ? ["customer.created", "customer.updated"]
        : [];
  if (topics.length === 0) return { staged: 0, total: 0 };
  const topicsParam = [connection.business_id, connection.id, topics, topics.map((topic) => `%.${topic}`)];
  let afterId: string | null = null;
  let staged = 0;
  // Bounded, keyset-paged batches: a large first export must not be half
  // reviewed because only the first page was staged.
  for (let batch = 0; batch < 200; batch += 1) {
    const params: unknown[] = [...topicsParam, afterId];
    const { rows } = await query<{ id: string; event_topic: string; payload: Record<string, unknown> }>(
      `SELECT id::text AS id, event_topic, payload
         FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2 AND status = 'deferred'
          AND (event_topic = ANY($3::text[])
               OR event_topic LIKE ANY($4::text[]))
          AND ($5::text IS NULL OR id::text > $5)
        ORDER BY id::text ASC
        LIMIT 500`,
      params,
    );
    if (rows.length === 0) break;

    if (run.domain === "product") {
      const incoming = rows.map((row) =>
        wooProductToIncoming(row.payload as unknown as WooProduct, connection.currency_unit),
      );
      staged += (await stageProducts(connection.business_id, run.id, incoming)).staged;
    } else {
      const incoming = rows.map((row) =>
        wooCustomerToIncomingParty(row.payload as unknown as WooCustomer),
      );
      staged += (await stageParties(connection.business_id, run.id, incoming)).staged;
    }
    afterId = rows[rows.length - 1].id;
    if (rows.length < 500) break;
  }

  const { rows: countRows } = await query<{ n: string }>(
    `SELECT count(*)::text AS n FROM import_reconciliation_items WHERE run_id = $1 AND business_id = $2`,
    [run.id, connection.business_id],
  );
  return { staged, total: Number(countRows[0]?.n ?? 0) };
}

/**
 * The industry-specific revenue/COGS/inventory accounts a retail trade posts
 * an online sale to. Every value is a WELL_KNOWN_CODES entry that the trade's
 * own chart of accounts seeds (see coa-template.ts), so the WooCommerce order
 * lands in the same accounts a counter sale of the same item would.
 */

export async function handleWooCommerceWebhook(
  connectionId: string,
  rawBody: string,
  headers: Headers,
): Promise<NextResponse> {
  // Identify the tenant from the connection id in the URL, before any tenant
  // scope exists — the documented woocommerce-webhook-auth bypass.
  const connection = await withoutTenantScope("woocommerce-webhook-auth", async () => {
    const { rows } = await query<ConnectionRow>(
      `SELECT ${CONNECTION_COLUMNS} FROM integration_connections WHERE id = $1 AND deleted_at IS NULL AND provider = 'woocommerce'`,
      [connectionId],
    );
    return rows[0] ?? null;
  });
  if (!connection) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  if (!verifyWooWebhookSignature(rawBody, headers.get(WOO_SIGNATURE_HEADER), webhookSecretFor(connection))) {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  const topic = headers.get("x-wc-webhook-topic") ?? "";
  const deliveryId = headers.get(WOO_DELIVERY_ID_HEADER) ?? `manual-${randomUUID()}`;

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  return withTenant(connection.business_id, () =>
    processWebhookEvent(connection, { topic, deliveryId, payload }),
  );
}

export interface WebhookEvent {
  topic: string;
  deliveryId: string;
  payload: Record<string, unknown>;
}

/** What one event did, in the form both doors report it. */
export type IngestOutcome =
  | { status: "processed" }
  | { status: "duplicate" }
  | { status: "deferred" }
  | { status: "failed"; error: string };

/**
 * The single ingest path, shared by both ways a store reaches this app: a
 * WooCommerce webhook delivery (authenticated by its HMAC) and a WordPress
 * plugin push (authenticated by its signed envelope). Everything either one
 * produces — the inbox row, the dedup, the order, the payment, the journal
 * entry — comes from here, so the two doors cannot drift into recording a sale
 * two different ways.
 *
 * Idempotency has two layers: the inbox's UNIQUE (connection_id, delivery_id)
 * dedups a replayed delivery, and integration_mappings' UNIQUE
 * (connection_id, entity_type, remote_id) means an `order.updated`/`restored`
 * that arrives after `order.created` is a no-op at the order level too.
 */
export async function applyIngestEvent(connection: ConnectionRow, event: WebhookEvent): Promise<IngestOutcome> {
  const businessId = connection.business_id;
  const remoteId = event.payload?.id != null ? String(event.payload.id) : "";

  const { rows: inserted } = await query<{ id: string }>(
    `INSERT INTO integration_webhook_events
       (business_id, connection_id, event_topic, remote_id, delivery_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (connection_id, delivery_id) DO NOTHING
     RETURNING id`,
    [businessId, connection.id, event.topic, remoteId, event.deliveryId, JSON.stringify(event.payload)],
  );

  let inboxId: string;
  if (inserted.length > 0) {
    inboxId = inserted[0].id;
  } else {
    // This delivery id has been seen. The whole point of the sender's retry
    // (the plugin re-pushing a row after a backoff, the scheduled pull
    // re-reading an unchanged order) is that the first attempt may have
    // *failed* — so a re-delivery whose earlier attempt failed is retried,
    // not discarded. Treating every re-delivery as a duplicate is how a
    // single transient failure (a variation whose parent had not landed yet,
    // a dropped connection mid-apply) permanently lost the event: the plugin
    // saw "duplicate" as success, marked its queue row sent, and the sale or
    // product never arrived anywhere.
    const { rows: existing } = await query<{ id: string; status: string }>(
      `SELECT id, status FROM integration_webhook_events
        WHERE connection_id = $1 AND delivery_id = $2`,
      [connection.id, event.deliveryId],
    );
    if (existing[0]?.status !== "failed") {
      // Processed already (or another delivery is applying it right now) —
      // exactly the duplicate the idempotency key exists to absorb.
      return { status: "duplicate" };
    }
    inboxId = existing[0].id;
    // Claim conditionally (issue #942, F05): two re-deliveries can both read
    // `failed` above, but only one's claim can win — the loser is a
    // duplicate, not a second concurrent apply of the same event.
    const { rowCount } = await query(
      `UPDATE integration_webhook_events
          SET status = 'pending', error = NULL, processed_at = NULL
        WHERE id = $1 AND status = 'failed'`,
      [inboxId],
    );
    if ((rowCount ?? 0) === 0) return { status: "duplicate" };
  }

  if (connection.status === "paused") {
    await query(
      `UPDATE integration_webhook_events
          SET status = 'deferred', error = NULL, processed_at = NULL
        WHERE id = $1`,
      [inboxId],
    );
    await writeIntegrationAudit({
      businessId,
      connectionId: connection.id,
      action: "inbox.deferred_while_paused",
      entityType: event.topic,
      remoteId,
    });
    return { status: "deferred" };
  }

  return dispatchIngestEvent(connection, inboxId, event);

}

async function dispatchIngestEvent(
  connection: ConnectionRow,
  inboxId: string,
  event: WebhookEvent,
): Promise<IngestOutcome> {
  const businessId = connection.business_id;
  const remoteId = event.payload?.id != null ? String(event.payload.id) : "";
  try {
    const reconciliationRun = await findReconciliationRunForWebhook(
      businessId,
      connection.id,
      event.topic,
      event.payload,
    );
    if (reconciliationRun) {
      // A completed first-handshake export is the point to move its buffered
      // records into review. Records stay durable in the inbox; staging writes
      // only reconciliation tables. If staging cannot finish, the run stays
      // discovering and the marker stays deferred for the next attempt.
      const isExportMarker =
        event.topic.endsWith("catalogue.sync_completed") ||
        event.topic.endsWith("customers.sync_completed");
      if (isExportMarker && reconciliationRun.status === "discovering") {
        try {
          const { total } = await stageDeferredInboxForRun(connection, reconciliationRun);
          if (total > 0) {
            const actor = { userId: null, name: "سامانه" };
            if (reconciliationRun.domain === "product") {
              await completeProductDiscovery(businessId, reconciliationRun.id, actor);
            } else if (reconciliationRun.domain === "party") {
              await completePartyDiscovery(businessId, reconciliationRun.id, actor);
            }
          }
        } catch (err) {
          await writeIntegrationAudit({
            businessId,
            connectionId: connection.id,
            action: "reconciliation.staging_failed",
            entityType: event.topic,
            remoteId,
            error: (err as Error).message,
          });
        }
      }
      await query(
        `UPDATE integration_webhook_events
            SET status = 'deferred', error = $2, processed_at = NULL
          WHERE id = $1`,
        [inboxId, reconciliationRun.reason],
      );
      await writeIntegrationAudit({
        businessId,
        connectionId: connection.id,
        action: "inbox.deferred_for_reconciliation",
        entityType: event.topic,
        remoteId,
        payload: {
          reason: reconciliationRun.reason,
          runId: reconciliationRun.id,
          domain: reconciliationRun.domain,
          runStatus: reconciliationRun.status,
        },
      });
      return { status: "deferred" };
    }

    if (event.topic.endsWith("order.created") || event.topic.endsWith("order.updated") || event.topic.endsWith("order.restored")) {
      const order = event.payload as unknown as WooOrder;
      // An order the store has not been paid for yet is not a sale. It is
      // acked (processed, not failed) so the sender does not retry it, and
      // the payload stays in the inbox — the event that moves it into a paid
      // state carries a new delivery id and imports it then. Without this
      // gate every abandoned cart, cancelled checkout and failed payment in
      // the lookback window was imported as a completed, paid sale with a
      // revenue journal entry.
      if (connection.sync_orders && shouldImportWooOrder(order.status)) {
        await ingestOrder(connection, order);
        // A refund may have arrived before its parent sale. Now that the order
        // has a local mapping, release exactly those deferred deliveries; a
        // failure there must not fail the order that just committed.
        await releaseDeferredRefundsForOrder(connection, remoteId);
        // Issue #1087 — mirror the sale's provider identity into the CRM inbox.
        // This runs *after* the order committed, and a failure here must not
        // turn a successful financial import into a failed delivery (which the
        // sender would retry, and the connection screen would report as a
        // provider fault). The mirror is idempotent per (order, status,
        // modified-at), so the next event for this order repairs a missed one.
        // The conversation is a *reading* of the order; it creates no second
        // sale and no financial effect.
        try {
          const remoteCustomerId = order.customer_id ? String(order.customer_id) : "";
          const partyId = remoteCustomerId
            ? await partyForExternalCustomer(businessId, connection.id, remoteCustomerId)
            : null;
          await recordWooOrderConversationEvent({
            businessId,
            connectionId: connection.id,
            locationId: await connectionLocationId(connection),
            order,
            partyId,
            sourceUrl: `${connection.base_url.replace(/\/$/, "")}/wp-admin/admin.php?page=wc-orders`,
          });
        } catch (error) {
          console.error("woo_order_conversation_mirror_failed", {
            connectionId: connection.id,
            remoteOrderId: String(order.id),
            error: (error as Error).message,
          });
        }
      } else if (connection.sync_orders && order.status === "cancelled") {
        // A cancelled unpaid checkout has no local sale to reverse. For an
        // imported retail sale, restore only its remaining sold quantities;
        // payment refunds remain separate refund.created events.
        const industry = await getBusinessIndustry(connection.business_id);
        if (isRetailCatalogueIndustry(industry)) {
          await ingestRefund(connection, {
            id: order.id,
            parent_id: order.id,
            date_created: order.date_modified ?? order.date_created,
            amount: "0",
            reason: "WooCommerce cancellation",
            line_items: (order.line_items ?? []).map((line) => ({
              product_id: line.product_id,
              variation_id: line.variation_id,
              quantity: -Math.abs(line.quantity),
              total: "0",
            })),
          }, inboxId, { stockOnly: true });
        }
      }
    } else if (event.topic.endsWith("refund.created")) {
      await ingestRefund(connection, event.payload as unknown as WooRefund, inboxId);
    } else if (event.topic.endsWith("product.created") || event.topic.endsWith("product.updated")) {
      // In REST mode a product event is only a hint — the app pulls the
      // catalogue itself — but a plugin push is the *only* way the catalogue
      // ever arrives, so it is applied here for both. Applying it twice is
      // harmless: upsertProductFromWoo is keyed on the mapping row.
      if (connection.sync_products) {
        await upsertProductFromWoo(
          connection,
          await connectionLocationId(connection),
          event.payload as unknown as WooProduct,
        );
      }
    } else if (event.topic.endsWith("customer.deleted")) {
      if (connection.sync_customers) {
        if (!/^[1-9]\d*$/.test(remoteId)) throw new Error("invalid_customer_delete");
        await markWooCustomerDeleted(
          businessId,
          connection.id,
          remoteId,
          typeof event.payload.deleted_at === "string" ? event.payload.deleted_at : null,
        );
      }
    } else if (event.topic.endsWith("customer.created") || event.topic.endsWith("customer.updated")) {
      if (connection.sync_customers) {
        const payload = { ...event.payload };
        const hasRunId = Object.prototype.hasOwnProperty.call(payload, "__pos_customer_sync_id");
        const runId = typeof payload.__pos_customer_sync_id === "string" ? payload.__pos_customer_sync_id : "";
        delete payload.__pos_customer_sync_id;
        if (hasRunId && !isUuid(runId)) throw new Error("invalid_customer_sync_run_id");
        const customerRemoteId = payload.id == null ? "" : String(payload.id);
        try {
          const outcome = await upsertCustomerFromWoo(connection, payload as unknown as WooCustomer);
          if (runId) await recordPluginCustomerSyncItem(connection, runId, customerRemoteId, outcome);
        } catch (err) {
          if (runId) {
            await recordPluginCustomerSyncItem(
              connection,
              runId,
              customerRemoteId,
              "failed",
              (err as Error).message,
            );
          }
          throw err;
        }
      }
    } else if (event.topic.endsWith("content.updated") || event.topic.endsWith("content.created")) {
      // Phase 40 — WordPress posts/pages/media, pushed by the plugin. The
      // commerce sync toggles don't gate this: content mirroring is the WP
      // Manager app's own job, and a shop that only syncs orders still has
      // pages it would be harmless to see.
      const wpPayload = event.payload as unknown as WpContentPayload;
      if (wpPayload.type === "attachment" && event.payload.snapshot) await applyMediaSnapshot(connection, event.payload.snapshot, wpPayload);
      else if (wpPayload.type === "attachment") await applyWpAttachmentEvent(connection, wpPayload, false);
      else await upsertWpContent(connection, wpPayload);
    } else if (event.topic.endsWith("content.deleted")) {
      // Trash is an ordinary update carrying status=trash; only a permanent
      // deletion removes the mirror row. Validate the plugin payload before
      // it reaches the tenant-scoped delete query.
      const contentType = typeof event.payload.type === "string" ? event.payload.type.trim() : "";
      if (!contentType || !/^[1-9]\d*$/.test(remoteId)) throw new Error("invalid_content_delete");
      if (contentType === "attachment") await applyWpAttachmentEvent(connection, event.payload as unknown as WpContentPayload, true);
      else await deleteWpContent(businessId, connection.id, { id: remoteId, type: contentType });
    } else if (event.topic.endsWith("catalogue.taxonomy_terms")) {
      // Issue #939 TAX-03: validate BEFORE mutating. This event is a
      // destructive replace, and the old mapping of a missing/non-array
      // `payload.terms` to `[]` meant one truncated push emptied the whole
      // taxonomy mirror and the event still reported as processed. A
      // malformed payload now throws with an actionable message that the
      // failed-event row carries, and an explicitly empty `terms: []` — a
      // store that genuinely has zero terms of that taxonomy — stays a
      // valid, applicable snapshot. TAX-15: `generated_at` rides along as
      // the watermark; `replaceTerms` refuses a snapshot older than the
      // mirror it would overwrite, so a replayed queue row can never
      // resurrect terms a newer snapshot deleted. Chunked snapshots (the
      // plugin splitting a tree too big for one push body) are staged until
      // complete — an incomplete set is inert, never applied.
      const snapshot = parseTaxonomySnapshotEvent(event.payload);
      if (snapshot.kind === "chunk") {
        await stageTaxonomySnapshotChunk(businessId, connection.id, snapshot);
      } else {
        await replaceTerms(businessId, connection.id, snapshot.taxonomy, snapshot.terms, {
          snapshotAt: snapshot.generatedAt,
        });
      }
    } else if (event.topic.endsWith("catalogue.sync_completed")) {
      await query(
        `UPDATE integration_connections SET last_catalogue_sync_at = now(), updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, connection.id],
      );
    } else if (event.topic.endsWith("orders.sync_completed")) {
      await query(
        `UPDATE integration_connections SET last_order_sync_at = now(), updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, connection.id],
      );
    } else if (event.topic.endsWith("customers.sync_completed")) {
      if (connection.sync_customers) {
        const syncId = typeof event.payload.sync_id === "string"
          ? event.payload.sync_id
          : typeof event.payload.id === "string"
            ? event.payload.id
            : "";
        const expectedCount = Number(event.payload.count);
        if (!isUuid(syncId) || !Number.isInteger(expectedCount)) {
          throw new Error("invalid_customer_sync_marker");
        }
        await completePluginCustomerSync(connection, syncId, expectedCount);
      }
    } else if (event.topic.endsWith("content.media_snapshot_completed")) {
      await applyMediaSnapshot(connection, event.payload.snapshot);
    } else if (event.topic.endsWith("content.sync_completed")) {
      // Only reconcile a full snapshot when every exported record has been
      // successfully ingested. Missing/out-of-order events keep the old mirror
      // intact; a later complete export can repair it safely.
      const snapshotId = typeof event.payload._snapshot_id === "string" ? event.payload._snapshot_id : "";
      const expected = Number(event.payload.count);
      if (!/^[0-9a-f-]{36}$/i.test(snapshotId) || !Number.isSafeInteger(expected) || expected < 0) {
        throw new Error("invalid_content_snapshot_marker");
      }
      const { rows } = await query<{ n: string }>(
        `SELECT count(DISTINCT wp_type || ':' || remote_id)::text AS n
           FROM integration_wp_content
          WHERE business_id = $1 AND connection_id = $2
            AND payload->>'_snapshot_id' = $3`,
        [businessId, connection.id, snapshotId],
      );
      if (Number(rows[0]?.n ?? 0) !== expected) throw new Error("content_snapshot_incomplete");
      await query(
        `DELETE FROM integration_wp_content
          WHERE business_id = $1 AND connection_id = $2
            AND wp_type IN ('post', 'page', 'attachment')
            AND payload->>'_snapshot_id' IS DISTINCT FROM $3`,
        [businessId, connection.id, snapshotId],
      );
      await query(
        `UPDATE integration_connections SET last_content_sync_at = now(), updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, connection.id],
      );
    }
    // Any other topic is acknowledged and left alone — we never want a
    // re-delivery storm for an event we don't handle yet.
    await query(
      `UPDATE integration_webhook_events SET status = 'processed', processed_at = now(), error = NULL WHERE id = $1`,
      [inboxId],
    );
    return { status: "processed" };
  } catch (err) {
    const message = (err as Error).message;
    // Issue #1592: a product whose identity is now under review is not a
    // delivery failure. Keep it durable and park it until the reconciliation
    // run applies; otherwise the plugin retries a create that is correctly
    // refused, forever.
    if (message === PRODUCT_IDENTITY_REVIEW_REQUIRED) {
      await query(
        `UPDATE integration_webhook_events SET status = 'deferred', error = NULL, processed_at = NULL WHERE id = $1`,
        [inboxId],
      );
      await writeIntegrationAudit({
        businessId,
        connectionId: connection.id,
        action: "inbox.deferred_for_reconciliation",
        entityType: event.topic,
        remoteId,
      });
      return { status: "deferred" };
    }
    if (message === REFUND_PARENT_ORDER_PENDING) {
      // An out-of-order refund is not a delivery failure. Keep it in the
      // durable inbox with the reason visible, and release it when the parent
      // order lands (or on the queue's own retry).
      await query(
        `UPDATE integration_webhook_events
            SET status = 'deferred', error = $2, processed_at = NULL
          WHERE id = $1`,
        [inboxId, REFUND_PARENT_ORDER_PENDING],
      );
      await writeIntegrationAudit({
        businessId,
        connectionId: connection.id,
        action: "inbox.deferred_for_reconciliation",
        entityType: event.topic,
        remoteId,
        payload: { reason: REFUND_PARENT_ORDER_PENDING },
      });
      return { status: "deferred" };
    }
    await query(`UPDATE integration_webhook_events SET status = 'failed', error = $2 WHERE id = $1`, [inboxId, message]);
    return { status: "failed", error: message };
  }
}

export async function reprocessExistingIngestEvent(
  connection: ConnectionRow,
  inboxId: string,
): Promise<IngestOutcome> {
  // Issue #942 (F05): claim the row conditionally. Only a `failed` or
  // `deferred` row may be replayed — a `processed`/`duplicate` row has
  // already been applied (replaying it could double-record a sale), and a
  // `pending` row is being applied by another delivery right now. The old
  // code reset *any* existing row to pending and dispatched it again.
  const { rows } = await query<{
    id: string;
    event_topic: string;
    delivery_id: string;
    payload: Record<string, unknown>;
  }>(
    `UPDATE integration_webhook_events
        SET status = 'pending', error = NULL, processed_at = NULL
      WHERE id = $1 AND business_id = $2 AND connection_id = $3
        AND status IN ('failed', 'deferred')
      RETURNING id, event_topic, delivery_id, payload`,
    [inboxId, connection.business_id, connection.id],
  );
  const row = rows[0];
  if (!row) {
    const { rows: existing } = await query<{ status: string }>(
      `SELECT status FROM integration_webhook_events
        WHERE id = $1 AND business_id = $2 AND connection_id = $3`,
      [inboxId, connection.business_id, connection.id],
    );
    if (existing.length === 0) return { status: "failed", error: "inbox_not_found" };
    // Already applied, or in flight under another delivery — the same
    // "duplicate" answer applyIngestEvent gives a re-delivery it must not
    // apply twice.
    return { status: "duplicate" };
  }
  if (connection.status === "paused") {
    await query(`UPDATE integration_webhook_events SET status = 'deferred' WHERE id = $1`, [row.id]);
    return { status: "deferred" };
  }
  return dispatchIngestEvent(connection, row.id, {
    topic: row.event_topic,
    deliveryId: row.delivery_id,
    payload: row.payload ?? {},
  });
}

/**
 * Release the refund deliveries a just-imported order unblocked.
 *
 * A refund that arrived before its parent sale is parked with
 * `refund_parent_order_pending`. As soon as the order mapping exists, those
 * rows may be replayed. Each row is isolated: a malformed refund stays queued
 * and never turns a committed order into a failed webhook.
 */
async function releaseDeferredRefundsForOrder(
  connection: ConnectionRow,
  orderRemoteId: string,
): Promise<void> {
  try {
    const { rows } = await query<{ id: string }>(
      `SELECT id
         FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2 AND status = 'deferred'
          AND (event_topic = 'refund.created' OR event_topic LIKE '%.refund.created')
          AND payload->>'parent_id' = $3
        ORDER BY created_at ASC, id ASC
        LIMIT 100`,
      [connection.business_id, connection.id, orderRemoteId],
    );
    for (const row of rows) {
      try {
        await reprocessExistingIngestEvent(connection, row.id);
      } catch {
        // Leave the row deferred for the queue's next retry.
      }
    }
  } catch {
    // Releasing dependants is best-effort; the order is already committed.
  }
}

export async function reprocessDeferredIngestEvents(connection: ConnectionRow): Promise<{ processed: number; failed: number }> {
  let processed = 0;
  let failed = 0;
  // A first export can be far larger than one page. Drain in bounded batches
  // until the inbox is clear, but stop if a pass makes no progress (a paused
  // connection re-defers the same rows) so a retry cannot spin forever.
  for (let batch = 0; batch < 200; batch += 1) {
    const { rows } = await query<{ id: string }>(
      `SELECT id
         FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2 AND status = 'deferred'
        ORDER BY created_at ASC
        LIMIT 500`,
      [connection.business_id, connection.id],
    );
    if (rows.length === 0) break;
    let progressed = 0;
    for (const row of rows) {
      const outcome = await reprocessExistingIngestEvent(connection, row.id);
      if (outcome.status === "processed" || outcome.status === "duplicate") {
        processed += 1;
        progressed += 1;
      }
      if (outcome.status === "failed") {
        failed += 1;
        progressed += 1;
      }
    }
    if (progressed === 0) break;
    if (rows.length < 500) break;
  }
  if (processed + failed > 0) {
    await writeIntegrationAudit({
      businessId: connection.business_id,
      connectionId: connection.id,
      action: "inbox.deferred_reprocessed",
      payload: { processed, failed },
    });
  }
  return { processed, failed };
}

async function processWebhookEvent(connection: ConnectionRow, event: WebhookEvent): Promise<NextResponse> {
  const outcome = await applyIngestEvent(connection, event);
  if (outcome.status === "duplicate") return NextResponse.json({ ok: true, duplicate: true }, { status: 200 });
  if (outcome.status === "deferred") return NextResponse.json({ ok: true, deferred: true }, { status: 202 });
  if (outcome.status === "failed") return NextResponse.json({ ok: false, error: outcome.error }, { status: 500 });
  return NextResponse.json({ ok: true }, { status: 200 });
}

/** One event as the WordPress plugin sends it. */
export interface PluginEventInput {
  topic?: string;
  /** The plugin's own idempotency key, generated once per event and reused across retries. */
  deliveryId?: string;
  payload?: Record<string, unknown>;
}

/**
 * Apply one plugin-pushed event and report what happened to *that* event.
 *
 * Unlike a webhook, a plugin push is a batch: the caller needs a per-event
 * answer so one malformed order does not force it to re-send ninety-nine good
 * ones. A failure is reported, not thrown, for the same reason — the batch
 * continues, and the plugin re-sends only what failed.
 *
 * Must be called inside the connection's tenant scope; plugin-service.ts's
 * `pluginPushEvents` establishes it once for the whole batch.
 */
export async function ingestPluginEvent(
  connection: ConnectionRow,
  event: PluginEventInput,
): Promise<{ deliveryId: string; status: string; error?: string }> {
  const deliveryId = event.deliveryId?.trim() || `plugin-${randomUUID()}`;
  const topic = event.topic?.trim() ?? "";
  if (!topic) return { deliveryId, status: "failed", error: "missing_topic" };
  if (!event.payload || typeof event.payload !== "object") {
    return { deliveryId, status: "failed", error: "missing_payload" };
  }

  const outcome = await applyIngestEvent(connection, { topic, deliveryId, payload: event.payload });
  return outcome.status === "failed"
    ? { deliveryId, status: "failed", error: outcome.error }
    : { deliveryId, status: outcome.status };
}

/**
 * Ingest an order this app went and *fetched* rather than one the store
 * pushed.
 *
 * The scheduled pull (sync-service.ts's `syncOrders`) and a manual
 * «همگام‌سازی سفارش‌ها» both land here, which is the point: they run the
 * identical `applyIngestEvent` a webhook delivery runs, so an order that
 * arrives by pull and the same order arriving by webhook cannot end up
 * recorded two different ways.
 *
 * The caller supplies the delivery id, and it matters that it is derived
 * from the order's own `date_modified`: an unchanged order re-pulled is a
 * duplicate (free, by the inbox's unique key), while an order that changed
 * since the last pull is re-ingested — and then dropped at the order level by
 * its mapping row, because `order.updated` after `order.created` is a no-op.
 *
 * `sync_orders` is honoured here rather than by the caller: a connection with
 * order sync switched off must not acquire orders through a back door.
 */
export async function ingestRemoteOrder(
  connection: ConnectionRow,
  order: WooOrder,
  deliveryId: string,
): Promise<IngestOutcome> {
  if (!connection.sync_orders) return { status: "duplicate" };
  return applyIngestEvent(connection, {
    topic: "order.created",
    deliveryId,
    payload: order as unknown as Record<string, unknown>,
  });
}

/** The refund twin of `ingestRemoteOrder` — same reasoning, same path. */
export async function ingestRemoteRefund(
  connection: ConnectionRow,
  refund: WooRefund,
  deliveryId: string,
): Promise<IngestOutcome> {
  return applyIngestEvent(connection, {
    topic: "refund.created",
    deliveryId,
    payload: refund as unknown as Record<string, unknown>,
  });
}

/** The branch an integration writes to: the connection's own, else the primary. */
async function resolveLocationId(connection: ConnectionRow): Promise<string> {
  if (connection.location_id) return connection.location_id;
  const primary = await getPrimaryLocation(connection.business_id);
  if (!primary) throw new Error("no_location");
  return primary.id;
}


/**
 * How one order line resolved to a local product.
 *
 * `via` is the part that used not to exist. A variation line whose variation
 * is mapped is a real sale of a real sellable row; one that only resolved to
 * its variable parent is revenue with no stock movement, and the two must not
 * be treated alike. Collapsing them into one nullable id — as every path did
 * before Phase 38 — is how an order for a variation recorded revenue and
 * silently dropped its COGS.
 */
export interface ResolvedOrderLine {
  localId: string | null;
  remoteId: string | null;
  via: "variation" | "product" | "parent_fallback" | "none";
}

/**
 * Resolve every line of an order to a local product, in one query.
 *
 * Candidate ids are `variation_id` before `product_id`: for a variable
 * product they are different rows and only the variation carries a SKU, a
 * price and stock. Reading `product_id` alone — which is what the webhook,
 * the REST pull and the plugin push each did — resolved the line to the
 * parent, and the parent is created as a non-sellable container.
 */
async function resolveOrderLineItems(
  db: import("pg").PoolClient,
  connection: ConnectionRow,
  order: WooOrder,
): Promise<ResolvedOrderLine[]> {
  const lines = order.line_items ?? [];
  const candidates = [...new Set(lines.flatMap(wooLineCandidateIds))];
  const mapped = new Map<string, string>();
  if (candidates.length > 0) {
    const { rows } = await db.query<{ remote_id: string; local_id: string }>(
      `SELECT remote_id, local_id FROM integration_mappings
        WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'product'
          AND remote_id = ANY($3::text[])`,
      [connection.business_id, connection.id, candidates],
    );
    for (const row of rows) mapped.set(row.remote_id, row.local_id);
  }

  return lines.map((line) => {
    const variationId = Number(line.variation_id ?? 0) || 0;
    for (const id of wooLineCandidateIds(line)) {
      const localId = mapped.get(id);
      if (!localId) continue;
      const via: ResolvedOrderLine["via"] =
        variationId > 0 && id === String(variationId)
          ? "variation"
          : variationId > 0
            ? "parent_fallback"
            : "product";
      return { localId, remoteId: id, via };
    }
    // Nothing mapped. The remote id is still worth carrying, so an operator
    // reading the audit can see exactly which store row failed to resolve.
    const remoteId = variationId > 0 ? String(variationId) : line.product_id ? String(line.product_id) : null;
    return { localId: null, remoteId, via: variationId > 0 ? "parent_fallback" : "none" };
  });
}

/**
 * Create the sellable child an unmapped variation line refers to.
 *
 * A store whose catalogue was never fully synced — or whose new variation
 * arrived after the last one — would otherwise attribute every sale of that
 * variation to its parent, which by design holds no stock and posts no COGS.
 * Making the child is what lets the *next* sale of it behave correctly, and
 * it carries the only facts an order line knows: the name the customer saw,
 * the SKU, and the price they paid.
 *
 * Best-effort: if it cannot be made, the caller keeps the parent and the
 * order still imports. Losing a stock movement is not a reason to lose a
 * sale.
 */
async function ensureVariationStub(
  db: import("pg").PoolClient,
  connection: ConnectionRow,
  locationId: string,
  line: WooOrderLineItem,
  parentLocalId: string,
  priceRial: bigint,
): Promise<string | null> {
  const variationId = Number(line.variation_id ?? 0) || 0;
  if (variationId <= 0) return null;
  // A savepoint, so a failure here really is best-effort: without it a failed
  // statement aborted the whole order transaction despite the catch below.
  await db.query("SAVEPOINT variation_stub");
  try {
    // Audit F13: under the identity lock, and re-reading the mapping, so the
    // same variation on a second line of this order — or a concurrent product
    // sync of it — reuses the one row instead of minting a twin and
    // re-pointing the mapping at it.
    const mapped = await lockRemoteIdentity(
      db,
      connection.business_id,
      connection.id,
      "product",
      String(variationId),
    );
    if (mapped) {
      await db.query("RELEASE SAVEPOINT variation_stub");
      return mapped;
    }
    // Issue #1592: a variation stub is still a product create. If the branch
    // already carries this SKU on a row this connection does not own, a new
    // child would be another duplicate. Leave the line on the parent (no
    // duplicate row, no invented stock) and let the product reconciliation run
    // settle identity; the sale itself must still import.
    await lockProductSkuIdentity(
      db,
      locationId,
      line.sku ? { column: "sku", value: line.sku } : null,
    );
    const matches = await findLocalSkuMatches(db, {
      businessId: connection.business_id,
      locationId,
      connectionId: connection.id,
      sku: line.sku ?? null,
    });
    if (matches.some((match) => isAmbiguousLocalMatch(match, connection.id))) {
      await db.query("RELEASE SAVEPOINT variation_stub");
      await writeIntegrationAudit({
        businessId: connection.business_id,
        connectionId: connection.id,
        action: "product.identity_review_required",
        entityType: "product",
        remoteId: String(variationId),
        error: "variation_stub_duplicate_sku",
      });
      return null;
    }
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO items (location_id, parent_item_id, name, sku, kind, tracking)
       VALUES ($1, $2, $3, $4, 'variant_child', 'none') RETURNING id`,
      [locationId, parentLocalId, line.name?.trim() || `Variation #${variationId}`, line.sku?.trim() || null],
    );
    const itemId = rows[0].id;
    await db.query(
      `INSERT INTO item_stock (item_id, quantity, unit_price) VALUES ($1, 0, $2)`,
      [itemId, priceRial > 0n ? Number(priceRial) : null],
    );
    await insertNewMappingOnClient(db, connection.business_id, connection.id, "product", String(variationId), itemId);
    await db.query("RELEASE SAVEPOINT variation_stub");
    return itemId;
  } catch {
    // A constraint from an extension, a lock conflict — none of it is worth
    // failing the order over.
    await db.query("ROLLBACK TO SAVEPOINT variation_stub");
    return null;
  }
}

/** True only for a line that resolved to the row that actually holds stock. */
function relievesStock(line: ResolvedOrderLine): boolean {
  return line.via === "variation" || line.via === "product";
}

/**
 * A Woo order instant: the `*_gmt` field (UTC by Woo's convention), else the
 * store-local field only if it carries an explicit offset — never a guessed
 * store timezone.
 */
function wooOrderInstant(gmt: string | null | undefined, local: string | null | undefined): string | null {
  return parseRemoteInstant(gmt, { assumeUtc: true }) ?? parseRemoteInstant(local, { assumeUtc: false });
}

/** A component the payload may omit: null (unknown) rather than zero. */
function optionalWooAmount(value: string | null | undefined, unit: ConnectionRow["currency_unit"]): bigint | null {
  if (value == null || value === "") return null;
  return wooAmountToRial(value, unit);
}

async function ingestOrder(connection: ConnectionRow, order: WooOrder): Promise<void> {
  const industry = await getBusinessIndustry(connection.business_id);
  // Issue #799 Wave 11 — "not F&B" is not "retail". A trade with no sellable
  // catalogue (the architecture/construction trade today) gets the order
  // refused by name: the caller records the delivery as failed with this
  // message, which the connection's own screen shows, rather than a retail sale
  // appearing in books that only ever sell services.
  if (!hasSellableCatalogue(industry)) throw new Error(INDUSTRY_NOT_STOREFRONT);
  if (isRetailCatalogueIndustry(industry)) {
    await ingestRetailOrder(connection, order, industry);
    return;
  }
  await ingestFnBOrder(connection, order);
}

/**
 * F&B: one WooCommerce order -> a `delivery` order whose lines point at
 * `menu_items`, with recipe-based inventory deduction and COGS. The original
 * Wave 2 path, now reached only by food_service businesses.
 */
async function ingestFnBOrder(connection: ConnectionRow, order: WooOrder): Promise<void> {
  const businessId = connection.business_id;
  const remoteId = String(order.id);

  const total = wooAmountToRial(order.total ?? "0", connection.currency_unit);
  const tax = wooAmountToRial(order.total_tax ?? "0", connection.currency_unit);
  if (tax > total) throw new Error("tax_exceeds_total");
  const net = total - tax;

  const locationId = await resolveLocationId(connection);
  const note = order.billing
    ? `مشتری: ${[order.billing.first_name, order.billing.last_name].filter(Boolean).join(" ")}`
    : null;
  // Who bought it. Linked on the order rather than only named in a note,
  // because that link is what puts an online sale into the CRM's customer
  // timeline, its RFM population and Growth's segments — none of which could
  // see a WooCommerce buyer before Phase 38.
  const customerId = await resolveOrderCustomerId(connection, order);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // Serialize concurrent deliveries of the same remote order: two different
    // webhook deliveries (order.created + order.updated) can race, and the
    // advisory lock plus the in-transaction mapping re-check makes the second
    // a no-op rather than a duplicate order.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`woo-order:${connection.id}:${remoteId}`]);
    const { rows: mapped } = await client.query(
      `SELECT 1 FROM integration_mappings
        WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'order' AND remote_id = $3`,
      [businessId, connection.id, remoteId],
    );
    if (mapped.length > 0) {
      await client.query("ROLLBACK");
      return;
    }

    // The cloud's one per-location sequence (migration 0318): a WooCommerce
    // sale, a CMS order and a bill rung up here share it, and a paired till's
    // leased block is already reserved out of it.
    const orderNumber = await allocateOrderNumber(client, {
      locationId,
      source: await resolveOrderNumberSource(client, businessId),
    });

    // Insert as 'open' first — the order_items financial guard (migration
    // 0014) rejects item inserts against a non-open order. The order is
    // closed to 'completed' below, after items and payment are recorded,
    // mirroring the POS checkout flow.
    const { rows: orderRows } = await client.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, subtotal, discount, service_charge, tax, total, note, customer_id)
       VALUES ($1, $2, 'delivery', 'open', $3, 0, 0, $4, $5, $6, $7)
       RETURNING id`,
      [locationId, orderNumber, net.toString(), tax.toString(), total.toString(), note, customerId],
    );
    const orderId = orderRows[0].id;

    // Resolve each line's WooCommerce product to its mapped local menu item
    // (Wave 3's integration_mappings) so recipe-based inventory deducts for
    // online sales exactly like a POS sale. Unmapped lines are still recorded
    // — revenue is never missed — but contribute no stock movement, the POS
    // equivalent of an order item with no recipe.
    //
    // A variation line resolves to the variation, not to its parent: F&B
    // skips variable/grouped containers entirely (see sync-service), so
    // reading `product_id` alone meant a variation never resolved at all.
    const resolution = await resolveOrderLineItems(client, connection, order);
    let unmappedLines = 0;
    for (const [index, line] of (order.line_items ?? []).entries()) {
      const unitPrice = wooAmountToRial(line.price ?? "0", connection.currency_unit);
      const quantity = Math.max(1, Math.round(line.quantity ?? 1));
      const menuItemId = resolution[index]?.localId ?? null;
      if (!menuItemId) unmappedLines += 1;
      await client.query(
        `INSERT INTO order_items (location_id, order_id, menu_item_id, name_snapshot, unit_price, quantity, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'served')`,
        [locationId, orderId, menuItemId, line.name, unitPrice.toString(), quantity],
      );
    }

    const paymentSource = total > 0n
      ? await routeWebsitePayment(client, businessId, locationId, "woocommerce", connection.id, order.payment_method)
      : null;
    if (total > 0n) {
      await client.query(
        `INSERT INTO payments (location_id, order_id, method, amount, reference, financial_account_id, financial_account_gl_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [locationId, orderId, paymentSource?.settlement ?? "online", total.toString(), order.number ?? remoteId,
          paymentSource?.financialAccountId ?? null, paymentSource?.financialAccountGlId ?? null],
      );
    }

    const { rowCount: closed } = await client.query(
      `UPDATE orders SET status = 'completed', closed_at = now()
        WHERE id = $1 AND status = 'open'
        RETURNING id`,
      [orderId],
    );
    if (closed !== 1) {
      throw new Error("order_close_failed");
    }

    // Inventory + COGS for the mapped lines — the identical flow the POS pay
    // route runs: one sale_consumption inventory event, recipe-based
    // deduction through the shared inventory service, and the same COGS
    // journal entry (Debit COGS / Credit Inventory), all in this transaction.
    // Orders with no mapped products post no COGS (their cost basis doesn't
    // exist yet), the same shape as a POS item with no recipe.
    let inventoryEventId: string | null = null;
    let cogsRial = "0";
    // Deduct only when at least one line resolved to a real menu item — the
    // POS rule is "no recipe, no COGS", and an unmapped line has no recipe.
    if (resolution.some((r) => r.via === "variation" || r.via === "product")) {
      const { rows: eventRows } = await client.query<{ id: string }>(
        `INSERT INTO inventory_events
           (business_id, location_id, event_type, source_type, source_id, created_by, idempotency_key, costing_version)
         VALUES ($1, $2, 'sale_consumption', 'order', $3, NULL, $4, 2)
         RETURNING id`,
        [businessId, locationId, orderId, `woo-order:${orderId}`],
      );
      inventoryEventId = eventRows[0].id;
      const { totalCost } = await deductForOrder(client, businessId, locationId, orderId, null, inventoryEventId);
      cogsRial = totalCost;
      await postExactCogsEntry(client, {
        businessId,
        locationId,
        orderId,
        createdBy: null,
        totalCost,
        inventoryEventId,
      });
    }

    const accounts = await accountIdsByCode(client, businessId, [
      ...(paymentSource ? [] : [WELL_KNOWN_CODES.bankClearing]),
      WELL_KNOWN_CODES.deliveryRevenue,
      WELL_KNOWN_CODES.vatPayable,
    ]);
    await postExactJournalEntry(client, {
      businessId,
      locationId,
      memo: `فروش آنلاین ووکامرس #${order.number ?? order.id}`,
      sourceType: "woocommerce_order",
      sourceId: orderId,
      createdBy: null,
      postingKind: "revenue",
      inventoryEventId,
      lines: [
        { accountId: paymentSource?.financialAccountGlId ?? accounts.get(WELL_KNOWN_CODES.bankClearing)!,
          financialAccountId: paymentSource?.financialAccountId, debit: total.toString() as RialText, credit: zero },
        { accountId: accounts.get(WELL_KNOWN_CODES.deliveryRevenue)!, debit: zero, credit: net.toString() as RialText },
        ...(tax > 0n
          ? [{ accountId: accounts.get(WELL_KNOWN_CODES.vatPayable)!, debit: zero, credit: tax.toString() as RialText }]
          : []),
      ],
    });
    if (inventoryEventId) {
      await client.query("UPDATE inventory_events SET posting_status='posted' WHERE id=$1", [inventoryEventId]);
    }

    await client.query(
      `INSERT INTO integration_mappings (business_id, connection_id, entity_type, remote_id, local_id)
       VALUES ($1, $2, 'order', $3, $4)
       ON CONFLICT (connection_id, entity_type, remote_id) DO NOTHING`,
      [businessId, connection.id, remoteId, orderId],
    );
    await client.query("COMMIT");

    // Issue #902 §9 item 0 — the storefront's own checkout is a payment the
    // customer made, and the receipt trigger was wired only to the counter and
    // to the offline replay. After COMMIT and deliberately not awaited: the
    // webhook response must not wait on a provider round trip, and a message
    // that fails must never fail an import which has already committed.
    // Scoped explicitly: this is a public webhook with no request session, and
    // the lookup tables are tenant-RLS — an unscoped read would find no order
    // and the receipt would silently never be attempted.
    if (total > 0n) {
      void withTenant(businessId, () =>
        notifyPaymentReceived({ businessId, locationId, orderId, amountRial: Number(total) }),
      );
    }

    await writeIntegrationAudit({
      businessId,
      connectionId: connection.id,
      action: "order.imported",
      entityType: "order",
      remoteId,
      localId: orderId,
      payload: {
        orderNumber: order.number ?? remoteId,
        totalRial: total.toString(),
        cogsRial,
        unmappedLines,
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Retail: one WooCommerce order -> a `retail` order whose lines point at the
 * `items` model (order_items.item_id) rather than F&B's `menu_items`, with the
 * revenue posted to the trade's own sales-revenue account.
 *
 * Stock and COGS are not decided here: every line goes through
 * `sellOnlineRetailLine` (retail-online-sale-service.ts), the same domain
 * service the counter path's rules come from. A `tracking='batch'` cosmetics
 * line therefore gets FEFO allocation, expired stock is refused, the exact
 * batch rows are relieved, its allocation is persisted and COGS is the actual
 * cost of the lots consumed — the Woo channel can no longer bypass the batch
 * engine. A fungible line keeps the retail "no cost basis, no COGS" rule.
 */
async function ingestRetailOrder(
  connection: ConnectionRow,
  order: WooOrder,
  industry: Exclude<Industry, "food_service">,
): Promise<void> {
  const businessId = connection.business_id;
  const remoteId = String(order.id);
  const codes = RETAIL_ACCOUNT_CODES[industry];

  const total = wooAmountToRial(order.total ?? "0", connection.currency_unit);
  const tax = wooAmountToRial(order.total_tax ?? "0", connection.currency_unit);
  if (tax > total) throw new Error("tax_exceeds_total");
  const net = total - tax;

  const locationId = await resolveLocationId(connection);
  const note = order.billing
    ? `مشتری: ${[order.billing.first_name, order.billing.last_name].filter(Boolean).join(" ")}`
    : null;
  // The CRM bridge — see ingestFnBOrder for why the link, not just the name.
  const customerId = await resolveOrderCustomerId(connection, order);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`woo-order:${connection.id}:${remoteId}`]);
    const { rows: mapped } = await client.query<{ entity_type: string; cancellation_payload: WooOrder | null }>(
      `SELECT m.entity_type, w.payload AS cancellation_payload FROM integration_mappings m
        LEFT JOIN integration_webhook_events w ON m.entity_type='refund' AND w.id=m.local_id
          AND w.business_id=m.business_id AND w.connection_id=m.connection_id
        WHERE m.business_id = $1 AND m.connection_id = $2
          AND ((m.entity_type = 'order' AND m.remote_id = $3)
            OR (m.entity_type = 'refund' AND m.remote_id = 'cancel:' || $3))`,
      [businessId, connection.id, remoteId],
    );
    if (mapped.length > 0) {
      const cancellation = mapped.find(row => row.entity_type === "refund");
      const updated = wooOrderInstant(order.date_modified_gmt, order.date_modified);
      const cancelledAt = cancellation?.cancellation_payload
        ? wooOrderInstant(cancellation.cancellation_payload.date_modified_gmt, cancellation.cancellation_payload.date_modified) : null;
      if (cancellation && updated && (!cancelledAt || Date.parse(updated) > Date.parse(cancelledAt))) {
        throw new Error("cancelled_order_reopened_requires_reconciliation");
      }
      await client.query("ROLLBACK");
      return;
    }

    const orderNumber = await allocateOrderNumber(client, {
      locationId,
      source: await resolveOrderNumberSource(client, businessId),
    });

    // The sale's own instant, not the import's — see online-order-document-service.ts.
    const remoteCreatedAt = wooOrderInstant(order.date_created_gmt, order.date_created);
    const chronology = await resolveOnlineChronology(client, locationId, {
      createdAt: remoteCreatedAt,
      paidAt: wooOrderInstant(order.date_paid_gmt, order.date_paid),
      completedAt: wooOrderInstant(order.date_completed_gmt, order.date_completed),
    });

    const { rows: orderRows } = await client.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, subtotal, discount, service_charge, tax, total, note, customer_id, opened_at)
       VALUES ($1, $2, 'retail', 'open', $3, 0, 0, $4, $5, $6, $7, $8)
       RETURNING id`,
      [locationId, orderNumber, net.toString(), tax.toString(), total.toString(), note, customerId, chronology.openedAt],
    );
    const orderId = orderRows[0].id;

    // Resolve each line's WooCommerce product to its mapped local item. A
    // variation line resolves to the exact sellable variant_child; a simple
    // product to its item; a variation whose row has never been synced falls
    // back to its parent and is recorded without stock movement, because
    // there is no way to know which child left the shelf.
    const resolution = await resolveOrderLineItems(client, connection, order);

    // Which resolved rows are containers (a variable/grouped parent). A line
    // that landed on one gets a real item id so the sale is attributed to the
    // family, but no stock relief, and a variation stub is made under it so
    // the *next* sale of that variation behaves properly.
    const containerIds = new Set<string>();
    const resolvedIds = [...new Set(resolution.map((r) => r.localId).filter((id): id is string => Boolean(id)))];
    if (resolvedIds.length > 0) {
      const { rows: kinds } = await client.query<{ id: string; kind: string }>(
        `SELECT id, kind FROM items WHERE id = ANY($1::uuid[])`,
        [resolvedIds],
      );
      for (const row of kinds) {
        if (row.kind === "variant_parent") containerIds.add(row.id);
      }
    }

    let cogsRial = "0";
    let stubbedVariations = 0;
    let batchLines = 0;
    let uncostedLines = 0;
    let linesSubtotal = 0n;
    for (const [index, line] of (order.line_items ?? []).entries()) {
      const unitPrice = wooAmountToRial(line.price ?? "0", connection.currency_unit);
      const quantity = Math.max(1, Math.round(line.quantity ?? 1));
      const resolved = resolution[index];
      let itemId = resolved?.localId ?? null;

      // A variation line that landed on its parent: make the child, inside
      // this transaction, so the sale is attributed to the sellable row and
      // every later sale of it relieves stock and posts COGS.
      if (itemId && resolved?.via === "parent_fallback" && containerIds.has(itemId)) {
        const stubId = await ensureVariationStub(client, connection, locationId, line, itemId, unitPrice);
        if (stubId) {
          itemId = stubId;
          stubbedVariations += 1;
          // Re-read: the stub's stock row has no cost yet, so this line posts
          // no COGS — correct, and the same rule a counter sale follows.
          resolution[index] = { localId: stubId, remoteId: resolved.remoteId, via: "variation" };
        }
      }

      const { rows: itemRows } = await client.query<{ id: string }>(
        `INSERT INTO order_items (location_id, order_id, item_id, name_snapshot, unit_price, quantity, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'served')
         RETURNING id`,
        [locationId, orderId, itemId, line.name, unitPrice.toString(), quantity],
      );
      // The line's net (after its own discount, before tax) — what the
      // variant/brand reports attribute to it. `total` is Woo's exact figure;
      // price × quantity is the fallback for a payload that omits it.
      const lineNet = line.total != null && line.total !== ""
        ? wooAmountToRial(line.total, connection.currency_unit)
        : unitPrice * BigInt(quantity);
      const lineGross = line.subtotal != null && line.subtotal !== ""
        ? wooAmountToRial(line.subtotal, connection.currency_unit)
        : lineNet;
      linesSubtotal += lineGross;

      // The sale itself — FEFO + expired-batch exclusion + exact batch COGS
      // for a `tracking='batch'` item, or the fungible item_stock rule for
      // everything else — is decided by the canonical online retail sale
      // service, never by this adapter. A line that resolved to a container
      // (a variable parent) holds no stock and is skipped, exactly as before.
      if (itemId && relievesStock(resolution[index])) {
        const sold = await sellOnlineRetailLine(client, {
          locationId,
          orderId,
          orderItemId: itemRows[0].id,
          itemId,
          quantity: String(quantity),
          netRial: (lineNet < 0n ? 0n : lineNet).toString(),
          sourceType: "woocommerce_order",
          sourceId: orderId,
          occurredAt: chronology.occurredAt,
          remoteOccurredAt: remoteCreatedAt,
        });
        if (sold.tracking === "batch") batchLines += 1;
        if (isProvisionalCost(sold.costStatus)) uncostedLines += 1;
        cogsRial = (BigInt(cogsRial) + BigInt(sold.cogsRial)).toString();
      } else {
        await recordUntrackedOnlineLine(client, {
          locationId,
          orderId,
          orderItemId: itemRows[0].id,
          itemId,
          quantity: String(quantity),
          netRial: (lineNet < 0n ? 0n : lineNet).toString(),
          sourceType: "woocommerce_order",
          sourceId: orderId,
          occurredAt: chronology.occurredAt,
        });
      }
    }

    const paymentSource = total > 0n
      ? await routeWebsitePayment(client, businessId, locationId, "woocommerce", connection.id, order.payment_method)
      : null;
    if (total > 0n) {
      await client.query(
        `INSERT INTO payments (location_id, order_id, method, amount, reference, received_at, financial_account_id, financial_account_gl_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [locationId, orderId, paymentSource?.settlement ?? "online", total.toString(), order.number ?? remoteId, chronology.occurredAt,
          paymentSource?.financialAccountId ?? null, paymentSource?.financialAccountGlId ?? null],
      );
    }

    const { rowCount: closed } = await client.query(
      `UPDATE orders SET status = 'completed', closed_at = $2
        WHERE id = $1 AND status = 'open'
        RETURNING id`,
      [orderId, chronology.occurredAt],
    );
    if (closed !== 1) {
      throw new Error("order_close_failed");
    }

    // COGS entry posts to the trade's own COGS/inventory accounts, not F&B's
    // 5100/1300 — the same split a counter sale's posting rule produces.
    if (BigInt(cogsRial) > 0n) {
      const cogsAccounts = await accountIdsByCode(client, businessId, [codes.cogs, codes.inventory]);
      await postExactJournalEntry(client, {
        businessId,
        locationId,
        memo: "بهای تمام‌شده فروش آنلاین",
        sourceType: "woocommerce_order",
        sourceId: orderId,
        createdBy: null,
        entryDate: chronology.entryDate,
        postingKind: "cogs",
        lines: [
          { accountId: cogsAccounts.get(codes.cogs)!, debit: cogsRial as RialText, credit: zero },
          { accountId: cogsAccounts.get(codes.inventory)!, debit: zero, credit: cogsRial as RialText },
        ],
      });
    }

    const accounts = await accountIdsByCode(client, businessId, [
      ...(paymentSource ? [] : [WELL_KNOWN_CODES.bankClearing]),
      codes.revenue,
      WELL_KNOWN_CODES.vatPayable,
    ]);
    await postExactJournalEntry(client, {
      businessId,
      locationId,
      memo: `فروش آنلاین ووکامرس #${order.number ?? order.id}`,
      sourceType: "woocommerce_order",
      sourceId: orderId,
      createdBy: null,
      entryDate: chronology.entryDate,
      postingKind: "revenue",
      lines: [
        { accountId: paymentSource?.financialAccountGlId ?? accounts.get(WELL_KNOWN_CODES.bankClearing)!,
          financialAccountId: paymentSource?.financialAccountId, debit: total.toString() as RialText, credit: zero },
        { accountId: accounts.get(codes.revenue)!, debit: zero, credit: net.toString() as RialText },
        ...(tax > 0n
          ? [{ accountId: accounts.get(WELL_KNOWN_CODES.vatPayable)!, debit: zero, credit: tax.toString() as RialText }]
          : []),
      ],
    });

    const breakdown = await recordOnlineOrderDocument(client, {
      orderId,
      locationId,
      sourceType: "woocommerce_order",
      remoteId,
      remoteNumber: order.number ?? null,
      currency: order.currency ?? null,
      chronology,
      components: {
        linesSubtotalRial: linesSubtotal,
        discountRial: optionalWooAmount(order.discount_total, connection.currency_unit),
        shippingRial: optionalWooAmount(order.shipping_total, connection.currency_unit),
        feesRial: order.fee_lines
          ? order.fee_lines.reduce((sum, fee) => sum + wooAmountToRial(fee.total ?? "0", connection.currency_unit), 0n)
          : null,
        taxRial: tax,
        totalRial: total,
      },
    });

    await client.query(
      `INSERT INTO integration_mappings (business_id, connection_id, entity_type, remote_id, local_id)
       VALUES ($1, $2, 'order', $3, $4)
       ON CONFLICT (connection_id, entity_type, remote_id) DO NOTHING`,
      [businessId, connection.id, remoteId, orderId],
    );
    await client.query("COMMIT");

    // Issue #902 §9 item 0 — the storefront's own checkout is a payment the
    // customer made, and the receipt trigger was wired only to the counter and
    // to the offline replay. After COMMIT and deliberately not awaited: the
    // webhook response must not wait on a provider round trip, and a message
    // that fails must never fail an import which has already committed.
    // Scoped explicitly: this is a public webhook with no request session, and
    // the lookup tables are tenant-RLS — an unscoped read would find no order
    // and the receipt would silently never be attempted.
    if (total > 0n) {
      void withTenant(businessId, () =>
        notifyPaymentReceived({ businessId, locationId, orderId, amountRial: Number(total) }),
      );
    }

    await writeIntegrationAudit({
      businessId,
      connectionId: connection.id,
      action: "order.imported",
      entityType: "order",
      remoteId,
      localId: orderId,
      payload: {
        orderNumber: order.number ?? remoteId,
        totalRial: total.toString(),
        cogsRial,
        stubbedVariations,
        batchLines,
        uncostedLines,
        occurredAt: chronology.occurredAt,
        occurredAtSource: chronology.occurredAtSource,
        breakdownStatus: breakdown.status,
        unexplainedDifferenceRial: breakdown.unexplainedDifferenceRial.toString(),
      },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Maps a WooCommerce refund's line items to local order items via the product
 * mapping, splitting a quantity across repeated rows of the same product and
 * never exceeding what each order item still has returnable. Unmapped products
 * are skipped — an order line that never deducted inventory has nothing to
 * restore.
 *
 * Since Phase 25 retail orders use `order_items.item_id` (FK to `items`) while
 * F&B orders use `menu_item_id`, the WHERE clause matches both columns. The
 * returned objects carry an optional `itemId` so the caller can tell which
 * inventory model to restock: `item_stock` (retail) vs `stock_movements` (F&B).
 */
async function buildRefundReturnLines(
  client: import("pg").PoolClient,
  businessId: string,
  connection: ConnectionRow,
  orderId: string,
  refund: WooRefund,
): Promise<(ReturnLine & { itemId?: string })[]> {
  const lines: (ReturnLine & { itemId?: string })[] = [];
  // A refunded line identifies its variation the same way the order line
  // did — `variation_id` when there is one. Matching on `product_id` alone
  // would look for a return against the variable parent, which holds no
  // stock and was never on the order as a sellable row.
  const remoteProductIds = [
    ...new Set(
      (refund.line_items ?? [])
        .flatMap((line) => [
          Number(line.variation_id ?? 0) || 0 ? String(line.variation_id) : "",
          line.product_id ? String(line.product_id) : "",
        ])
        .filter(Boolean),
    ),
  ];
  if (remoteProductIds.length === 0) return lines;
  const { rows: productMappings } = await client.query<{ remote_id: string; local_id: string }>(
    `SELECT remote_id, local_id FROM integration_mappings
      WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'product'
        AND remote_id = ANY($3::text[])`,
    [businessId, connection.id, remoteProductIds],
  );
  const localByRemote = new Map(productMappings.map((m) => [m.remote_id, m.local_id]));

  for (const line of refund.line_items ?? []) {
    const variationId = Number(line.variation_id ?? 0) || 0;
    const localId =
      (variationId > 0 ? localByRemote.get(String(variationId)) : undefined) ??
      localByRemote.get(String(line.product_id));
    if (!localId) continue;
    // WooCommerce refund quantities are negative.
    let remaining = Math.max(0, Math.abs(Math.round(line.quantity ?? 0)));
    if (remaining === 0) continue;
    // Match by both menu_item_id (F&B) and item_id (retail) — retail orders
    // from ingestRetailOrder populate item_id, F&B orders populate menu_item_id.
    const { rows: items } = await client.query<{ id: string; quantity: string; returned: string }>(
      `SELECT oi.id, oi.quantity::text,
              COALESCE((SELECT sum(l.quantity)::text FROM customer_return_lines l
                         WHERE l.order_item_id = oi.id), '0') AS returned
         FROM order_items oi
        WHERE oi.order_id = $1
          AND (oi.menu_item_id = $2 OR oi.item_id = $2)
          AND oi.status <> 'voided'
        ORDER BY oi.created_at, oi.id`,
      [orderId, localId],
    );
    for (const item of items) {
      if (remaining <= 0) break;
      const take = Math.min(Number(item.quantity) - Number(item.returned), remaining);
      if (take > 0) {
        lines.push({ orderItemId: item.id, quantity: quantityText(String(take)), disposition: "restockable" });
        remaining -= take;
      }
    }
  }
  return lines;
}

async function ingestRefund(
  connection: ConnectionRow,
  refund: WooRefund,
  inboxId: string,
  options: { stockOnly?: boolean } = {},
): Promise<void> {
  const businessId = connection.business_id;
  const remoteId = options.stockOnly ? `cancel:${refund.parent_id}` : String(refund.id);

  const amount = wooAmountToRial(refund.amount ?? "0", connection.currency_unit);
  const tax = refund.total_tax ? wooAmountToRial(refund.total_tax, connection.currency_unit) : 0n;
  if (tax > amount) throw new Error("tax_exceeds_refund");
  const net = amount - tax;
  const locationId = await resolveLocationId(connection);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // Same race-proofing as ingestOrder: two refund deliveries of one refund
    // must not double-post.
    // Distinct partial refunds of the same order must also serialize their
    // returned-quantity reads, including against an order import in progress.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`woo-order:${connection.id}:${refund.parent_id}`]);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`woo-refund:${connection.id}:${remoteId}`]);
    const { rows: mapped } = await client.query(
      `SELECT 1 FROM integration_mappings
        WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'refund' AND remote_id = $3`,
      [businessId, connection.id, remoteId],
    );
    if (mapped.length > 0) {
      await client.query("ROLLBACK");
      return;
    }

    const industry = await getBusinessIndustry(businessId);
    // Same refusal as ingestOrder, for the same reason: a reversal must never be
    // the door a storefront-less business acquires a sale row through. This is
    // checked before the parent-order wait: such a business can never have the
    // sale this refund claims to reverse, so it is a refusal, not a queue.
    if (!hasSellableCatalogue(industry)) throw new Error(INDUSTRY_NOT_STOREFRONT);

    // A money refund must always resolve the sale it reverses. Posting it
    // against no order used to be possible on an amount-only payload; that
    // leaves a customer refund with no original revenue or payment to match.
    if (!options.stockOnly) {
      const { rows: parentOrder } = await client.query<{ id: string }>(
        `SELECT local_id::text AS id FROM integration_mappings
          WHERE business_id = $1 AND connection_id = $2
            AND entity_type = 'order' AND remote_id = $3`,
        [businessId, connection.id, String(refund.parent_id)],
      );
      if (!parentOrder[0]) throw new Error(REFUND_PARENT_ORDER_PENDING);
    }

    if (isRetailCatalogueIndustry(industry)) {
      await ingestRetailRefund(client, connection, refund, { businessId, locationId, amount, tax, net, remoteId, inboxId, industry, stockOnly: options.stockOnly });
    } else {
      await ingestFnBRefund(client, connection, refund, { businessId, locationId, amount, tax, net, remoteId, inboxId });
    }

    await client.query(
      `INSERT INTO integration_mappings (business_id, connection_id, entity_type, remote_id, local_id)
       VALUES ($1, $2, 'refund', $3, $4)
       ON CONFLICT (connection_id, entity_type, remote_id) DO NOTHING`,
      [businessId, connection.id, remoteId, inboxId],
    );
    await client.query("COMMIT");

    await writeIntegrationAudit({
      businessId,
      connectionId: connection.id,
      action: "refund.imported",
      entityType: "refund",
      remoteId,
      payload: { amountRial: amount.toString(), parentRemoteId: String(refund.parent_id) },
    });
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function originalWooPaymentSource(
  client: import("pg").PoolClient,
  meta: RefundMeta,
  orderId: string | null,
): Promise<(OrderPaymentSourceSnapshot & { method: "online" | "card_to_card" | "cash" }) | null> {
  if (!orderId) {
    if (await readOrderPaymentRouting(client, meta.businessId, meta.locationId, true) !== "disabled") {
      throw new Error("refund_order_not_imported");
    }
    return null;
  }
  const { rows } = await client.query<{ id: string; gl_id: string; method: "online" | "card_to_card" | "cash" }>(
    `SELECT DISTINCT p.financial_account_id AS id, p.financial_account_gl_id AS gl_id, p.method
       FROM payments p JOIN locations l ON l.id = p.location_id
      WHERE p.order_id = $1 AND p.location_id = $2 AND l.business_id = $3
        AND p.amount > 0 AND p.financial_account_id IS NOT NULL AND p.superseded_by_amendment_id IS NULL`,
    [orderId, meta.locationId, meta.businessId],
  );
  if (rows.length > 1) throw new Error("refund_payment_source_required");
  const source = rows[0];
  return source ? { financialAccountId: source.id, financialAccountGlId: source.gl_id, method: source.method } : null;
}

interface RefundMeta {
  businessId: string;
  locationId: string;
  amount: bigint;
  tax: bigint;
  net: bigint;
  remoteId: string;
  inboxId: string;
  stockOnly?: boolean;
}

/**
 * Retail refund: restore the stock the refunded lines actually relieved and
 * post a trade-specific COGS reversal — the retail analogue of
 * `createCustomerReturn`. Because retail orders don't populate
 * `order_item_inventory_snapshots` (that's F&B's recipe deductor), inventory
 * recovery bypasses the customer-return machinery and goes through the
 * canonical batch engine instead:
 *
 *   - a batch-tracked line restores its ORIGINAL allocation
 *     (`order_item_batch_allocations`), lot by lot, and the item_stock rollup
 *     is recomputed — never a bare `item_stock.quantity += n`, which used to
 *     leave aggregate stock belonging to no lot;
 *   - a fungible line keeps the running weighted-average restock;
 *   - COGS is reversed by exactly the value that came back.
 *
 * Variation lines map to their variation's local item, symmetrically with the
 * sale side.
 */
async function ingestRetailRefund(
  client: import("pg").PoolClient,
  connection: ConnectionRow,
  refund: WooRefund,
  meta: RefundMeta & { industry: Exclude<Industry, "food_service"> },
): Promise<void> {
  const codes = RETAIL_ACCOUNT_CODES[meta.industry];

  // Find the imported order.
  const { rows: orderRows } = await client.query<{ id: string }>(
    `SELECT local_id::text AS id FROM integration_mappings
      WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'order' AND remote_id = $3`,
    [meta.businessId, connection.id, String(refund.parent_id)],
  );
  const orderId = orderRows[0]?.id ?? null;

  if (!orderId && !meta.stockOnly && (refund.line_items ?? []).some((line) => Number(line.quantity) !== 0)) {
    // Keep the inbox delivery retryable until the parent sale is imported.
    // Mapping this refund now would permanently discard its stock reversal.
    throw new Error("refund_order_not_imported");
  }
  const restock = meta.stockOnly ? true : refundRestockIntent(refund);
  if (restock === null && (refund.line_items ?? []).some(line => Number(line.quantity) !== 0)) {
    throw new Error("refund_restock_unknown");
  }

  // Resolve product mappings for the refund's line items so we can match
  // them to item_id rows in order_items. A refunded VARIATION identifies
  // itself exactly like the order line did — `variation_id` when present —
  // so the mapping is looked up for the variation first and only then for the
  // parent product. Looking up `product_id` alone (as this did) resolved a
  // variable product's refund to the parent, which holds no stock and was
  // never the sold row: the refund then restored the wrong sellable item.
  const remoteProductIds = [
    ...new Set(
      (refund.line_items ?? [])
        .flatMap((line) => [
          Number(line.variation_id ?? 0) || 0 ? String(line.variation_id) : "",
          line.product_id ? String(line.product_id) : "",
        ])
        .filter(Boolean),
    ),
  ];
  const itemByRemote = new Map<string, string>();
  if (remoteProductIds.length > 0) {
    const { rows: productMappings } = await client.query<{ remote_id: string; local_id: string }>(
      `SELECT remote_id, local_id FROM integration_mappings
        WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'product'
          AND remote_id = ANY($3::text[])`,
      [meta.businessId, connection.id, remoteProductIds],
    );
    for (const m of productMappings) itemByRemote.set(m.remote_id, m.local_id);
  }

  // The fallback cost basis for fungible (non-batch) lines, read once.
  const mappedItemIds = [...new Set(itemByRemote.values())];
  const costById = new Map<string, bigint>();
  if (mappedItemIds.length > 0) {
    const { rows: stockRows } = await client.query<{ item_id: string; unit_cost: string | null }>(
      `SELECT item_id, unit_cost::text FROM item_stock WHERE item_id = ANY($1::uuid[]) AND unit_cost IS NOT NULL FOR UPDATE`,
      [mappedItemIds],
    );
    for (const r of stockRows) costById.set(r.item_id, BigInt(r.unit_cost as string));
  }

  let recoveredCogsRial = "0";
  // GH #1567 F4 — what each refunded line gives back to the trade reports:
  // quantity, the COGS actually restored for it, and its disposition. The
  // refund's contra-revenue is shared across these once the loop is done.
  const returnedLines = new Map<string, { itemId: string; quantity: Decimal; cogs: bigint; disposition: "restockable" | "discarded" }>();
  const noteReturnedLine = (orderItemId: string, itemId: string, take: number, cogs: bigint) => {
    const prior = returnedLines.get(orderItemId);
    returnedLines.set(orderItemId, {
      itemId,
      quantity: (prior?.quantity ?? new Decimal(0)).plus(take),
      cogs: (prior?.cogs ?? 0n) + cogs,
      disposition: restock ? "restockable" : "discarded",
    });
  };

  let returnId: string | undefined;
  if (orderId) {
    for (const line of refund.line_items ?? []) {
      const variationId = Number(line.variation_id ?? 0) || 0;
      const itemId =
        (variationId > 0 ? itemByRemote.get(String(variationId)) : undefined) ??
        itemByRemote.get(String(line.product_id));
      if (!itemId) continue;
      const qty = Math.max(0, Math.abs(Math.round(line.quantity ?? 0)));
      if (qty === 0) continue;

      // Find the order_items rows for this item, not yet fully returned.
      const { rows: items } = await client.query<{ id: string; quantity: string; returned: string }>(
        `SELECT oi.id, oi.quantity::text,
                COALESCE((SELECT sum(l.quantity)::text FROM customer_return_lines l
                           WHERE l.order_item_id = oi.id), '0') AS returned
           FROM order_items oi
          WHERE oi.order_id = $1 AND oi.item_id = $2 AND oi.status <> 'voided'
          ORDER BY oi.created_at, oi.id`,
        [orderId, itemId],
      );

      let remaining = qty;
      const unitCost = costById.get(itemId);
      for (const item of items) {
        if (remaining <= 0) break;
        const take = Math.min(Number(item.quantity) - Number(item.returned), remaining);
        if (take <= 0) continue;

        // Record the return line so a replayed refund delivery is idempotent.
        // We still insert into customer_return_lines even though we don't go
        // through the full createCustomerReturn path — it's the single source
        // of truth for "how much of this order item was returned".
        if (!returnId) {
          const { rows: returnRows } = await client.query<{ id: string }>(
            `INSERT INTO customer_returns
             (business_id, location_id, order_id, refund_method, refund_amount_rial, reason, created_by, idempotency_key)
           VALUES ($1, $2, $3, 'online', $4, $5, $6, $7)
           ON CONFLICT (business_id, idempotency_key) DO NOTHING
           RETURNING id`,
            [meta.businessId, meta.locationId, orderId, "0",
              `WooCommerce refund #${meta.remoteId}`, null,
              `woo-refund:${connection.id}:${meta.remoteId}`],
          );
          returnId = returnRows[0]?.id;
          if (!returnId) throw new Error("refund_return_already_exists");
        }
        await client.query(
            `INSERT INTO customer_return_lines (customer_return_id, order_item_id, quantity, disposition)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (customer_return_id, order_item_id) DO UPDATE
               SET quantity = customer_return_lines.quantity + EXCLUDED.quantity`,
            [returnId, item.id, String(take), restock ? "restockable" : "discarded"],
          );

        if (!restock) {
          await client.query(`UPDATE online_sale_lines SET returned_quantity = LEAST(quantity, returned_quantity + $2::numeric) WHERE order_item_id = $1`, [item.id, String(take)]);
          noteReturnedLine(item.id, itemId, take, 0n);
          remaining -= take;
          continue;
        }
        const cogsBefore = BigInt(recoveredCogsRial);

        // Restock the returned quantity. A batch-tracked line has its exact
        // original allocation persisted (migration 0198): each unit goes back
        // into the SAME lot it was sold from, and the item_stock rollup is
        // recomputed — so a refund can never create aggregate stock that
        // belongs to no batch. The COGS reversal is then the actual value of
        // the lots restored, not a shelf average.
        const batchRestore = await restoreOrderItemBatchStock(client, {
          orderItemId: item.id,
          itemId,
          locationId: meta.locationId,
          quantity: String(take),
          disposition: "restockable",
          sourceType: "woocommerce_refund",
          sourceId: `${connection.id}:${meta.remoteId}`,
        });
        // The sale fact (migration 0209) says what this line actually took
        // off the shelf and what COGS it posted; a refund restores exactly
        // that — never a unit the sale did not relieve, never COGS it did not
        // post. A pre-0209 line has no fact and keeps the legacy rule.
        const { rows: factRows } = await client.query<{
          quantity: string; short_quantity: string; relieved_quantity: string;
          restored_quantity: string; cogs_rial: string; restored_cogs_rial: string;
        }>(
          `SELECT f.quantity::text, f.short_quantity::text,
                  CASE WHEN f.stock_outcome = 'already_reflected'
                    AND $2::timestamptz > s.remote_snapshot_at
                    THEN (f.quantity - f.short_quantity)::text ELSE f.relieved_quantity::text END AS relieved_quantity,
                  f.restored_quantity::text, f.cogs_rial::text, f.restored_cogs_rial::text
             FROM online_sale_lines f JOIN item_stock s ON s.item_id = f.item_id
            WHERE f.order_item_id = $1 FOR UPDATE OF f`,
          [item.id, parseRemoteInstant(refund.date_created_gmt, { assumeUtc: true }) ?? parseRemoteInstant(refund.date_created, { assumeUtc: false })],
        );
        const fact = factRows[0] ?? null;

        if (batchRestore) {
          recoveredCogsRial = (BigInt(recoveredCogsRial) + BigInt(batchRestore.restockedValue)).toString();
          if (fact) {
            await client.query(
              `UPDATE online_sale_lines
                  SET returned_quantity = LEAST(quantity, returned_quantity + $2::numeric),
                      restored_quantity = LEAST(relieved_quantity, restored_quantity + $2::numeric),
                      restored_cogs_rial = LEAST(cogs_rial, restored_cogs_rial + $3::bigint)
                WHERE order_item_id = $1`,
              [item.id, String(take), batchRestore.restockedValue],
            );
          }
        } else if (fact) {
          const plan = planOnlineLineReturn({
            quantity: fact.quantity,
            shortQuantity: fact.short_quantity,
            relievedQuantity: fact.relieved_quantity,
            restoredQuantity: fact.restored_quantity,
            cogsRial: fact.cogs_rial,
            restoredCogsRial: fact.restored_cogs_rial,
          }, String(take));
          if (Number(plan.restock) > 0 || BigInt(plan.cogsReversalRial) > 0n) {
            // F1 (GH #1567): quantity and the exact COGS value reversed come
            // back together.
            await restoreFungibleStock(client, {
              itemId,
              quantity: plan.restock,
              value: plan.cogsReversalRial,
            });
          }
          await client.query(
            `UPDATE online_sale_lines
                SET returned_quantity = LEAST(quantity, returned_quantity + $2::numeric),
                    restored_quantity = restored_quantity + $3::numeric,
                    restored_cogs_rial = restored_cogs_rial + $4::bigint
              WHERE order_item_id = $1`,
            [item.id, String(take), plan.restock, plan.cogsReversalRial],
          );
          recoveredCogsRial = (BigInt(recoveredCogsRial) + BigInt(plan.cogsReversalRial)).toString();
        } else {
          // Legacy (pre-0209) fungible line: add the returned quantity back and
          // reverse COGS at the running weighted-average cost.
          const legacyValue = unitCost != null && unitCost > 0n ? unitCost * BigInt(take) : 0n;
          await restoreFungibleStock(client, {
            itemId,
            quantity: String(take),
            value: legacyValue.toString(),
            fallbackToAverage: true,
          });
          if (legacyValue > 0n) {
            recoveredCogsRial = (BigInt(recoveredCogsRial) + legacyValue).toString();
          }
        }

        noteReturnedLine(item.id, itemId, take, BigInt(recoveredCogsRial) - cogsBefore);
        remaining -= take;
      }
    }
  }

  if (orderId && returnedLines.size > 0) {
    const entries = [...returnedLines.entries()];
    const { rows: factRows } = await client.query<{ order_item_id: string; net_rial: string; quantity: string; merch: unknown }>(
      `SELECT order_item_id::text, net_rial::text, quantity::text, merch
         FROM online_sale_lines WHERE order_item_id = ANY($1::uuid[])`,
      [entries.map(([id]) => id)],
    );
    const saleFact = new Map(factRows.map((row) => [row.order_item_id, row]));
    const weights = entries.map(([id, line]) => {
      const fact = saleFact.get(id);
      if (!fact || new Decimal(fact.quantity).lte(0)) return 0n;
      return BigInt(new Decimal(fact.net_rial).times(line.quantity).div(fact.quantity).toFixed(0, Decimal.ROUND_HALF_UP));
    });
    // A cancellation (stockOnly) books no contra-revenue; a refund books
    // exactly meta.net to sales returns below.
    const shares = allocateProportionally(meta.stockOnly ? 0n : meta.net, weights);
    const occurredAt =
      parseRemoteInstant(refund.date_created_gmt, { assumeUtc: true }) ??
      parseRemoteInstant(refund.date_created, { assumeUtc: false }) ??
      null;
    for (const [index, [orderItemId, line]] of entries.entries()) {
      await recordSaleReturnFact(client, {
        businessId: meta.businessId,
        locationId: meta.locationId,
        orderId,
        orderItemId,
        itemId: line.itemId,
        factSource: "online_refund",
        sourceId: `${connection.id}:${meta.remoteId}`,
        quantity: line.quantity.toFixed(),
        netRial: shares[index],
        cogsRial: line.cogs,
        disposition: line.disposition,
        merch: parseSaleMerchSnapshot(saleFact.get(orderItemId)?.merch),
        occurredAt,
      });
    }
  }

  // Post the COGS reversal to the trade's own COGS/inventory accounts.
  if (BigInt(recoveredCogsRial) > 0n) {
    const cogsAccounts = await accountIdsByCode(client, meta.businessId, [codes.cogs, codes.inventory]);
    await postExactJournalEntry(client, {
      businessId: meta.businessId,
      locationId: meta.locationId,
      memo: "برگشت بهای تمام‌شده فروش آنلاین",
      sourceType: "woocommerce_refund",
      sourceId: meta.inboxId,
      createdBy: null,
      postingKind: "cogs_reversal",
      lines: [
        { accountId: cogsAccounts.get(codes.inventory)!, debit: recoveredCogsRial as RialText, credit: zero },
        { accountId: cogsAccounts.get(codes.cogs)!, debit: zero, credit: recoveredCogsRial as RialText },
      ],
    });
  }

  // Cancellation only reverses physical stock and its cost. It is not
  // evidence that a gateway returned money to the customer.
  if (meta.stockOnly) return;

  const paymentSource = await originalWooPaymentSource(client, meta, orderId);
  // Post the money side.
  const accounts = await accountIdsByCode(client, meta.businessId, [
    WELL_KNOWN_CODES.salesReturns,
    WELL_KNOWN_CODES.vatPayable,
    ...(paymentSource ? [] : [WELL_KNOWN_CODES.bankClearing]),
  ]);
  await postExactJournalEntry(client, {
    businessId: meta.businessId,
    locationId: meta.locationId,
    memo: `برگشت از فروش ووکامرس #${refund.id}`,
    sourceType: "woocommerce_refund",
    sourceId: meta.inboxId,
    createdBy: null,
    postingKind: "customer_refund",
    lines: [
      { accountId: accounts.get(WELL_KNOWN_CODES.salesReturns)!, debit: meta.net.toString() as RialText, credit: zero },
      ...(meta.tax > 0n
        ? [{ accountId: accounts.get(WELL_KNOWN_CODES.vatPayable)!, debit: meta.tax.toString() as RialText, credit: zero }]
        : []),
      { accountId: paymentSource?.financialAccountGlId ?? accounts.get(WELL_KNOWN_CODES.bankClearing)!,
        financialAccountId: paymentSource?.financialAccountId, debit: zero, credit: meta.amount.toString() as RialText },
    ],
  });
}

/**
 * F&B refund: uses the existing `createCustomerReturn` path which reverses
 * inventory through `order_item_inventory_snapshots` → `stock_movements`.
 * Extracted from the old `ingestRefund` so the retail path can share the
 * outer dedup/mapping/audit structure without duplicating it.
 */
async function ingestFnBRefund(
  client: import("pg").PoolClient,
  connection: ConnectionRow,
  refund: WooRefund,
  meta: RefundMeta,
): Promise<void> {
  // Tie the refund to the imported order (via the order mapping) and, for
  // line items whose products were mapped at import time, reverse the
  // inventory deduction and COGS through the shared customer-return path —
  // exactly like a POS return. A refund that can't be tied to local order
  // items (unmapped at import, amount-only refund, unknown order) still
  // posts the money side.
  const { rows: orderRows } = await client.query<{ id: string }>(
    `SELECT local_id::text AS id FROM integration_mappings
      WHERE business_id = $1 AND connection_id = $2 AND entity_type = 'order' AND remote_id = $3`,
    [meta.businessId, connection.id, String(refund.parent_id)],
  );
  const orderId = orderRows[0]?.id ?? null;
  const paymentSource = await originalWooPaymentSource(client, meta, orderId);
  const returnLines = orderId ? await buildRefundReturnLines(client, meta.businessId, connection, orderId, refund) : [];

  if (orderId && returnLines.length > 0) {
    await createCustomerReturn(client, {
      businessId: meta.businessId,
      locationId: meta.locationId,
      orderId,
      refundMethod: paymentSource?.method ?? "online",
      ...(paymentSource ? { sourceSnapshot: paymentSource } : { legacyReplay: true }),
      refundAmount: meta.amount.toString() as RialText,
      reason: refund.reason?.trim() || "WooCommerce refund",
      idempotencyKey: `woo-refund:${connection.id}:${meta.remoteId}`,
      createdBy: null,
      lines: returnLines,
    });
  } else {
    const accounts = await accountIdsByCode(client, meta.businessId, [
      WELL_KNOWN_CODES.salesReturns,
      WELL_KNOWN_CODES.vatPayable,
      ...(paymentSource ? [] : [WELL_KNOWN_CODES.bankClearing]),
    ]);
    await postExactJournalEntry(client, {
      businessId: meta.businessId,
      locationId: meta.locationId,
      memo: `برگشت از فروش ووکامرس #${refund.id}`,
      sourceType: "woocommerce_refund",
      sourceId: meta.inboxId,
      createdBy: null,
      postingKind: "customer_refund",
      lines: [
        { accountId: accounts.get(WELL_KNOWN_CODES.salesReturns)!, debit: meta.net.toString() as RialText, credit: zero },
        ...(meta.tax > 0n
          ? [{ accountId: accounts.get(WELL_KNOWN_CODES.vatPayable)!, debit: meta.tax.toString() as RialText, credit: zero }]
          : []),
        { accountId: paymentSource?.financialAccountGlId ?? accounts.get(WELL_KNOWN_CODES.bankClearing)!,
        financialAccountId: paymentSource?.financialAccountId, debit: zero, credit: meta.amount.toString() as RialText },
      ],
    });
  }
}
