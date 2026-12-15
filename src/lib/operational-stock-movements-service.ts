/**
 * ESH-249 follow-up (#1674) — derived stock movement history for the adapters
 * that do not keep an append-only movement ledger (retail-variants, watch,
 * jewelry), plus dispatch to the automotive collector.
 *
 * Nothing here creates a ledger, a stock table or a migration. Every row is
 * derived from an existing immutable source document or event row, names that
 * source (`sourceType`, `sourceId`), and carries the branch and the exact
 * signed quantity or unit event. Where a movement class has no recorded source
 * it is named in `unsupportedMetrics` instead of being fabricated or silently
 * left out.
 *
 * Contract shared with the F&B `stock_movements` tool:
 *   * newest first (occurrence date, then ISO timestamp, then id, descending);
 *   * `itemId` filters to one product / model / piece id;
 *   * `dateFrom` / `dateTo` are inclusive ISO dates matched to the occurrence
 *     date (UTC calendar date for timestamped documents, the document's own
 *     date for date-only documents);
 *   * `limit` defaults to 50 (max 200), `offset` defaults to 0; `page.total`
 *     is the full matching row count.
 */
import Decimal from "decimal.js";
import { query } from "./db";
import {
  filterAndSortMovements,
  paginate,
  parseMovementFilters,
  parsePaging,
  signedQuantity,
  type MovementCollectorResult,
  type OperationalMovementRow,
  type Page,
} from "./operational-read-adapters";
import { collectAutomotiveMovementRows } from "./operational-automotive-read-service";
import type { CatalogueReadContext } from "./operational-catalogue-read-service";

export type DerivedMovementAdapter = "retail-variants" | "watch" | "jewelry" | "automotive";

const TS = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

function decimalDelta(value: unknown, sign: 1 | -1): string {
  try {
    const d = new Decimal(String(value ?? "0"));
    if (!d.isFinite()) return "0";
    const signed = sign === -1 ? d.negated() : d;
    if (signed.isZero()) return "0";
    return `${signed.isNegative() ? "-" : "+"}${signed.abs().toFixed()}`;
  } catch {
    return "0";
  }
}

function utcDate(occurredAt: string): string {
  return occurredAt.slice(0, 10);
}

// ---------------------------------------------------------------------------
// retail-variants — item quantities on items / item_stock
// ---------------------------------------------------------------------------

const RETAIL_SOURCES = [
  "item_purchases + item_purchase_items (received)",
  "item_supplier_returns + item_supplier_return_items (posted, and reversed)",
  "item_stock_transfers + item_stock_transfer_items (shipped, received, cancelled)",
  "item_stock_counts + item_stock_count_lines (posted variance, and its reversal row)",
  "item_opening_stock_documents + item_opening_stock_lines (posted)",
  "retail_warehouse_documents + retail_warehouse_document_lines (receipt / issue / disposal / internal_use)",
  "orders + order_items + order_amendments (retail invoices and their voids)",
  "customer_returns + customer_return_lines (restockable retail returns)",
  "item_production_order_actions + item_production_orders (material issue/return, finished receipt)",
] as const;

const RETAIL_UNSUPPORTED = [
  "item NRV write-downs and valuation-only repairs change carrying value, not quantity, and are not quantity movements",
  "consigned (امانی) units sold from a consignment shelf never move item_stock; their history is the consignment ledger, not this list",
  "online storefront snapshot quantity overwrites that have no local order or warehouse document",
  "subcontract production material movements recorded under subcontract_* production actions are not derived here",
] as const;

async function collectRetailMovements(ctx: CatalogueReadContext): Promise<MovementCollectorResult> {
  const rows: OperationalMovementRow[] = [];
  const params = [ctx.locationId, ctx.businessId];
  const branch = ctx.locationId;

  // 1. Item purchases received.
  {
    const { rows: purchases } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; quantity: string;
      occurred_at: string; note: string | null; created_by: string | null;
    }>(
      `SELECT pi.id AS row_id, p.id AS source_id, pi.item_id, i.name AS item_name,
              pi.quantity::text AS quantity, ${TS("p.received_at")} AS occurred_at, p.note, p.created_by
         FROM item_purchases p
         JOIN item_purchase_items pi ON pi.purchase_id = p.id
         JOIN items i ON i.id = pi.item_id AND i.location_id = p.location_id
        WHERE p.business_id = $2 AND p.location_id = $1 AND p.status = 'received'`,
      params,
    );
    for (const r of purchases) {
      rows.push({
        id: `item_purchase:${r.row_id}`,
        sourceType: "item_purchase",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "purchase_received",
        quantityDelta: signedQuantity(r.quantity, 1),
        unit: "item-quantity",
        occurredAt: r.occurred_at,
        occurredOn: utcDate(r.occurred_at),
        branchId: branch,
        note: r.note,
        createdBy: r.created_by,
      });
    }
  }

  // 2. Supplier returns posted and their reversing rows.
  {
    const { rows: returns } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; quantity: string;
      created_at: string; reversed_at: string | null; status: string; reason: string; created_by: string | null;
    }>(
      `SELECT sri.id AS row_id, sr.id AS source_id, sri.item_id, i.name AS item_name,
              sri.quantity::text AS quantity, ${TS("sr.created_at")} AS created_at,
              ${TS("sr.reversed_at")} AS reversed_at, sr.status::text AS status, sr.reason, sr.created_by
         FROM item_supplier_returns sr
         JOIN item_supplier_return_items sri ON sri.return_id = sr.id
         JOIN items i ON i.id = sri.item_id AND i.location_id = sr.location_id
        WHERE sr.business_id = $2 AND sr.location_id = $1 AND sr.status IN ('posted', 'reversed')`,
      params,
    );
    for (const r of returns) {
      rows.push({
        id: `item_supplier_return:${r.row_id}`,
        sourceType: "item_supplier_return",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "supplier_return",
        quantityDelta: signedQuantity(r.quantity, -1),
        unit: "item-quantity",
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        note: r.reason,
        createdBy: r.created_by,
      });
      if (r.status === "reversed" && r.reversed_at != null) {
        rows.push({
          id: `item_supplier_return_reversal:${r.row_id}`,
          sourceType: "item_supplier_return",
          sourceId: r.source_id,
          itemId: r.item_id,
          itemName: r.item_name,
          type: "supplier_return_reversed",
          quantityDelta: signedQuantity(r.quantity, 1),
          unit: "item-quantity",
          occurredAt: r.reversed_at,
          occurredOn: utcDate(r.reversed_at),
          branchId: branch,
          note: "reversal of the posted supplier return",
          createdBy: null,
        });
      }
    }
  }

  // 3. Branch transfers: out at ship, in at receive, restore at cancel.
  {
    const { rows: transfers } = await query<{
      row_id: string; source_id: string; status: string; note: string | null; created_by: string | null;
      source_location_id: string; destination_location_id: string;
      source_item_id: string; destination_item_id: string;
      source_item_name: string | null; destination_item_name: string | null;
      quantity: string; shipped_at: string | null; received_at: string | null; cancelled_at: string | null;
    }>(
      `SELECT ti.id AS row_id, t.id AS source_id, t.status::text AS status, t.note, t.created_by,
              t.source_location_id, t.destination_location_id, ti.source_item_id, ti.destination_item_id,
              si.name AS source_item_name, di.name AS destination_item_name, ti.quantity::text AS quantity,
              ${TS("t.shipped_at")} AS shipped_at, ${TS("t.received_at")} AS received_at,
              ${TS("t.cancelled_at")} AS cancelled_at
         FROM item_stock_transfers t
         JOIN item_stock_transfer_items ti ON ti.transfer_id = t.id
         LEFT JOIN items si ON si.id = ti.source_item_id AND si.location_id = t.source_location_id
         LEFT JOIN items di ON di.id = ti.destination_item_id AND di.location_id = t.destination_location_id
        WHERE t.business_id = $2 AND (t.source_location_id = $1 OR t.destination_location_id = $1)`,
      params,
    );
    for (const r of transfers) {
      const isSource = r.source_location_id === branch;
      const isDestination = r.destination_location_id === branch;
      if (isSource && r.shipped_at != null && ["shipped", "received", "cancelled"].includes(r.status)) {
        rows.push({
          id: `item_stock_transfer:${r.row_id}:out`,
          sourceType: "item_stock_transfer",
          sourceId: r.source_id,
          itemId: r.source_item_id,
          itemName: r.source_item_name,
          type: "transfer_out",
          quantityDelta: signedQuantity(r.quantity, -1),
          unit: "item-quantity",
          occurredAt: r.shipped_at,
          occurredOn: utcDate(r.shipped_at),
          branchId: branch,
          note: r.note,
          createdBy: r.created_by,
        });
      }
      if (isDestination && r.status === "received" && r.received_at != null) {
        rows.push({
          id: `item_stock_transfer:${r.row_id}:in`,
          sourceType: "item_stock_transfer",
          sourceId: r.source_id,
          itemId: r.destination_item_id,
          itemName: r.destination_item_name,
          type: "transfer_in",
          quantityDelta: signedQuantity(r.quantity, 1),
          unit: "item-quantity",
          occurredAt: r.received_at,
          occurredOn: utcDate(r.received_at),
          branchId: branch,
          note: r.note,
          createdBy: r.created_by,
        });
      }
      if (isSource && r.status === "cancelled" && r.shipped_at != null && r.cancelled_at != null) {
        rows.push({
          id: `item_stock_transfer:${r.row_id}:cancel`,
          sourceType: "item_stock_transfer",
          sourceId: r.source_id,
          itemId: r.source_item_id,
          itemName: r.source_item_name,
          type: "transfer_cancelled_return",
          quantityDelta: signedQuantity(r.quantity, 1),
          unit: "item-quantity",
          occurredAt: r.cancelled_at,
          occurredOn: utcDate(r.cancelled_at),
          branchId: branch,
          note: r.note,
          createdBy: r.created_by,
        });
      }
    }
  }

  // 4. Stock counts: posted variance lines plus lines reversed by a later count.
  {
    const { rows: counts } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; variance: string;
      counted_at: string; note: string | null; counted_by: string | null; reason_code: string | null;
    }>(
      `SELECT l.id AS row_id, c.id AS source_id, l.item_id, i.name AS item_name,
              l.variance::text AS variance, ${TS("c.counted_at")} AS counted_at, c.note,
              c.counted_by, c.reason_code
         FROM item_stock_counts c
         JOIN item_stock_count_lines l ON l.stock_count_id = c.id
         JOIN items i ON i.id = l.item_id AND i.location_id = c.location_id
        WHERE c.business_id = $2 AND c.location_id = $1 AND c.reversal_of IS NULL
          AND c.status IN ('posted', 'reversed') AND l.variance <> 0`,
      params,
    );
    for (const r of counts) {
      rows.push({
        id: `item_stock_count:${r.row_id}`,
        sourceType: "item_stock_count",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "stock_count_variance",
        quantityDelta: r.variance,
        unit: "item-quantity",
        occurredAt: r.counted_at,
        occurredOn: utcDate(r.counted_at),
        branchId: branch,
        note: r.reason_code ?? r.note,
        createdBy: r.counted_by,
      });
    }
    const { rows: reversals } = await query<{
      row_id: string; reversal_id: string; item_id: string; item_name: string; variance: string;
      counted_at: string; note: string | null; counted_by: string | null;
    }>(
      `SELECT l.id AS row_id, r.id AS reversal_id, l.item_id, i.name AS item_name,
              l.variance::text AS variance, ${TS("r.counted_at")} AS counted_at, r.note,
              r.counted_by
         FROM item_stock_counts r
         JOIN item_stock_counts c ON c.id = r.reversal_of
         JOIN item_stock_count_lines l ON l.stock_count_id = c.id
         JOIN items i ON i.id = l.item_id AND i.location_id = r.location_id
        WHERE r.business_id = $2 AND r.location_id = $1 AND r.reversal_of IS NOT NULL
          AND r.status = 'posted' AND l.variance <> 0`,
      params,
    );
    for (const r of reversals) {
      rows.push({
        id: `item_stock_count_reversal:${r.reversal_id}:${r.row_id}`,
        sourceType: "item_stock_count",
        sourceId: r.reversal_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "stock_count_reversal",
        quantityDelta: signedQuantity(r.variance, -1),
        unit: "item-quantity",
        occurredAt: r.counted_at,
        occurredOn: utcDate(r.counted_at),
        branchId: branch,
        note: r.note,
        createdBy: r.counted_by,
      });
    }
  }

  // 5. Posted opening stock documents.
  {
    const { rows: opening } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; quantity: string;
      cutover_date: string; note: string | null; posted_by: string | null;
    }>(
      `SELECT (l.document_id::text || ':' || l.item_id::text) AS row_id, d.id AS source_id, l.item_id,
              i.name AS item_name, l.quantity::text AS quantity, d.cutover_date::text AS cutover_date,
              d.note, d.posted_by
         FROM item_opening_stock_documents d
         JOIN item_opening_stock_lines l ON l.document_id = d.id
         JOIN items i ON i.id = l.item_id AND i.location_id = d.location_id
        WHERE d.business_id = $2 AND d.location_id = $1 AND d.status = 'posted'`,
      params,
    );
    for (const r of opening) {
      rows.push({
        id: `item_opening_stock:${r.row_id}`,
        sourceType: "item_opening_stock",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "opening_stock",
        quantityDelta: signedQuantity(r.quantity, 1),
        unit: "item-quantity",
        occurredAt: r.cutover_date,
        occurredOn: r.cutover_date,
        branchId: branch,
        note: r.note,
        createdBy: r.posted_by,
      });
    }
  }

  // 6. Retail warehouse documents.
  {
    const { rows: documents } = await query<{
      row_id: string; source_id: string; kind: string; document_number: string | null; note: string | null;
      created_by: string | null; created_at: string; item_id: string; item_name: string; quantity: string;
    }>(
      `SELECT l.id AS row_id, d.id AS source_id, d.kind::text AS kind, d.document_number, d.note,
              d.created_by, ${TS("d.created_at")} AS created_at, l.item_id, i.name AS item_name,
              l.quantity::text AS quantity
         FROM retail_warehouse_documents d
         JOIN retail_warehouse_document_lines l ON l.document_id = d.id
         JOIN items i ON i.id = l.item_id AND i.location_id = d.location_id
        WHERE d.business_id = $2 AND d.location_id = $1`,
      params,
    );
    for (const r of documents) {
      const inbound = r.kind === "receipt";
      rows.push({
        id: `retail_warehouse_document:${r.row_id}`,
        sourceType: "retail_warehouse_document",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: inbound ? "warehouse_receipt" : `warehouse_${r.kind}`,
        quantityDelta: signedQuantity(r.quantity, inbound ? 1 : -1),
        unit: "item-quantity",
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        reference: r.document_number,
        note: r.note,
        createdBy: r.created_by,
      });
    }
  }

  // 7. Retail invoice sales and their voids (fungible lines only: a gold,
  //    watch or vehicle line moves its own unit model and cannot be voided
  //    automatically; consigned lines never touched item_stock).
  const saleKindFilter = `COALESCE(oi.retail_snapshot->>'kind', 'legacy') NOT IN ('gold', 'watch', 'vehicle', 'service')
    AND oi.retail_snapshot->'consignment' IS NULL`;
  {
    const { rows: sales } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; quantity: string;
      closed_at: string | null; opened_at: string; order_number: string; closed_by: string | null;
      status: string;
    }>(
      `SELECT oi.id AS row_id, o.id AS source_id, oi.item_id, i.name AS item_name,
              COALESCE(NULLIF(oi.retail_snapshot->>'quantity', '')::numeric, oi.quantity::numeric)::text AS quantity,
              ${TS("o.closed_at")} AS closed_at, ${TS("o.opened_at")} AS opened_at,
              o.order_number::text AS order_number, o.closed_by, o.status::text AS status
         FROM orders o
         JOIN order_items oi ON oi.order_id = o.id
         JOIN items i ON i.id = oi.item_id AND i.location_id = o.location_id
        WHERE o.location_id = $1 AND o.type = 'retail' AND o.status IN ('completed', 'voided')
          AND oi.item_id IS NOT NULL AND ${saleKindFilter}
          AND EXISTS (SELECT 1 FROM locations l WHERE l.id = o.location_id AND l.business_id = $2)`,
      params,
    );
    for (const r of sales) {
      const occurredAt = r.closed_at ?? r.opened_at;
      rows.push({
        id: `retail_invoice:${r.row_id}`,
        sourceType: "retail_invoice",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "sold",
        quantityDelta: signedQuantity(r.quantity, -1),
        unit: "item-quantity",
        occurredAt,
        occurredOn: utcDate(occurredAt),
        branchId: branch,
        reference: r.order_number,
        note: r.status === "voided" ? "voided" : "completed",
        createdBy: r.closed_by,
      });
    }
    const { rows: voids } = await query<{
      row_id: string; order_id: string; amendment_id: string; item_id: string; item_name: string;
      quantity: string; created_at: string; created_by: string | null;
      order_number: string; reason: string | null;
    }>(
      `SELECT oi.id AS row_id, o.id AS order_id, a.id AS amendment_id, oi.item_id, i.name AS item_name,
              COALESCE(NULLIF(oi.retail_snapshot->>'quantity', '')::numeric, oi.quantity::numeric)::text AS quantity,
              ${TS("a.created_at")} AS created_at, a.created_by, o.order_number::text AS order_number, a.reason
         FROM orders o
         JOIN order_amendments a ON a.order_id = o.id AND a.kind = 'void' AND a.business_id = $2
         JOIN order_items oi ON oi.order_id = o.id
         JOIN items i ON i.id = oi.item_id AND i.location_id = o.location_id
        WHERE o.location_id = $1 AND o.type = 'retail' AND o.status = 'voided' AND oi.item_id IS NOT NULL
          AND ${saleKindFilter}
          AND EXISTS (SELECT 1 FROM locations l WHERE l.id = o.location_id AND l.business_id = $2)`,
      params,
    );
    for (const r of voids) {
      rows.push({
        id: `retail_invoice_void:${r.amendment_id}:${r.row_id}`,
        sourceType: "order_amendment",
        sourceId: r.amendment_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "sale_void",
        quantityDelta: signedQuantity(r.quantity, 1),
        unit: "item-quantity",
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        reference: r.order_number,
        note: r.reason,
        createdBy: r.created_by,
      });
    }
  }

  // 8. Restockable customer returns on retail invoices.
  {
    const { rows: returns } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string; quantity: string;
      created_at: string; reason: string; created_by: string | null;
    }>(
      `SELECT crl.id AS row_id, cr.id AS source_id, oi.item_id, i.name AS item_name,
              crl.quantity::text AS quantity, ${TS("cr.created_at")} AS created_at, cr.reason, cr.created_by
         FROM customer_returns cr
         JOIN customer_return_lines crl ON crl.customer_return_id = cr.id
         JOIN order_items oi ON oi.id = crl.order_item_id
         JOIN orders o ON o.id = cr.order_id AND o.type = 'retail'
         JOIN items i ON i.id = oi.item_id AND i.location_id = cr.location_id
        WHERE cr.business_id = $2 AND cr.location_id = $1 AND crl.disposition = 'restockable'
          AND ${saleKindFilter}`,
      params,
    );
    for (const r of returns) {
      rows.push({
        id: `customer_return:${r.row_id}`,
        sourceType: "customer_return",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "customer_return_restocked",
        quantityDelta: signedQuantity(r.quantity, 1),
        unit: "item-quantity",
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        note: r.reason,
        createdBy: r.created_by,
      });
    }
  }

  // 9. Production actions: material issue/return and finished-goods receipt.
  {
    const { rows: actions } = await query<{
      id: string; order_id: string; action: string; detail: Record<string, unknown>;
      at: string; actor_user_id: string | null; reference: string; output_item_id: string;
      output_item_name: string | null;
    }>(
      `SELECT a.id, a.order_id, a.action, a.detail, ${TS("a.at")} AS at, a.actor_user_id,
              o.reference, o.output_item_id, oi.name AS output_item_name
         FROM item_production_order_actions a
         JOIN item_production_orders o ON o.id = a.order_id
         LEFT JOIN items oi ON oi.id = o.output_item_id AND oi.location_id = o.location_id
        WHERE a.business_id = $2 AND o.location_id = $1
          AND a.action IN ('issue', 'return', 'receive', 'cancel')`,
      params,
    );
    const materialIds = new Set<string>();
    for (const a of actions) {
      for (const key of ["issued", "materials", "returned", "returns"] as const) {
        const list = a.detail?.[key];
        if (Array.isArray(list)) {
          for (const entry of list) {
            const id = (entry as { materialItemId?: unknown })?.materialItemId;
            if (typeof id === "string") materialIds.add(id);
          }
        }
      }
    }
    const names = new Map<string, string>();
    if (materialIds.size > 0) {
      const { rows: itemRows } = await query<{ id: string; name: string }>(
        `SELECT i.id, i.name FROM items i JOIN locations l ON l.id = i.location_id
          WHERE i.id = ANY($1::uuid[]) AND i.location_id = $2 AND l.business_id = $3`,
        [[...materialIds], branch, ctx.businessId],
      );
      for (const itemRow of itemRows) names.set(itemRow.id, itemRow.name);
    }
    for (const a of actions) {
      const occurredOn = utcDate(a.at);
      const pushLines = (key: "issued" | "materials" | "returned" | "returns", type: string, sign: 1 | -1, suffix: string) => {
        const list = a.detail?.[key];
        if (!Array.isArray(list)) return;
        list.forEach((entry, index) => {
          const record = entry as { materialItemId?: unknown; quantity?: unknown };
          if (typeof record?.materialItemId !== "string" || !names.has(record.materialItemId)) return;
          rows.push({
            id: `item_production_order_action:${a.id}:${suffix}:${index}`,
            sourceType: "item_production_order",
            sourceId: a.order_id,
            itemId: record.materialItemId,
            itemName: names.get(record.materialItemId) ?? null,
            type,
            quantityDelta: decimalDelta(record.quantity, sign),
            unit: "item-quantity",
            occurredAt: a.at,
            occurredOn,
            branchId: branch,
            reference: a.reference,
            note: a.action,
            createdBy: a.actor_user_id,
          });
        });
      };
      pushLines("issued", "production_material_issued", -1, "issue");
      pushLines("materials", "production_material_issued", -1, "materials");
      pushLines("returned", "production_material_returned", 1, "returned");
      pushLines("returns", "production_material_returned", 1, "returns");
      if (a.action === "receive" && a.output_item_name != null) {
        rows.push({
          id: `item_production_order_action:${a.id}:receive`,
          sourceType: "item_production_order",
          sourceId: a.order_id,
          itemId: a.output_item_id,
          itemName: a.output_item_name,
          type: "production_receipt",
          quantityDelta: decimalDelta(a.detail?.quantity, 1),
          unit: "item-quantity",
          occurredAt: a.at,
          occurredOn,
          branchId: branch,
          reference: a.reference,
          note: "finished goods received",
          createdBy: a.actor_user_id,
        });
      }
    }
  }

  return { rows, sources: [...RETAIL_SOURCES], unsupportedMetrics: [...RETAIL_UNSUPPORTED] };
}

// ---------------------------------------------------------------------------
// watch — physical serial units of serial-tracked models
// ---------------------------------------------------------------------------

const WATCH_SOURCES = [
  "item_purchases + item_purchase_items (serial_id receipt)",
  "item_supplier_returns + item_supplier_return_items (serial_id, posted and reversed)",
  "domain_events watch.sale_revenue (serial sale occurrence)",
  "domain_events watch.serial_transfer (branch transfer of one serial)",
  "serial_reservations (hold placed, converted, released or expired)",
  "serial_returns (return requested and dispositioned)",
  "repair_tickets (unit taken into repair and closed)",
] as const;

const WATCH_UNSUPPORTED = [
  "manual serial registration / opening intake with no purchase document is not a recorded movement source",
  "warranty windows (serial_warranties) describe cover, not a stock movement",
  "multi-unit legacy purchase lines with no serial_id cannot be attributed to one physical unit",
] as const;

async function collectWatchMovements(ctx: CatalogueReadContext): Promise<MovementCollectorResult> {
  const rows: OperationalMovementRow[] = [];
  const params = [ctx.locationId, ctx.businessId];
  const branch = ctx.locationId;
  const unit = "physical-unit" as const;

  // 1. Serial purchase receipts.
  {
    const { rows: purchases } = await query<{
      row_id: string; source_id: string; model_id: string; item_name: string | null;
      serial_id: string; serial_number: string; received_at: string; note: string | null; created_by: string | null;
    }>(
      `SELECT pi.id AS row_id, p.id AS source_id, s.item_id AS model_id, i.name AS item_name,
              s.id AS serial_id, s.serial_number, ${TS("p.received_at")} AS received_at, p.note, p.created_by
         FROM item_purchases p
         JOIN item_purchase_items pi ON pi.purchase_id = p.id
         JOIN item_serials s ON s.id = pi.serial_id
         LEFT JOIN items i ON i.id = s.item_id
        WHERE p.business_id = $2 AND p.location_id = $1 AND p.status = 'received'`,
      params,
    );
    for (const r of purchases) {
      rows.push({
        id: `item_purchase:${r.row_id}`,
        sourceType: "item_purchase",
        sourceId: r.source_id,
        itemId: r.model_id,
        itemName: r.item_name,
        type: "purchase_received",
        quantityDelta: "+1",
        unit,
        occurredAt: r.received_at,
        occurredOn: utcDate(r.received_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        note: r.note,
        createdBy: r.created_by,
      });
    }
  }

  // 2. Serial supplier returns and reversals.
  {
    const { rows: returns } = await query<{
      row_id: string; source_id: string; item_id: string; item_name: string | null;
      serial_id: string; serial_number: string; quantity: string; created_at: string;
      reversed_at: string | null; status: string; reason: string; created_by: string | null;
    }>(
      `SELECT sri.id AS row_id, sr.id AS source_id, sri.item_id, i.name AS item_name,
              sri.serial_id, s.serial_number, sri.quantity::text AS quantity,
              ${TS("sr.created_at")} AS created_at, ${TS("sr.reversed_at")} AS reversed_at,
              sr.status::text AS status, sr.reason, sr.created_by
         FROM item_supplier_returns sr
         JOIN item_supplier_return_items sri ON sri.return_id = sr.id
         JOIN item_serials s ON s.id = sri.serial_id
         LEFT JOIN items i ON i.id = sri.item_id
        WHERE sr.business_id = $2 AND sr.location_id = $1 AND sri.serial_id IS NOT NULL
          AND sr.status IN ('posted', 'reversed')`,
      params,
    );
    for (const r of returns) {
      rows.push({
        id: `item_supplier_return:${r.row_id}`,
        sourceType: "item_supplier_return",
        sourceId: r.source_id,
        itemId: r.item_id,
        itemName: r.item_name,
        type: "supplier_return",
        quantityDelta: signedQuantity(r.quantity, -1),
        unit,
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        note: r.reason,
        createdBy: r.created_by,
      });
      if (r.status === "reversed" && r.reversed_at != null) {
        rows.push({
          id: `item_supplier_return_reversal:${r.row_id}`,
          sourceType: "item_supplier_return",
          sourceId: r.source_id,
          itemId: r.item_id,
          itemName: r.item_name,
          type: "supplier_return_reversed",
          quantityDelta: signedQuantity(r.quantity, 1),
          unit,
          occurredAt: r.reversed_at,
          occurredOn: utcDate(r.reversed_at),
          branchId: branch,
          serialId: r.serial_id,
          serialNumber: r.serial_number,
          note: "reversal of the posted supplier return",
          createdBy: null,
        });
      }
    }
  }

  // 3. Sales: each watch sale occurrence emits one watch.sale_revenue event.
  {
    const { rows: sales } = await query<{
      id: string; source_type: string | null; source_id: string | null; serial_id: string;
      model_id: string | null; item_name: string | null; serial_number: string | null;
      created_at: string; created_by: string | null;
    }>(
      `SELECT e.id, e.source_type, e.source_id,
              NULLIF(e.payload->>'serialId', '') AS serial_id,
              NULLIF(e.payload->>'itemId', '') AS model_id,
              i.name AS item_name, s.serial_number, ${TS("e.created_at")} AS created_at, e.created_by
         FROM domain_events e
         LEFT JOIN item_serials s ON s.id = NULLIF(e.payload->>'serialId', '')::uuid
         LEFT JOIN items i ON i.id = NULLIF(e.payload->>'itemId', '')::uuid
        WHERE e.business_id = $2 AND e.location_id = $1 AND e.event_type = 'watch.sale_revenue'`,
      params,
    );
    for (const r of sales) {
      rows.push({
        id: `watch_sale:${r.id}`,
        sourceType: r.source_type ?? "watch_sale",
        sourceId: r.source_id ?? r.id,
        itemId: r.model_id,
        itemName: r.item_name,
        type: "sold",
        quantityDelta: "-1",
        unit,
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        createdBy: r.created_by,
      });
    }
  }

  // 4. Branch transfers of one serial unit.
  {
    const { rows: transfers } = await query<{
      id: string; source_type: string | null; source_id: string | null; payload: Record<string, unknown>;
      created_at: string; created_by: string | null; serial_number: string | null;
    }>(
      `SELECT e.id, e.source_type, e.source_id, e.payload, ${TS("e.created_at")} AS created_at, e.created_by,
              s.serial_number
         FROM domain_events e
         LEFT JOIN item_serials s ON s.id = NULLIF(e.payload->>'serialId', '')::uuid
        WHERE e.business_id = $2 AND e.event_type = 'watch.serial_transfer'
          AND (e.payload->>'fromLocationId' = $1 OR e.payload->>'toLocationId' = $1)`,
      params,
    );
    if (transfers.length > 0) {
      const itemIds = new Set<string>();
      for (const r of transfers) {
        for (const key of ["fromItemId", "toItemId"] as const) {
          const value = r.payload?.[key];
          if (typeof value === "string") itemIds.add(value);
        }
      }
      const { rows: itemRows } = await query<{ id: string; name: string }>(
        `SELECT id, name FROM items WHERE id = ANY($1::uuid[]) AND location_id = $2`,
        [[...itemIds], branch],
      );
      const names = new Map(itemRows.map((itemRow) => [itemRow.id, itemRow.name]));
      for (const r of transfers) {
        const serialId = typeof r.payload?.serialId === "string" ? r.payload.serialId : null;
        const outbound = r.payload?.fromLocationId === branch && typeof r.payload?.fromItemId === "string";
        const inbound = r.payload?.toLocationId === branch && typeof r.payload?.toItemId === "string";
        if (outbound) {
          const itemId = r.payload.fromItemId as string;
          rows.push({
            id: `watch_serial_transfer:${r.id}:out`,
            sourceType: r.source_type ?? "serial_transfer",
            sourceId: r.source_id ?? r.id,
            itemId,
            itemName: names.get(itemId) ?? null,
            type: "transfer_out",
            quantityDelta: "-1",
            unit,
            occurredAt: r.created_at,
            occurredOn: utcDate(r.created_at),
            branchId: branch,
            serialId,
            serialNumber: r.serial_number,
            note: typeof r.payload?.note === "string" ? r.payload.note : null,
            createdBy: r.created_by,
          });
        }
        if (inbound) {
          const itemId = r.payload.toItemId as string;
          rows.push({
            id: `watch_serial_transfer:${r.id}:in`,
            sourceType: r.source_type ?? "serial_transfer",
            sourceId: r.source_id ?? r.id,
            itemId,
            itemName: names.get(itemId) ?? null,
            type: "transfer_in",
            quantityDelta: "+1",
            unit,
            occurredAt: r.created_at,
            occurredOn: utcDate(r.created_at),
            branchId: branch,
            serialId,
            serialNumber: r.serial_number,
            note: typeof r.payload?.note === "string" ? r.payload.note : null,
            createdBy: r.created_by,
          });
        }
      }
    }
  }

  // 5. Reservation holds on serial units.
  {
    const { rows: holds } = await query<{
      id: string; serial_id: string; model_id: string; item_name: string | null; serial_number: string;
      status: string; created_at: string; closed_at: string | null; created_by: string | null;
      release_reason: string | null;
    }>(
      `SELECT r.id, r.serial_id, s.item_id AS model_id, i.name AS item_name, s.serial_number,
              r.status::text AS status, ${TS("r.created_at")} AS created_at,
              ${TS("r.closed_at")} AS closed_at, r.created_by, r.release_reason
         FROM serial_reservations r
         JOIN item_serials s ON s.id = r.serial_id
         LEFT JOIN items i ON i.id = s.item_id
        WHERE r.business_id = $2 AND r.location_id = $1`,
      params,
    );
    for (const r of holds) {
      rows.push({
        id: `serial_reservation:${r.id}:placed`,
        sourceType: "serial_reservation",
        sourceId: r.id,
        itemId: r.model_id,
        itemName: r.item_name,
        type: "reserved",
        quantityDelta: "0",
        unit,
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        createdBy: r.created_by,
      });
      if (r.closed_at != null && r.status !== "active") {
        const type =
          r.status === "converted" ? "reservation_converted" :
          r.status === "expired" ? "reservation_expired" : "reservation_released";
        rows.push({
          id: `serial_reservation:${r.id}:closed`,
          sourceType: "serial_reservation",
          sourceId: r.id,
          itemId: r.model_id,
          itemName: r.item_name,
          type,
          quantityDelta: "0",
          unit,
          occurredAt: r.closed_at,
          occurredOn: utcDate(r.closed_at),
          branchId: branch,
          serialId: r.serial_id,
          serialNumber: r.serial_number,
          note: r.release_reason,
          createdBy: r.created_by,
        });
      }
    }
  }

  // 6. Serial customer returns.
  {
    const { rows: returns } = await query<{
      id: string; serial_id: string; model_id: string; item_name: string | null; serial_number: string;
      status: string; disposition: string | null; reason: string; created_at: string;
      dispositioned_at: string | null; created_by: string | null;
    }>(
      `SELECT r.id, r.serial_id, s.item_id AS model_id, i.name AS item_name, s.serial_number,
              r.status::text AS status, r.disposition, r.reason, ${TS("r.created_at")} AS created_at,
              ${TS("r.dispositioned_at")} AS dispositioned_at, r.created_by
         FROM serial_returns r
         JOIN item_serials s ON s.id = r.serial_id
         LEFT JOIN items i ON i.id = s.item_id
        WHERE r.business_id = $2 AND r.location_id = $1`,
      params,
    );
    for (const r of returns) {
      rows.push({
        id: `serial_return:${r.id}:requested`,
        sourceType: "serial_return",
        sourceId: r.id,
        itemId: r.model_id,
        itemName: r.item_name,
        type: "return_requested",
        quantityDelta: "0",
        unit,
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        note: r.reason,
        createdBy: r.created_by,
      });
      if (r.status === "dispositioned" && r.dispositioned_at != null) {
        const backToSellable = r.disposition === "returned_sellable" || r.disposition === "exchange";
        rows.push({
          id: `serial_return:${r.id}:dispositioned`,
          sourceType: "serial_return",
          sourceId: r.id,
          itemId: r.model_id,
          itemName: r.item_name,
          type: "return_dispositioned",
          quantityDelta: backToSellable ? "+1" : "0",
          unit,
          occurredAt: r.dispositioned_at,
          occurredOn: utcDate(r.dispositioned_at),
          branchId: branch,
          serialId: r.serial_id,
          serialNumber: r.serial_number,
          note: r.disposition,
          createdBy: r.created_by,
        });
      }
    }
  }

  // 7. Repair tickets that took a serial unit in.
  {
    const { rows: repairs } = await query<{
      id: string; serial_id: string; model_id: string; item_name: string | null; serial_number: string;
      ticket_number: string; status: string; created_at: string; closed_at: string | null;
      created_by: string | null;
    }>(
      `SELECT t.id, t.serial_id, s.item_id AS model_id, i.name AS item_name, s.serial_number,
              t.ticket_number::text AS ticket_number, t.status::text AS status,
              ${TS("t.created_at")} AS created_at, ${TS("t.closed_at")} AS closed_at, t.created_by
         FROM repair_tickets t
         JOIN item_serials s ON s.id = t.serial_id
         LEFT JOIN items i ON i.id = s.item_id
         JOIN locations l ON l.id = t.location_id
        WHERE t.location_id = $1 AND l.business_id = $2 AND t.serial_id IS NOT NULL
          AND t.status <> 'cancelled'`,
      params,
    );
    for (const r of repairs) {
      rows.push({
        id: `repair_ticket:${r.id}:received`,
        sourceType: "repair_ticket",
        sourceId: r.id,
        itemId: r.model_id,
        itemName: r.item_name,
        type: "in_repair",
        quantityDelta: "0",
        unit,
        occurredAt: r.created_at,
        occurredOn: utcDate(r.created_at),
        branchId: branch,
        serialId: r.serial_id,
        serialNumber: r.serial_number,
        reference: r.ticket_number,
        createdBy: r.created_by,
      });
      if (r.status === "closed" && r.closed_at != null) {
        rows.push({
          id: `repair_ticket:${r.id}:closed`,
          sourceType: "repair_ticket",
          sourceId: r.id,
          itemId: r.model_id,
          itemName: r.item_name,
          type: "repair_closed",
          quantityDelta: "0",
          unit,
          occurredAt: r.closed_at,
          occurredOn: utcDate(r.closed_at),
          branchId: branch,
          serialId: r.serial_id,
          serialNumber: r.serial_number,
          reference: r.ticket_number,
          createdBy: r.created_by,
        });
      }
    }
  }

  return { rows, sources: [...WATCH_SOURCES], unsupportedMetrics: [...WATCH_UNSUPPORTED] };
}

// ---------------------------------------------------------------------------
// jewelry — physical weighted pieces (tracking = 'weight')
// ---------------------------------------------------------------------------

const JEWELRY_SOURCES = [
  "domain_events gold.sale_revenue and gold.consignment_sale_revenue (weighted piece sold)",
  "domain_events jewelry.gold_buy_back (piece bought back and created as a weighted item)",
] as const;

const JEWELRY_UNSUPPORTED = [
  "weight-piece reservation holds: item_weight_attributes.status can read reserved, but no reservation document records when or by whom",
  "jewelry customer returns / re-purchases other than the recorded gold buy-back event have no recorded source document",
  "piece creation or weight/attribute edits without a sale or buy-back event are not stock movements",
] as const;

async function collectJewelryMovements(ctx: CatalogueReadContext): Promise<MovementCollectorResult> {
  const rows: OperationalMovementRow[] = [];
  const { rows: events } = await query<{
    id: string; event_type: string; source_type: string | null; source_id: string | null;
    item_id: string | null; item_name: string | null; created_at: string; created_by: string | null;
  }>(
    `SELECT e.id, e.event_type, e.source_type, e.source_id,
            NULLIF(e.payload->>'itemId', '') AS item_id, i.name AS item_name,
            ${TS("e.created_at")} AS created_at, e.created_by
       FROM domain_events e
       LEFT JOIN items i ON i.id = NULLIF(e.payload->>'itemId', '')::uuid AND i.location_id = e.location_id
      WHERE e.business_id = $2 AND e.location_id = $1
        AND e.event_type IN ('gold.sale_revenue', 'gold.consignment_sale_revenue', 'jewelry.gold_buy_back')`,
    [ctx.locationId, ctx.businessId],
  );
  for (const r of events) {
    const sold = r.event_type === "gold.sale_revenue" || r.event_type === "gold.consignment_sale_revenue";
    rows.push({
      id: `weight_piece_event:${r.id}`,
      sourceType: r.source_type ?? r.event_type,
      sourceId: r.source_id ?? r.id,
      itemId: r.item_id,
      itemName: r.item_name,
      type: sold ? "sold" : "gold_buy_back",
      quantityDelta: sold ? "-1" : "+1",
      unit: "piece",
      occurredAt: r.created_at,
      occurredOn: utcDate(r.created_at),
      branchId: ctx.locationId,
      note: r.event_type,
      createdBy: r.created_by,
    });
  }
  return { rows, sources: [...JEWELRY_SOURCES], unsupportedMetrics: [...JEWELRY_UNSUPPORTED] };
}

// ---------------------------------------------------------------------------
// Shared entry point
// ---------------------------------------------------------------------------

const MOVEMENT_DEFINITIONS: Record<DerivedMovementAdapter, string> = {
  "retail-variants":
    "derived item-quantity movements, newest first: purchase receipts, supplier returns (and reversals), branch transfers, stock-count variances (and reversals), posted opening stock, retail warehouse receipts/issues, retail invoice sales and voids, restockable customer returns and production material issue/return and finished receipt; quantityDelta is signed in the item's stock unit; no movement ledger is created or invented",
  watch:
    "derived physical-unit events, newest first: serial purchase receipts, serial supplier returns (and reversals), watch sales, serial branch transfers, reservation holds, serial customer returns and repair intake/close; quantityDelta is +1/-1 for units entering/leaving sellable stock and 0 for unit events (reservations, repair, non-restock dispositions); a model id is the items row and serialId names the physical unit",
  jewelry:
    "derived piece events, newest first: weighted-piece sales (gold.sale_revenue, gold.consignment_sale_revenue) and recorded gold buy-backs (jewelry.gold_buy_back); quantityDelta is -1/+1 piece; piece reservations and other return flows have no recorded source and are reported unsupported",
  automotive:
    "derived physical-car events, newest first: acquisition, branch transfers (start/completion/cancellation), sale occurrences and reversals and vehicle holds; quantityDelta is +1/-1 cars and 0 for hold unit events; a model id is the items row and serialId names the physical car",
};

export async function listDerivedStockMovements(
  ctx: CatalogueReadContext,
  adapter: DerivedMovementAdapter,
  args: Record<string, unknown>,
):
  Promise<
    | { error: string }
    | {
        supported: true;
        adapter: DerivedMovementAdapter;
        scope: { locationId: string; branchScoped: true };
        filters: { itemId: string | null; dateFrom: string | null; dateTo: string | null };
        definitions: string;
        sources: string[];
        unsupportedMetrics: string[];
        page: Page<OperationalMovementRow>;
      }
  > {
  const parsed = parseMovementFilters(args);
  if (parsed.error) return { error: parsed.error };
  const filters = { itemId: parsed.itemId, dateFrom: parsed.dateFrom, dateTo: parsed.dateTo };
  const { limit, offset } = parsePaging(args.limit, args.offset, 50, 200);

  const collected =
    adapter === "retail-variants" ? await collectRetailMovements(ctx) :
    adapter === "watch" ? await collectWatchMovements(ctx) :
    adapter === "jewelry" ? await collectJewelryMovements(ctx) :
    await collectAutomotiveMovementRows(ctx);

  const filtered = filterAndSortMovements(collected.rows, filters);
  return {
    supported: true,
    adapter,
    scope: { locationId: ctx.locationId, branchScoped: true },
    filters,
    definitions: MOVEMENT_DEFINITIONS[adapter],
    sources: collected.sources,
    unsupportedMetrics: collected.unsupportedMetrics,
    page: paginate(filtered, limit, offset),
  };
}
