import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The retail inventory workspace is the V20 shell's retail adapter. Its ten
 * destinations are the approved list (`retail-nav.test.ts`); these assertions
 * hold the panels themselves to the approved panel dialect and column grain,
 * because each one was still a pre-V20 `SectionCard` screen in #1665.
 */
const DIR = join(__dirname);
const read = (name: string) => readFileSync(join(DIR, name), "utf8");

const stock = read("stock-levels-section.tsx");
const warehouses = read("warehouses-section.tsx");
const documents = read("documents-section.tsx");
const purchases = read("purchases-section.tsx");
const returns = read("returns-section.tsx");
const reports = read("reports-section.tsx");
const opening = read("opening-stock-section.tsx");
const counts = read("stock-count-section.tsx");
const documentForm = read("document-form-section.tsx");

describe("retail inventory — the approved V20 panel shell", () => {
  const panels: Array<[string, string]> = [
    ["موجودی انبار", stock],
    ["لیست انبارها", warehouses],
    ["رسید و حواله‌ها", documents],
    ["خرید", purchases],
    ["برگشت کالا", returns],
    ["گزارش‌ها", reports],
    ["موجودی اول دوره", opening],
    ["انبارگردانی", counts],
    ["ثبت رسید / حواله", documentForm],
  ];

  it.each(panels)("%s wears the V20 panel, not a page-local card", (_label, source) => {
    expect(source).toMatch(/InventoryPanel/);
    expect(source).toMatch(/from "\.\.\/inventory\/v20\/inventory-v20-ui"/);
  });

  it("the stock board keeps the approved five columns and their order", () => {
    const head = stock.slice(
      stock.indexOf("<DataTableHead>"),
      stock.indexOf("</DataTableHead>"),
    );
    const order = ["قلم", "موجودی / آستانه", "وضعیت", "بهای واحد", "ارزش کل"].map((label) =>
      head.indexOf(`"${label}"`),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Every approved header is sortable, and the warehouse scope is the
    // approved stat-card strip rather than a second select.
    expect(stock.match(/sortHeader\(/g)?.length).toBeGreaterThanOrEqual(5);
    expect(stock).toMatch(/<InventoryStat/);
  });

  it("the document register merges its eight columns into the approved grain", () => {
    for (const label of ["شماره سند", "تاریخ و نوع", "طرف‌حساب", "مبلغ"]) {
      expect(documents).toContain(`>${label}<`);
    }
    // The warehouse and line count live under the voucher, and the actor under
    // the party — metadata in the cell, not extra columns.
    expect(documents).toMatch(/doc\.location_name.*doc\.line_count/s);
    expect(documents).toMatch(/ثبت: \{doc\.created_by_name\}/);
  });

  it("purchase entry opens in the shared left-edge drawer from the register's own action", () => {
    expect(purchases).toMatch(/<V18SlideOver/);
    expect(purchases).toMatch(/ثبت خرید/);
    // The form is no longer a permanent card above the history.
    expect(purchases).not.toMatch(/<PurchaseForm[\s\S]{0,600}<PurchaseHistory/);
  });

  it("the reports summary strip uses the approved stat cards, with the export card beside them", () => {
    expect(reports).toMatch(/<InventoryStat/);
    expect(reports).toMatch(/اقدامات — خروجی کل فیلتر/);
    expect(reports).toMatch(/valueRialText/);
  });

  it("opens return and count records in the shared V18SlideOver, never a center dialog", () => {
    expect(returns).toMatch(/<V18SlideOver/);
    expect(returns).not.toMatch(/DialogContent/);
    expect(counts).toMatch(/<V18SlideOver/);
    expect(counts).not.toMatch(/fixed inset-0/);
    expect(counts).not.toMatch(/inventory-workspace\.module\.css/);
  });

  it("does not leave a page-local section title or amber eyebrow in the migrated panels", () => {
    for (const [name, source] of panels) {
      expect(source, `${name} still renders the pre-V20 amber eyebrow`).not.toMatch(
        /text-xs font-semibold text-amber-700 dark:text-amber-300">(?:انبارها|سند انبار|اقلام)/,
      );
    }
  });
});
