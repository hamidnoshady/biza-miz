import { describe, expect, it } from "vitest";
import { isRetailLineKindAllowed, RETAIL_LINE_KINDS_BY_INDUSTRY } from "./retail-invoice-line-kinds";

describe("retail invoice line kinds by industry", () => {
  it("lets a watch shop sell serial watch units and ordinary untracked stock, but never other trades' lines", () => {
    expect(isRetailLineKindAllowed("watch", "watch")).toBe(true);
    expect(isRetailLineKindAllowed("watch", "accessory")).toBe(true);
    expect(isRetailLineKindAllowed("watch", "gold")).toBe(false);
    expect(isRetailLineKindAllowed("watch", "vehicle")).toBe(false);
  });

  it("keeps the other retail trades' existing contracts", () => {
    expect(RETAIL_LINE_KINDS_BY_INDUSTRY.jewelry).toEqual(["gold"]);
    expect(RETAIL_LINE_KINDS_BY_INDUSTRY.accessories).toEqual(["accessory"]);
    expect(RETAIL_LINE_KINDS_BY_INDUSTRY.fashion_apparel).toEqual(["stocked"]);
    expect(isRetailLineKindAllowed("jewelry", "accessory")).toBe(false);
    expect(isRetailLineKindAllowed("accessories", "watch")).toBe(false);
  });
});
