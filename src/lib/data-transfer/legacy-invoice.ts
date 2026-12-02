/**
 * The flat-invoice reader — the shape a real legacy POS exports.
 *
 * One row is one *line*, and the invoice number, date and status repeat on
 * every line of that invoice. That is not a row-oriented import: the document
 * is the unit, its total is the sum of its lines, and the file's last row is a
 * grand total rather than a sale. This module turns the staged rows into
 * documents, without touching the database, so the preview and the apply use
 * the same grouping.
 *
 * The rules are the ones the real files force:
 *
 *  - **Group by number + date + status.** A source may reuse a number on a
 *    different date; those are two documents, not a duplicate.
 *  - **The grand-total row is skipped.** It has no item and no invoice number;
 *    treating it as a line would invent a sale for the file's own total.
 *  - **The line total is authoritative.** 23 of 18,988 lines in the reference
 *    file carry a rounded line total that is not exactly quantity × unit price
 *    (a fractional quantity, a weighed item). The file's line total is what the
 *    customer paid, so the document total is the sum of those, never a
 *    recomputation that would disagree with the source.
 *  - **Jalali dates and Toman money** are parsed by the shared engine before
 *    this module sees them; `invoiceDate` is ISO and every amount is integer
 *    Rial.
 */

import type { ValidatedRow } from "./types";
import { legacyPartyName } from "./legacy-customer";

/** The normalised status a document's settlement is decided from. */
export type LegacyInvoiceSettlement = "settled" | "credit" | "other";

export interface LegacyInvoiceLine {
  rowNumber: number;
  itemName: string;
  itemSku: string | null;
  quantity: number;
  unitPriceRial: number;
  lineTotalRial: number;
  discountRial: number;
}

export interface LegacyInvoiceDocument {
  /** Stable identity: the source's number, date and status, joined. */
  key: string;
  invoiceNumber: string;
  invoiceDate: string;
  sourceStatus: string;
  settlement: LegacyInvoiceSettlement;
  partyCode: string | null;
  partyName: string | null;
  partyPhone: string | null;
  lines: LegacyInvoiceLine[];
  totalRial: number;
  paidRial: number;
  balanceRial: number;
}

export interface LegacyInvoicePreview {
  totalInvoices: number;
  totalLines: number;
  totalRial: number;
  paidRial: number;
  balanceRial: number;
  settledInvoices: number;
  creditInvoices: number;
  /** Documents whose lines could not be read; never applied. */
  invalidDocuments: number;
  documents: LegacyInvoiceDocument[];
}

export const LEGACY_INVOICE_TOTAL_ROW_MESSAGE = "سطر جمع فایل، فروش نیست و نادیده گرفته شد.";

const SETTLED = /تسويه\s*شده|تسویه\s*شده|settled|paid|^1$/u;
const CREDIT = /تسويه\s*نشده|تسویه\s*نشده|unpaid|credit|^0$/u;

export function settlementOf(status: string | null | undefined): LegacyInvoiceSettlement {
  const text = String(status ?? "").trim();
  if (SETTLED.test(text)) return "settled";
  if (CREDIT.test(text)) return "credit";
  return "other";
}

/** A row that names no item is the file's grand-total row, not a sale line. */
export function isLegacyInvoiceTotalRow(values: Record<string, unknown>): boolean {
  const item = String(values.itemName ?? "").trim();
  const number = String(values.invoiceNumber ?? "").trim();
  return item === "" && number === "";
}

function text(value: unknown): string | null {
  const trimmed = String(value ?? "").trim();
  return trimmed === "" ? null : trimmed;
}

function number(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function integer(value: number): number {
  return Math.round(value);
}

/**
 * The status spelling that participates in the document key.
 *
 * The source mixes Arabic yeh/kaf with Persian forms and ZWNJ, and the same
 * invoice may be re-exported with either spelling. The status is therefore
 * normalized exactly like a party name before it becomes an identity; the raw
 * source spelling is kept beside it for display and audit.
 */
export function legacyInvoiceStatusKey(value: unknown): string {
  return legacyPartyName(value) ?? "";
}

/**
 * The document key. The separator is a character no source value contains, so
 * `1|2|3` cannot collide with a real number that happens to contain a pipe.
 */
export function legacyInvoiceKey(values: Record<string, unknown>): string {
  return [
    text(values.invoiceNumber) ?? "",
    text(values.invoiceDate) ?? "",
    legacyInvoiceStatusKey(values.status),
  ].join("\u0000");
}

/**
 * Mark the file's total row `skipped` and turn a missing invoice identity into
 * a real row error. This runs before the rows are stored, so the preview's
 * counts describe sales rather than the file's footer.
 */
export function applyLegacyInvoiceRowRules(rows: ValidatedRow[]): ValidatedRow[] {
  return rows.map((row) => {
    if (isLegacyInvoiceTotalRow(row.values)) {
      return {
        ...row,
        stagedStatus: "skipped",
        valid: true,
        messages: [
          ...row.messages.filter((message) => message.severity !== "error"),
          { field: null, severity: "warning", message: LEGACY_INVOICE_TOTAL_ROW_MESSAGE },
        ],
      };
    }
    if (!text(row.values.invoiceNumber)) {
      return {
        ...row,
        stagedStatus: "error",
        valid: false,
        messages: [
          ...row.messages,
          {
            field: "invoiceNumber",
            severity: "error",
            message: "شمارهٔ فاکتور برای هر سطر کالا الزامی است؛ سطر جمع فایل باید بدون شماره باشد.",
          },
        ],
      };
    }
    return { ...row, stagedStatus: row.valid ? undefined : "error" };
  });
}

/**
 * Group staged rows into documents. `rows` must already have been mapped and
 * coerced by the engine (`values.invoiceDate` is ISO, amounts are integer Rial).
 */
export function groupLegacyInvoices(rows: readonly ValidatedRow[]): {
  documents: LegacyInvoiceDocument[];
  invalidDocuments: number;
} {
  const groups = new Map<string, { rows: ValidatedRow[]; errors: string[] }>();
  for (const row of rows) {
    if (row.stagedStatus === "skipped") continue;
    if (isLegacyInvoiceTotalRow(row.values)) continue;
    const values = row.values;
    const key = legacyInvoiceKey(values);
    const group = groups.get(key) ?? { rows: [], errors: [] };
    group.rows.push(row);
    if (!text(values.itemName)) group.errors.push(`ردیف ${row.rowNumber}: نام کالا خالی است.`);
    if (!text(values.invoiceDate)) group.errors.push(`ردیف ${row.rowNumber}: تاریخ فاکتور خالی است.`);
    if ((number(values.quantity) ?? 0) <= 0) {
      group.errors.push(`ردیف ${row.rowNumber}: مقدار باید مثبت باشد.`);
    }
    if ((number(values.unitPrice) ?? -1) < 0) {
      group.errors.push(`ردیف ${row.rowNumber}: فی نمی‌تواند منفی باشد.`);
    }
    groups.set(key, group);
  }

  const documents: LegacyInvoiceDocument[] = [];
  let invalidDocuments = 0;
  for (const group of groups.values()) {
    if (group.errors.length > 0) {
      invalidDocuments += 1;
      continue;
    }
    // A document names one customer. Two names in one group is a source error,
    // not a reason to pick the first and silently attach the sale to them.
    for (const [field, label] of [
      ["partyCode", "کد طرف حساب"],
      ["partyName", "نام طرف حساب"],
      ["partyPhone", "تلفن طرف حساب"],
    ] as const) {
      const values = new Set(
        group.rows.map((row) => text(row.values[field])).filter((value): value is string => value !== null),
      );
      if (values.size > 1) {
        group.errors.push(`مقادیر «${label}» در ردیف‌های یک فاکتور یکسان نیست.`);
      }
    }
    if (group.errors.length > 0) {
      invalidDocuments += 1;
      continue;
    }
    const first = group.rows[0].values;
    const key = legacyInvoiceKey(first);
    const lines: LegacyInvoiceLine[] = group.rows.map((row) => {
      const quantity = number(row.values.quantity) ?? 0;
      const unitPrice = number(row.values.unitPrice) ?? 0;
      const discount = number(row.values.lineDiscount) ?? 0;
      // The file's own line total wins. A line without one is quantity × unit
      // price, less its discount — the arithmetic the file's author used.
      const lineTotal =
        number(row.values.lineTotal) ?? integer(quantity * unitPrice) - integer(discount);
      return {
        rowNumber: row.rowNumber,
        itemName: text(row.values.itemName) ?? "",
        itemSku: text(row.values.itemSku),
        quantity,
        unitPriceRial: integer(unitPrice),
        lineTotalRial: integer(lineTotal),
        discountRial: integer(discount),
      };
    });
    const totalRial = lines.reduce((sum, line) => sum + line.lineTotalRial, 0);
    const status = text(first.status) ?? "";
    const settlement = settlementOf(status);
    const statedPaidValues = group.rows
      .map((row) => number(row.values.paid))
      .filter((value): value is number => value !== null);
    const statedPaid = statedPaidValues.length > 0 ? Math.max(...statedPaidValues) : undefined;
    const paidRial =
      statedPaid !== undefined
        ? Math.max(0, Math.min(totalRial, integer(statedPaid)))
        : settlement === "settled"
          ? totalRial
          : 0;
    documents.push({
      key,
      invoiceNumber: text(first.invoiceNumber) ?? "",
      invoiceDate: text(first.invoiceDate) ?? "",
      sourceStatus: status,
      settlement,
      partyCode: text(first.partyCode),
      partyName: text(first.partyName),
      partyPhone: text(first.partyPhone),
      lines,
      totalRial,
      paidRial,
      balanceRial: totalRial - paidRial,
    });
  }

  documents.sort((a, b) =>
    a.invoiceDate === b.invoiceDate
      ? a.invoiceNumber.localeCompare(b.invoiceNumber, "fa")
      : a.invoiceDate.localeCompare(b.invoiceDate),
  );
  return { documents, invalidDocuments };
}

export function previewLegacyInvoices(rows: readonly ValidatedRow[]): LegacyInvoicePreview {
  const { documents, invalidDocuments } = groupLegacyInvoices(rows);
  return {
    totalInvoices: documents.length,
    totalLines: documents.reduce((sum, document) => sum + document.lines.length, 0),
    totalRial: documents.reduce((sum, document) => sum + document.totalRial, 0),
    paidRial: documents.reduce((sum, document) => sum + document.paidRial, 0),
    balanceRial: documents.reduce((sum, document) => sum + document.balanceRial, 0),
    settledInvoices: documents.filter((document) => document.settlement === "settled").length,
    creditInvoices: documents.filter((document) => document.settlement === "credit").length,
    invalidDocuments,
    documents,
  };
}
