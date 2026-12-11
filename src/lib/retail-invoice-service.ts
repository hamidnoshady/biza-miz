/**
 * Phase 25 Wave 3 — writing a retail sale down as a document.
 *
 * Phase 21 gave jewelry, watch and accessories each a correct *posting* path:
 * `sellWeightedItem`, `sellSerializedUnit`, `sellAccessoryUnits`. What none of
 * them produced was a sale. Each posts one item straight into the ledger from
 * an admin panel — no order row, no customer, no line items, no invoice
 * number, nothing to print, and nothing in سفارش‌ها or in any sales report. A
 * shop selling two rings and a chain to one customer had no way to say so.
 *
 * This is the missing half, and it is deliberately thin: it writes the
 * document (`orders` + `order_items`) and then calls those same three services,
 * unchanged, one per line, inside the same transaction. Every ledger posting,
 * stock decrement, serial status change, consignment settlement and item-audit
 * event is therefore exactly what Phase 21 already does and tests — this adds a
 * record of the sale, it does not add a second way to account for one.
 *
 * A retail invoice is an `orders` row rather than a parallel `invoices` table
 * for the same reason: per-location sequential numbering, payments, customer
 * linkage, the receipt pipeline, the orders list and the reporting joins all
 * already exist there. See migration 0071 for the two columns that were
 * missing.
 *
 * DB-touching, so per repo convention no direct unit test; covered by
 * integration/retail-invoice.integration.test.ts, which asserts the ledger
 * result matches the existing single-item sale tests line for line.
 */
import type { PoolClient } from "pg";
import { sellWeightedItem } from "./gold-sales-service";
import { sellSerializedUnit } from "./watch-sales-service";
import { attachVehicleSaleLine, sellVehicle } from "./automotive-sales-service";
import { getStock, sellAccessoryUnits } from "./accessories-service";
import { sellCosmeticUnits } from "./cosmetics-service";
import { recordOrderItemBatchAllocations, type BatchAllocation } from "./retail-batch-inventory";
import { sellTradeGoodsUnits } from "./trade-goods-service";
import "./service-posting-rules";
import {
  computeServiceSalePrice,
  normalizeServiceDescription,
  resolvePassThroughCreditCode,
  resolveServiceRevenueCode,
  isServiceInvoiceIndustry,
} from "./service-invoice";
import { emitDomainEvent } from "./posting-engine";
import { randomUUID } from "node:crypto";
import { isTradeGoodsIndustry } from "./trade-goods";
import { getItem } from "./items-service";
import { accrueCommissionForLine } from "./commission-service";
import { earnPoints } from "./loyalty-service";
import { evaluatePromotions, type AppliedPromotion, type PromotionItem } from "./promotions";
import { routeOrderTenders } from "./order-payment-routing-service";
import { allocateOrderNumber, resolveOrderNumberSource } from "./order-number-service";
import type { PaymentSettlement } from "./payment-methods";
import { normalizeClientRequestId, retailInvoiceRequestFingerprint } from "./checkout-idempotency";
import { listPromotions } from "./promotions-service";
import { createDeliveryForOrder } from "./delivery-service";
import { rialBigInt, rialText, type RialText } from "./inventory-exact";
import type { MakingChargeType } from "./gold-pricing";
import type { SettlementMethod } from "./ledger";
import type { Industry } from "./industries";
import type { RetailInvoiceLineSnapshotStored } from "./retail-invoice/types";
import {
  lockConsignedLineForSale,
  recordConsignedSaleMovement,
  sellConsignedUnits,
  type ConsignmentSaleSnapshot,
} from "./fashion-consignment-service";
import {
  assertTendersExhausted,
  buildTenderQueue,
  resolveLineTenders,
  resolveTenderAmounts,
  type RetailTenderInput,
  type RetailTenderQueueEntry,
} from "./retail-tenders";

/** One line of a retail invoice, discriminated by how its industry prices things. */
export type RetailInvoiceLineInput =
  | {
      kind: "gold";
      /** A weighed piece (`items.tracking = 'weight'`). Quantity is always 1 — each piece is unique. */
      itemId: string;
      makingChargeType: MakingChargeType;
      makingChargeValue: number;
      profitPercent: number;
      vatPercent: number;
    }
  | {
      kind: "watch";
      /** A specific serialised unit (`item_serials.id`), not the model. */
      serialId: string;
      price: number;
      discount?: number;
      vatPercent: number;
      warrantyMonths?: number;
    }
  | {
      /**
       * Issue #839 §8 — a specific car (`item_serials.id` of a vehicle unit).
       * Sold through `sellVehicle` (automotive-sales-service.ts) so the line
       * carries §3's identity: one exact vehicle, its VIN/stock number, its
       * frozen effective cost, and a live hold that either belongs to this
       * invoice's customer or refuses the sale.
       */
      kind: "vehicle";
      serialId: string;
      price: number;
      discount?: number;
      vatPercent: number;
      /** Only when the caller holds `vehicles.override_min_price`. */
      overrideMinPrice?: boolean;
      /**
       * Issue #963 — the allowance of the vehicle handed in against this
       * sale, and that vehicle's serial. Internal to the trade-in command,
       * which acquires the handed-in car in the same transaction: the
       * generic `/api/sales/invoices` route refuses a line carrying these,
       * because an allowance without the car (and its 2465 acquisition
       * posting) would invent consideration out of nothing.
       */
      tradeInAllowanceRial?: number;
      tradeInSerialId?: string | null;
    }
  | {
      kind: "accessory";
      itemId: string;
      /** Decimal string — `item_stock.quantity` is numeric, not integer. */
      quantity: string;
      /** Omit to use the variant's standard price from `item_stock`. */
      unitPrice?: number;
      discount?: number;
      vatPercent: number;
    }
  | {
      kind: "cosmetic";
      itemId: string;
      quantity: string;
      unitPrice?: number;
      discount?: number;
      vatPercent: number;
    }
  | {
      kind: "stocked";
      itemId: string;
      quantity: string;
      unitPrice?: number;
      discount?: number;
      vatPercent: number;
      /**
       * GH #1567 6C — set only by the size-pack expansion
       * (`fashion-size-pack-service.ts`): this line is one component of a sold
       * pack at its negotiated wholesale price, so automatic promotions skip it.
       */
      sizePackId?: string;
    }
  | {
      /**
       * A described service — the service trades' (`service-invoice.ts`) only
       * line kind. No catalogue row, no stock and no COGS: the line is its
       * description, a quantity, a unit price, and the revenue account it
       * credits (the trade's default when omitted).
       */
      kind: "service";
      description: string;
      quantity: string;
      unitPrice: number;
      discount?: number;
      vatPercent: number;
      revenueCode?: string;
      /**
       * Issue #1128 §D — this line recovers money the agency advanced on the
       * client's behalf instead of selling work, so it credits **1270** (an asset)
       * rather than a revenue account, and recognises no revenue at all.
       *
       * Only `advertising_agency` may set it, because only its chart carries 1270
       * (`service-invoice.ts`); another trade is refused here rather than failing at
       * the posting rule with a missing-account error, which is a worse place to find
       * out. Mutually exclusive with `revenueCode`, and a discount is refused: both
       * would silently restate what the line is, and discounting somebody else's money
       * means the agency absorbed part of it — a different transaction that belongs in
       * the agency's own cost, not in a reduction of a claim.
       */
      passThrough?: boolean;
    };

/**
 * One slice of the invoice's payment — ۲۰۰٬۰۰۰ نقدی plus ۳۰۰٬۰۰۰ کارت‌خوان is
 * two of these. `amount` may be omitted on at most one tender per invoice
 * ("whatever this comes to"), which is how a single, unsplit payment (still
 * the overwhelming common case, and every caller that predates this) pays
 * without the caller ever computing the invoice's total itself.
 */
export interface CreateRetailInvoiceTenderInput extends RetailTenderInput {
  /** Named payment way and optional operator-entered reference, retained for history — per slice. */
  paymentMethodId?: string | null;
  reference?: string | null;
  financialAccountId?: string;
  settlement?: PaymentSettlement;
}

export interface CreateRetailInvoiceInput {
  businessId: string;
  locationId: string;
  industry: Industry;
  lines: RetailInvoiceLineInput[];
  /** 1–10 slices; see CreateRetailInvoiceTenderInput. */
  tenders: CreateRetailInvoiceTenderInput[];
  customerId?: string | null;
  note?: string | null;
  /**
   * A shop invoice handed to a courier. The POS's non-café «ارسال (پیک / پست)»
   * option persists the same `deliveries` row an F&B delivery order does, so
   * the dispatch board sees the shop's shipment too. The fee is deliberately
   * not part of this input: the retail invoice total is the goods' total, and
   * a shipping charge that must post to revenue is a separate transaction the
   * shop can record from expenses.
   */
  delivery?: {
    address: string;
    phone?: string | null;
    courierId?: string | null;
    note?: string | null;
  } | null;
  /** Branch business date supplied by the route for loyalty-point expiry. */
  businessDate?: string;
  /**
   * The project this invoice bills, when it bills one (issue #1128 §D).
   *
   * Carried into the service line's `service.sale_revenue` event so the entry
   * it posts is tagged with `journal_entries.project_id` — the dimension §D's
   * project P&L reads. Only the service trades have a project to bill; a till
   * sale leaves it unset and nothing changes for it.
   */
  projectId?: string | null;
  createdBy?: string | null;
  /**
   * The till's submission key (issue #913 item 2): with a stable key, a
   * retry after a lost response finds the invoice this location already
   * committed and returns ITS result instead of settling a second sale;
   * a reused key with a changed payload is `RetailRequestConflictError`.
   * Optional — internal/AI callers without a key behave exactly as before.
   */
  clientRequestId?: string | null;
}

type Queryable = {
  query<T extends Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
};

/**
 * Rebuild the original `RetailInvoice` for a committed order — what a retry
 * answers with, so the second delivery of the same request reports the FIRST
 * sale's numbers rather than re-running it. Lines come from each row's
 * `retail_snapshot` (the stored breakdown), never from today's prices or
 * today's campaign.
 */
async function readRetailInvoiceByOrderId(
  exec: Queryable,
  locationId: string,
  orderId: string,
): Promise<RetailInvoice | null> {
  const { rows: orders } = await exec.query<{
    id: string;
    order_number: string;
    subtotal: string;
    discount: string;
    tax: string;
    total: string;
  }>(
    `SELECT id, order_number::text, subtotal::text, discount::text, tax::text, total::text
       FROM orders
      WHERE id = $1 AND location_id = $2 AND type = 'retail' AND status = 'completed'`,
    [orderId, locationId],
  );
  const order = orders[0];
  if (!order) return null;

  const { rows: items } = await exec.query<{
    id: string;
    item_id: string | null;
    name_snapshot: string;
    unit_price: string;
    quantity: number;
    retail_snapshot: Record<string, unknown> | null;
  }>(
    `SELECT id, item_id, name_snapshot, unit_price::text, quantity, retail_snapshot
       FROM order_items WHERE order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );

  const lines: RetailInvoiceLine[] = items.map((row) => {
    const snap = (row.retail_snapshot ?? {}) as Record<string, unknown>;
    const rial = (value: unknown, fallback: string): RialText =>
      rialText(String(value ?? fallback));
    return {
      orderItemId: row.id,
      itemId: row.item_id ?? "",
      name: row.name_snapshot,
      quantity: String(snap.quantity ?? row.quantity ?? "1"),
      gross: rial(snap.gross, row.unit_price),
      discount: rial(snap.discount, "0"),
      net: rial(snap.net, row.unit_price),
      vat: rial(snap.vat, "0"),
      total: rial(snap.total, row.unit_price),
      metalValue:
        snap.metalValue !== undefined && snap.metalValue !== null
          ? rialText(String(snap.metalValue))
          : undefined,
      makingCharge:
        snap.makingCharge !== undefined && snap.makingCharge !== null
          ? rialText(String(snap.makingCharge))
          : undefined,
      profit:
        snap.profit !== undefined && snap.profit !== null
          ? rialText(String(snap.profit))
          : undefined,
    };
  });

  return {
    orderId: order.id,
    orderNumber: Number(order.order_number),
    lines,
    subtotal: rialText(order.subtotal),
    discount: rialText(order.discount),
    tax: rialText(order.tax),
    total: rialText(order.total),
  };
}

/**
 * The original result of a submission key this location already committed —
 * used by POST /api/sales/invoices when a retry loses the unique-index race
 * or arrives just after a near-simultaneous duplicate (issue #913 item 2).
 * Returns null when nothing was committed under the key.
 */
export async function readRetailInvoiceResultByRequestKey(
  exec: Queryable,
  locationId: string,
  clientRequestId: string,
): Promise<RetailInvoice | null> {
  const { rows } = await exec.query<{ id: string }>(
    `SELECT id FROM orders
      WHERE location_id = $1 AND client_request_id = $2 AND type = 'retail'`,
    [locationId, clientRequestId],
  );
  const orderId = rows[0]?.id;
  if (!orderId) return null;
  return readRetailInvoiceByOrderId(exec, locationId, orderId);
}

export interface RetailInvoiceLine {
  orderItemId: string;
  /** Empty for a service line, which has no catalogue row. */
  itemId: string;
  name: string;
  quantity: string;
  /** Line total excluding VAT after line/promotion discounts. */
  net: RialText;
  /** Pre-discount line total and discount, retained for the order header totals. */
  gross?: RialText;
  discount?: RialText;
  vat: RialText;
  total: RialText;
  /** Gold only: the components the customer is entitled to see on the invoice. */
  metalValue?: RialText;
  makingCharge?: RialText;
  profit?: RialText;
  /** Cosmetics batch-tracked lines only: the lot numbers consumed and the earliest expiry. */
  batchNumbers?: string[];
  expiryDate?: string | null;
}

export interface RetailInvoice {
  orderId: string;
  orderNumber: number;
  lines: RetailInvoiceLine[];
  subtotal: RialText;
  discount: RialText;
  tax: RialText;
  total: RialText;
}

/** Which line kinds an industry may put on an invoice — a shop sells what it stocks. */
const LINE_KINDS_BY_INDUSTRY: Record<Industry, readonly RetailInvoiceLineInput["kind"][]> = {
  // The service trades invoice described services (service-invoice.ts) — the
  // one line kind with no catalogue row and no stock.
  service_saas: ["service"],
  food_service: [],
  // Issue #799 — an AEC business writes statements for professional work, not
  // invoices for stock lines: its only line kind is a described service. Project
  // progress certificates (Wave 8) stay the workspace's commercial register;
  // this is the ordinary صورتحساب the ledger bills a client with.
  architecture_construction: ["service"],
  // Issue #1128 — an agency writes صورتحساب for work: a campaign retainer, a
  // creative package, a milestone on a video production, a media recharge. All
  // four are described services, so the trade gets the same single line kind
  // the other two service trades get, and the revenue account is picked from
  // the agency's own four (`service-invoice.ts`): 4640 campaign management,
  // 4650 creative and content, 4660 media, 4670 PR and events. Nothing here is
  // a stocked line — which is also why the trade gets no `items` rows, and why
  // a creative package can never be sold as anonymous stock.
  advertising_agency: ["service"],
  // Issue #839 — a dealership sells cars, but *not* through the generic
  // stocked-line path: §3's identity ("one serialized unit = one car, one VIN")
  // and §8 ("the line identifies the exact vehicle; no double sale; COGS frozen
  // at the effective cost; the reservation closes with the sale") are
  // invariants this line kind would have to carry, and the `stocked` kind
  // decrements a quantity instead of naming a serial. Until the vehicle line
  // kind lands with the sale path (§8, Wave 4 of the issue), the empty list is
  // the honest fail-closed answer: the counter refuses a vehicle invoice
  // («این نوع کالا در این کسب‌وکار قابل فروش نیست.») rather than selling a car
  // as anonymous stock. Wave 4 replaces this with ["vehicle"] and that is the
  // only edit this entry should ever need.
  automotive: ["vehicle"],
  jewelry: ["gold"],
  watch: ["watch"],
  accessories: ["accessory"],
  cosmetics: ["cosmetic"],
  wholesale: ["stocked"],
  tools_fittings: ["stocked"],
  haberdashery: ["stocked"],
  // Issue #1567 — a fashion shop sells its stocked variants (one style's
  // size/colour children) through the ordinary retail line, exactly like the
  // other trade-goods trades: the line names the variant, decrements its
  // `item_stock` quantity and posts through the trade's own registered
  // `fashion_apparel.sale_revenue`/`sale_cogs` rules. No bespoke line kind —
  // a garment has no serial number and no weight dimension.
  fashion_apparel: ["stocked"],
};

export class RetailInvoiceError extends Error {}

/**
 * Issue #913 item 2 — the same `clientRequestId` arrived with a payload that
 * differs from the invoice already committed under it. Two different
 * purchases sharing a key must be refused loudly (409 `request_conflict`),
 * never answered with the other sale's result and never run as a second one.
 */
export class RetailRequestConflictError extends Error {}

function sum(values: RialText[]): RialText {
  return rialText(values.reduce((acc, v) => acc + rialBigInt(v), 0n).toString());
}

/**
 * Write and settle one retail invoice, atomically, in the caller's transaction.
 *
 * Settlement happens here rather than through `/api/orders/[id]/pay` because
 * that route's completion path is F&B's: it deducts recipe ingredients
 * (`deductForOrder`) and posts through `postExactOrderPaymentEntry`. A retail
 * line has no recipe, and its revenue/COGS split is the industry's own posting
 * rule. So the invoice is written and settled in one step — which is also what
 * a shop counter actually does, with no open-ticket stage in between.
 */
export async function createRetailInvoice(
  client: PoolClient,
  input: CreateRetailInvoiceInput,
): Promise<RetailInvoice> {
  if (input.lines.length === 0) {
    throw new RetailInvoiceError("فاکتور بدون کالا قابل ثبت نیست.");
  }
  // A نسیه (credit) tender creates a receivable someone must owe — even a
  // partial one ("نصف نقد، نصف نسیه"). Without a customer there is nobody
  // for that balance to belong to. Cash/card slices settle in full at the
  // register and stay anonymous-customer-safe.
  if (input.tenders.some((t) => t.method === "credit") && !input.customerId) {
    throw new RetailInvoiceError("برای فروش نسیه، انتخاب مشتری الزامی است.");
  }
  if (input.tenders.length === 0) {
    // The only zero-cash checkout is a vehicle fully covered by its already-
    // received reservation deposit and/or an applied trade-in allowance.
    // `sellVehicle` verifies that balance inside this transaction and
    // refuses if any amount remains due.
    if (input.lines.some((line) => line.kind !== "vehicle")) {
      throw new RetailInvoiceError("حداقل یک روش پرداخت لازم است.");
    }
  }
  const allowed = LINE_KINDS_BY_INDUSTRY[input.industry];
  for (const line of input.lines) {
    if (!allowed.includes(line.kind)) {
      throw new RetailInvoiceError("این نوع کالا در این کسب‌وکار قابل فروش نیست.");
    }
  }

  // Issue #913 item 2 — the retry identity, checked BEFORE any money moves.
  // `normalizeClientRequestId` turns an unusable key into null (a 400-worthy
  // mistake the route has already refused; belt-and-braces for other callers),
  // and the fingerprint is derived here, once, so a later conflict check
  // cannot compare against a different normalization.
  const clientRequestId = normalizeClientRequestId(input.clientRequestId ?? null);
  if ((input.clientRequestId ?? null) !== null && !clientRequestId) {
    throw new RetailInvoiceError("کلید درخواست نامعتبر است.");
  }
  const requestFingerprint = clientRequestId ? retailInvoiceRequestFingerprint(input) : null;
  if (clientRequestId) {
    // Same key already committed by a first delivery (or a near-simultaneous
    // twin holding the row right now — the FOR UPDATE waits them out): hand
    // back that invoice when the payload still describes it; conflict when it
    // does not. Nothing here consumes a number, a lot or a tender.
    const { rows: priorRows } = await client.query<{ id: string; request_fingerprint: string | null }>(
      `SELECT id, request_fingerprint FROM orders
        WHERE location_id = $1 AND client_request_id = $2
        FOR UPDATE`,
      [input.locationId, clientRequestId],
    );
    const prior = priorRows[0];
    if (prior) {
      if (
        prior.request_fingerprint !== null &&
        requestFingerprint !== null &&
        prior.request_fingerprint !== requestFingerprint
      ) {
        throw new RetailRequestConflictError();
      }
      const replay = await readRetailInvoiceByOrderId(client, input.locationId, prior.id);
      if (replay) return replay;
    }
  }

  const routedTenders = await routeOrderTenders(client, input.businessId, input.locationId,
    input.tenders.map((tender) => ({
      ...tender,
      settlement: tender.settlement ?? (tender.method === "bank" ? "card" : tender.method),
    })),
  );
  let tenderQueue: RetailTenderQueueEntry[] = [];
  if (routedTenders.length) {
    try {
      tenderQueue = buildTenderQueue(routedTenders);
    } catch (err) {
      throw new RetailInvoiceError(err instanceof Error ? err.message : "پرداخت نامعتبر است.");
    }
  }

  // The same per-location allocator every F&B order uses (migration 0318), so
  // a business's invoice numbers and order numbers are one sequence per branch
  // and can never collide — including across the cloud and a paired till.
  const orderNumber = await allocateOrderNumber(client, {
    locationId: input.locationId,
    source: await resolveOrderNumberSource(client, input.businessId),
  });

  // Opened, filled, then completed — in that order, and not because it reads
  // nicely: `guard_order_item_mutation` (migration 0014) refuses to add a line
  // to an order that is not 'open', which is exactly the invariant that makes
  // a settled sale immutable. A retail invoice has no open-ticket *stage* the
  // user ever sees, but it still passes through the state the guard requires.
  //
  // Under a SAVEPOINT so a near-simultaneous twin that commits between the
  // pre-check above and this INSERT does not abort the caller's transaction:
  // we roll back to just before our own write and answer with the invoice
  // that exists (issue #913 item 2 — every caller converges, not only the
  // HTTP route).
  let orderId: string;
  await client.query("SAVEPOINT retail_request_insert");
  try {
    const { rows: orderRows } = await client.query<{ id: string }>(
      `INSERT INTO orders (location_id, order_number, type, status, customer_id, note, opened_by,
                           client_request_id, request_fingerprint)
       VALUES ($1, $2, 'retail', 'open', $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        input.locationId,
        orderNumber,
        input.customerId ?? null,
        input.note?.trim() || null,
        input.createdBy ?? null,
        clientRequestId,
        requestFingerprint,
      ],
    );
    orderId = orderRows[0].id;
  } catch (err) {
    const uniqueKeyCollision =
      clientRequestId !== null &&
      err instanceof Error &&
      "code" in err &&
      (err as { code?: string }).code === "23505" &&
      (err as { constraint?: string }).constraint === "uq_orders_location_client_request_id";
    if (!uniqueKeyCollision) throw err;
    await client.query("ROLLBACK TO SAVEPOINT retail_request_insert");
    const { rows: priorRows } = await client.query<{ id: string; request_fingerprint: string | null }>(
      `SELECT id, request_fingerprint FROM orders
        WHERE location_id = $1 AND client_request_id = $2
        FOR UPDATE`,
      [input.locationId, clientRequestId],
    );
    const prior = priorRows[0];
    if (!prior) throw err;
    if (
      prior.request_fingerprint !== null &&
      requestFingerprint !== null &&
      prior.request_fingerprint !== requestFingerprint
    ) {
      throw new RetailRequestConflictError();
    }
    const replay = await readRetailInvoiceByOrderId(client, input.locationId, prior.id);
    if (replay) return replay;
    throw err;
  }

  const lines: RetailInvoiceLine[] = [];
  // A shop's courier hand-off is the same deliveries row the F&B counter
  // writes, created inside this invoice's transaction so a rolled-back sale
  // never leaves a shipment on the dispatch board.
  if (input.delivery?.address?.trim()) {
    await createDeliveryForOrder(client, {
      locationId: input.locationId,
      orderId,
      address: input.delivery.address.trim(),
      phone: input.delivery.phone?.trim() || null,
      fee: 0,
      courierId: input.delivery.courierId?.trim() || null,
      note: input.delivery.note?.trim() || null,
    });
  }
  // Reservation deposits the vehicle lines applied. That money was collected
  // when the car was reserved, so it is not part of what the tenders pay today.
  let depositAppliedTotal = 0n;
  // Trade-in allowances likewise: the consideration arrived as a car, not as
  // money at the till, so it must not resolve into a `payments` row.
  let tradeInAppliedTotal = 0n;

  // Phase 27 Wave 6 — the shared promotion engine, evaluated over the retail
  // cart exactly as order-totals.ts evaluates it over an F&B cart. Promotions
  // apply to the fungible catalogue lines (accessories/cosmetics), where a
  // per-line discount already exists; a gold piece or a watch is individually
  // priced and negotiated, so it never carries a campaign discount.
  const promotion = await retailPromotionDiscounts(client, input);
  const promotionDiscounts = promotion.discounts;

  // Phase 27 Wave 13 — record which promotions fired (and how much they took
  // off) so the effectiveness report can rank campaigns. Same transaction, so
  // the invoice and its applications can never be half-committed.
  for (const applied of promotion.applied) {
    if (applied.amount <= 0) continue;
    await client.query(
      `INSERT INTO promotion_applications (business_id, location_id, promotion_id, source_type, source_id, discount_rial)
       VALUES ($1, $2, $3, 'order', $4, $5)`,
      [input.businessId, input.locationId, applied.promotionId, orderId, applied.amount],
    );
  }

  for (let lineIndex = 0; lineIndex < input.lines.length; lineIndex++) {
    const line = input.lines[lineIndex];
    const settled = await settleLine(client, input, line, promotionDiscounts[lineIndex] ?? 0, tenderQueue, orderId);

    const { rows: itemRows } = await client.query<{ id: string }>(
      `INSERT INTO order_items
         (location_id, order_id, item_id, name_snapshot, unit_price, quantity, status,
          metal_value, making_charge, profit, retail_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, 'served', $7, $8, $9, $10)
       RETURNING id`,
      [
        input.locationId,
        orderId,
        settled.itemId,
        settled.name,
        // `unit_price`/`quantity` stay the F&B-shaped columns they always
        // were (bigint line-net at integer quantity 1) — every existing join,
        // report and posting check that reads them keeps working unchanged.
        // The real sold quantity, unit price, discount split and industry
        // breakdown live in `retail_snapshot` (migration 0174); that is what
        // the retail read model and the print pipeline use, never this pair.
        rialBigInt(settled.net).toString(),
        1,
        settled.metalValue ?? null,
        settled.makingCharge ?? null,
        settled.profit ?? null,
        JSON.stringify(settled.snapshot),
      ],
    );

    // GH #1567 6D — a consigned line's movement row is keyed by the order
    // line, so it can only be written once that row exists.
    if (settled.snapshot.kind === "stocked" && settled.snapshot.consignment) {
      await recordConsignedSaleMovement(client, {
        businessId: input.businessId,
        locationId: input.locationId,
        orderId,
        orderItemId: itemRows[0].id,
        createdBy: input.createdBy ?? null,
        snapshot: settled.snapshot.consignment as ConsignmentSaleSnapshot,
        entryId: settled.consignmentEntryId ?? null,
      });
    }

    // Batch-tracked cosmetics: the exact allocation this line consumed is
    // persisted against the line, in the same transaction, so a later
    // return/refund/void can restore the SAME lots instead of guessing from
    // the current shelf state. Legacy lines (sold before this table existed)
    // simply have no rows and are treated as legacy by the reversal paths.
    // Issue #839 §8 — the invoice line that sold one exact car. `sold_order_item_id`
    // is 0212's structural "sold once" guarantee, and it is only knowable once
    // the line row exists; stamping it here keeps the car and the invoice
    // inseparable in one transaction.
    if (line.kind === "vehicle") {
      if (settled.snapshot.kind === "vehicle") {
        depositAppliedTotal += rialBigInt(rialText(settled.snapshot.depositApplied));
        tradeInAppliedTotal += rialBigInt(rialText(settled.snapshot.tradeInApplied ?? "0"));
      }
      if (settled.vehicleSaleId == null || settled.vehicleSaleVatPercent == null) {
        throw new RetailInvoiceError("سابقهٔ فروش خودرو ساخته نشد.");
      }
      await attachVehicleSaleLine(client, {
        businessId: input.businessId,
        serialId: line.serialId,
        saleId: settled.vehicleSaleId,
        orderId,
        orderItemId: itemRows[0].id,
        saleEntryIds: settled.snapshot.ledgerEntryIds ?? [],
        vatRatePercent: settled.vehicleSaleVatPercent,
      });
    }

    if (settled.batchAllocations && settled.batchAllocations.length > 0 && settled.itemId) {
      await recordOrderItemBatchAllocations(client, {
        orderItemId: itemRows[0].id,
        orderId,
        locationId: input.locationId,
        itemId: settled.itemId,
        sourceType: "retail_invoice",
        sourceId: orderId,
        allocations: settled.batchAllocations,
      });
    }

    lines.push({
      orderItemId: itemRows[0].id,
      itemId: settled.itemId ?? "",
      name: settled.name,
      quantity: settled.quantity,
      gross: settled.gross,
      discount: settled.discount,
      net: settled.net,
      vat: settled.vat,
      total: settled.total,
      metalValue: settled.metalValue,
      makingCharge: settled.makingCharge,
      profit: settled.profit,
      batchNumbers: settled.batchNumbers,
      expiryDate: settled.expiryDate,
    });

    // Phase 27 Wave 7 — the selling employee (the invoice's `created_by`)
    // accrues commission on this line per their rules, in the same
    // transaction, so the accrual and its payroll-liability posting can never
    // be half-committed. No employee or no matching rule accrues nothing.
    if (input.createdBy) {
      await accrueCommissionForLine(client, {
        businessId: input.businessId,
        locationId: input.locationId,
        employeeId: input.createdBy,
        sourceType: "order_item",
        sourceId: itemRows[0].id,
        line: {
          net: Number(settled.net),
          cost: settled.cost != null ? Number(settled.cost) : null,
          itemId: settled.itemId,
          brandId: settled.brandId ?? null,
        },
        createdBy: input.createdBy,
      });
    }
  }

  const subtotal = sum(lines.map((l) => l.gross ?? l.net));
  const discount = sum(lines.map((l) => l.discount ?? rialText("0")));
  const tax = sum(lines.map((l) => l.vat));
  const total = sum(lines.map((l) => l.total));

  // Every line has now drawn its own total off the shared queue; a bounded
  // tender left over here means the cashier's slices added up to more than
  // the invoice (a shortfall would already have thrown mid-draw, inside
  // settleLine, the moment a line ran out of money to draw from).
  try {
    assertTendersExhausted(tenderQueue);
  } catch (err) {
    throw new RetailInvoiceError(err instanceof Error ? err.message : "پرداخت نامعتبر است.");
  }

  await client.query(
    `UPDATE orders
        SET subtotal = $2, discount = $3, tax = $4, total = $5,
            status = 'completed', closed_by = $6, closed_at = now()
      WHERE id = $1`,
    [
      orderId,
      rialBigInt(subtotal).toString(),
      rialBigInt(discount).toString(),
      rialBigInt(tax).toString(),
      rialBigInt(total).toString(),
      input.createdBy ?? null,
    ],
  );

  // The payment rows the orders list, the shift reconciliation and the
  // receipt all read — one per slice the cashier actually entered (not
  // however the per-line ledger draw happened to fragment things). The
  // ledger side was already posted by the per-line service, so this records
  // *how* it was collected, not a second posting. The open slice (if any)
  // resolves to the exact remainder now that `total` is known; a slice that
  // ended up contributing nothing (the bounded ones already covered the
  // invoice) is left out rather than recorded as a zero payment.
  // `uq_payments_one_positive_per_order` (migration 0092) keys on
  // `(order_id, settlement_seq)`, not `order_id` alone, precisely so one
  // checkout can write more than one live positive row — each slice of this
  // invoice's settlement is stamped 1..N here, exactly like the café's own
  // split-payment insert in api/orders/[id]/pay/route.ts.
  //
  // An open slice resolves against what is collected *now*: the invoice total
  // less any reservation deposit or trade-in allowance a vehicle line
  // applied. Resolving it against the full total would record the deposit —
  // or the handed-in car — as today's cash a second time.
  const collectedNow = rialText((rialBigInt(total) - depositAppliedTotal - tradeInAppliedTotal).toString());
  const resolvedTenders = resolveTenderAmounts(input.tenders, collectedNow);
  let settlementSeq = 0;
  for (let i = 0; i < input.tenders.length; i++) {
    const amount = resolvedTenders[i].amount;
    if (rialBigInt(amount) <= 0n) continue;
    const tender = routedTenders[i];
    settlementSeq += 1;
    await client.query(
      `INSERT INTO payments (
         location_id, order_id, method, amount, reference, payment_method_id, received_by, settlement_seq,
         financial_account_id, financial_account_gl_id
       ) VALUES ($1, $2, $3::payment_method, $4, $5, $6, $7, $8, $9, $10)`,
      [
        input.locationId,
        orderId,
        tender.settlement,
        rialBigInt(amount).toString(),
        tender.reference?.trim() || null,
        tender.paymentMethodId ?? null,
        input.createdBy ?? null,
        settlementSeq,
        tender.financialAccountId ?? null,
        tender.financialAccountGlId ?? null,
      ],
    );
  }

  // Phase 27 Wave 5 — a retail sale to a known customer earns loyalty points
  // per the business's default program, in the same transaction, so the
  // invoice and its points can never be half-committed. A business with no
  // program earns nothing.
  if (input.customerId) {
    await earnPoints(client, {
      businessId: input.businessId,
      customerId: input.customerId,
      amountRial: total,
      sourceType: "retail_invoice",
      sourceId: orderId,
      earnedOn: input.businessDate,
      createdBy: input.createdBy ?? null,
    });
  }

  return { orderId, orderNumber, lines, subtotal, discount, tax, total };
}

interface SettledLine {
  /** Null for a service line — it sells no catalogue row. */
  itemId: string | null;
  name: string;
  quantity: string;
  gross: RialText;
  discount: RialText;
  net: RialText;
  vat: RialText;
  total: RialText;
  /** The COGS this line's sale posted, Rial — the commission margin basis. */
  cost?: RialText;
  brandId?: string | null;
  /** GH #1567 6D — the consigned sale's journal entry (for its movement row). */
  consignmentEntryId?: string | null;
  metalValue?: RialText;
  makingCharge?: RialText;
  profit?: RialText;
  batchNumbers?: string[];
  expiryDate?: string | null;
  /**
   * Batch-tracked cosmetics only: the exact batches this line consumed. The
   * invoice writes them to `order_item_batch_allocations` right after it
   * inserts the `order_items` row, so the allocation and the line share one
   * transaction and a later return/void has something exact to reverse.
   */
  batchAllocations?: BatchAllocation[];
  /** Posting identity and canonical VAT rate for a vehicle sale-occurrence record. */
  vehicleSaleId?: string;
  vehicleSaleVatPercent?: number;
  /**
   * The full sold-line snapshot for `order_items.retail_snapshot` (migration
   * 0174) — everything `getRetailInvoiceDetail`/`getRetailInvoicePrintData`
   * need to reconstruct this exact line months later, without re-reading the
   * item's *current* price, weight, serial or batch state.
   */
  snapshot: RetailInvoiceLineSnapshotStored;
}

/**
 * Evaluate the business's active promotions over the invoice's fungible
 * (accessory/cosmetic) lines and return one discount amount per input line,
 * in input order. The engine is the same pure function the F&B path calls.
 */
async function retailPromotionDiscounts(
  client: PoolClient,
  input: CreateRetailInvoiceInput,
): Promise<{ discounts: number[]; applied: AppliedPromotion[] }> {
  const discounts = input.lines.map(() => 0);
  const promotions = await listPromotions(input.businessId, false, client);
  if (promotions.length === 0) return { discounts, applied: [] };

  const items: PromotionItem[] = [];
  const indexes: number[] = [];
  const itemIds: string[] = [];

  for (let i = 0; i < input.lines.length; i++) {
    const line = input.lines[i];
    if (line.kind !== "accessory" && line.kind !== "cosmetic" && line.kind !== "stocked") continue;
    // A size-pack component is already at its negotiated wholesale price.
    if (line.kind === "stocked" && line.sizePackId) continue;
    itemIds.push(line.itemId);
    indexes.push(i);
  }

  if (itemIds.length === 0) return { discounts, applied: [] };

  // Brand is a scope axis (Wave 3), fetched in one round trip.
  const { rows: brandRows } = await client.query<{ item_id: string; brand_id: string | null }>(
    `SELECT id AS item_id, brand_id FROM items WHERE id = ANY($1::uuid[])`,
    [itemIds],
  );
  const brandById = new Map(brandRows.map((r) => [r.item_id, r.brand_id]));

  for (let n = 0; n < indexes.length; n++) {
    const lineIndex = indexes[n];
    const line = input.lines[lineIndex] as Extract<RetailInvoiceLineInput, { kind: "accessory" | "cosmetic" | "stocked" }>;
    const stock = await getStock(line.itemId, client);
    const unitPrice = line.unitPrice ?? stock?.unitPrice ?? 0;
    items.push({
      id: line.itemId,
      brandId: brandById.get(line.itemId) ?? null,
      gross: Math.round(unitPrice * Number(line.quantity)),
      quantity: Number(line.quantity),
    });
  }

  const result = evaluatePromotions(items, promotions, new Date());
  result.lineDiscounts.forEach((amount, itemIndex) => {
    discounts[indexes[itemIndex]] = amount;
  });
  return { discounts, applied: result.applied };
}

/**
 * Hand one line to its industry's existing sell service and normalise what
 * comes back. The three breakdowns name their parts differently (gold splits
 * metal/اجرت/سود, watch and accessories carry a discount) — this is the only
 * place that has to know that.
 */
async function settleLine(
  client: PoolClient,
  input: CreateRetailInvoiceInput,
  line: RetailInvoiceLineInput,
  promotionDiscount: number,
  tenderQueue: RetailTenderQueueEntry[],
  orderId: string,
): Promise<SettledLine> {
  if (line.kind === "service") {
    if (!isServiceInvoiceIndustry(input.industry)) {
      throw new RetailInvoiceError("این نوع کالا در این کسب‌وکار قابل فروش نیست.");
    }
    let description: string;
    let revenueCode: string;
    let breakdown: ReturnType<typeof computeServiceSalePrice>;
    // A pass-through line is a different accounting act, so it is decided before the
    // arithmetic rather than folded into it: which account the line credits, and
    // therefore whether the invoice recognises revenue at all.
    const passThrough = line.passThrough === true;
    if (passThrough) {
      if (line.revenueCode !== undefined && line.revenueCode !== null && line.revenueCode !== "") {
        throw new RetailInvoiceError(
          "یک قلم بازدریافت هزینه نمی‌تواند هم‌زمان حساب درآمد داشته باشد.",
        );
      }
      if ((line.discount ?? 0) !== 0) {
        throw new RetailInvoiceError(
          "به هزینهٔ بازدریافتی از کارفرما تخفیف تعلق نمی‌گیرد؛ مبلغ همان است که خرج شده.",
        );
      }
    }
    try {
      description = normalizeServiceDescription(line.description);
      revenueCode = passThrough
        ? resolvePassThroughCreditCode(input.industry)
        : resolveServiceRevenueCode(input.industry, line.revenueCode);
      breakdown = computeServiceSalePrice({
        unitPrice: line.unitPrice,
        quantity: line.quantity,
        discount: line.discount ?? 0,
        vatPercent: line.vatPercent,
      });
    } catch (err) {
      throw new RetailInvoiceError(err instanceof Error ? err.message : "خط خدمت نامعتبر است.");
    }
    const { entryId: revenueEntryId } = await emitDomainEvent(client, {
      businessId: input.businessId,
      locationId: input.locationId,
      eventType: "service.sale_revenue",
      payload: {
        description,
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        revenueCode,
        // Carried so the entry's memo can say what it was: two lines that both credit
        // an account look identical in a ledger listing, and one of them is a sale.
        passThrough,
        gross: breakdown.gross,
        discount: breakdown.discount,
        net: breakdown.net,
        vat: breakdown.vat,
        total: breakdown.total,
        tenders: resolveLineTenders({ tenders: tenderQueue }, breakdown.total),
        // Issue #1128 §D — the project being billed, so the entry this line
        // posts carries the dimension its P&L is read by.
        projectId: input.projectId ?? null,
      },
      sourceType: "service_sale",
      sourceId: orderId,
      // Several service lines on one invoice post the same kind against the
      // same order; the ledger's idempotency key needs a fresh identity per
      // line (the same reason a fungible accessory line has one).
      postingSourceId: randomUUID(),
      createdBy: input.createdBy ?? null,
    });
    return {
      itemId: null,
      name: description,
      quantity: line.quantity,
      gross: breakdown.gross,
      discount: breakdown.discount,
      net: breakdown.net,
      vat: breakdown.vat,
      total: breakdown.total,
      snapshot: {
        kind: "service",
        quantity: line.quantity,
        unitPrice: rialText(String(Math.round(line.unitPrice))),
        gross: breakdown.gross,
        manualDiscount: breakdown.discount,
        promotionDiscount: rialText("0"),
        discount: breakdown.discount,
        vat: breakdown.vat,
        net: breakdown.net,
        total: breakdown.total,
        revenueCode,
        ...(passThrough ? { passThrough: true as const } : {}),
        ledgerEntryIds: revenueEntryId ? [revenueEntryId] : [],
      },
    };
  }

  if (line.kind === "gold") {
    const item = await getItem(line.itemId, client);
    if (!item || item.locationId !== input.locationId) {
      throw new RetailInvoiceError("کالا یافت نشد.");
    }
    const sale = await sellWeightedItem(client, {
      businessId: input.businessId,
      locationId: input.locationId,
      itemId: line.itemId,
      makingCharge: { type: line.makingChargeType, value: line.makingChargeValue },
      profitPercent: line.profitPercent,
      vatPercent: line.vatPercent,
      tenders: tenderQueue,
      createdBy: input.createdBy ?? null,
    });
    const { breakdown, cost } = sale;
    const net = rialText(
      (
        rialBigInt(breakdown.metalValue) +
        rialBigInt(breakdown.makingCharge) +
        rialBigInt(breakdown.profit)
      ).toString(),
    );
    return {
      itemId: line.itemId,
      name: item.name,
      quantity: "1",
      gross: net,
      discount: rialText("0"),
      net,
      vat: breakdown.vat,
      total: breakdown.total,
      cost,
      brandId: item.brandId,
      metalValue: breakdown.metalValue,
      makingCharge: breakdown.makingCharge,
      profit: breakdown.profit,
      snapshot: {
        kind: "gold",
        quantity: "1",
        gross: net,
        manualDiscount: rialText("0"),
        promotionDiscount: rialText("0"),
        discount: rialText("0"),
        vat: breakdown.vat,
        net,
        total: breakdown.total,
        netWeight: sale.netWeight,
        purity: sale.purity,
        pricePerGram: sale.pricePerGram,
        priceDate: sale.priceDate,
        makingChargeType: line.makingChargeType,
        makingChargeValue: line.makingChargeValue,
        profitPercent: line.profitPercent,
        metalValue: breakdown.metalValue,
        makingCharge: breakdown.makingCharge,
        profit: breakdown.profit,
        consigned: sale.consigned,
        ledgerEntryIds: [sale.revenueEntryId, sale.cogsEntryId].filter((id): id is string => id != null),
      },
    };
  }

  if (line.kind === "vehicle") {
    const { rows } = await client.query<{
      item_id: string;
      name: string;
      brand_id: string | null;
      stock_number: string;
      vin: string | null;
      chassis_number: string | null;
      plate_number: string | null;
      state: string;
    }>(
      `SELECT s.item_id, i.name, i.brand_id, v.stock_number, v.vin, v.chassis_number,
              v.plate_number, v.state
         FROM automotive_vehicle_attributes v
         JOIN item_serials s ON s.id = v.serial_id
         JOIN items i ON i.id = s.item_id
        WHERE v.serial_id = $1 AND v.business_id = $2 AND v.location_id = $3`,
      [line.serialId, input.businessId, input.locationId],
    );
    if (!rows[0]) throw new RetailInvoiceError("خودرو یافت نشد.");
    const vehicleRow = rows[0];

    const sale = await sellVehicle(client, {
      businessId: input.businessId,
      locationId: input.locationId,
      serialId: line.serialId,
      price: line.price,
      discount: (line.discount ?? 0) + promotionDiscount,
      vatPercent: line.vatPercent,
      tenders: tenderQueue,
      customerId: input.customerId ?? null,
      orderId,
      overrideMinPrice: line.overrideMinPrice === true,
      tradeInAllowanceRial: line.tradeInAllowanceRial,
      tradeInSerialId: line.tradeInSerialId ?? null,
      createdBy: input.createdBy ?? null,
    });

    return {
      itemId: vehicleRow.item_id,
      // The stock number is what identifies the car sold; a reprint has to show it.
      name: `${vehicleRow.name} — ${vehicleRow.stock_number}`,
      quantity: "1",
      gross: rialText(String(Math.round(line.price))),
      discount: rialText(String(Math.round((line.discount ?? 0) + promotionDiscount))),
      net: sale.net,
      vat: sale.vat,
      total: sale.total,
      cost: sale.frozenEffectiveCost,
      vehicleSaleId: sale.saleId,
      vehicleSaleVatPercent: sale.vatPercent,
      brandId: vehicleRow.brand_id,
      snapshot: {
        kind: "vehicle",
        quantity: "1",
        unitPrice: rialText(String(Math.round(line.price))),
        gross: rialText(String(Math.round(line.price))),
        manualDiscount: rialText(String(Math.max(0, Math.round(line.discount ?? 0)))),
        promotionDiscount: rialText(String(Math.max(0, Math.round(promotionDiscount)))),
        discount: sale.discount ?? rialText("0"),
        vat: sale.vat,
        net: sale.net,
        total: sale.total,
        serialId: line.serialId,
        serialNumber: vehicleRow.stock_number,
        stockNumber: vehicleRow.stock_number,
        vin: vehicleRow.vin,
        chassisNumber: vehicleRow.chassis_number,
        plateNumber: vehicleRow.plate_number,
        depositApplied: sale.depositApplied,
        reservationId: sale.reservationId,
        tradeInApplied: sale.tradeInApplied,
        tradeInSerialId: sale.tradeInSerialId,
        frozenEffectiveCost: sale.frozenEffectiveCost,
        ledgerEntryIds: [sale.revenueEntryId, sale.cogsEntryId].filter((id): id is string => id != null),
      },
    };
  }

  if (line.kind === "watch") {
    const { rows } = await client.query<{
      item_id: string;
      serial_number: string;
      name: string;
      brand_id: string | null;
      condition_grade: string | null;
      box_and_papers: boolean;
    }>(
      `SELECT s.item_id, s.serial_number, i.name, i.brand_id, s.condition_grade, s.box_and_papers
         FROM item_serials s JOIN items i ON i.id = s.item_id
        WHERE s.id = $1 AND i.location_id = $2`,
      [line.serialId, input.locationId],
    );
    if (!rows[0]) throw new RetailInvoiceError("دستگاه یافت نشد.");
    const serialRow = rows[0];

    const manualDiscount = line.discount ?? 0;
    const watchSale = await sellSerializedUnit(client, {
      businessId: input.businessId,
      locationId: input.locationId,
      serialId: line.serialId,
      price: line.price,
      discount: manualDiscount + promotionDiscount,
      vatPercent: line.vatPercent,
      tenders: tenderQueue,
      warrantyMonths: line.warrantyMonths,
      // A reserved unit sells only on this customer's invoice (issue #795
      // item 20) — the sale converts the hold inside the same transaction.
      customerId: input.customerId ?? null,
      createdBy: input.createdBy ?? null,
    });
    const { breakdown, cost, warranty } = watchSale;
    return {
      itemId: serialRow.item_id,
      // The serial is what identifies the unit sold; a reprint has to show it.
      name: `${serialRow.name} — ${serialRow.serial_number}`,
      quantity: "1",
      gross: breakdown.price,
      discount: breakdown.discount,
      net: breakdown.net,
      vat: breakdown.vat,
      total: breakdown.total,
      cost,
      brandId: serialRow.brand_id,
      snapshot: {
        kind: "watch",
        quantity: "1",
        unitPrice: rialText(String(line.price)),
        gross: breakdown.price,
        manualDiscount: rialText(String(Math.max(0, Math.round(manualDiscount)))),
        promotionDiscount: rialText(String(Math.max(0, Math.round(promotionDiscount)))),
        discount: breakdown.discount,
        vat: breakdown.vat,
        net: breakdown.net,
        total: breakdown.total,
        serialId: line.serialId,
        serialNumber: serialRow.serial_number,
        warrantyMonths: warranty?.months ?? line.warrantyMonths ?? 0,
        warrantyStartDate: warranty?.startDate ?? null,
        warrantyEndDate: warranty?.endDate ?? null,
        provenance:
          serialRow.condition_grade != null || serialRow.box_and_papers
            ? { conditionGrade: serialRow.condition_grade, boxAndPapers: serialRow.box_and_papers }
            : null,
        ledgerEntryIds: [watchSale.revenueEntryId, watchSale.cogsEntryId].filter(
          (id): id is string => id != null,
        ),
      },
    };
  }

  const item = await getItem(line.itemId, client);
  if (!item || item.locationId !== input.locationId) {
    throw new RetailInvoiceError("کالا یافت نشد.");
  }
  const manualDiscount = line.discount ?? 0;
  const combinedDiscount = manualDiscount + promotionDiscount;

  // Cosmetics and accessories share the same item_stock model, but each sells
  // through its own service so its own posting rules (and accounts) run.
  const cosmeticSale =
    line.kind === "cosmetic"
      ? await sellCosmeticUnits(client, {
          businessId: input.businessId,
          locationId: input.locationId,
          itemId: line.itemId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: combinedDiscount,
          vatPercent: line.vatPercent,
          tenders: tenderQueue,
          createdBy: input.createdBy ?? null,
        })
      : null;

  // The trade-goods industries (wholesale/tools & fittings/haberdashery) share
  // the same item_stock shape but post through their own `{trade}.sale_*`
  // events and accounts, so the line goes to `sellTradeGoodsUnits` rather than
  // the accessory service.
  if (line.kind === "stocked") {
    if (!isTradeGoodsIndustry(input.industry)) {
      throw new RetailInvoiceError("این نوع کالا در این کسب‌وکار قابل فروش نیست.");
    }
    // GH #1567 6D — a fashion variant holding consigned (امانی) units sells
    // them for their owner: owner share → 2110, commission → 4700, no COGS
    // and no item_stock movement (the shop never owned them).
    if (input.industry === "fashion_apparel") {
      const consigned = await lockConsignedLineForSale(client, input.businessId, input.locationId, line.itemId);
      if (consigned) {
        const sale = await sellConsignedUnits(client, consigned, {
          businessId: input.businessId,
          locationId: input.locationId,
          itemId: line.itemId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: combinedDiscount,
          vatPercent: line.vatPercent,
          tenders: tenderQueue,
          createdBy: input.createdBy ?? null,
        });
        return {
          itemId: line.itemId,
          name: item.name,
          quantity: line.quantity,
          gross: sale.breakdown.gross,
          discount: sale.breakdown.discount,
          net: sale.breakdown.net,
          vat: sale.breakdown.vat,
          total: sale.breakdown.total,
          // The shop's margin on someone else's goods is its commission, so the
          // staff-commission margin basis treats the owner's share as the cost.
          cost: sale.snapshot.ownerShare,
          brandId: item.brandId,
          consignmentEntryId: sale.entryId,
          snapshot: {
            kind: "stocked",
            quantity: line.quantity,
            unitPrice: line.unitPrice != null ? rialText(String(Math.round(line.unitPrice))) : null,
            gross: sale.breakdown.gross,
            manualDiscount: rialText(String(Math.max(0, Math.round(manualDiscount)))),
            promotionDiscount: rialText(String(Math.max(0, Math.round(promotionDiscount)))),
            discount: sale.breakdown.discount,
            vat: sale.breakdown.vat,
            net: sale.breakdown.net,
            total: sale.breakdown.total,
            ledgerEntryIds: sale.entryId ? [sale.entryId] : [],
            consignment: sale.snapshot,
          },
        };
      }
    }
    const tradeSale = await sellTradeGoodsUnits(client, {
      trade: input.industry,
      businessId: input.businessId,
      locationId: input.locationId,
      itemId: line.itemId,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      discount: combinedDiscount,
      vatPercent: line.vatPercent,
      tenders: tenderQueue,
      createdBy: input.createdBy ?? null,
    });
    return {
      itemId: line.itemId,
      name: item.name,
      quantity: line.quantity,
      gross: tradeSale.breakdown.gross,
      discount: tradeSale.breakdown.discount,
      net: tradeSale.breakdown.net,
      vat: tradeSale.breakdown.vat,
      total: tradeSale.breakdown.total,
      cost: tradeSale.cost,
      brandId: item.brandId,
      snapshot: {
        kind: "stocked",
        quantity: line.quantity,
        unitPrice: line.unitPrice != null ? rialText(String(Math.round(line.unitPrice))) : null,
        gross: tradeSale.breakdown.gross,
        manualDiscount: rialText(String(Math.max(0, Math.round(manualDiscount)))),
        promotionDiscount: rialText(String(Math.max(0, Math.round(promotionDiscount)))),
        discount: tradeSale.breakdown.discount,
        vat: tradeSale.breakdown.vat,
        net: tradeSale.breakdown.net,
        total: tradeSale.breakdown.total,
        merch: tradeSale.merch,
        ledgerEntryIds: [tradeSale.revenueEntryId, tradeSale.cogsEntryId].filter(
          (id): id is string => id != null,
        ),
      },
    };
  }

  const sale = cosmeticSale
    ? cosmeticSale
    : await sellAccessoryUnits(client, {
          businessId: input.businessId,
          locationId: input.locationId,
          itemId: line.itemId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          discount: combinedDiscount,
          vatPercent: line.vatPercent,
          tenders: tenderQueue,
          createdBy: input.createdBy ?? null,
        });
  const { breakdown, cost, revenueEntryId, cogsEntryId, merch } = sale;
  const baseSnapshot = {
    quantity: line.quantity,
    unitPrice: line.unitPrice != null ? rialText(String(Math.round(line.unitPrice))) : null,
    gross: breakdown.gross,
    manualDiscount: rialText(String(Math.max(0, Math.round(manualDiscount)))),
    promotionDiscount: rialText(String(Math.max(0, Math.round(promotionDiscount)))),
    discount: breakdown.discount,
    vat: breakdown.vat,
    net: breakdown.net,
    total: breakdown.total,
    // GH #1567 F4 — the frozen merchandising snapshot a return copies.
    merch,
    ledgerEntryIds: [revenueEntryId, cogsEntryId].filter((id): id is string => id != null),
  } as const;
  return {
    itemId: line.itemId,
    name: item.name,
    quantity: line.quantity,
    gross: breakdown.gross,
    discount: breakdown.discount,
    net: breakdown.net,
    vat: breakdown.vat,
    total: breakdown.total,
    cost,
    brandId: item.brandId,
    batchNumbers: cosmeticSale?.batchNumbers,
    expiryDate: cosmeticSale?.expiryDate,
    batchAllocations: cosmeticSale?.batchAllocations,
    snapshot:
      line.kind === "cosmetic"
        ? { kind: "cosmetic", ...baseSnapshot, batchNumbers: cosmeticSale?.batchNumbers ?? [], expiryDate: cosmeticSale?.expiryDate ?? null }
        : { kind: "accessory", ...baseSnapshot },
  };
}
