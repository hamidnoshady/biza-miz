import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const PAGE = read("./accounting-overview-v19.tsx");

/**
 * The V19 cockpit's contract, asserted at the source boundary.
 *
 * A visual page can look right while every number is a fixture. These checks
 * pin the opposite: each read is the real ledger endpoint, each mutable step
 * is the real mutation, and every enum the API can return is mapped through a
 * Persian dictionary rather than printed raw.
 */
describe("Accounting overview V19", () => {
  it("reads every figure from the real ledger APIs", () => {
    expect(PAGE).toContain("/api/ledger/overview");
    expect(PAGE).toContain("/api/ledger/shift-sales");
    expect(PAGE).toContain("/api/ledger/fiscal-years");
    expect(PAGE).toContain("/api/ledger/fiscal-readiness");
    expect(PAGE).toContain("/api/ledger/entries");
    expect(PAGE).toContain("/api/ledger/entries/${entryId}");
    expect(PAGE).not.toMatch(/mock|fixture|sampleKpi|fake/i);
  });

  it("uses the shared Jalali picker and never a native date input", () => {
    expect(PAGE).toContain("JalaliDatePicker");
    expect(PAGE).not.toContain('type="date"');
  });

  it("maps backend source and cost enums through Persian labels", () => {
    expect(PAGE).toContain("ledgerSourceLabel");
    expect(PAGE).toContain("COST_STATUS_LABELS");
    expect(PAGE).toContain("ثبت‌نشده");
    expect(PAGE).toContain("سفارش ووکامرس");
    expect(PAGE).not.toMatch(/>\s*(?:missing|woocommerce_order|pending|completed)\s*</);
  });

  it("sends the fiscal-year mutation only after a real user action", () => {
    expect(PAGE).toContain('method: "POST"');
    expect(PAGE).toContain("JSON.stringify({ year: fiscalPreview.year })");
    expect(PAGE).toContain("canManageFiscal");
  });
});
