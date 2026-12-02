/**
 * The executable half of a flat legacy-invoice import.
 *
 * The document reader (`legacy-invoice.ts`) groups the staged rows; this module
 * writes each document through the platform's own order tables, inside one
 * tenant transaction per document. It is deliberately not a row adapter: an
 * invoice is many rows, its total is the sum of its lines, and a payment is a
 * property of the document rather than of a line.
 *
 * ## What it writes, and what it refuses to invent
 *
 *  - One `orders` row per invoice number + date + status, type `retail`, opened
 *    and completed in that order because `guard_order_item_mutation` requires
 *    it. The legacy identity is stored in its own columns and protected by a
 *    unique index, so re-running the file is a no-op.
 *  - One `order_items` row per line. The file's own line total is the amount;
 *    `quantity`/`unit_price` hold it exactly when the pair divides evenly, and
 *    otherwise the line is written as one unit at the line total with the exact
 *    source values kept in `legacy_snapshot`. A rounded `unit_price` would make
 *    the invoice disagree with the file by a few Rial, which is precisely the
 *    mismatch this import exists to avoid.
 *  - One `payments` row per settled invoice, for the amount the file says was
 *    paid. A credit invoice gets no payment row, because no money was taken.
 *  - A party link only when the source's code, phone or exact name matches an
 *    existing customer. It never creates a customer: that is the customer
 *    import's decision, and inventing one here would hide a missing directory.
 */
import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTenantTransaction } from "../db";
import { allocateOrderNumber, resolveOrderNumberSource } from "../order-number-service";
import { phoneE164 } from "../phone";
import { recordDataTransferAudit } from "./audit";
import { legacyPartyName } from "./legacy-customer";
import {
  groupLegacyInvoices,
  isLegacyInvoiceTotalRow,
  legacyInvoiceStatusKey,
  type LegacyInvoiceDocument,
} from "./legacy-invoice";
import type { ImportRunResult } from "./import-service";
import type { RowMessage, ValidatedRow } from "./types";

export const LEGACY_INVOICE_ENTITY = "accounting.legacy_invoices";

function invoiceInstant(isoDate: string): Date {
  // Noon UTC is inside the same civil day for every Iranian offset, so the
  // business-day bucketing (`app_business_date`) lands on the invoice's day
  // without inventing a time the source never had.
  return new Date(`${isoDate}T12:00:00.000Z`);
}

function requestId(document: LegacyInvoiceDocument): string {
  return `legacy-invoice:${createHash("sha256").update(document.key).digest("hex")}`;
}

function requestFingerprint(document: LegacyInvoiceDocument): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        key: document.key,
        total: document.totalRial,
        paid: document.paidRial,
      }),
    )
    .digest("hex");
}

async function resolveParty(
  client: PoolClient,
  businessId: string,
  document: LegacyInvoiceDocument,
): Promise<string | null> {
  const code = document.partyCode;
  const e164 = phoneE164(document.partyPhone);
  const name = legacyPartyName(document.partyName);
  if (!code && !e164 && !name) return null;
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM parties
      WHERE business_id = $1 AND merged_into_id IS NULL AND 'customer' = ANY(roles)
        AND (
          ($2::text IS NOT NULL AND legacy_code = $2)
          OR ($3::text IS NOT NULL AND phone_e164 = $3)
          OR ($4::text IS NOT NULL AND lower(btrim(name)) = lower(btrim($4)))
        )
      ORDER BY
        CASE WHEN $2::text IS NOT NULL AND legacy_code = $2 THEN 0
             WHEN $4::text IS NOT NULL AND lower(btrim(name)) = lower(btrim($4)) THEN 1
             WHEN $3::text IS NOT NULL AND phone_e164 = $3 THEN 2
             ELSE 3 END,
        id
      LIMIT 2`,
    [businessId, code, e164, name],
  );
  // One match or none. Two candidates means the file names a customer the
  // directory cannot identify uniquely — the invoice still imports, without a
  // link, rather than attaching the sale to a guess.
  return rows.length === 1 ? rows[0].id : null;
}

function lineValues(line: LegacyInvoiceDocument["lines"][number]): {
  quantity: number;
  unitPrice: number;
} {
  const total = line.lineTotalRial;
  const quantity = line.quantity;
  // A positive whole quantity that divides the line total exactly keeps both
  // columns truthful. A fractional or rounded source line is one unit at the
  // line total; the exact numbers live in `legacy_snapshot`.
  if (
    Number.isInteger(quantity) &&
    quantity > 0 &&
    quantity <= 2_147_483_647 &&
    total % quantity === 0
  ) {
    return { quantity, unitPrice: total / quantity };
  }
  return { quantity: 1, unitPrice: total };
}

interface ExistingOrder {
  id: string;
  total: string;
}

async function writeDocument(
  client: PoolClient,
  businessId: string,
  locationId: string,
  actorUserId: string | null,
  document: LegacyInvoiceDocument,
  orderNumberSource: Awaited<ReturnType<typeof resolveOrderNumberSource>>,
): Promise<{ status: "created" | "skipped"; orderId: string; reason?: string }> {
  const invoiceDate = document.invoiceDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) {
    throw new Error("تاریخ فاکتور نامعتبر است.");
  }
  const statusKey = legacyInvoiceStatusKey(document.sourceStatus);

  const existing = await client.query<ExistingOrder>(
    `SELECT id, total::text AS total FROM orders
      WHERE location_id = $1 AND legacy_invoice_number = $2
        AND legacy_invoice_date = $3::date AND legacy_invoice_status = $4
      LIMIT 1`,
    [locationId, document.invoiceNumber, invoiceDate, statusKey],
  );
  if (existing.rows[0]) {
    if (Number(existing.rows[0].total) !== document.totalRial) {
      throw new Error("همین فاکتور قبلاً با مبلغ دیگری ثبت شده است؛ فایل نیاز به بررسی دارد.");
    }
    return { status: "skipped", orderId: existing.rows[0].id };
  }

  const partyId = await resolveParty(client, businessId, document);
  const orderNumber = await allocateOrderNumber(client, {
    locationId,
    source: orderNumberSource,
  });
  const instant = invoiceInstant(invoiceDate);
  const note = `فاکتور قدیمی ${document.invoiceNumber} — ${document.sourceStatus || "بدون وضعیت"}`;

  let orderId: string;
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO orders
         (location_id, order_number, type, status, customer_id, subtotal, discount,
          service_charge, tax, total, note, opened_by, opened_at, client_request_id,
          request_fingerprint, legacy_invoice_number, legacy_invoice_date,
          legacy_invoice_status, legacy_invoice_status_source)
       VALUES ($1, $2, 'retail', 'open', $3, $4, 0, 0, 0, $4, $5, $6, $7, $8, $9, $10, $11::date, $12, $13)
       RETURNING id`,
      [
        locationId,
        orderNumber,
        partyId,
        document.totalRial,
        note,
        actorUserId,
        instant,
        requestId(document),
        requestFingerprint(document),
        document.invoiceNumber,
        invoiceDate,
        statusKey,
        document.sourceStatus,
      ],
    );
    orderId = rows[0].id;
  } catch (error) {
    // A near-simultaneous twin may have committed between the SELECT and the
    // INSERT. The unique index is the arbiter; answer with the row that won.
    if ((error as { code?: string } | null)?.code === "23505") {
      const prior = await client.query<ExistingOrder>(
        `SELECT id, total::text AS total FROM orders
          WHERE location_id = $1 AND legacy_invoice_number = $2
            AND legacy_invoice_date = $3::date AND legacy_invoice_status = $4
          LIMIT 1`,
        [locationId, document.invoiceNumber, invoiceDate, statusKey],
      );
      if (prior.rows[0] && Number(prior.rows[0].total) === document.totalRial) {
        return { status: "skipped", orderId: prior.rows[0].id };
      }
    }
    throw error;
  }

  for (const line of document.lines) {
    const { quantity, unitPrice } = lineValues(line);
    await client.query(
      `INSERT INTO order_items
         (location_id, order_id, name_snapshot, unit_price, quantity, status,
          created_at, legacy_snapshot)
       VALUES ($1, $2, $3, $4, $5, 'served', $6, $7::jsonb)`,
      [
        locationId,
        orderId,
        line.itemName.slice(0, 500),
        unitPrice,
        quantity,
        instant,
        JSON.stringify({
          quantity: line.quantity,
          unitPriceRial: line.unitPriceRial,
          lineTotalRial: line.lineTotalRial,
          discountRial: line.discountRial,
          itemSku: line.itemSku,
          sourceRow: line.rowNumber,
        }),
      ],
    );
  }

  if (document.paidRial > 0) {
    await client.query(
      `INSERT INTO payments
         (location_id, order_id, method, amount, reference, received_by, received_at)
       VALUES ($1, $2, 'cash', $3, $4, $5, $6)`,
      [
        locationId,
        orderId,
        document.paidRial,
        `legacy:${document.invoiceNumber}`,
        actorUserId,
        instant,
      ],
    );
  }

  await client.query(
    `UPDATE orders SET status = 'completed', closed_by = $2, closed_at = $3
      WHERE id = $1 AND status = 'open'`,
    [orderId, actorUserId, instant],
  );

  return { status: "created", orderId };
}

/** Read a job's staged rows into the engine's validated-row shape. */
async function stagedRows(jobId: string): Promise<ValidatedRow[]> {
  const { rows } = await query<{
    row_number: number;
    raw: Record<string, string>;
    mapped: Record<string, unknown>;
    messages: RowMessage[];
    status: string;
  }>(
    `SELECT row_number, raw, mapped, messages, status
       FROM data_import_rows
      WHERE job_id = $1 AND status IN ('valid', 'warning', 'created', 'skipped')
      ORDER BY row_number`,
    [jobId],
  );
  return rows.map((row) => ({
    rowNumber: row.row_number,
    raw: row.raw ?? {},
    values: row.mapped ?? {},
    messages: Array.isArray(row.messages) ? row.messages : [],
    valid: true,
  }));
}

export async function applyLegacyInvoiceJob(input: {
  businessId: string;
  locationId: string;
  jobId: string;
  actorUserId: string | null;
  actorName: string;
}): Promise<ImportRunResult> {
  const rows = await stagedRows(input.jobId);
  const { documents, invalidDocuments } = groupLegacyInvoices(rows);
  const result: ImportRunResult = { created: 0, updated: 0, skipped: 0, failed: 0 };
  const byRow = new Map<number, { status: string; targetId: string | null; message?: string }>();

  const orderNumberSource = await withTenantTransaction(input.businessId, (client) =>
    resolveOrderNumberSource(client, input.businessId),
  );

  for (const document of documents) {
    const rowNumbers = document.lines.map((line) => line.rowNumber);
    await withTenantTransaction(input.businessId, async (client) => {
      await client.query("SAVEPOINT legacy_invoice_document");
      try {
        const outcome = await writeDocument(
          client,
          input.businessId,
          input.locationId,
          input.actorUserId,
          document,
          orderNumberSource,
        );
        await client.query("RELEASE SAVEPOINT legacy_invoice_document");
        if (outcome.status === "created") result.created += rowNumbers.length;
        else result.skipped += rowNumbers.length;
        for (const rowNumber of rowNumbers) {
          byRow.set(rowNumber, { status: outcome.status, targetId: outcome.orderId });
        }
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT legacy_invoice_document");
        result.failed += rowNumbers.length;
        const message = error instanceof Error ? error.message : "ثبت فاکتور ممکن نشد.";
        for (const rowNumber of rowNumbers) {
          byRow.set(rowNumber, { status: "failed", targetId: null, message });
        }
      }
    });
  }

  // One UPDATE for the whole job, driven by a recordset: 13k invoices mean 19k
  // row verdicts, and one statement per invoice is 13k round trips for data the
  // worker already has in memory.
  const verdicts: Array<{
    row_number: number;
    status: string;
    target_id: string | null;
    messages: Array<{ field: null; severity: "error"; message: string }>;
  }> = [...byRow.entries()].map(([rowNumber, verdict]) => ({
    row_number: rowNumber,
    status: verdict.status,
    target_id: verdict.targetId,
    messages: verdict.message
      ? [{ field: null, severity: "error" as const, message: verdict.message }]
      : [],
  }));

  // Rows that belonged to an invalid document were never attempted. Marking
  // them failed (with the document's reason) is what makes the error report
  // show the lines the operator has to fix, instead of leaving them `valid`.
  const handled = new Set(byRow.keys());
  for (const row of rows) {
    if (handled.has(row.rowNumber) || isLegacyInvoiceTotalRow(row.values)) continue;
    result.failed += 1;
    verdicts.push({
      row_number: row.rowNumber,
      status: "failed",
      target_id: null,
      messages: [
        {
          field: null,
          severity: "error" as const,
          message: "این سطر به یک فاکتور نامعتبر تعلق دارد و ثبت نشد.",
        },
      ],
    });
  }

  if (verdicts.length > 0) {
    await query(
      `UPDATE data_import_rows AS r
          SET status = v.status,
              target_id = v.target_id,
              messages = r.messages || v.messages
         FROM jsonb_to_recordset($2::jsonb)
              AS v(row_number integer, status text, target_id text, messages jsonb)
        WHERE r.job_id = $1 AND r.row_number = v.row_number`,
      [input.jobId, JSON.stringify(verdicts)],
    );
  }

  await recordDataTransferAudit({
    businessId: input.businessId,
    action: "data.import.legacy_invoices",
    entityKey: LEGACY_INVOICE_ENTITY,
    entityId: input.jobId,
    actorUserId: input.actorUserId,
    payload: {
      documents: documents.length,
      invalidDocuments,
      created: result.created,
      skipped: result.skipped,
      failed: result.failed,
      totalRial: documents.reduce((sum, document) => sum + document.totalRial, 0),
      paidRial: documents.reduce((sum, document) => sum + document.paidRial, 0),
    },
  });

  return result;
}
