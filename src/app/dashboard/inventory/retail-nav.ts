/**
 * The retail workspace's ten destinations, in the approved V20 order.
 *
 * Framework-free (no React, no icons) so the count the brief asks for — 10 for
 * retail, beside 14 perpetual and 8 periodic for hospitality — is asserted in
 * `retail-nav.test.ts` against the same list the manager renders.
 */
export const RETAIL_INVENTORY_TABS = [
  { key: "stock-levels", label: "موجودی انبار", group: "انبار" },
  { key: "warehouses", label: "لیست انبارها", group: "انبار" },
  { key: "document-new", label: "ثبت رسید / حواله", group: "سند انبار" },
  { key: "documents", label: "رسید و حواله‌ها", group: "سند انبار" },
  { key: "items", label: "اقلام انبار", group: "اقلام" },
  { key: "counts", label: "انبارگردانی", group: "انبار" },
  { key: "opening-stock", label: "موجودی اول دوره", group: "انبار" },
  { key: "purchases", label: "خرید", group: "اقلام" },
  { key: "returns", label: "برگشت کالا", group: "اقلام" },
  { key: "reports", label: "گزارش‌ها", group: "اقلام" },
] as const;

export type RetailInventoryTabKey = (typeof RETAIL_INVENTORY_TABS)[number]["key"];

export const RETAIL_INVENTORY_TAB_GROUPS = ["انبار", "سند انبار", "اقلام"] as const;
