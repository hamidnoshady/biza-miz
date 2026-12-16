/**
 * Shared order-creation / add-items transactions (DB-touching; not unit-
 * tested directly, per repo convention — order-totals.ts's note applies
 * here too). Extracted out of the API route handlers so the same logic
 * backs both the synchronous POST /api/orders[/*] routes (Phase 2/4) and
 * the offline-queue replay path (sync-events.ts, Phase 5) — an order
 * created while offline must behave identically to one created online.
 */
import { getPool, query } from "./db";
import { createDeliveryForOrder } from "./delivery-service";
import { isFeatureEnabled } from "./features";
import {
  resolveCartItems,
  resolveLineModifiers,
  validateItemShape,
  type CartItemInput,
} from "./order-cart";
import {
  computeOrderTotals,
  promotionEvaluationFor,
  type DiscountInput,
  type OrderTotals,
} from "./orders";
import { orderRequestFingerprint, normalizeClientRequestId } from "./checkout-idempotency";
import { MAX_ORDER_LINE_QUANTITY } from "./order-quantity";
import { recomputeOrderTotals } from "./order-totals";
import { lockOpenOrder } from "./order-lock";
import { ensureSessionForTable } from "./table-session-service";
import { listPromotions } from "./promotions-service";
import {
  businessIdForLocation,
  monthlyOrderCount,
} from "./plan-limits";
import { resolveLimitCeiling } from "./entitlement-service";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import type { Role } from "./auth";
import { appendSyncOutboxEvent } from "./sync-outbox";
import { recordOrderState, type OrderStateActor } from "./order-state-sync";
import {
  allocateOrderNumber,
  ensureOrderNumberLease,
  OrderNumberLeaseExhausted,
  resolveOrderNumberSource,
} from "./order-number-service";
import { isOrderNumberValue } from "./order-number-lease";
import { discountPercentForControl, normalizeVoidReason } from "./order-controls";
import { enforceOrderControl, recordOrderAudit, type OrderActor } from "./order-control-service";
import { createOrderChangeApprovalRequestInTransaction } from "./order-change-approval-store";
import { enqueueKitchenDispatch } from "./kitchen-dispatch";
import { getKitchenWorkflow, scheduleKitchenTicket } from "./kitchen-workflow";
import { recordKitchenItemsAdded, recordKitchenTicketCreated } from "./kitchen-alert-service";

/**
 * Writes one line's add-on snapshots, quantities included. One INSERT per
 * line for every path that creates order items, so the quantity column can
 * never be forgotten by a caller that still spells the INSERT by hand.
 */
export async function insertOrderItemModifiers(
  client: PoolClient,
  orderItemId: string,
  modifiers: { id: string; name: string; priceDelta: number; quantity: number }[],
): Promise<void> {
  if (modifiers.length === 0) return;
  await client.query(
    `INSERT INTO order_item_modifiers (order_item_id, modifier_id, name_snapshot, price_delta, quantity)
     SELECT $1, * FROM UNNEST($2::uuid[], $3::text[], $4::bigint[], $5::int[])`,
    [
      orderItemId,
      modifiers.map((m) => m.id),
      modifiers.map((m) => m.name),
      modifiers.map((m) => m.priceDelta),
      modifiers.map((m) => m.quantity),
    ],
  );
}

/**
 * Capture the recipe plus modifier deltas as an immutable per-unit snapshot.
 *
 * A modifier's `quantity` multiplies its ingredient requirement: «شات اضافه
 * ×۳» consumes three shots' worth of espresso per unit of the drink, and the
 * snapshot — not a later re-derivation — is what payment-time deduction reads,
 * so the quantity has to be baked in here.
 *
 * Exported for order-amendment-service.ts: a line added to an already-closed
 * order has to be snapshotted the same way an intake line is, or the replayed
 * consumption would fall back to today's recipe for it.
 */
export async function captureInventorySnapshot(
  client: PoolClient,
  orderItemId: string,
  menuItemId: string,
  modifiers: { id: string; quantity?: number }[],
): Promise<void> {
  const { rows } = await client.query<{
    inventory_item_id: string;
    required_quantity: string;
  }>(
    `WITH requirements AS (
       SELECT inventory_item_id, quantity::numeric AS qty
       FROM menu_item_ingredients WHERE menu_item_id=$1
       UNION ALL
       SELECT mi.inventory_item_id, mi.quantity_delta::numeric * pick.qty
       FROM modifier_ingredients mi
       JOIN UNNEST($2::uuid[], $3::int[]) AS pick(id, qty) ON pick.id = mi.modifier_id
     )
     SELECT inventory_item_id, sum(qty)::text required_quantity
     FROM requirements GROUP BY inventory_item_id`,
    [
      menuItemId,
      modifiers.map((m) => m.id),
      modifiers.map((m) => Math.max(1, Math.round(m.quantity ?? 1))),
    ],
  );
  for (const row of rows) {
    if (Number(row.required_quantity) < 0)
      throw new Error("negative_ingredient_requirement");
    if (row.required_quantity === "0" || Number(row.required_quantity) === 0)
      continue;
    await client.query(
      `INSERT INTO order_item_inventory_snapshots
       (order_item_id,inventory_item_id,required_quantity,source_menu_item_id,source_modifier_ids)
       VALUES($1,$2,$3,$4,$5)`,
      [
        orderItemId,
        row.inventory_item_id,
        row.required_quantity,
        menuItemId,
        // The audit column keeps the flat id list; the quantities live in the
        // required_quantity it produced.
        modifiers.map((m) => m.id),
      ],
    );
  }
}

export type MutationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; status: number };

export type OrderType = "dine_in" | "takeaway" | "delivery";

/** Delivery details supplied at intake for a `type: 'delivery'` order. */
export interface DeliveryInput {
  address: string;
  phone?: string | null;
  /** flat delivery fee, Rial — rides on the order's service_charge so it flows through payment + ledger. */
  fee?: number | null;
  /** optional courier assigned right at intake; otherwise the delivery starts pending on the dispatch board. */
  courierId?: string | null;
  note?: string | null;
}

export interface CreateOrderInput {
  locationId: string;
  type: OrderType;
  tableId?: string | null;
  /**
   * The printed table QR that produced this order, when one did (ESH-147).
   * Provenance only: the table itself is already resolved from the token by
   * `table-qr-service.ts`, and no pricing, session or dispatch decision reads
   * this column.
   */
  tableQrTokenId?: string | null;
  /**
   * Optional customer the sale is attributed to, picked at the till. Customers
   * are business-wide (see parties-service.ts), so it is validated against
   * the location's business rather than the location itself.
   */
  customerId?: string | null;
  guestCount?: number | null;
  note?: string | null;
  discount: DiscountInput;
  items: CartItemInput[];
  openedBy: string | null;
  /** required when type === 'delivery', ignored otherwise. */
  delivery?: DeliveryInput | null;
  /**
   * Client-generated id for this submission attempt (a `crypto.randomUUID()`
   * minted once per attempt and reused across retries of it — the same
   * contract as sync-events.ts's `clientEventId`). A repeat with the same id
   * for the same location returns the order already created rather than
   * inserting a second one, so a lost response or a proxy retry on the
   * synchronous POST /api/orders path can't double-order.
   *
   * Paired with a request fingerprint (issue #913 item 1): the same key with
   * a changed payload is rejected as `request_conflict` instead of silently
   * returning — or silently creating — the wrong sale.
   */
  clientRequestId?: string | null;
  /** Stable entity id used by site and cloud. Generated before the transaction when omitted. */
  orderId?: string;
  /**
   * Ids for the lines, in `items` order — set when replaying a peer's
   * order.create so both sides hold the same line ids. Generated when omitted.
   */
  itemIds?: readonly (string | null)[];
  /**
   * When the order was actually opened, set when replaying a peer's
   * order.create: a bill belongs to the shift and day it was opened in, not
   * to the moment the peer happened to receive it.
   */
  openedAt?: string | null;
  /**
   * The number the order was rung up under on the side that created it. Set
   * only when replaying a peer's `order.create`: it is the number already on
   * the guest's receipt, so the receiver stores it verbatim rather than
   * minting a second one. A direct sale leaves this unset and the allocator
   * issues one.
   */
  orderNumber?: number | string | null;
  /**
   * Replays run inside the sync engine's transaction, so they mint from the
   * lease this install already holds and never call the cloud while that
   * transaction holds its locks. The sync tick renews the block outside it.
   */
  leaseRenewal?: "auto" | "none";
  /** Actor role is persisted with the outbox event for permission-safe replay. */
  actorRole?: Role;
  /** False only while applying an event already present in the sync inbox. */
  recordSyncEvent?: boolean;
  /** Resolved by the originating server for an authenticated peer replay. */
  replayReadyOnSend?: boolean;
  /**
   * Skip the kitchen dispatch enqueue for this order (ESH-146).
   *
   * A website order is written before any staff member has seen it, and
   * kitchen dispatch is a *decision*: an unapproved order must not print a
   * ticket or appear on a KDS screen. The caller enqueues the same
   * `enqueueKitchenDispatch()` set when it accepts the order, which is
   * idempotent per (order, line set) — so accepting twice cannot print twice,
   * and no second dispatch subsystem exists.
   */
  holdKitchenDispatch?: boolean;
}

export interface CreateOrderOutput {
  id: string;
  orderNumber: number;
  type: OrderType;
  totals: OrderTotals;
  itemIds: string[];
}

interface OrderRow extends Record<string, unknown> {
  id: string;
  order_number: string;
  item_ids: string[];
  type: OrderType;
  subtotal: string;
  discount: string;
  tax: string;
  total: string;
}

interface Queryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/**
 * Looks up a prior order by its client-generated submission id. Used both
 * before the INSERT (the common case: the earlier attempt already committed)
 * and after a unique-violation on it (two near-simultaneous attempts raced
 * the check-then-insert above; the loser reads back what the winner just
 * committed instead of surfacing a 500 for what was, from the till's point
 * of view, a single submission).
 */
async function findOrderByClientRequestId(
  queryable: Queryable,
  locationId: string,
  clientRequestId: string,
): Promise<(CreateOrderOutput & { requestFingerprint: string | null }) | null> {
  const { rows } = await queryable.query<OrderRow & { request_fingerprint: string | null }>(
    `SELECT o.id, o.order_number, o.type, o.subtotal, o.discount, o.tax, o.total,
            o.request_fingerprint,
            COALESCE(array_agg(oi.id) FILTER (WHERE oi.id IS NOT NULL), ARRAY[]::uuid[]) AS item_ids
       FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
      WHERE o.location_id = $1 AND o.client_request_id = $2
      GROUP BY o.id`,
    [locationId, clientRequestId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    orderNumber: Number(row.order_number),
    type: row.type,
    itemIds: row.item_ids ?? [],
    requestFingerprint: row.request_fingerprint,
    totals: {
      subtotal: Number(row.subtotal),
      discount: Number(row.discount),
      tax: Number(row.tax),
      total: Number(row.total),
      lines: [],
    },
  };
}

/**
 * The dedupe verdict for a replayed key: the original order when the payload
 * still describes the same purchase, `request_conflict` when it does not
 * (issue #913 item 1 — never collapse two genuinely different purchases, and
 * never let a changed payload ride an already-committed sale). A stored NULL
 * fingerprint predates migration 0232 and is accepted for compatibility.
 */
function replayVerdict(
  existing: CreateOrderOutput & { requestFingerprint: string | null },
  requestFingerprint: string | null,
): MutationResult<CreateOrderOutput> {
  if (
    existing.requestFingerprint !== null &&
    requestFingerprint !== null &&
    existing.requestFingerprint !== requestFingerprint
  ) {
    return { ok: false, error: "request_conflict", status: 409 };
  }
  const { requestFingerprint: _stored, ...order } = existing;
  return { ok: true, data: order };
}

/** Same validation + transaction as POST /api/orders. */
export async function createOrder(
  input: CreateOrderInput,
): Promise<MutationResult<CreateOrderOutput>> {
  const shapeError = validateItemShape(input.items);
  if (shapeError) return { ok: false, error: shapeError, status: 400 };

  const businessId = await businessIdForLocation(input.locationId);
  if (input.type === "dine_in" && businessId) {
    // Dine-in is a table-service capability, but not a *reservations* one
    // (ESH-147). Enforce it at the shared mutation boundary as well: a caller
    // can post directly to /api/orders, replay an offline event or arrive from
    // the CMS checkout without ever fetching /api/tables, so route-prefix
    // gating alone cannot protect order creation. `dine_in` is its own gate so
    // a café that takes walk-ins but no bookings can still serve its tables.
    if (!(await isFeatureEnabled(businessId, "dine_in"))) {
      return { ok: false, error: "feature_disabled", status: 403 };
    }
  }

  // The monthly ceiling is deliberately NOT checked here (issue #913 item 10):
  // a retry of an already-accepted request — last allowed sale of the month,
  // response lost — must find its original order instead of being refused by
  // the very quota its own order consumed. It is enforced inside the
  // transaction, after the dedupe check and under a lock that keeps it
  // concurrency-atomic for genuinely new requests.

  // Delivery is an entitlement, not merely a screen: `/api/orders` can create
  // a `type: "delivery"` order directly, so the route-prefix feature gate on
  // `/api/deliveries` never sees it. Refusing it here — inside the domain
  // mutation both the HTTP route and the offline queue's replay call — is
  // what makes a disabled `delivery` feature hold for the POS UI, the orders
  // API, offline replays and any direct service invocation alike.
  if (input.type === "delivery" && businessId) {
    if (!(await isFeatureEnabled(businessId, "delivery"))) {
      return { ok: false, error: "feature_disabled", status: 403 };
    }
  }

  const customerId = input.customerId?.trim() || null;
  if (customerId) {
    const params: unknown[] = [customerId];
    if (businessId) params.push(businessId);
    // Issue #1446 — the party must not merely exist in this business: it must
    // be a customer. A supplier or employee party (and, in the reported case,
    // a site-only employee party that never arrived on the central server) may
    // not be attached to a sale. Every order-creation path — the POS route,
    // `/api/v1`, offline replay and the CMS intake — reaches this one function,
    // so the check cannot be bypassed by a caller that skipped the picker.
    const { rows: customer } = await query<{ id: string; roles: string[] | null }>(
      `SELECT id, roles FROM parties WHERE id = $1` +
        (businessId ? ` AND business_id = $2` : ``),
      params,
    );
    if (customer.length === 0)
      return { ok: false, error: "customer_not_found", status: 404 };
    if (!(customer[0].roles ?? []).includes("customer"))
      return { ok: false, error: "customer_role_required", status: 409 };
  }

  // The till asks for the table before it places a dine-in order, but a table
  // is still optional here: an imported sale or a queue-first workflow assigns
  // one afterwards from the order-progress screen. Takeaway/delivery remain
  // table-less as before. An already-seated table is accepted — a second order
  // on it is a party splitting its bill, and `ensureSessionForTable` below
  // joins the table's open session rather than opening a second one.
  const tableId = input.type === "dine_in" ? input.tableId ?? null : null;
  if (tableId) {
    const { rows: table } = await query<{ id: string; status: string }>(
      "SELECT id, status FROM dining_tables WHERE id = $1 AND location_id = $2 AND is_active",
      [tableId, input.locationId],
    );
    if (table.length === 0)
      return { ok: false, error: "table_not_found", status: 404 };
    if (table[0].status === "cleaning" || table[0].status === "out_of_service") {
      return { ok: false, error: "table_unavailable", status: 409 };
    }
  }

  // Delivery orders carry an address (required) and a flat fee. The fee is
  // set as the order's service_charge below so it's inside orders.total and
  // flows through payment + COGS/ledger with no delivery-specific handling.
  let deliveryAddress: string | null = null;
  let deliveryFee = 0;
  let deliveryCourierId: string | null = null;
  if (input.type === "delivery") {
    deliveryAddress = input.delivery?.address?.trim() || null;
    if (!deliveryAddress)
      return { ok: false, error: "address_required", status: 400 };
    const fee = Number(input.delivery?.fee ?? 0);
    if (!Number.isFinite(fee) || fee < 0)
      return { ok: false, error: "invalid_delivery_fee", status: 400 };
    deliveryFee = Math.round(fee);
    deliveryCourierId = input.delivery?.courierId ?? null;
    if (deliveryCourierId) {
      const { rows: courier } = await query<{ id: string }>(
        "SELECT id FROM couriers WHERE id = $1 AND location_id = $2 AND is_active",
        [deliveryCourierId, input.locationId],
      );
      if (courier.length === 0)
        return { ok: false, error: "courier_not_found", status: 404 };
    }
  }

  const resolved = await resolveCartItems(input.locationId, input.items);
  if (!resolved.ok)
    return { ok: false, error: resolved.error, status: resolved.status };
  const { cartLines, preparedItems } = resolved;

  const rawClientRequestId = input.clientRequestId ?? null;
  const clientRequestId = normalizeClientRequestId(rawClientRequestId);
  if (rawClientRequestId !== null && clientRequestId === null) {
    // A malformed key must fail loudly: dropping it would turn the caller's
    // exactly-once retry into a fresh sale — the exact bug this key prevents.
    return { ok: false, error: "invalid_client_request_id", status: 400 };
  }
  // Computed from the normalized input so the synchronous route and the
  // offline queue's replay derive the same value from the same payload.
  const requestFingerprint = clientRequestId ? orderRequestFingerprint(input) : null;
  const requestedOrderId = input.orderId ?? randomUUID();

  /*
   * A paired till sells from the block of numbers it leased (migration 0318).
   * The renewal is a cloud call, so it happens BEFORE this transaction starts
   * — never while it holds a row lock. It is a no-op unless the business is
   * hybrid and the block is at its low watermark; a failed renewal is not fatal
   * while numbers remain, and `allocateOrderNumber` below is the authority on
   * that.
   */
  if (businessId && input.leaseRenewal !== "none") {
    try {
      await ensureOrderNumberLease(businessId, { locationId: input.locationId });
    } catch (error) {
      // The renewal is advisory: `allocateOrderNumber` below still has every
      // number in the current block. A settings read or a pool hiccup must not
      // be the reason a sale cannot be rung up.
      console.error("order-number lease renewal failed:", error);
    }
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    if (clientRequestId) {
      // A replay of a submission this location already accepted — a lost
      // response, a proxy retry, or two near-simultaneous taps — returns the
      // order already created instead of burning an order_number and
      // inserting a second one. Checked before the INSERT (and before the
      // monthly ceiling — issue #913 item 10), inside this same transaction,
      // the same shape as sync-events.ts's client_event_id replay. A reused
      // key whose payload changed is a conflict, never a silent second
      // interpretation of somebody's sale (issue #913 item 1).
      const existing = await findOrderByClientRequestId(
        client,
        input.locationId,
        clientRequestId,
      );
      if (existing) {
        const verdict = replayVerdict(existing, requestFingerprint);
        await client.query("COMMIT");
        return verdict;
      }
    }

    if (businessId) {
      // Override-aware monthly-order ceiling (entitlement-service): a business
      // exception (§25) raises or lowers the plan's own limit. Enforced here —
      // AFTER the dedupe above — under the businesses row lock, so two
      // concurrent genuinely-new requests serialize and the second sees the
      // first's count, while a duplicate of an accepted request never reaches
      // this check at all.
      await client.query("SELECT id FROM businesses WHERE id = $1 FOR UPDATE", [businessId]);
      const ceiling = await resolveLimitCeiling(businessId, "monthly_order_limit", client);
      if (
        ceiling.limit !== null &&
        (await monthlyOrderCount(businessId, client)) >= ceiling.limit
      ) {
        await client.query("ROLLBACK");
        return { ok: false, error: "monthly_order_limit_exceeded", status: 403 };
      }
    }

    // The canonical pricing run happens inside the transaction with the same
    // active-promotion set the amendment path will later read (issue #913
    // item 4): creation used to price WITHOUT campaigns while
    // recomputeOrderTotals priced WITH them, so an order could change its
    // payable total the first time anything was amended. The candidate set is
    // snapshotted on the order (promotion_ids) so time-dependent eligibility
    // cannot drift for an already-open bill.
    const promotions = businessId ? await listPromotions(businessId, false, client) : [];
    const pricedAt = new Date();
    const totals = computeOrderTotals(cartLines, input.discount, deliveryFee, promotions, pricedAt);

    /*
     * Issue 0318 — one authority per location. A replayed order keeps the
     * number its receipt already shows; a local sale mints from this side's
     * sequence (Local/Cloud) or from the leased block (Hybrid). The number is
     * never rewritten to dodge a collision: a taken number is a real fact that
     * belongs in a dead letter, not something to paper over.
     */
    let orderNumber: number;
    if (input.orderNumber !== undefined && input.orderNumber !== null) {
      const external = Number(input.orderNumber);
      if (!isOrderNumberValue(external)) {
        await client.query("ROLLBACK");
        return { ok: false, error: "invalid_order_number", status: 400 };
      }
      const { rows: taken } = await client.query(
        "SELECT 1 FROM orders WHERE location_id = $1 AND order_number = $2::bigint",
        [input.locationId, external],
      );
      if (taken.length > 0) {
        await client.query("ROLLBACK");
        return { ok: false, error: "order_number_conflict", status: 409 };
      }
      orderNumber = external;
    } else {
      const source = businessId ? await resolveOrderNumberSource(client, businessId) : "sequence";
      orderNumber = await allocateOrderNumber(client, { locationId: input.locationId, source });
    }

    let tableSessionId: string | null = null;
    if (input.type === "dine_in" && tableId) {
      tableSessionId = await ensureSessionForTable(
        client,
        input.locationId,
        tableId,
        input.openedBy,
        input.guestCount ?? null,
      );
    }

    const discountType = input.discount.type;
    const { rows: orderRows } = await client.query<{ id: string }>(
      `INSERT INTO orders (id, location_id, order_number, type, status, table_id, table_session_id, customer_id, guest_count,
              subtotal, discount, discount_type, discount_value, service_charge, tax, total, note, opened_by, client_request_id,
              request_fingerprint, promotion_ids, table_qr_token_id,
              opened_at)
       VALUES ($1, $2, $3, $4, 'open', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
               $19, $20::jsonb, $21,
               coalesce($22::timestamptz, now()))
       RETURNING id`,
      [
        requestedOrderId,
        input.locationId,
        orderNumber,
        input.type,
        tableId,
        tableSessionId,
        customerId,
        input.guestCount ?? null,
        totals.subtotal,
        totals.discount,
        discountType,
        discountType ? input.discount.value : null,
        deliveryFee,
        totals.tax,
        totals.total,
        input.note?.trim() || null,
        input.openedBy,
        clientRequestId,
        // The pairing migration 0232 enforces: key and fingerprint are
        // written together or not at all.
        requestFingerprint,
        // Eligibility snapshot for this open order (issue #913 item 4) —
        // NULL would mean "evaluate live", which is only for legacy rows.
        JSON.stringify(promotions.map((p) => p.id)),
        input.tableQrTokenId ?? null,
        input.openedAt ?? null,
      ],
    );
    const orderId = orderRows[0].id;
    const actor: OrderActor | null = businessId
      ? {
          userId: input.openedBy,
          role: input.actorRole ?? "cashier",
          businessId,
        }
      : null;
    if (discountType && actor) {
      try {
        await enforceOrderControl(client, {
          actor,
          locationId: input.locationId,
          orderId,
          action: "discount",
          discountPercent: discountPercentForControl({
            type: discountType,
            value: input.discount.value,
            subtotal: totals.subtotal,
          }),
        });
      } catch (controlError) {
        await client.query("ROLLBACK");
        const error = controlError instanceof Error ? controlError.message : "order_control_failed";
        const status = typeof controlError === "object" && controlError !== null &&
          "status" in controlError && typeof controlError.status === "number"
          ? controlError.status
          : 403;
        return { ok: false, error, status };
      }
      await recordOrderAudit(client, {
        actor,
        locationId: input.locationId,
        action: "order.discount_applied",
        entityType: "order",
        entityId: orderId,
        metadata: {
          discountType,
          discountValue: input.discount.value,
          discountAmountRial: totals.discount,
          subtotalRial: totals.subtotal,
        },
      });
    }

    // Which campaigns actually fired, in the same transaction as the bill they
    // discounted — the audit rows promotion effectiveness reports read
    // (promotion_applications), now covering F&B orders exactly as retail
    // invoices already did.
    const creationEvaluation = promotionEvaluationFor(cartLines, promotions, pricedAt);
    for (const applied of creationEvaluation.applied) {
      if (applied.amount <= 0) continue;
      await client.query(
        `INSERT INTO promotion_applications (business_id, location_id, promotion_id, source_type, source_id, discount_rial)
         VALUES ($1, $2, $3, 'order', $4, $5)`,
        [businessId, input.locationId, applied.promotionId, orderId, applied.amount],
      );
    }

    if (input.type === "delivery" && deliveryAddress) {
      await createDeliveryForOrder(client, {
        locationId: input.locationId,
        orderId,
        address: deliveryAddress,
        phone: input.delivery?.phone?.trim() || null,
        fee: deliveryFee,
        courierId: deliveryCourierId,
        note: input.delivery?.note?.trim() || null,
      });
    }

    const readyOnSend = !input.holdKitchenDispatch && (input.replayReadyOnSend ??
      Boolean(businessId && await getKitchenWorkflow(businessId, input.locationId, client) === "ready_on_send"));
    const lineIds: string[] = [];
    for (const [index, item] of preparedItems.entries()) {
      // Submitting the order *is* "send to kitchen": items land as 'sent'
      // straight away so they appear on the KDS within ~1s (Phase 4).
      // `tax_rate_snapshot` freezes this line's VAT rate at the moment it
      // entered the order (issue #913 item 11), like `unit_price` — the
      // category's live rate must not reprice a bill that already quoted it.
      const { rows: itemRows } = await client.query<{ id: string }>(
        `INSERT INTO order_items (id, location_id, order_id, menu_item_id, name_snapshot, unit_price, quantity, note, status, sent_to_kitchen_at, tax_rate_snapshot, ready_at)
         VALUES (coalesce($8::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7,
                 CASE WHEN $10::boolean THEN 'ready'::order_item_status ELSE 'sent'::order_item_status END,
                 now(), $9, CASE WHEN $10 THEN now() END) RETURNING id`,
        [
          input.locationId,
          orderId,
          item.menuItemId,
          item.name,
          item.unitPrice,
          item.quantity,
          item.note,
          input.itemIds?.[index] ?? null,
          cartLines[index]?.taxRatePercent ?? 0,
          readyOnSend,
        ],
      );
      const orderItemId = itemRows[0].id;
      lineIds.push(orderItemId);
      await insertOrderItemModifiers(client, orderItemId, item.modifiers);
      await captureInventorySnapshot(
        client,
        orderItemId,
        item.menuItemId,
        item.modifiers,
      );
    }

    if (readyOnSend) await scheduleKitchenTicket(client, input.locationId, orderId);
    if (businessId && !input.holdKitchenDispatch) {
      await enqueueKitchenDispatch(client, {
        businessId,
        locationId: input.locationId,
        orderId,
        itemIds: lineIds,
      });
    }

    // appendSyncOutboxEvent decides who records (a site always; the central
    // server for a branch with a paired desktop); replays pass false.
    if (input.recordSyncEvent !== false) {
      await appendSyncOutboxEvent(client, {
        locationId: input.locationId,
        clientEventId: orderId,
        eventType: "order.create",
        actorUserId: input.openedBy,
        actorRole: input.actorRole ?? "cashier",
        payload: {
          orderId,
          type: input.type,
          // The number this side rang it up under. Without it the peer minted
          // its own and the two receipts disagreed for the same bill (0318).
          orderNumber,
          tableId,
          customerId,
          guestCount: input.guestCount ?? null,
          note: input.note ?? null,
          discount: input.discount,
          items: input.items,
          // The lines' own ids, so the peer creates the very same lines and a
          // later order.state.synced finds them (migration 0190).
          itemIds: lineIds,
          readyOnSend,
          delivery: input.delivery ?? null,
          // The business-request identity rides along so a peer's replay
          // dedupes on the SAME key the till used, not on the outbox event id
          // (issue #913 item 1 — one identity across POST, queue, replay and
          // peer sync).
          clientRequestId,
        },
      });
    }

    await client.query("COMMIT");
    // Phase 36 Wave 7 — a new order changes today's window (and, through
    // `*..*` signatures, any unbounded read), so cached answers covering the
    // current trading day are dropped. After COMMIT, never throws: a cached
    // answer is not worth a failed sale.
    //
    // #1047: queue the shared kitchen notification only after the sale is
    // durable. `holdKitchenDispatch` means an unapproved website order is not
    // visible to the kitchen yet, so it must not alert either. `recordNotification`
    // also swallows its own failure, so a notification problem cannot undo a sale.
    if (businessId && !input.holdKitchenDispatch) {
      await recordKitchenTicketCreated({
        businessId,
        locationId: input.locationId,
        orderId,
        orderNumber,
        items: preparedItems,
        itemIds: lineIds,
      });
    }
    return {
      ok: true,
      data: { id: orderId, orderNumber, type: input.type, totals, itemIds: lineIds },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    // This till's block ran out and the cloud could not grant the next one.
    // Refused, not numbered from a range that may belong to another install.
    if (err instanceof OrderNumberLeaseExhausted) {
      return { ok: false, error: "order_number_lease_exhausted", status: 503 };
    }
    // A replayed order whose number was taken between the check above and the
    // INSERT. Keep it a named conflict rather than a generic 500: the sync
    // layer turns this into an alert, never into a rewritten number.
    if (
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string }).code === "23505" &&
      (err as { constraint?: string }).constraint === "orders_location_id_order_number_key"
    ) {
      return { ok: false, error: "order_number_conflict", status: 409 };
    }
    if (
      clientRequestId &&
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string }).code === "23505" &&
      (err as { constraint?: string }).constraint ===
        "uq_orders_location_client_request_id"
    ) {
      // Lost the race against a near-simultaneous duplicate submission: the
      // other request's INSERT committed between our pre-check and our own
      // INSERT. Read back what it created rather than surfacing a 500 for
      // what the till only ever sent once — with the same payload check, so
      // a race between two DIFFERENT purchases sharing a key conflicts.
      const existing = await findOrderByClientRequestId(
        { query },
        input.locationId,
        clientRequestId,
      );
      if (existing) return replayVerdict(existing, requestFingerprint);
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface AddItemsInput {
  locationId: string;
  orderId: string;
  items: CartItemInput[];
  /**
   * Who is adding the lines. When present the order's new state is queued
   * for the paired peer (order-state-sync.ts) in this same transaction; the
   * offline-queue replay passes none, since the peer made the change itself.
   */
  actor?: OrderActor & OrderStateActor & { businessId: string };
}

/** Same validation + transaction as POST /api/orders/[id]/items. */
export async function addItemsToOrder(
  input: AddItemsInput,
): Promise<MutationResult<{ totals: OrderTotals; itemIds: string[] }>> {
  const shapeError = validateItemShape(input.items);
  if (shapeError) return { ok: false, error: shapeError, status: 400 };
  const businessId = input.actor?.businessId ?? await businessIdForLocation(input.locationId);

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const locked = await lockOpenOrder(client, input.locationId, input.orderId);
    if (!locked.ok) {
      await client.query("ROLLBACK");
      return locked;
    }
    const resolved = await resolveCartItems(
      input.locationId,
      input.items,
      client,
    );
    if (!resolved.ok) {
      await client.query("ROLLBACK");
      return { ok: false, error: resolved.error, status: resolved.status };
    }
    const { preparedItems, cartLines } = resolved;
    const discount: DiscountInput = locked.order.discount_type
      ? {
          type: locked.order.discount_type,
          value: Number(locked.order.discount_value ?? 0),
        }
      : { type: null };

    const readyOnSend = Boolean(businessId &&
      await getKitchenWorkflow(businessId, input.locationId, client) === "ready_on_send");
    const itemIds: string[] = [];
    for (const [index, item] of preparedItems.entries()) {
      // Tax frozen at the moment the line joins the order (issue #913 item 11).
      const { rows: itemRows } = await client.query<{ id: string }>(
        `INSERT INTO order_items (location_id, order_id, menu_item_id, name_snapshot, unit_price, quantity, note, status, sent_to_kitchen_at, tax_rate_snapshot, ready_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
                 CASE WHEN $9::boolean THEN 'ready'::order_item_status ELSE 'sent'::order_item_status END,
                 now(), $8, CASE WHEN $9 THEN now() END) RETURNING id`,
        [
          input.locationId,
          input.orderId,
          item.menuItemId,
          item.name,
          item.unitPrice,
          item.quantity,
          item.note,
          cartLines[index]?.taxRatePercent ?? 0,
          readyOnSend,
        ],
      );
      const orderItemId = itemRows[0].id;
      itemIds.push(orderItemId);
      await insertOrderItemModifiers(client, orderItemId, item.modifiers);
      await captureInventorySnapshot(
        client,
        orderItemId,
        item.menuItemId,
        item.modifiers,
      );
    }
    await scheduleKitchenTicket(client, input.locationId, input.orderId);
    if (businessId) {
      await enqueueKitchenDispatch(client, {
        businessId,
        locationId: input.locationId,
        orderId: input.orderId,
        itemIds,
      });
    }
    const totals = await recomputeOrderTotals(client, input.orderId, discount);
    if (input.actor) {
      await recordOrderAudit(client, {
        actor: input.actor,
        locationId: input.locationId,
        action: "order.items_added",
        entityType: "order",
        entityId: input.orderId,
        metadata: {
          items: preparedItems.map((item) => ({
            menuItemId: item.menuItemId,
            name: item.name,
            quantity: item.quantity,
          })),
        },
      });
      await recordOrderState(client, { locationId: input.locationId, orderId: input.orderId, actor: input.actor });
    }
    await client.query("COMMIT");
    // #1047 — this round is durable before the kitchen is told about it. The
    // dedupe key covers the exact line-id set, so a retry of this request (or a
    // sync replay of the same round) queues one notification, not one per device.
    if (businessId) {
      await recordKitchenItemsAdded({
        businessId,
        locationId: input.locationId,
        orderId: input.orderId,
        orderNumber: Number(locked.order.order_number),
        items: preparedItems,
        itemIds,
      });
    }
    return { ok: true, data: { totals, itemIds } };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

const MAX_LINE_QTY = MAX_ORDER_LINE_QUANTITY;

/**
 * Why the old line is voided rather than edited, in the audit trail itself.
 * Shown to staff on the order, so it is Persian like every other void reason.
 */
export const MODIFIERS_SUPERSEDED_REASON = "جایگزین شد — ویرایش افزودنی‌ها";

export interface UpdateOrderItemInput {
  locationId: string;
  orderId: string;
  orderItemId: string;
  /** Every field is optional; each present one is applied, all inside one transaction. */
  quantity?: number;
  /** `null` clears the line's note. */
  note?: string | null;
  /**
   * The line's add-ons after the edit — a full replacement, not a delta. The
   * quantity-aware shape the picker sends; `modifierIds` below is the
   * pre-quantity spelling, still accepted.
   */
  modifiers?: { id: string; quantity?: number }[];
  modifierIds?: string[];
  /** Voiding wins over every other field, since a voided line has nothing left to edit. */
  void?: { reason?: string | null };
  /** Present means the authorized actor is checked against controls, audited and queued for the paired peer. */
  actor?: OrderActor & OrderStateActor & { businessId: string };
}

/**
 * Same validation + transaction as PATCH /api/orders/[id]/items/[itemId]:
 * re-quantify, re-note, re-pick add-ons, or void one line of an order that is
 * still open.
 *
 * Re-picking add-ons is the reason this outgrew the route handler, and it is
 * done by *superseding* the line — voiding it and writing a replacement in
 * the same transaction — rather than by editing it in place. That is not a
 * detail of convenience: what a line consumes is captured once, per line, in
 * `order_item_inventory_snapshots`, and those rows are immutable by database
 * trigger ("create an explicit correction", migration 0013) precisely so the
 * ingredients behind a sale cannot be silently rewritten after the kitchen
 * has been told about them. Deduction at payment then skips voided lines
 * (inventory-service.ts), so the superseded line costs nothing and the
 * replacement carries a fresh, correct snapshot.
 *
 * The replacement keeps the quoted `unit_price` of the line it replaces — the
 * guest was quoted that price and only the add-ons changed — and goes to the
 * kitchen as a new 'sent' line, which is exactly right: the pass has to hear
 * that the bandari now comes with bread.
 */
export interface UpdateOrderItemData {
  totals: OrderTotals;
  voided: boolean;
  /** Set when add-ons were re-picked: the id of the line that replaced the edited one. */
  replacementItemId: string | null;
}

export type UpdateOrderItemResult =
  | { ok: true; data: UpdateOrderItemData }
  | {
      ok: false;
      error: string;
      status: number;
      /** POS #1461 — the blocked change was recorded as a real approval request. */
      approvalRequested?: boolean;
      approvalRequestId?: string;
      approvalRequestStatus?: string;
      approvalRequest?: Record<string, unknown>;
    };

/** The intended change stored on an approval request. */
export function buildOrderItemChangePayload(
  input: Pick<UpdateOrderItemInput, "quantity" | "note" | "modifiers" | "modifierIds" | "void">,
  normalizedVoidReason: string | null,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (input.quantity !== undefined) payload.quantity = input.quantity;
  if (input.note !== undefined) payload.note = input.note;
  if (input.modifiers !== undefined) payload.modifiers = input.modifiers;
  if (input.modifierIds !== undefined) payload.modifierIds = input.modifierIds;
  if (input.void) payload.void = { reason: normalizedVoidReason ?? undefined };
  return payload;
}

export interface ApplyOrderItemChangeInput {
  locationId: string;
  orderId: string;
  orderItemId: string;
  quantity?: number;
  note?: string | null;
  modifiers?: { id: string; quantity?: number }[];
  modifierIds?: string[];
  void?: { reason?: string | null };
  actor?: OrderActor & OrderStateActor & { businessId: string };
  /** Extra audit payload (approval request trail or the post-kitchen permission basis). */
  auditMetadata?: Record<string, unknown>;
}

/**
 * Apply one line change inside the caller's already-open transaction. The
 * caller has locked the open order and passed order controls; this does the
 * validation, the write, the totals recompute, the audit row and the state
 * sync without committing, so both the staff edit and an approved request
 * apply the exact same mutation.
 */
export async function applyOrderItemChangeInTransaction(
  client: PoolClient,
  input: ApplyOrderItemChangeInput,
): Promise<MutationResult<UpdateOrderItemData>> {
  const { rows: itemRows } = await client.query<{
    id: string;
    status: string;
    menu_item_id: string | null;
    name_snapshot: string;
    unit_price: string;
    quantity: number;
    note: string | null;
    tax_rate: string;
  }>(
    `SELECT oi.id, oi.status, oi.menu_item_id, oi.name_snapshot, oi.unit_price, oi.quantity, oi.note,
            COALESCE(oi.tax_rate_snapshot, mc.tax_rate, 0) AS tax_rate
       FROM order_items oi
       LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
       LEFT JOIN menu_categories mc ON mc.id = mi.category_id
      WHERE oi.id = $1 AND oi.order_id = $2`,
    [input.orderItemId, input.orderId],
  );
  const item = itemRows[0];
  if (!item) {
    return { ok: false, error: "item_not_found", status: 404 };
  }
  if (item.status === "voided") {
    return { ok: false, error: "item_already_voided", status: 409 };
  }

  let normalizedVoidReason: string | null = null;
  try {
    if (input.void) normalizedVoidReason = normalizeVoidReason(input.void.reason);
  } catch (reasonError) {
    const error = reasonError instanceof Error ? reasonError.message : "void_reason_required";
    return { ok: false, error, status: 400 };
  }
  const controlledAction = input.void
    ? "item_void"
    : input.quantity !== undefined
      ? "item_quantity"
      : input.note !== undefined || input.modifiers !== undefined || input.modifierIds !== undefined
        ? "item_change"
        : null;

  let quantity = item.quantity;
  if (input.quantity !== undefined) {
    quantity = Number(input.quantity);
    if (
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      quantity > MAX_LINE_QTY
    ) {
      return { ok: false, error: "invalid_item", status: 400 };
    }
  }
  const note =
    input.note !== undefined ? input.note?.trim() || null : item.note;

  // The discount is carried from the locked order by the caller through
  // recomputeOrderTotals below.
  const discount: DiscountInput = input.void
    ? { type: null }
    : { type: null };

  let replacementItemId: string | null = null;

  if (input.void) {
    await client.query(
      "UPDATE order_items SET status = 'voided', void_reason = $2 WHERE id = $1",
      [input.orderItemId, normalizedVoidReason],
    );
  } else if (input.modifiers !== undefined || input.modifierIds !== undefined) {
    // A line whose menu item has since been deleted has nothing to validate
    // a new selection against, so its add-ons stay as sold.
    if (!item.menu_item_id) {
      return { ok: false, error: "item_not_found", status: 404 };
    }
    const selection = await resolveLineModifiers(
      input.locationId,
      item.menu_item_id,
      [...(input.modifierIds ?? []), ...(input.modifiers ?? [])],
      client,
    );
    if (!selection.ok) {
      return selection;
    }

    await client.query(
      "UPDATE order_items SET status = 'voided', void_reason = $2 WHERE id = $1",
      [input.orderItemId, MODIFIERS_SUPERSEDED_REASON],
    );
    const { rows: replacement } = await client.query<{ id: string }>(
      // The replacement keeps the superseded line's frozen VAT rate too:
      // re-picking add-ons must not reprice tax from today's category.
      `INSERT INTO order_items (location_id, order_id, menu_item_id, name_snapshot, unit_price, quantity, note, status, sent_to_kitchen_at, tax_rate_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'sent', now(), $8) RETURNING id`,
      [
        input.locationId,
        input.orderId,
        item.menu_item_id,
        item.name_snapshot,
        item.unit_price,
        quantity,
        note,
        Number(item.tax_rate),
      ],
    );
    replacementItemId = replacement[0].id;

    await insertOrderItemModifiers(
      client,
      replacementItemId,
      selection.modifiers,
    );
    try {
      await captureInventorySnapshot(
        client,
        replacementItemId,
        item.menu_item_id,
        selection.modifiers,
      );
    } catch (snapshotError) {
      if (
        snapshotError instanceof Error &&
        snapshotError.message === "negative_ingredient_requirement"
      ) {
        return {
          ok: false,
          error: "negative_ingredient_requirement",
          status: 400,
        };
      }
      throw snapshotError;
    }
  } else if (input.quantity !== undefined || input.note !== undefined) {
    await client.query(
      "UPDATE order_items SET quantity = $2, note = $3 WHERE id = $1",
      [input.orderItemId, quantity, note],
    );
  } else {
    return { ok: false, error: "bad_request", status: 400 };
  }

  // Keep the order's existing discount when recomputing: read it fresh on the
  // caller's transaction so an approval apply and a direct edit agree.
  const { rows: discountRows } = await client.query<{
    discount_type: DiscountInput["type"] | null;
    discount_value: string | null;
  }>("SELECT discount_type, discount_value::text AS discount_value FROM orders WHERE id = $1", [
    input.orderId,
  ]);
  const currentDiscount: DiscountInput = discountRows[0]?.discount_type
    ? { type: discountRows[0].discount_type, value: Number(discountRows[0].discount_value ?? 0) }
    : discount;
  const totals = await recomputeOrderTotals(client, input.orderId, currentDiscount);
  if (input.actor && controlledAction) {
    await recordOrderAudit(client, {
      actor: input.actor,
      locationId: input.locationId,
      action: input.void
        ? "order.item_voided"
        : input.modifiers !== undefined || input.modifierIds !== undefined
          ? "order.item_modifiers_changed"
          : input.quantity !== undefined
            ? "order.item_quantity_changed"
            : "order.item_changed",
      entityType: "order_item",
      entityId: input.orderItemId,
      reason: normalizedVoidReason ?? (replacementItemId ? MODIFIERS_SUPERSEDED_REASON : null),
      metadata: {
        orderId: input.orderId,
        controlAction: controlledAction,
        previousQuantity: item.quantity,
        quantity,
        previousStatus: item.status,
        note,
        replacementItemId,
        modifierIds: input.modifierIds ?? input.modifiers?.map((modifier) => modifier.id) ?? null,
        ...input.auditMetadata,
      },
    });
  }
  if (input.actor) {
    await recordOrderState(client, { locationId: input.locationId, orderId: input.orderId, actor: input.actor });
  }
  return {
    ok: true,
    data: { totals, voided: Boolean(input.void), replacementItemId },
  };
}

export async function updateOrderItem(input: UpdateOrderItemInput): Promise<UpdateOrderItemResult> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const locked = await lockOpenOrder(client, input.locationId, input.orderId);
    if (!locked.ok) {
      await client.query("ROLLBACK");
      return locked;
    }
    const { rows: itemRows } = await client.query<{
      id: string;
      status: string;
      menu_item_id: string | null;
      name_snapshot: string;
      unit_price: string;
      quantity: number;
      note: string | null;
      tax_rate: string;
    }>(
      `SELECT oi.id, oi.status, oi.menu_item_id, oi.name_snapshot, oi.unit_price, oi.quantity, oi.note,
              COALESCE(oi.tax_rate_snapshot, mc.tax_rate, 0) AS tax_rate
         FROM order_items oi
         LEFT JOIN menu_items mi ON mi.id = oi.menu_item_id
         LEFT JOIN menu_categories mc ON mc.id = mi.category_id
        WHERE oi.id = $1 AND oi.order_id = $2`,
      [input.orderItemId, input.orderId],
    );
    const item = itemRows[0];
    if (!item) {
      await client.query("ROLLBACK");
      return { ok: false, error: "item_not_found", status: 404 };
    }
    if (item.status === "voided") {
      await client.query("ROLLBACK");
      return { ok: false, error: "item_already_voided", status: 409 };
    }

    let normalizedVoidReason: string | null = null;
    try {
      if (input.void) normalizedVoidReason = normalizeVoidReason(input.void.reason);
    } catch (reasonError) {
      await client.query("ROLLBACK");
      const error = reasonError instanceof Error ? reasonError.message : "void_reason_required";
      return { ok: false, error, status: 400 };
    }
    const controlledAction = input.void
      ? "item_void"
      : input.quantity !== undefined
        ? "item_quantity"
        : input.note !== undefined || input.modifiers !== undefined || input.modifierIds !== undefined
          ? "item_change"
          : null;
    let auditMetadata: Record<string, unknown> | undefined;
    if (controlledAction && input.actor) {
      try {
        const control = await enforceOrderControl(client, {
          actor: input.actor,
          locationId: input.locationId,
          orderId: input.orderId,
          action: controlledAction,
        });
        if (control.outcome.basis === "post_kitchen_permission") {
          auditMetadata = {
            controlBasis: "orders.edit_after_kitchen",
            authorizedVia: "orders.edit_after_kitchen",
          };
        }
      } catch (controlError) {
        const code =
          typeof controlError === "object" && controlError !== null && "code" in controlError
            ? String(controlError.code)
            : "";
        const error = controlError instanceof Error ? controlError.message : "order_control_failed";
        const status = typeof controlError === "object" && controlError !== null &&
          "status" in controlError && typeof controlError.status === "number"
          ? controlError.status
          : 403;
        if (code === "manager_approval_required" && status === 403 && input.actor.userId) {
          // POS #1461 — instead of a dead-end 403 the blocked change is
          // recorded as a real approval request. Nothing on the order has
          // been mutated yet; commit the request and its audit row only.
          const created = await createOrderChangeApprovalRequestInTransaction(client, {
            actor: { ...input.actor, userId: input.actor.userId },
            locationId: input.locationId,
            orderId: input.orderId,
            orderItemId: input.orderItemId,
            action: controlledAction!,
            payload: buildOrderItemChangePayload(input, normalizedVoidReason),
            reason: normalizedVoidReason,
          });
          await client.query("COMMIT");
          return {
            ok: false,
            error: "manager_approval_required",
            status: 403,
            approvalRequested: true,
            approvalRequestId: created.request.id,
            approvalRequestStatus: created.request.status,
          };
        }
        await client.query("ROLLBACK");
        return { ok: false, error, status };
      }
    }

    const applied = await applyOrderItemChangeInTransaction(client, {
      locationId: input.locationId,
      orderId: input.orderId,
      orderItemId: input.orderItemId,
      quantity: input.quantity,
      note: input.note,
      modifiers: input.modifiers,
      modifierIds: input.modifierIds,
      void: input.void,
      actor: input.actor,
      auditMetadata,
    });
    if (!applied.ok) {
      await client.query("ROLLBACK");
      return applied;
    }
    await client.query("COMMIT");
    return applied;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
