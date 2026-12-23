import { describe, expect, it } from "vitest";
import {
  quantitySaleErrorMessage,
  quantitySaleRejection,
  type QuantitySaleItem,
} from "./quantity-sale-eligibility";

const ITEM: QuantitySaleItem = {
  id: "item-1",
  locationId: "branch-1",
  kind: "simple",
  tracking: "none",
  isActive: true,
  isSellable: true,
};

describe("quantity sale eligibility", () => {
  it("allows ordinary active sellable untracked stock", () => {
    expect(quantitySaleRejection(ITEM, "branch-1")).toBeNull();
    expect(quantitySaleRejection({ ...ITEM, kind: "variant_child" }, "branch-1")).toBeNull();
  });

  it("fails closed for missing or out-of-scope items", () => {
    expect(quantitySaleRejection(null, "branch-1")).toBe("not_found");
    expect(quantitySaleRejection(ITEM, "branch-2")).toBe("not_found");
  });

  it("rejects inactive and not-for-sale items", () => {
    expect(quantitySaleRejection({ ...ITEM, isActive: false }, "branch-1")).toBe("inactive");
    expect(quantitySaleRejection({ ...ITEM, isSellable: false }, "branch-1")).toBe("not_sellable");
  });

  it("rejects product families and every non-quantity tracking mode", () => {
    expect(quantitySaleRejection({ ...ITEM, kind: "variant_parent" }, "branch-1")).toBe("variant_parent");
    for (const tracking of ["serial", "weight", "batch", "lot", "", "unknown"]) {
      expect(quantitySaleRejection({ ...ITEM, tracking }, "branch-1"), tracking).toBe("ineligible_tracking");
    }
    expect(quantitySaleRejection({ ...ITEM, kind: "mystery" }, "branch-1")).toBe("not_sellable");
  });

  it("provides Persian refusal copy for every rejection", () => {
    for (const reason of [
      "not_found",
      "inactive",
      "not_sellable",
      "variant_parent",
      "ineligible_tracking",
    ] as const) {
      expect(quantitySaleErrorMessage(reason).length).toBeGreaterThan(5);
    }
  });
});
