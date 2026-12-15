import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "./permissions";
import {
  canSeeCatalogueCost,
  redactSerialCost,
  redactVariantCost,
  redactWeightCost,
} from "./catalogue-cost-policy";

describe("catalogue cost policy", () => {
  it("requires inventory.adjust or ledger.view, never inventory.view alone", () => {
    expect(canSeeCatalogueCost(new Set([PERMISSIONS.inventoryView]))).toBe(false);
    expect(canSeeCatalogueCost(new Set([PERMISSIONS.inventoryView, PERMISSIONS.inventoryAdjust]))).toBe(true);
    expect(canSeeCatalogueCost(new Set([PERMISSIONS.inventoryView, PERMISSIONS.ledgerView]))).toBe(true);
    expect(canSeeCatalogueCost(new Set())).toBe(false);
  });

  it("removes variant unit cost without mutating the owner's figures", () => {
    const rows = [{ id: "a", unitCost: 120_000, unitPrice: 180_000 }];
    const redacted = redactVariantCost(rows, false);
    expect(redacted).toEqual([{ id: "a", unitCost: null, unitPrice: 180_000 }]);
    expect(rows[0].unitCost).toBe(120_000);
    expect(redactVariantCost(rows, true)).toEqual(rows);
  });

  it("removes serial unit cost and jewelry cost basis / stone cost", () => {
    expect(redactSerialCost([{ id: "u", unitCost: 50_000, status: "in_stock" }], false)).toEqual([
      { id: "u", unitCost: null, status: "in_stock" },
    ]);
    expect(
      redactWeightCost([{ id: "p", unitCostPerGram: "10000", stoneCost: 40000, netWeight: "2" }], false),
    ).toEqual([{ id: "p", unitCostPerGram: null, stoneCost: 0, netWeight: "2" }]);
  });
});
