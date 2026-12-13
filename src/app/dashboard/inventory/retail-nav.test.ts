import { describe, expect, it } from "vitest";
import {
  RETAIL_INVENTORY_TAB_GROUPS,
  RETAIL_INVENTORY_TABS,
} from "./retail-nav";

describe("retail inventory navigation", () => {
  it("lists the approved ten destinations exactly once", () => {
    const keys = RETAIL_INVENTORY_TABS.map((tab) => tab.key);
    expect(keys).toHaveLength(10);
    expect(new Set(keys).size).toBe(keys.length);
    for (const tab of RETAIL_INVENTORY_TABS) {
      expect(tab.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("files every destination under one of the three retained groups", () => {
    for (const tab of RETAIL_INVENTORY_TABS) {
      expect(RETAIL_INVENTORY_TAB_GROUPS).toContain(tab.group);
    }
    expect(RETAIL_INVENTORY_TAB_GROUPS).toHaveLength(3);
  });

  it("keeps the design's order: stock, warehouses, receipts, documents, items, counts, opening, purchases, returns, reports", () => {
    expect(RETAIL_INVENTORY_TABS.map((tab) => tab.key)).toEqual([
      "stock-levels",
      "warehouses",
      "document-new",
      "documents",
      "items",
      "counts",
      "opening-stock",
      "purchases",
      "returns",
      "reports",
    ]);
  });
});
