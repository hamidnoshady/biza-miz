import { describe, expect, it } from "vitest";
import { aiProductWritePermission, hasUnsupportedProductFields, parseAiProductWriteEnvelope } from "./ai-product-actions";
import { ENABLED_INDUSTRIES } from "./industries";
import { PERMISSIONS } from "./permissions";

const locationId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";

describe("approval-bound product writes", () => {
  it("rejects missing branches, target substitution and non-catalogue fields", () => {
    for (const payload of [
      { id, name: "new" }, { locationId, id }, { locationId, id: "../bad", name: "new" },
      { locationId, id, sellPrice: 42 }, { locationId, id, name: "new", businessId: "another" },
      { locationId, id, quantity: 1 }, { locationId, id, purchasePrice: 42 },
    ]) expect(parseAiProductWriteEnvelope("product.item.update", payload)).toBeNull();
    expect(parseAiProductWriteEnvelope("product.item.create", { locationId, id, name: "new" })).toBeNull();
    expect(parseAiProductWriteEnvelope("product.item.update", { locationId, id, isSellable: false }))
      .toEqual({ locationId, id, fields: { isSellable: false } });
  });

  it.each(["service_saas", "architecture_construction", "advertising_agency"] as const)("keeps %s off physical writers", (industry) => {
    expect(aiProductWritePermission("product.service.create", industry)).toBe(PERMISSIONS.ordersCreate);
    expect(aiProductWritePermission("product.item.create", industry)).toBeNull();
    expect(aiProductWritePermission("product.item.media", industry)).toBeNull();
    expect(hasUnsupportedProductFields(industry, { isActive: false })).toBe(false);
  });

  it("rejects retail-only fields only for the three specialist retail adapters", () => {
    const specialistRetail = new Set(["jewelry", "watch", "automotive"]);
    expect(ENABLED_INDUSTRIES).toHaveLength(13);
    for (const industry of ENABLED_INDUSTRIES) {
      expect(hasUnsupportedProductFields(industry, { barcode: "123" }), industry)
        .toBe(specialistRetail.has(industry));
    }
  });

  it("keeps model, menu and stock permissions distinct", () => {
    expect(aiProductWritePermission("product.vehicle.update", "automotive")).toBe(PERMISSIONS.vehiclesEdit);
    expect(aiProductWritePermission("product.item.update", "automotive")).toBeNull();
    expect(aiProductWritePermission("product.menu.update", "food_service")).toBe(PERMISSIONS.menuEdit);
    expect(hasUnsupportedProductFields("food_service", { isActive: false })).toBe(false);
    expect(aiProductWritePermission("product.item.create", "cosmetics")).toBe(PERMISSIONS.inventoryAdjust);
    expect(aiProductWritePermission("product.item.update", "cosmetics")).toBe(PERMISSIONS.menuEdit);
    expect(aiProductWritePermission("product.item.create", "watch")).toBeNull();
    expect(hasUnsupportedProductFields("watch", { barcode: "123" })).toBe(true);
    expect(aiProductWritePermission("product.service.update", null)).toBeNull();
  });
});
