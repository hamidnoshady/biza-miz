import { isRetailCatalogueIndustry, type Industry } from "./industries";
import { PERMISSIONS, type Permission } from "./permissions";

/** Shared catalogue edits use menu.edit, never the stock-adjustment grant.
 * Automotive retains its existing, narrower model/vehicle edit permission.
 * Food items are edited through the POS menu APIs, not the inventory items table.
 */
export function productItemEditPermission(industry: Industry | null): Permission | null {
  if (industry === "automotive") return PERMISSIONS.vehiclesEdit;
  return isRetailCatalogueIndustry(industry) ? PERMISSIONS.menuEdit : null;
}

export const PRODUCT_ITEM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
