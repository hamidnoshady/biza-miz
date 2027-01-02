import { describe, expect, it } from "vitest";
import { roleLabel } from "./role-labels";
import { isStaffRoleEligible, staffRoleCatalog } from "./staff-roles";

describe("staffRoleCatalog — issue #1581", () => {
  it("offers management/finance plus food-service operations for a café", () => {
    const catalog = staffRoleCatalog({ industry: "food_service" });
    expect(catalog.unknownIndustry).toBe(false);
    expect(catalog.groups.map((group) => group.id)).toEqual([
      "management_finance",
      "operations",
    ]);
    expect(catalog.groups[0].roles.map((role) => role.role)).toEqual([
      "admin",
      "manager",
      "accountant",
    ]);
    expect(catalog.groups[1].roles.map((role) => role.role)).toEqual([
      "cashier",
      "waiter",
      "kitchen",
    ]);
    expect(catalog.allowedRoles).not.toContain("owner");
    // Each preset is a single-select shortcut whose label names exactly the
    // role it picks (the old «سالن و آشپزخانه» chip only selected waiter).
    expect(catalog.presets).toContainEqual(
      expect.objectContaining({ id: "restaurant_waiter", label: "گارسون", roles: ["waiter"] }),
    );
    expect(catalog.presets).toContainEqual(
      expect.objectContaining({ id: "restaurant_kitchen", label: "آشپزخانه", roles: ["kitchen"] }),
    );
    expect(catalog.presets.map((preset) => preset.label)).not.toContain("سالن و آشپزخانه");
    for (const preset of catalog.presets) {
      expect(preset.roles).toHaveLength(1);
      expect(preset.label).toBe(roleLabel(preset.roles[0]));
    }
  });

  it("keeps waiter/kitchen out of a retail trade but allows cashier", () => {
    const catalog = staffRoleCatalog({ industry: "jewelry" });
    expect(catalog.allowedRoles).toEqual(["admin", "manager", "accountant", "cashier"]);
    expect(catalog.allowedRoles).not.toContain("waiter");
    expect(catalog.allowedRoles).not.toContain("kitchen");
    expect(catalog.groups.map((group) => group.id)).toEqual([
      "management_finance",
      "operations",
    ]);
  });

  it("gates cashier on a selling surface (pos/orders)", () => {
    const noSell = staffRoleCatalog({ industry: "food_service", modules: ["menu"] });
    expect(noSell.allowedRoles).toEqual(["admin", "manager", "accountant"]);
    expect(noSell.groups.map((group) => group.id)).toEqual(["management_finance"]);
  });

  it("drops waiter/kitchen when the food-service profile lacks those modules", () => {
    const catalog = staffRoleCatalog({
      industry: "food_service",
      modules: ["pos", "menu"],
    });
    expect(catalog.allowedRoles).toEqual(["admin", "manager", "accountant", "cashier"]);
  });

  it("uses the conservative safe default for an unknown/missing industry", () => {
    for (const industry of [null, undefined, "", "not_a_trade"]) {
      const catalog = staffRoleCatalog({ industry });
      expect(catalog.unknownIndustry).toBe(true);
      expect(catalog.allowedRoles).toEqual(["admin", "manager", "accountant"]);
      expect(catalog.defaultRole).toBe("manager");
      expect(catalog.groups.map((group) => group.id)).toEqual(["management_finance"]);
      expect(catalog.presets.map((preset) => preset.id)).toContain("finance");
    }
  });

  it("never makes owner invitable and refuses ineligible roles", () => {
    expect(isStaffRoleEligible("owner", { industry: "food_service" })).toBe(false);
    expect(isStaffRoleEligible("owner", { industry: "jewelry" })).toBe(false);
    expect(isStaffRoleEligible("waiter", { industry: "food_service" })).toBe(true);
    expect(isStaffRoleEligible("waiter", { industry: "jewelry" })).toBe(false);
    expect(isStaffRoleEligible("kitchen", { industry: "fashion_apparel" })).toBe(false);
    expect(isStaffRoleEligible("cashier", { industry: "jewelry" })).toBe(true);
    expect(isStaffRoleEligible("cashier", { industry: null })).toBe(false);
    expect(isStaffRoleEligible("bogus", { industry: "food_service" })).toBe(false);
  });
});
