/**
 * The canonical conversation service (issue #1087).
 *
 * ## The one rule
 *
 * A conversation is a *reading* of events, never a second customer or order
 * store. `party_id` points at the CRM's `parties` row; `canonical_order_id`
 * points at the POS's `orders` row. Identity resolution is the existing
 * `crm_external_profiles` / `parties` path — this module never merges people.
 *
 * ## Idempotency
 *
 * Two keys, both unique in the schema rather than checked in application code:
 *
 *  - `(business_id, channel, provider_conversation_id)` — one conversation per
 *    provider thread;
 *  - `(business_id, idempotency_key)` on events — a replayed webhook or a
 *    double-submitted note adds no second row and no second unread count.
 *
 * The insert is `ON CONFLICT ... DO NOTHING RETURNING id`: only the request that
 * actually inserted updates the conversation's counters, so a duplicate cannot
 * inflate unread counts or move "last activity".
 *
 * Out-of-order events are accepted: `last_event_at` is `GREATEST(...)`, and only
 * an event at least as new as the stored one replaces the preview. The timeline
 * itself is ordered by `occurred_at`, not insertion order, so a late event
 * lands where it belongs.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTenantTransaction } from "../db";
import { listAssignableMembers, type AssignableMember } from "../crm-ownership";
import { searchParties } from "../parties-service";
import { isChannelKey, type ChannelKey } from "../channels/channel-capabilities";
import {
  INBOX_PAGE_SIZE,
  inboxFilterQuery,
  inboxOffset,
  type InboxFilters,
} from "./inbox-filters";

export type ConversationDirection = "inbound" | "outbound" | "internal" | "system";
export type ConversationEventKind =
  | "message"
  | "note"
  | "order"
  | "identity"
  | "assignment"
  | "status"
  | "sync";
export type ConversationDeliveryState =
  | "received"
  | "queued"
  | "sent"
  | "delivered"
  | "read"
  | "failed"
  | "not_applicable";

export interface IngestConversationEventInput {
  businessId: string;
  locationId?: string | null;
  channel: ChannelKey;
  connectionId?: string | null;
  providerConversationId: string;
  providerEventId?: string | null;
  /** Must be stable across every retry of the same provider event. */
  idempotencyKey: string;
  occurredAt?: string | null;
  direction: ConversationDirection;
  kind: ConversationEventKind;
  body?: string | null;
  partyId?: string | null;
  identityState?: "unmatched" | "ambiguous" | "needs_review";
  contactLabel?: string | null;
  contactPhone?: string | null;
  actorMembershipId?: string | null;
  actorLabel?: string | null;
  deliveryState?: ConversationDeliveryState;
  error?: string | null;
  metadata?: Record<string, unknown>;
  sourceUrl?: string | null;
  needsAttention?: boolean;
  syncState?: "live" | "idle" | "degraded" | "error";
  syncError?: string | null;
}

export interface IngestConversationEventResult {
  conversationId: string;
  eventId: string | null;
  duplicate: boolean;
}

const PREVIEW_LENGTH = 160;

function previewOf(body: string | null | undefined): string | null {
  const text = (body ?? "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH - 1)}…` : text;
}

/**
 * Record one provider/system event. Safe to call on every retry: a duplicate
 * delivery is a no-op that names the conversation it belonged to.
 */
export async function recordConversationEvent(
  input: IngestConversationEventInput,
): Promise<IngestConversationEventResult> {
  if (!isChannelKey(input.channel)) throw new Error("invalid_channel");
  const occurredAt = input.occurredAt ?? new Date().toISOString();
  const providerConversationId = input.providerConversationId.trim().slice(0, 200);
  if (!providerConversationId) throw new Error("invalid_provider_conversation");

  return withTenantTransaction(input.businessId, async (client: PoolClient) => {
    const { rows: conversationRows } = await client.query<{ id: string }>(
      `INSERT INTO crm_conversations
         (business_id, location_id, channel, connection_id, provider_conversation_id,
          party_id, identity_state, contact_label, contact_phone, source_url, sync_state)
       VALUES ($1, $2, $3, $4, $5, $6,
               CASE WHEN $6::uuid IS NULL THEN $7 ELSE 'matched' END,
               $8, $9, $10, $11)
       ON CONFLICT (business_id, channel, provider_conversation_id) DO UPDATE SET
         updated_at = now(),
         location_id = COALESCE(crm_conversations.location_id, EXCLUDED.location_id),
         connection_id = COALESCE(crm_conversations.connection_id, EXCLUDED.connection_id),
         party_id = COALESCE(crm_conversations.party_id, EXCLUDED.party_id),
         identity_state = CASE
           WHEN crm_conversations.party_id IS NULL AND EXCLUDED.party_id IS NOT NULL
           THEN 'matched'
           ELSE crm_conversations.identity_state
         END,
         contact_label = CASE
           WHEN crm_conversations.contact_label = '' AND EXCLUDED.contact_label <> ''
           THEN EXCLUDED.contact_label
           ELSE crm_conversations.contact_label
         END,
         contact_phone = COALESCE(crm_conversations.contact_phone, EXCLUDED.contact_phone),
         source_url = COALESCE(crm_conversations.source_url, EXCLUDED.source_url)
       RETURNING id`,
      [
        input.businessId,
        input.locationId ?? null,
        input.channel,
        input.connectionId ?? null,
        providerConversationId,
        input.partyId ?? null,
        input.identityState ?? "unmatched",
        (input.contactLabel ?? "").trim().slice(0, 200),
        input.contactPhone ?? null,
        input.sourceUrl ?? null,
        input.syncState ?? "live",
      ],
    );
    const conversationId = conversationRows[0].id;

    const { rows: eventRows } = await client.query<{ id: string }>(
      `INSERT INTO crm_conversation_events
         (business_id, conversation_id, direction, kind, provider_event_id,
          idempotency_key, occurred_at, body, actor_membership_id, actor_label,
          delivery_state, error, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
       ON CONFLICT (business_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        input.businessId,
        conversationId,
        input.direction,
        input.kind,
        input.providerEventId ?? null,
        input.idempotencyKey.slice(0, 240),
        occurredAt,
        input.body ?? null,
        input.actorMembershipId ?? null,
        input.actorLabel ?? null,
        input.deliveryState ?? (input.kind === "note" ? "not_applicable" : "received"),
        input.error ?? null,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    const eventId = eventRows[0]?.id ?? null;
    if (!eventId) return { conversationId, eventId: null, duplicate: true };

    const inbound = input.direction === "inbound";
    await client.query(
      `UPDATE crm_conversations c SET
         last_event_at = GREATEST(COALESCE(c.last_event_at, $2::timestamptz), $2::timestamptz),
         last_preview = CASE
           WHEN c.last_event_at IS NULL OR $2::timestamptz >= c.last_event_at THEN $3
           ELSE c.last_preview
         END,
         last_inbound_at = CASE
           WHEN $4 THEN GREATEST(COALESCE(c.last_inbound_at, $2::timestamptz), $2::timestamptz)
           ELSE c.last_inbound_at
         END,
         unread_count = c.unread_count + CASE WHEN $4 THEN 1 ELSE 0 END,
         needs_attention = c.needs_attention OR $5,
         status = CASE WHEN c.status = 'resolved' AND $4 THEN 'open' ELSE c.status END,
         resolved_at = CASE WHEN c.status = 'resolved' AND $4 THEN NULL ELSE c.resolved_at END,
         sync_state = $6,
         sync_error = $7,
         updated_at = now()
       WHERE c.id = $1 AND c.business_id = $8`,
      [
        conversationId,
        occurredAt,
        previewOf(input.body),
        inbound,
        input.needsAttention ?? false,
        input.syncState ?? "live",
        input.syncError ?? null,
        input.businessId,
      ],
    );

    return { conversationId, eventId, duplicate: false };
  });
}

export interface InboxConversationRow extends Record<string, unknown> {
  id: string;
  location_id: string | null;
  channel: ChannelKey;
  connection_id: string | null;
  provider_conversation_id: string;
  party_id: string | null;
  party_name: string | null;
  identity_state: string;
  contact_label: string;
  contact_phone: string | null;
  assigned_membership_id: string | null;
  assignee_name: string | null;
  status: string;
  needs_attention: boolean;
  unread_count: number;
  last_event_at: string | null;
  last_inbound_at: string | null;
  last_preview: string | null;
  source_url: string | null;
  sync_state: string;
  sync_error: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

const SUMMARY_COLUMNS = `c.id, c.location_id, c.channel, c.connection_id,
       c.provider_conversation_id, c.party_id, p.name AS party_name,
       c.identity_state, c.contact_label, c.contact_phone,
       c.assigned_membership_id, u.full_name AS assignee_name,
       c.status, c.needs_attention, c.unread_count, c.last_event_at,
       c.last_inbound_at, c.last_preview, c.source_url, c.sync_state,
       c.sync_error, c.resolved_at, c.created_at, c.updated_at`;

const SUMMARY_FROM = `FROM crm_conversations c
  LEFT JOIN parties p ON p.business_id = c.business_id AND p.id = c.party_id
  LEFT JOIN users u ON u.business_id = c.business_id AND u.id = c.assigned_membership_id`;

export interface InboxListResult {
  conversations: InboxConversationRow[];
  total: number;
  page: number;
  pageSize: number;
}

export async function listInboxConversations(
  businessId: string,
  filters: InboxFilters,
): Promise<InboxListResult> {
  const { clauses, params } = inboxFilterQuery(businessId, filters);
  const where = clauses.join(" AND ");
  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;

  const { rows } = await query<InboxConversationRow>(
    `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_FROM}
      WHERE ${where}
      ORDER BY c.needs_attention DESC, c.last_event_at DESC NULLS LAST, c.created_at DESC
      LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, INBOX_PAGE_SIZE, inboxOffset(filters)],
  );
  const { rows: countRows } = await query<{ total: number }>(
    `SELECT count(*)::int AS total ${SUMMARY_FROM} WHERE ${where}`,
    params,
  );
  return {
    conversations: rows,
    total: countRows[0]?.total ?? 0,
    page: filters.page,
    pageSize: INBOX_PAGE_SIZE,
  };
}

export interface InboxEventRow extends Record<string, unknown> {
  id: string;
  direction: ConversationDirection;
  kind: ConversationEventKind;
  provider_event_id: string | null;
  occurred_at: string;
  body: string | null;
  actor_membership_id: string | null;
  actor_name: string | null;
  actor_label: string | null;
  delivery_state: ConversationDeliveryState;
  error: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface InboxOrderRow extends Record<string, unknown> {
  id: string;
  order_number: string;
  status: string;
  type: string;
  total: string;
  opened_at: string;
}

export interface InboxProposedOrderRow extends Record<string, unknown> {
  id: string;
  status: string;
  fulfillment: string;
  note: string | null;
  delivery_address: string | null;
  lines: unknown;
  preview_subtotal: string;
  preview_discount: string;
  preview_tax: string;
  preview_total: string;
  canonical_order_id: string | null;
  canonical_order_status: string | null;
  canonical_order_number: string | null;
  created_at: string;
}

export interface InboxConversationDetail extends InboxConversationRow {
  events: InboxEventRow[];
  orders: InboxOrderRow[];
  proposedOrders: InboxProposedOrderRow[];
  suggestedCustomers: { id: string; name: string; phone: string | null; email: string | null }[];
}

export async function getInboxConversation(
  businessId: string,
  conversationId: string,
): Promise<InboxConversationDetail | null> {
  const { rows } = await query<InboxConversationRow>(
    `SELECT ${SUMMARY_COLUMNS} ${SUMMARY_FROM}
      WHERE c.business_id = $1 AND c.id = $2`,
    [businessId, conversationId],
  );
  const conversation = rows[0];
  if (!conversation) return null;

  const [{ rows: events }, { rows: orders }, { rows: proposedOrders }] = await Promise.all([
    query<InboxEventRow>(
      `SELECT e.id, e.direction, e.kind, e.provider_event_id, e.occurred_at, e.body,
              e.actor_membership_id, u.full_name AS actor_name, e.actor_label,
              e.delivery_state, e.error, e.metadata, e.created_at
         FROM crm_conversation_events e
         LEFT JOIN users u ON u.business_id = e.business_id AND u.id = e.actor_membership_id
        WHERE e.business_id = $1 AND e.conversation_id = $2
        ORDER BY e.occurred_at ASC, e.created_at ASC
        LIMIT 500`,
      [businessId, conversationId],
    ),
    conversation.party_id
      ? query<InboxOrderRow>(
          `SELECT o.id, o.order_number::text AS order_number, o.status, o.type,
                  o.total::text AS total, o.opened_at
             FROM orders o
             JOIN locations l ON l.id = o.location_id
            WHERE l.business_id = $1 AND o.customer_id = $2
            ORDER BY o.opened_at DESC
            LIMIT 10`,
          [businessId, conversation.party_id],
        )
      : Promise.resolve({ rows: [] as InboxOrderRow[] }),
    query<InboxProposedOrderRow>(
      `SELECT po.id, po.status, po.fulfillment, po.note, po.delivery_address, po.lines,
              po.preview_subtotal::text AS preview_subtotal,
              (po.preview_subtotal + po.preview_tax - po.preview_total)::text AS preview_discount,
              po.preview_tax::text AS preview_tax,
              po.preview_total::text AS preview_total,
              po.canonical_order_id,
              o.status AS canonical_order_status,
              o.order_number::text AS canonical_order_number,
              po.created_at
         FROM crm_proposed_orders po
         LEFT JOIN orders o ON o.id = po.canonical_order_id
        WHERE po.business_id = $1 AND po.conversation_id = $2
        ORDER BY po.created_at DESC
        LIMIT 20`,
      [businessId, conversationId],
    ),
  ]);

  // A possible match is shown, never applied. Only a person's confirmation
  // writes `party_id` (linkConversationParty below).
  const suggestedCustomers =
    conversation.party_id || conversation.identity_state === "matched"
      ? []
      : (
          await searchParties(
            businessId,
            conversation.contact_phone || conversation.contact_label,
            { roles: ["Customer"], limit: 5 },
          )
        ).map((party) => ({
          id: party.id,
          name: party.displayName,
          phone: party.phone ?? null,
          email: party.email ?? null,
        }));

  return { ...conversation, events, orders, proposedOrders, suggestedCustomers };
}

export async function listInboxMembers(businessId: string): Promise<AssignableMember[]> {
  return listAssignableMembers(businessId);
}

type Mutation =
  | { action: "assign"; memberId: string | null }
  | { action: "status"; status: "open" | "pending" | "resolved" }
  | { action: "read" }
  | { action: "link_party"; partyId: string }
  | { action: "request_identity_review" };

export type ConversationMutationResult =
  | { ok: true }
  | { ok: false; error: "not_found" | "invalid_action" | "invalid_party" };

/**
 * Apply one staff action. Every action that changes the relationship writes an
 * event, so the timeline explains itself and the audit is the conversation.
 */
export async function mutateConversation(input: {
  businessId: string;
  conversationId: string;
  actorMembershipId: string;
  actorLabel: string | null;
  mutation: Mutation;
}): Promise<ConversationMutationResult> {
  const { businessId, conversationId, actorMembershipId, actorLabel, mutation } = input;

  return withTenantTransaction(businessId, async (client) => {
    const { rows } = await client.query<{
      id: string;
      status: string;
      party_id: string | null;
      identity_state: string;
    }>(
      `SELECT id, status, party_id, identity_state
         FROM crm_conversations
        WHERE business_id = $1 AND id = $2
        FOR UPDATE`,
      [businessId, conversationId],
    );
    const conversation = rows[0];
    if (!conversation) return { ok: false as const, error: "not_found" as const };

    let body: string | null = null;
    let kind: ConversationEventKind = "status";
    let metadata: Record<string, unknown> = {};

    if (mutation.action === "assign") {
      if (mutation.memberId) {
        // The composite foreign key would refuse another tenant's member, but
        // checking here gives a named error instead of a constraint violation.
        const { rows: member } = await client.query<{ id: string; full_name: string | null }>(
          `SELECT id, full_name FROM users WHERE business_id = $1 AND id = $2`,
          [businessId, mutation.memberId],
        );
        if (!member[0]) return { ok: false as const, error: "invalid_action" as const };
        await client.query(
          `UPDATE crm_conversations
              SET assigned_membership_id = $3, updated_at = now()
            WHERE business_id = $1 AND id = $2`,
          [businessId, conversationId, mutation.memberId],
        );
        body = `گفتگو به ${member[0].full_name ?? "همکار"} سپرده شد`;
      } else {
        await client.query(
          `UPDATE crm_conversations
              SET assigned_membership_id = NULL, updated_at = now()
            WHERE business_id = $1 AND id = $2`,
          [businessId, conversationId],
        );
        body = "سپردن گفتگو برداشته شد";
      }
      kind = "assignment";
    } else if (mutation.action === "status") {
      await client.query(
        `UPDATE crm_conversations
            SET status = $3,
                resolved_at = CASE WHEN $3 = 'resolved' THEN now() ELSE NULL END,
                needs_attention = CASE WHEN $3 = 'resolved' THEN false ELSE needs_attention END,
                updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, conversationId, mutation.status],
      );
      body = mutation.status === "resolved" ? "گفتگو حل شد" : `وضعیت گفتگو: ${mutation.status}`;
      kind = "status";
    } else if (mutation.action === "read") {
      await client.query(
        `UPDATE crm_conversations
            SET unread_count = 0, updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, conversationId],
      );
      kind = "status";
      body = null;
    } else if (mutation.action === "link_party") {
      const { rows: party } = await client.query<{ id: string; name: string; roles: string[] | null }>(
        `SELECT id, name, roles
           FROM parties
          WHERE business_id = $1 AND id = $2 AND is_active AND merged_into_id IS NULL`,
        [businessId, mutation.partyId],
      );
      const found = party[0];
      if (!found || !(found.roles ?? []).includes("customer")) {
        return { ok: false as const, error: "invalid_party" as const };
      }
      await client.query(
        `UPDATE crm_conversations
            SET party_id = $3, identity_state = 'matched',
                contact_label = $4, needs_attention = false, updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, conversationId, found.id, found.name.slice(0, 200)],
      );
      body = `مشتری به «${found.name}» متصل شد`;
      kind = "identity";
      metadata = { partyId: found.id, previousState: conversation.identity_state };
    } else {
      await client.query(
        `UPDATE crm_conversations
            SET identity_state = 'needs_review', needs_attention = true, updated_at = now()
          WHERE business_id = $1 AND id = $2`,
        [businessId, conversationId],
      );
      body = "بازبینی هویت درخواست شد";
      kind = "identity";
    }

    if (body) {
      await client.query(
        `INSERT INTO crm_conversation_events
           (business_id, conversation_id, direction, kind, idempotency_key,
            occurred_at, body, actor_membership_id, actor_label, delivery_state, metadata)
         VALUES ($1, $2, 'internal', $3, $4, now(), $5, $6, $7, 'not_applicable', $8::jsonb)
         ON CONFLICT (business_id, idempotency_key) DO NOTHING`,
        [
          businessId,
          conversationId,
          kind,
          `staff:${conversationId}:${randomUUID()}`,
          body,
          actorMembershipId,
          actorLabel,
          JSON.stringify(metadata),
        ],
      );
    }

    return { ok: true as const };
  });
}

/**
 * Append one event to an **existing** conversation.
 *
 * `recordConversationEvent` is for provider ingestion, where the conversation
 * may not exist yet and is identified by its provider thread. Staff actions
 * already know the conversation, so they use this instead — routing a note
 * through the provider path would create a second manual conversation for the
 * same thread, which is the duplicate this schema exists to prevent.
 */
export async function appendConversationEvent(input: {
  businessId: string;
  conversationId: string;
  direction: ConversationDirection;
  kind: ConversationEventKind;
  idempotencyKey: string;
  occurredAt?: string | null;
  body: string | null;
  actorMembershipId?: string | null;
  actorLabel?: string | null;
  deliveryState?: ConversationDeliveryState;
  metadata?: Record<string, unknown>;
  needsAttention?: boolean;
}): Promise<{ ok: true; eventId: string | null; duplicate: boolean } | { ok: false; error: "not_found" }> {
  return withTenantTransaction(input.businessId, async (client) => {
    const { rows: conversationRows } = await client.query<{ id: string }>(
      `SELECT id FROM crm_conversations WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [input.businessId, input.conversationId],
    );
    if (!conversationRows[0]) return { ok: false as const, error: "not_found" as const };

    const occurredAt = input.occurredAt ?? new Date().toISOString();
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO crm_conversation_events
         (business_id, conversation_id, direction, kind, idempotency_key,
          occurred_at, body, actor_membership_id, actor_label, delivery_state, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
       ON CONFLICT (business_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [
        input.businessId,
        input.conversationId,
        input.direction,
        input.kind,
        input.idempotencyKey.slice(0, 240),
        occurredAt,
        input.body,
        input.actorMembershipId ?? null,
        input.actorLabel ?? null,
        input.deliveryState ?? "not_applicable",
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    const eventId = rows[0]?.id ?? null;
    if (!eventId) return { ok: true as const, eventId: null, duplicate: true };

    const inbound = input.direction === "inbound";
    await client.query(
      `UPDATE crm_conversations c SET
         last_event_at = GREATEST(COALESCE(c.last_event_at, $2::timestamptz), $2::timestamptz),
         last_preview = CASE
           WHEN c.last_event_at IS NULL OR $2::timestamptz >= c.last_event_at THEN $3
           ELSE c.last_preview
         END,
         last_inbound_at = CASE
           WHEN $4 THEN GREATEST(COALESCE(c.last_inbound_at, $2::timestamptz), $2::timestamptz)
           ELSE c.last_inbound_at
         END,
         unread_count = c.unread_count + CASE WHEN $4 THEN 1 ELSE 0 END,
         needs_attention = c.needs_attention OR $5,
         updated_at = now()
       WHERE c.id = $1 AND c.business_id = $6`,
      [
        input.conversationId,
        occurredAt,
        previewOf(input.body),
        inbound,
        input.needsAttention ?? false,
        input.businessId,
      ],
    );
    return { ok: true as const, eventId, duplicate: false };
  });
}

/**
 * Add an internal note. It is a conversation event, not a CRM activity:
 * activities are the customer's follow-up record and are created through
 * `crm-service`; a note here is what the team knows about this thread.
 */
export async function addInternalNote(input: {
  businessId: string;
  conversationId: string;
  actorMembershipId: string;
  actorLabel: string | null;
  body: string;
  idempotencyKey: string;
}): Promise<{ ok: true } | { ok: false; error: "not_found" | "empty_note" }> {
  const body = input.body.trim();
  if (!body) return { ok: false, error: "empty_note" };
  const result = await appendConversationEvent({
    businessId: input.businessId,
    conversationId: input.conversationId,
    direction: "internal",
    kind: "note",
    idempotencyKey: input.idempotencyKey,
    body,
    actorMembershipId: input.actorMembershipId,
    actorLabel: input.actorLabel,
    deliveryState: "not_applicable",
  });
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

/**
 * The "possible matches" search behind manual identity linking. It is the CRM's
 * own directory search, so a hidden or merged party cannot be linked.
 */
export async function searchInboxCustomers(businessId: string, q: string) {
  const parties = await searchParties(businessId, q, { roles: ["Customer"], limit: 10 });
  return parties.map((party) => ({
    id: party.id,
    name: party.displayName,
    phone: party.phone ?? null,
    email: party.email ?? null,
  }));
}

/**
 * Mirror one WooCommerce order into the inbox.
 *
 * This is the supported channel path today: an order event is a real provider
 * event with stable ids, but it is **not** a chat message — the event says what
 * the store recorded, and the conversation's reply composer stays absent
 * because the capability registry says WooCommerce cannot send.
 *
 * `idempotencyKey` includes the order status and modification time, so a
 * webhook replay is a no-op while a genuine state change (paid → completed)
 * appears as a new event in the same conversation.
 */
export async function recordWooOrderConversationEvent(input: {
  businessId: string;
  connectionId: string;
  locationId: string | null;
  order: {
    id: number | string;
    number?: string | number | null;
    status?: string | null;
    total?: string | null;
    date_created?: string | null;
    date_modified?: string | null;
    customer_id?: number | string | null;
    billing?: { first_name?: string; last_name?: string; email?: string; phone?: string } | null;
  };
  partyId: string | null;
  sourceUrl?: string | null;
}): Promise<IngestConversationEventResult> {
  const orderId = String(input.order.id);
  const status = input.order.status ?? "unknown";
  const occurredAt = input.order.date_modified ?? input.order.date_created ?? new Date().toISOString();
  const billing = input.order.billing ?? {};
  const name = [billing.first_name, billing.last_name].filter(Boolean).join(" ").trim();
  const label = name || billing.email || billing.phone || `سفارش #${orderId}`;
  const number = input.order.number ?? orderId;

  return recordConversationEvent({
    businessId: input.businessId,
    locationId: input.locationId,
    channel: "woocommerce",
    connectionId: input.connectionId,
    providerConversationId: `woocommerce:${input.connectionId}:order:${orderId}`,
    providerEventId: `order:${orderId}:${status}:${input.order.date_modified ?? input.order.date_created ?? ""}`,
    idempotencyKey: `woocommerce:${input.connectionId}:order:${orderId}:${status}:${
      input.order.date_modified ?? input.order.date_created ?? ""
    }`,
    occurredAt,
    direction: "inbound",
    kind: "order",
    body: `رویداد سفارش ووکامرس #${number} — وضعیت «${status}»`,
    partyId: input.partyId,
    identityState: input.partyId ? undefined : "unmatched",
    contactLabel: label,
    contactPhone: billing.phone ?? null,
    deliveryState: "not_applicable",
    metadata: {
      remoteOrderId: orderId,
      remoteStatus: status,
      total: input.order.total ?? null,
    },
    sourceUrl: input.sourceUrl ?? null,
  });
}
