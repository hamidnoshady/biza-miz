/**
 * Issue #1087 — a WooCommerce sandbox order through the whole inbox path,
 * against a real database: the store's own signed deliveries (customer, then
 * order) become a CRM conversation through the *real* ingest entry point, a
 * staff member drafts a proposed order from it, confirms it, and the result is
 * the one canonical `orders` row created by `createOrder`.
 *
 * The point of going through `handleWooCommerceWebhook` rather than calling
 * `recordWooOrderConversationEvent` directly is that the mirror runs inside the
 * ingest (after the financial import, in its own try/catch): if the wiring or
 * the tenant scope were wrong, this test — not a live store — would say so.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { encryptSecret } from "../src/lib/integrations/secrets";
import { wooWebhookSignature } from "../src/lib/integrations/webhook-signature";
import { channelCanSend } from "../src/lib/channels/channel-capabilities";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

const KEY = "ab".repeat(32);
const webhookSecret = "inbox-webhook-secret";

let databaseName: string;
let db: Client;
let dbLib: typeof import("../src/lib/db") | undefined;
let ingest: typeof import("../src/lib/integrations/webhook-ingest-service");
let conversationService: typeof import("../src/lib/conversations/conversation-service");
let proposedOrders: typeof import("../src/lib/conversations/proposed-order-service");

const biz = {
  id: "",
  locationId: "",
  connectionId: "",
  menuItemId: "",
  promotionId: "",
  userId: "",
  customerPartyId: "",
  importedOrderId: "",
  conversationId: "",
};

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

const WOO_CUSTOMER_ID = 7;
const customerPayload = JSON.stringify({
  id: WOO_CUSTOMER_ID,
  first_name: "مینا",
  last_name: "کریمی",
  email: "mina.karimi@example.test",
  billing: { first_name: "مینا", last_name: "کریمی", phone: "09120000007" },
});

function orderPayload(): string {
  return JSON.stringify({
    id: 5001,
    number: "5001",
    status: "processing",
    total: "10000", // toman: 100,000 rial
    total_tax: "0",
    currency: "IRT",
    date_created: "2026-11-30T08:00:00",
    date_modified: "2026-11-30T08:00:00",
    payment_method: "cod",
    customer_id: WOO_CUSTOMER_ID,
    billing: {
      first_name: "مینا",
      last_name: "کریمی",
      email: "mina.karimi@example.test",
      phone: "09120000007",
    },
    line_items: [
      { id: 1, name: "کیک شکلاتی", product_id: 999, quantity: 2, price: "50", total: "10000" },
    ],
  });
}

function signedHeaders(body: string, topic: string, deliveryId: string): Headers {
  return new Headers({
    "x-wc-webhook-signature": wooWebhookSignature(body, webhookSecret),
    "x-wc-webhook-delivery-id": deliveryId,
    "x-wc-webhook-topic": topic,
  });
}

beforeAll(async () => {
  databaseName = `pos_crm_woo_inbox_${randomUUID().replaceAll("-", "")}`;

  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }

  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });

  process.env.DATABASE_URL = urlFor(databaseName);
  process.env.INTEGRATIONS_ENCRYPTION_KEY = KEY;
  dbLib = await import("../src/lib/db");
  ingest = await import("../src/lib/integrations/webhook-ingest-service");
  conversationService = await import("../src/lib/conversations/conversation-service");
  proposedOrders = await import("../src/lib/conversations/proposed-order-service");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();

  const bizRow = await db.query<{ id: string }>(
    "INSERT INTO businesses (name, slug) VALUES ('Woo Inbox', $1) RETURNING id",
    [`woo-inbox-${randomUUID().slice(0, 8)}`],
  );
  biz.id = bizRow.rows[0].id;
  const locRow = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
    [biz.id],
  );
  biz.locationId = locRow.rows[0].id;

  const userRow = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash)
     VALUES ($1, 'owner', 'Owner', 'x') RETURNING id`,
    [biz.id],
  );
  biz.userId = userRow.rows[0].id;

  // The F&B revenue/COGS accounts the order import posts to.
  await db.query(
    `INSERT INTO accounts (business_id, code, name, type) VALUES
       ($1, '1100', 'Cash', 'asset'),
       ($1, '1120', 'Card clearing', 'asset'),
       ($1, '1200', 'Accounts Receivable', 'asset'),
       ($1, '1300', 'Inventory', 'asset'),
       ($1, '4330', 'Delivery', 'revenue'),
       ($1, '2200', 'VAT Payable', 'liability'),
       ($1, '4400', 'Sales Returns', 'revenue'),
       ($1, '5100', 'COGS', 'expense')`,
    [biz.id],
  );

  const connRow = await db.query<{ id: string }>(
    `INSERT INTO integration_connections
       (business_id, location_id, name, base_url,
        consumer_key_ciphertext, consumer_secret_ciphertext, webhook_secret_ciphertext,
        currency_unit, sync_orders, sync_products, sync_customers, push_stock, push_prices)
     VALUES ($1, $2, 'Sandbox store', 'https://sandbox.example.com', $3, $4, $5,
             'toman', true, true, true, true, true)
     RETURNING id`,
    [
      biz.id,
      biz.locationId,
      encryptSecret("ck_test", Buffer.from(KEY, "hex")),
      encryptSecret("cs_test", Buffer.from(KEY, "hex")),
      encryptSecret(webhookSecret, Buffer.from(KEY, "hex")),
    ],
  );
  biz.connectionId = connRow.rows[0].id;

  // The catalogue the draft is priced from: 100,000 rial, not the store's
  // toman-denominated payload — the draft must read our price, not the
  // provider's.
  const category = await db.query<{ id: string }>(
    "INSERT INTO menu_categories (location_id, name, tax_rate) VALUES ($1, 'شیرینی', 10) RETURNING id",
    [biz.locationId],
  );
  const menuItem = await db.query<{ id: string }>(
    `INSERT INTO menu_items (location_id, category_id, name, price)
     VALUES ($1, $2, 'کیک شکلاتی', 100000) RETURNING id`,
    [biz.locationId, category.rows[0].id],
  );
  biz.menuItemId = menuItem.rows[0].id;

  // The store's own first delivery: the customer profile. It is what gives the
  // order's `customer_id` a canonical party, so the conversation is matched
  // rather than parked for review.
  const customerRes = await ingest.handleWooCommerceWebhook(
    biz.connectionId,
    customerPayload,
    signedHeaders(customerPayload, "customer.created", `d-cust-${randomUUID()}`),
  );
  expect(customerRes.status).toBe(200);

  const profile = await db.query<{ party_id: string | null }>(
    `SELECT party_id FROM crm_external_profiles
      WHERE connection_id = $1 AND remote_id = $2`,
    [biz.connectionId, String(WOO_CUSTOMER_ID)],
  );
  expect(profile.rows[0]?.party_id).toBeTruthy();
  biz.customerPartyId = profile.rows[0]!.party_id!;
}, 300_000);

afterAll(async () => {
  await db?.end().catch(() => {});
  await dbLib?.closeDatabasePool().catch(() => {});
  process.env.DATABASE_URL = rootDatabaseUrl;
  delete process.env.INTEGRATIONS_ENCRYPTION_KEY;

  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  } finally {
    await maintenance.end();
  }
}, 60_000);

describe("WooCommerce order through the inbox", () => {
  it("imports the sale and mirrors it into one matched conversation", async () => {
    const body = orderPayload();
    const res = await ingest.handleWooCommerceWebhook(
      biz.connectionId,
      body,
      signedHeaders(body, "order.created", `d-order-${randomUUID()}`),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const orders = await db.query<{ id: string; status: string; total: string }>(
      "SELECT id, status, total FROM orders WHERE location_id = $1",
      [biz.locationId],
    );
    expect(orders.rowCount).toBe(1);
    expect(orders.rows[0]).toMatchObject({ status: "completed", total: "100000" });
    biz.importedOrderId = orders.rows[0].id;

    const conversations = await db.query<{
      id: string;
      channel: string;
      party_id: string | null;
      identity_state: string;
      contact_label: string;
      unread_count: number;
      source_url: string | null;
    }>("SELECT id, channel, party_id, identity_state, contact_label, unread_count, source_url FROM crm_conversations");
    expect(conversations.rowCount).toBe(1);
    const conversation = conversations.rows[0];
    expect(conversation).toMatchObject({
      channel: "woocommerce",
      party_id: biz.customerPartyId,
      identity_state: "matched",
      contact_label: "مینا کریمی",
      unread_count: 1,
    });
    expect(conversation.source_url).toContain("/wp-admin/admin.php?page=wc-orders");
    biz.conversationId = conversation.id;

    const events = await db.query<{ kind: string; direction: string; metadata: Record<string, unknown> }>(
      "SELECT kind, direction, metadata FROM crm_conversation_events WHERE conversation_id = $1",
      [conversation.id],
    );
    expect(events.rows).toEqual([
      { kind: "order", direction: "inbound", metadata: { remoteOrderId: "5001", remoteStatus: "processing", total: "10000" } },
    ]);

    // The provider cannot be written back to: the workspace must not offer a
    // reply box for this channel.
    expect(channelCanSend("woocommerce")).toBe(false);
  });

  it("absorbs a replayed delivery without a second event or a second sale", async () => {
    const body = orderPayload();
    const deliveryId = `d-replay-${randomUUID()}`;

    const first = await ingest.handleWooCommerceWebhook(
      biz.connectionId,
      body,
      signedHeaders(body, "order.created", deliveryId),
    );
    const second = await ingest.handleWooCommerceWebhook(
      biz.connectionId,
      body,
      signedHeaders(body, "order.created", deliveryId),
    );
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, duplicate: true });

    const events = await db.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM crm_conversation_events WHERE conversation_id = $1",
      [biz.conversationId],
    );
    expect(Number(events.rows[0].count)).toBe(1);
    const conversations = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM crm_conversations");
    expect(Number(conversations.rows[0].count)).toBe(1);
    const orders = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM orders");
    expect(Number(orders.rows[0].count)).toBe(1);
  });

  it("previews a 15% automatic discount and post-discount tax without sale or promotion writes", async () => {
    const promotion = await db.query<{ id: string }>(
      `INSERT INTO promotions (business_id, name, kind, value, is_active)
       VALUES ($1, 'Automatic 15%', 'percent', 15, true) RETURNING id`,
      [biz.id],
    );
    biz.promotionId = promotion.rows[0].id;

    // This is an isolated scratch database. Compare rows, not just counts, so
    // the preview cannot silently amend the existing imported sale or ledger.
    const snapshotSaleState = async () => (await db.query(`
      SELECT (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.id) FROM orders o) AS orders,
             (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM journal_entries e) AS journal_entries,
             (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM journal_lines l) AS journal_lines,
             (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM promotion_applications a) AS applications,
             (SELECT to_jsonb(p) FROM promotions p WHERE p.id = $1) AS promotion`,
      [biz.promotionId],
    )).rows[0];
    const before = await snapshotSaleState();

    const result = await dbLib!.withTenant(biz.id, () =>
      proposedOrders.createProposedOrder({
        businessId: biz.id,
        conversationId: biz.conversationId,
        actorMembershipId: biz.userId,
        actorLabel: "Owner",
        fulfillment: "pickup",
        lines: [{ menuItemId: biz.menuItemId, quantity: 2, note: null }],
        clientKey: `draft-${randomUUID()}`,
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.proposal).toMatchObject({
      status: "draft",
      fulfillment: "pickup",
      previewSubtotal: 200_000,
      previewDiscount: 30_000,
      previewTax: 17_000,
      previewTotal: 187_000,
      canonicalOrderId: null,
    });
    expect(result.proposal.lines).toHaveLength(1);

    const detail = await dbLib!.withTenant(biz.id, () =>
      conversationService.getInboxConversation(biz.id, biz.conversationId),
    );
    expect(detail?.proposedOrders).toMatchObject([{
      id: result.proposal.id,
      preview_subtotal: "200000",
      preview_discount: "30000",
      preview_tax: "17000",
      preview_total: "187000",
    }]);
    expect(await snapshotSaleState()).toEqual(before);

    // A draft is not a sale: same one order as the import.
    const orders = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM orders");
    expect(Number(orders.rows[0].count)).toBe(1);

    const drafts = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM crm_proposed_orders");
    expect(Number(drafts.rows[0].count)).toBe(1);
  });

  it("confirms into exactly one canonical order at the previewed price and records the decision", async () => {
    const detail = await dbLib!.withTenant(biz.id, () =>
      conversationService.getInboxConversation(biz.id, biz.conversationId),
    );
    const draft = detail?.proposedOrders.find((proposal) => proposal.status === "draft");
    expect(draft).toBeDefined();
    if (!draft) return;
    const proposalId = draft.id;

    const confirmed = await dbLib!.withTenant(biz.id, () =>
      proposedOrders.confirmProposedOrder({
        businessId: biz.id,
        proposalId,
        actorMembershipId: biz.userId,
        actorLabel: "Owner",
        actorRole: "owner",
      }),
    );
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.alreadyConfirmed).toBe(false);

    const order = await db.query<{
      type: string;
      subtotal: string;
      discount: string;
      tax: string;
      total: string;
      customer_id: string | null;
    }>(
      "SELECT type, subtotal, discount, tax, total, customer_id FROM orders WHERE id = $1",
      [confirmed.orderId],
    );
    expect(order.rows[0]).toMatchObject({
      type: "takeaway",
      subtotal: draft.preview_subtotal,
      discount: draft.preview_discount,
      tax: draft.preview_tax,
      total: draft.preview_total,
      customer_id: biz.customerPartyId,
    });
    const applications = await db.query<{ promotion_id: string; discount_rial: string }>(
      `SELECT promotion_id, discount_rial FROM promotion_applications
        WHERE source_type = 'order' AND source_id = $1`,
      [confirmed.orderId],
    );
    expect(applications.rows).toEqual([{ promotion_id: biz.promotionId, discount_rial: draft.preview_discount }]);

    const items = await db.query<{ menu_item_id: string | null; quantity: number; unit_price: string }>(
      "SELECT menu_item_id, quantity, unit_price FROM order_items WHERE order_id = $1",
      [confirmed.orderId],
    );
    // `unit_price` is the catalogue price before any promotion or tax.
    expect(items.rows).toEqual([{ menu_item_id: biz.menuItemId, quantity: 2, unit_price: "100000" }]);

    const proposal = await db.query<{ status: string; canonical_order_id: string }>(
      "SELECT status, canonical_order_id FROM crm_proposed_orders WHERE id = $1",
      [proposalId],
    );
    expect(proposal.rows[0]).toEqual({ status: "confirmed", canonical_order_id: confirmed.orderId });

    const events = await db.query<{ kind: string; direction: string; body: string }>(
      `SELECT kind, direction, body FROM crm_conversation_events
        WHERE conversation_id = $1 ORDER BY occurred_at, created_at`,
      [biz.conversationId],
    );
    expect(events.rows.map((row) => `${row.direction}:${row.kind}`)).toEqual([
      "inbound:order",
      "internal:order",
      "internal:order",
    ]);
    expect(events.rows[2].body).toContain(String(confirmed.orderNumber));

    // Two sales total: the store's import and this confirmed one.
    const orders = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM orders");
    expect(Number(orders.rows[0].count)).toBe(2);
  });

  it("answers a second confirmation with the order the first one made", async () => {
    const draft = await db.query<{ id: string }>("SELECT id FROM crm_proposed_orders WHERE status = 'confirmed'");
    const again = await dbLib!.withTenant(biz.id, () =>
      proposedOrders.confirmProposedOrder({
        businessId: biz.id,
        proposalId: draft.rows[0].id,
        actorMembershipId: biz.userId,
        actorLabel: "Owner",
        actorRole: "owner",
      }),
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.alreadyConfirmed).toBe(true);

    const orders = await db.query<{ count: string }>("SELECT count(*)::text AS count FROM orders");
    expect(Number(orders.rows[0].count)).toBe(2);
  });
});
