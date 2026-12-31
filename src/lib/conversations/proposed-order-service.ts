/**
 * Proposed orders: an inquiry becomes a draft, and only a person's confirmation
 * turns it into a real sale (issue #1087).
 *
 * ## The boundary
 *
 * The draft path reads the catalogue and automatic promotions to snapshot
 * the expected totals. It does not deduct stock, post a journal entry, take
 * a payment, mint an invoice or record a promotion application. Only explicit
 * confirmation calls `createOrder`, as used by the POS, CMS checkout and
 * offline replay.
 *
 * ## Exactly once
 *
 * Confirmation passes the draft's own id as `clientRequestId`. `createOrder`
 * already treats that key as "this submission, not a new purchase": a
 * double-click, a lost response retried by the browser, or two staff confirming
 * simultaneously all resolve to the one order the first attempt committed.
 *
 * ## Catalogue drift
 *
 * Confirmation re-prices and compares against the draft's snapshot. If a price
 * changed, a product disappeared or a line was added to the catalogue since the
 * draft, the answer is `price_changed` and the person reviews again. A draft
 * must never quietly become a different sale.
 */
import type { Role } from "../auth-edge";
import { query } from "../db";
import { formatPersianNumber } from "../digits";
import { resolveCartItems } from "../order-cart";
import { createOrder } from "../order-mutations";
import { computeOrderTotals, type DiscountInput } from "../orders";
import { listPromotions } from "../promotions-service";
import { appendConversationEvent } from "./conversation-service";
import {
  canProposeOrder,
  priceProposedLines,
  proposedPreviewDrift,
  type PricedProposedLine,
  type ProposedOrderLineInput,
} from "./proposed-order-policy";

const NO_DISCOUNT: DiscountInput = { type: null };

export interface ProposedOrderDraft {
  id: string;
  status: string;
  fulfillment: "pickup" | "delivery";
  note: string | null;
  deliveryAddress: string | null;
  lines: PricedProposedLine[];
  previewSubtotal: number;
  previewDiscount: number;
  previewTax: number;
  previewTotal: number;
  canonicalOrderId: string | null;
  canonicalOrderNumber: string | null;
  canonicalOrderStatus: string | null;
}

export type DraftResult =
  | { ok: true; proposal: ProposedOrderDraft; duplicate: boolean }
  | { ok: false; error: string; status: number };

interface ProposalRow extends Record<string, unknown> {
  id: string;
  location_id: string;
  conversation_id: string;
  party_id: string;
  status: string;
  fulfillment: "pickup" | "delivery";
  delivery_address: string | null;
  note: string | null;
  lines: PricedProposedLine[];
  preview_subtotal: string;
  preview_tax: string;
  preview_total: string;
  canonical_order_id: string | null;
  canonical_order_number: string | null;
  canonical_order_status: string | null;
}

function toDraft(row: ProposalRow): ProposedOrderDraft {
  const previewSubtotal = Number(row.preview_subtotal);
  const previewTax = Number(row.preview_tax);
  const previewTotal = Number(row.preview_total);
  return {
    id: row.id,
    status: row.status,
    fulfillment: row.fulfillment,
    note: row.note,
    deliveryAddress: row.delivery_address,
    lines: Array.isArray(row.lines) ? row.lines : [],
    previewSubtotal,
    // Like confirmation, a CRM draft has no manual discount or delivery fee.
    previewDiscount: previewSubtotal + previewTax - previewTotal,
    previewTax,
    previewTotal,
    canonicalOrderId: row.canonical_order_id,
    canonicalOrderNumber: row.canonical_order_number,
    canonicalOrderStatus: row.canonical_order_status,
  };
}

async function loadProposal(businessId: string, id: string): Promise<ProposalRow | null> {
  const { rows } = await query<ProposalRow>(
    `SELECT po.id, po.location_id, po.conversation_id, po.party_id, po.status,
            po.fulfillment, po.delivery_address, po.note, po.lines,
            po.preview_subtotal::text AS preview_subtotal,
            po.preview_tax::text AS preview_tax,
            po.preview_total::text AS preview_total,
            po.canonical_order_id,
            o.order_number::text AS canonical_order_number,
            o.status AS canonical_order_status
       FROM crm_proposed_orders po
       LEFT JOIN orders o ON o.id = po.canonical_order_id
      WHERE po.business_id = $1 AND po.id = $2`,
    [businessId, id],
  );
  return rows[0] ?? null;
}

export async function createProposedOrder(input: {
  businessId: string;
  conversationId: string;
  actorMembershipId: string;
  actorLabel: string | null;
  locationId?: string | null;
  fulfillment: "pickup" | "delivery";
  deliveryAddress?: string | null;
  note?: string | null;
  lines: ProposedOrderLineInput[];
  clientKey: string;
}): Promise<DraftResult> {
  const { rows: conversations } = await query<{
    id: string;
    party_id: string | null;
    identity_state: string;
    location_id: string | null;
    channel: string;
    provider_conversation_id: string;
  }>(
    `SELECT id, party_id, identity_state, location_id, channel, provider_conversation_id
       FROM crm_conversations
      WHERE business_id = $1 AND id = $2`,
    [input.businessId, input.conversationId],
  );
  const conversation = conversations[0];
  if (!conversation) return { ok: false, error: "conversation_not_found", status: 404 };

  const gate = canProposeOrder({ identityState: conversation.party_id ? "matched" : conversation.identity_state });
  if (!gate.ok || !conversation.party_id) {
    return { ok: false, error: "customer_required", status: 409 };
  }

  // A retried draft submission is the same draft.
  const { rows: existing } = await query<ProposalRow>(
    `SELECT po.id, po.location_id, po.conversation_id, po.party_id, po.status,
            po.fulfillment, po.delivery_address, po.note, po.lines,
            po.preview_subtotal::text AS preview_subtotal,
            po.preview_tax::text AS preview_tax,
            po.preview_total::text AS preview_total,
            po.canonical_order_id,
            o.order_number::text AS canonical_order_number,
            o.status AS canonical_order_status
       FROM crm_proposed_orders po
       LEFT JOIN orders o ON o.id = po.canonical_order_id
      WHERE po.business_id = $1 AND po.client_key = $2`,
    [input.businessId, input.clientKey],
  );
  if (existing[0]) return { ok: true, proposal: toDraft(existing[0]), duplicate: true };

  const locationId = input.locationId ?? conversation.location_id;
  if (!locationId) return { ok: false, error: "no_location", status: 400 };
  const { rows: locations } = await query<{ id: string }>(
    `SELECT id FROM locations WHERE id = $1 AND business_id = $2`,
    [locationId, input.businessId],
  );
  if (!locations[0]) return { ok: false, error: "no_location", status: 400 };

  const deliveryAddress = input.fulfillment === "delivery" ? (input.deliveryAddress ?? "").trim() : null;
  if (input.fulfillment === "delivery" && !deliveryAddress) {
    return { ok: false, error: "address_required", status: 400 };
  }

  const resolved = await resolveCartItems(
    locationId,
    input.lines.map((line) => ({
      menuItemId: line.menuItemId,
      quantity: line.quantity,
      note: line.note ?? undefined,
    })),
  );
  if (!resolved.ok) return { ok: false, error: resolved.error, status: resolved.status };

  const priced = priceProposedLines(resolved.preparedItems);
  if (priced.lines.length === 0) return { ok: false, error: "no_items", status: 400 };

  // Use the same promotion catalogue and totals calculation as createOrder,
  // without issuing its sale or usage writes. Confirmation still prices afresh.
  const promotions = await listPromotions(input.businessId, false);
  const totals = computeOrderTotals(resolved.cartLines, NO_DISCOUNT, 0, promotions);

  const { rows: inserted } = await query<{ id: string }>(
    `INSERT INTO crm_proposed_orders
       (business_id, location_id, conversation_id, party_id, fulfillment,
        delivery_address, note, lines, preview_subtotal, preview_tax, preview_total,
        source_channel, source_provider_ref, client_key, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (business_id, client_key) DO NOTHING
     RETURNING id`,
    [
      input.businessId,
      locationId,
      input.conversationId,
      conversation.party_id,
      input.fulfillment,
      deliveryAddress,
      input.note?.trim() || null,
      JSON.stringify(priced.lines),
      totals.subtotal,
      totals.tax,
      totals.total,
      conversation.channel,
      conversation.provider_conversation_id,
      input.clientKey,
      input.actorMembershipId,
    ],
  );

  if (!inserted[0]) {
    const { rows: raced } = await query<ProposalRow>(
      `SELECT po.id, po.location_id, po.conversation_id, po.party_id, po.status,
              po.fulfillment, po.delivery_address, po.note, po.lines,
              po.preview_subtotal::text AS preview_subtotal,
              po.preview_tax::text AS preview_tax,
              po.preview_total::text AS preview_total,
              po.canonical_order_id,
              o.order_number::text AS canonical_order_number,
              o.status AS canonical_order_status
         FROM crm_proposed_orders po
         LEFT JOIN orders o ON o.id = po.canonical_order_id
        WHERE po.business_id = $1 AND po.client_key = $2`,
      [input.businessId, input.clientKey],
    );
    if (raced[0]) return { ok: true, proposal: toDraft(raced[0]), duplicate: true };
    return { ok: false, error: "draft_failed", status: 500 };
  }

  const proposalId = inserted[0].id;
  await appendConversationEvent({
    businessId: input.businessId,
    conversationId: input.conversationId,
    direction: "internal",
    kind: "order",
    idempotencyKey: `proposed-order-created:${proposalId}`,
    body: `پیش‌نویس سفارش ساخته شد — ${priced.lines.length} قلم، مبلغ برآوردی ${formatPersianNumber(totals.total)} ریال`,
    actorMembershipId: input.actorMembershipId,
    actorLabel: input.actorLabel,
    metadata: {
      proposedOrderId: proposalId,
      subtotal: totals.subtotal,
      discount: totals.discount,
      tax: totals.tax,
      total: totals.total,
    },
  });

  const stored = await loadProposal(input.businessId, proposalId);
  return { ok: true, proposal: toDraft(stored as ProposalRow), duplicate: false };
}

export type ConfirmResult =
  | {
      ok: true;
      orderId: string;
      orderNumber: number;
      orderStatus: string;
      alreadyConfirmed: boolean;
    }
  | { ok: false; error: string; status: number };

/**
 * Confirm a draft and create the canonical order exactly once.
 *
 * Deliberately no `holdKitchenDispatch`: a confirmed order is a decision, and
 * the kitchen board is the next step of that decision.
 */
export async function confirmProposedOrder(input: {
  businessId: string;
  proposalId: string;
  actorMembershipId: string;
  actorLabel: string | null;
  actorRole: Role;
}): Promise<ConfirmResult> {
  const proposal = await loadProposal(input.businessId, input.proposalId);
  if (!proposal) return { ok: false, error: "not_found", status: 404 };

  if (proposal.status === "confirmed" && proposal.canonical_order_id) {
    return {
      ok: true,
      orderId: proposal.canonical_order_id,
      orderNumber: Number(proposal.canonical_order_number ?? 0),
      orderStatus: proposal.canonical_order_status ?? "open",
      alreadyConfirmed: true,
    };
  }
  if (proposal.status === "cancelled") return { ok: false, error: "cancelled", status: 409 };

  const lines = Array.isArray(proposal.lines) ? proposal.lines : [];
  if (lines.length === 0) return { ok: false, error: "no_items", status: 400 };

  const resolved = await resolveCartItems(
    proposal.location_id,
    lines.map((line) => ({
      menuItemId: line.menuItemId,
      quantity: line.quantity,
      note: line.note ?? undefined,
    })),
  );
  if (!resolved.ok) return { ok: false, error: resolved.error, status: resolved.status };

  const priced = priceProposedLines(resolved.preparedItems);
  const drift = proposedPreviewDrift(
    lines.map((line) => ({
      menuItemId: line.menuItemId,
      unitPrice: line.unitPrice,
      quantity: line.quantity,
    })),
    priced.lines,
  );
  if (drift.drift) return { ok: false, error: "price_changed", status: 409 };

  const created = await createOrder({
    locationId: proposal.location_id,
    type: proposal.fulfillment === "delivery" ? "delivery" : "takeaway",
    customerId: proposal.party_id,
    note: proposal.note,
    discount: NO_DISCOUNT,
    items: lines.map((line) => ({
      menuItemId: line.menuItemId,
      quantity: line.quantity,
      note: line.note ?? undefined,
    })),
    openedBy: input.actorMembershipId,
    // The draft's own id is the exactly-once key: a double-click, a retry or a
    // second confirmer all resolve to the order the first attempt committed.
    clientRequestId: proposal.id,
    actorRole: input.actorRole,
    delivery:
      proposal.fulfillment === "delivery"
        ? { address: proposal.delivery_address ?? "", fee: 0 }
        : null,
  });
  if (!created.ok) return { ok: false, error: created.error, status: created.status };

  await query(
    `UPDATE crm_proposed_orders
        SET status = 'confirmed', canonical_order_id = $3,
            confirmed_by = $4, confirmed_at = now(), updated_at = now()
      WHERE business_id = $1 AND id = $2 AND status = 'draft'`,
    [input.businessId, proposal.id, created.data.id, input.actorMembershipId],
  );

  await appendConversationEvent({
    businessId: input.businessId,
    conversationId: proposal.conversation_id,
    direction: "internal",
    kind: "order",
    idempotencyKey: `proposed-order-confirmed:${proposal.id}`,
    body: `سفارش شمارهٔ ${created.data.orderNumber} ثبت شد`,
    actorMembershipId: input.actorMembershipId,
    actorLabel: input.actorLabel,
    metadata: {
      proposedOrderId: proposal.id,
      orderId: created.data.id,
      orderNumber: created.data.orderNumber,
    },
  });

  return {
    ok: true,
    orderId: created.data.id,
    orderNumber: created.data.orderNumber,
    orderStatus: "open",
    alreadyConfirmed: false,
  };
}
