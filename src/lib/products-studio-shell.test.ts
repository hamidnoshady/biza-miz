import { describe, expect, it } from "vitest";
import { isProductsStudioPathname } from "./products-studio-shell";

describe("isProductsStudioPathname", () => {
  it("matches the canonical products root and all /accounting/products/* sibling routes", () => {
    expect(isProductsStudioPathname("/accounting/products")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/new")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/new/")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/attributes")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/prices")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/barcode-templates")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products/reports")).toBe(true);
    expect(isProductsStudioPathname("/accounting/products-legacy")).toBe(false);
    expect(isProductsStudioPathname("/accounting/overview")).toBe(false);
    expect(isProductsStudioPathname("/dashboard/products/new")).toBe(false);
    expect(isProductsStudioPathname("")).toBe(false);
    expect(isProductsStudioPathname(null)).toBe(false);
    expect(isProductsStudioPathname(undefined)).toBe(false);
  });
});
