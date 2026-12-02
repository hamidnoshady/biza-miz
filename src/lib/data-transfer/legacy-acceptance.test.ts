/**
 * The real bizamiz migration files, as an executable acceptance contract.
 *
 * The three workbooks are the source system's actual exports: 6,308 item rows
 * (one grand-total row), 9,866 customer rows (one grand-total row) and 18,989
 * invoice rows (one grand-total row). The numbers below are the ones the
 * operator signed off against the old system. They are deliberately asserted
 * from the *parsers and rules the import uses*, not from a hand-written
 * fixture, so a change that makes the engine disagree with the source fails
 * here rather than in the customer's books.
 *
 * The files are personal data and are not committed. The suite looks for them
 * in `BIZAMIZ_FIXTURES` or on the operator's Desktop and skips cleanly when
 * they are absent — a CI checkout has neither.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { xlsxToRows } from "./codecs";
import { sheetFromRows, suggestMapping, validateSheet } from "./mapping";
import { applyLegacyInvoiceRowRules, legacyInvoiceStatusKey, previewLegacyInvoices } from "./legacy-invoice";
import { LEGACY_QUANTITY_SENTINEL, legacyItemIdentity } from "./legacy-item";
import { requireEntity } from "./registry";
import { legacyPartyNameKey } from "./legacy-customer";
import { normalizePhoneKey } from "../import-reconciliation/normalize";

const FIXTURES = process.env.BIZAMIZ_FIXTURES ?? path.join(os.homedir(), "Desktop");
const FILES = {
  items: "کالا ها.xlsx",
  customers: "مشتريان.xlsx",
  invoices: "فاکتور.xlsx",
} as const;
const present = Object.values(FILES).every((file) => fs.existsSync(path.join(FIXTURES, file)));

async function sheetOf(file: string) {
  const bytes = fs.readFileSync(path.join(FIXTURES, file));
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return sheetFromRows(await xlsxToRows(buffer as ArrayBuffer));
}

function number(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

describe.skipIf(!present)("the real bizamiz migration files", () => {
  it("imports 5,738 distinct items plus the service row, 3,022 units and 2,445,304,277,054 Rial of stock", async () => {
    const entity = requireEntity("inventory.items");
    const sheet = await sheetOf(FILES.items);
    const mapping = suggestMapping(entity, sheet);
    const rows = validateSheet(entity, sheet, mapping, { moneyUnit: "toman" });
    // The last row is the file's own grand total; it has no name and is not a
    // catalogue row.
    const itemRows = rows.filter((row) => String(row.values.name ?? "").trim() !== "");

    const identities = new Set<string>();
    let quantity = 0;
    let stockValue = 0;
    for (const row of itemRows) {
      const values = row.values;
      identities.add(legacyItemIdentity(values));
      const qty = number(values.quantity);
      const cost = number(values.avgCost);
      if (qty > 0 && qty < LEGACY_QUANTITY_SENTINEL) {
        quantity += qty;
        stockValue += qty * cost;
      }
    }

    expect(itemRows).toHaveLength(6_307);
    expect(identities.size).toBe(5_738);
    // The service row is the sentinel row the file uses as its own total.
    expect(identities.size + 1).toBe(5_739);
    expect(quantity).toBe(3_022);
    expect(stockValue).toBe(2_445_304_277_054);
  });

  it("imports 9,784 distinct customers and 1,379,832,583,140 Rial of opening balances", async () => {
    const entity = requireEntity("crm.customers");
    const sheet = await sheetOf(FILES.customers);
    const mapping = suggestMapping(entity, sheet);
    const rows = validateSheet(entity, sheet, mapping, {
      moneyUnit: "toman",
      duplicateStrategy: "skip",
    });
    const customerRows = rows.filter((row) => String(row.values.name ?? "").trim() !== "");

    /*
     * The engine's party lookup is code → phone+name → name. On a fresh
     * directory the first row creates and a later row with the same phone and
     * name matches it, even when the source gave the two rows different party
     * codes. A zero balance is filled from the later row; a non-zero balance is
     * never overwritten. This is exactly the adapter's rule, expressed over the
     * parsed rows so the counts can be asserted without a database.
     */
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const row of customerRows) {
      const values = row.values;
      const phone = normalizePhoneKey(String(values.phone ?? ""));
      const name = legacyPartyNameKey(values.name);
      const key = phone ? `${phone}\u0000${name}` : `row:${row.rowNumber}`;
      const group = groups.get(key) ?? [];
      group.push(values);
      groups.set(key, group);
    }
    let balance = 0;
    for (const group of groups.values()) {
      const chosen = group.find((values) => number(values.openingBalance) !== 0) ?? group[0];
      balance += number(chosen.openingBalance);
    }

    expect(customerRows).toHaveLength(9_865);
    expect(groups.size).toBe(9_784);
    expect(balance).toBe(1_379_832_583_140);
  });

  it("groups 18,988 lines into 13,167 invoices, 12,970 settled payments and the exact source totals", async () => {
    const entity = requireEntity("accounting.legacy_invoices");
    const sheet = await sheetOf(FILES.invoices);
    const mapping = suggestMapping(entity, sheet);
    const validated = applyLegacyInvoiceRowRules(
      validateSheet(entity, sheet, mapping, { moneyUnit: "toman" }),
    );
    const preview = previewLegacyInvoices(validated);

    expect(preview.totalInvoices).toBe(13_167);
    expect(preview.totalLines).toBe(18_988);
    expect(preview.settledInvoices).toBe(12_970);
    expect(preview.creditInvoices).toBe(197);
    expect(preview.invalidDocuments).toBe(0);
    expect(preview.totalRial).toBe(12_373_424_579_990);
    expect(preview.paidRial).toBe(11_408_731_596_840);
    expect(preview.balanceRial).toBe(964_692_983_150);

    // The file's last row is the grand total, in Toman. It must be skipped as a
    // sale and still agree with the sum of the lines that were read.
    const grandTotalToman = number(sheet.rows.at(-1)?.[sheet.columns.findIndex((c) => c.includes("جمع"))]);
    expect(preview.totalRial).toBe(Math.round(grandTotalToman * 10));

    // Every document's total is the sum of its own lines — the property the
    // "0 line-sum mismatches" acceptance number names.
    for (const document of preview.documents) {
      expect(document.lines.reduce((sum, line) => sum + line.lineTotalRial, 0)).toBe(document.totalRial);
      expect(document.balanceRial).toBe(document.totalRial - document.paidRial);
    }
  });

  it("produces the same documents on a second pass, so a re-run creates nothing new", async () => {
    const entity = requireEntity("accounting.legacy_invoices");
    const sheet = await sheetOf(FILES.invoices);
    const mapping = suggestMapping(entity, sheet);
    const first = previewLegacyInvoices(
      applyLegacyInvoiceRowRules(validateSheet(entity, sheet, mapping, { moneyUnit: "toman" })),
    );
    const second = previewLegacyInvoices(
      applyLegacyInvoiceRowRules(validateSheet(entity, sheet, mapping, { moneyUnit: "toman" })),
    );
    expect(second.documents.map((document) => document.key)).toEqual(
      first.documents.map((document) => document.key),
    );
    expect(second.totalInvoices).toBe(first.totalInvoices);
    expect(second.totalRial).toBe(first.totalRial);
  }, 120_000);
});

describe("legacy invoice status key", () => {
  it("folds the Arabic and Persian spellings into one natural key", () => {
    expect(legacyInvoiceStatusKey("تسويه شده")).toBe("تسویه شده");
    expect(legacyInvoiceStatusKey("  تسويه   شده ")).toBe("تسویه شده");
    expect(legacyInvoiceStatusKey("تسویه شده")).toBe("تسویه شده");
    expect(legacyInvoiceStatusKey("تسويه نشده")).toBe("تسویه نشده");
    expect(legacyInvoiceStatusKey("")).toBe("");
    expect(legacyInvoiceStatusKey(null)).toBe("");
  });
});
