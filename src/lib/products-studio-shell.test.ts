import { describe, expect, it } from "vitest";
import { isProductsStudioPathname } from "./products-studio-shell";

describe("isProductsStudioPathname", () => {
  it("matches the canonical add-product studio route only", () => {
    expect(isProductsStudioPathname("/accounting/products/new")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/new/")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products")).toBe(false);
    expect(isProductsStudioPathname("/accounting/products/attributes")).toBe(false);
    expect(isProductsStudioPathname("/dashboard/products/new")).toBe(false);
    expect(isProductsStudioPathname(null)).toBe(false);
  });
});
