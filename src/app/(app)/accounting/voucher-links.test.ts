import { describe, expect, it } from "vitest";
import { relatedVoucherHref, voucherDetailHref, voucherReturnHref } from "./voucher-links";
import { voucherSourceHref } from "./voucher-source";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const original = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const params = (url: string) => new URL(url, "https://example.test").searchParams;

describe("voucher navigation", () => {
  it("opens the canonical individual detail and restores register filters", () => {
    const href = voucherDetailHref(id, { book: "manual", from: "2026-01-01", to: "2026-03-01", search: "مرجع & خرید" });
    expect(href).toMatch(new RegExp(`^/accounting/entries\\?entry=${id}&`));
    expect(voucherReturnHref(params(href))).toBe("/accounting/vouchers?documentType=manual&from=2026-01-01&to=2026-03-01&search=%D9%85%D8%B1%D8%AC%D8%B9+%26+%D8%AE%D8%B1%DB%8C%D8%AF");
  });

  it("keeps a journal filter when navigating related entries and returning", () => {
    const href = relatedVoucherHref(new URLSearchParams({ entry: id, kind: "manual" }), original);
    expect(href).toBe(`/accounting/entries?entry=${original}&kind=manual`);
    expect(voucherReturnHref(params(href!))).toBe("/accounting/entries?kind=manual");
    expect(relatedVoucherHref(new URLSearchParams(), "https://example.net")).toBeNull();
  });

  it.each([
    ["expense", `/accounting/expenses?expense=${id}`],
    ["financial_transfer", `/accounting/transfers?transfer=${id}`],
    ["purchase", `/accounting/inventory?tab=purchases&purchase=${id}`],
    ["supplier_return", `/accounting/inventory?tab=purchases&return=${id}`],
    ["warehouse_receipt", `/accounting/inventory?tab=documents&doc=${id}`],
    ["warehouse_issue", `/accounting/inventory?tab=documents&doc=${id}`],
    ["retail_warehouse_document", `/accounting/inventory?tab=documents&doc=${id}`],
    ["item_purchase", `/accounting/inventory?tab=purchases&purchase=${id}`],
    ["item_supplier_return", `/accounting/inventory?tab=returns&return=${id}`],
    ["manual", null],
  ])("only opens a verified source owner for %s", (source, href) => {
    expect(voucherSourceHref(source, id)).toBe(href);
    expect(voucherSourceHref(source, "//outside.test")).toBeNull();
  });

  it("does not grant a query parameter control of the return destination", () => {
    expect(voucherReturnHref(new URLSearchParams("origin=vouchers&documentType=invalid&from=invalid&returnTo=//outside.test"))).toBe("/accounting/vouchers");
    expect(voucherReturnHref(new URLSearchParams("origin=//outside.test&entry=x"))).toBe("/accounting/entries");
  });
});
