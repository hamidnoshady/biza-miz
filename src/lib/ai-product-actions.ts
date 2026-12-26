import type { ActionType } from "./ai";
import type { Industry } from "./industries";
import { productItemEditPermission, PRODUCT_ITEM_UUID } from "./product-item-edit";
import { isProductWorkspaceIndustry } from "./product-workspace";
import { isServiceInvoiceIndustry } from "./service-invoice";
import { PERMISSIONS, type Permission } from "./permissions";

const WRITE_FIELDS = {
  "product.item.create": ["name", "sku", "unit", "sellPrice", "isSellable", "publishStatus", "shortDescription", "longDescription"],
  "product.item.update": ["id", "name", "sku", "barcode", "isActive", "isSellable", "publishStatus", "shortDescription", "longDescription", "taxSalePercent", "taxPurchasePercent", "unit", "subUnit", "conversionFactor", "minOrderQty", "reorderReminderQty", "leadTimeDays", "storageLocation", "arrivalDate"],
  "product.item.media": ["id", "coverMediaId", "galleryMediaIds"],
  "product.vehicle.update": ["id", "name", "sku", "isSellable", "publishStatus", "shortDescription", "longDescription", "taxSalePercent", "taxPurchasePercent"],
  "product.vehicle.media": ["id", "coverMediaId", "galleryMediaIds"],
  "product.menu.update": ["id", "name", "sku", "description", "isActive", "imageMediaId"],
  "product.service.create": ["name", "kind", "description", "priceRial", "isActive"],
  "product.service.update": ["id", "name", "kind", "description", "priceRial", "isActive"],
} satisfies Partial<Record<ActionType, string[]>>;

export type AiProductAction = keyof typeof WRITE_FIELDS;
export const AI_PRODUCT_ACTIONS = Object.keys(WRITE_FIELDS) as AiProductAction[];
const RETAIL_FIELDS = ["barcode", "isActive", "unit", "subUnit", "conversionFactor", "minOrderQty", "reorderReminderQty", "leadTimeDays", "storageLocation", "arrivalDate"];

export function hasUnsupportedProductFields(industry: Industry, fields: Record<string, unknown>): boolean {
  // Menu and service records have their own active flags, unrelated to retail variants.
  return industry !== "food_service" && !isServiceInvoiceIndustry(industry) &&
    !isProductWorkspaceIndustry(industry) && RETAIL_FIELDS.some((field) => Object.hasOwn(fields, field));
}

export function isAiProductAction(actionType: string): actionType is AiProductAction {
  return Object.hasOwn(WRITE_FIELDS, actionType);
}

export function aiProductWritePermission(action: AiProductAction, industry: Industry | null): Permission | null {
  switch (action) {
    case "product.item.create":
      return isProductWorkspaceIndustry(industry) ? PERMISSIONS.inventoryAdjust : null;
    case "product.item.update":
    case "product.item.media":
      return industry === "automotive" ? null : productItemEditPermission(industry);
    case "product.vehicle.update":
    case "product.vehicle.media":
      return industry === "automotive" ? PERMISSIONS.vehiclesEdit : null;
    case "product.menu.update":
      return industry === "food_service" ? PERMISSIONS.menuEdit : null;
    case "product.service.create":
    case "product.service.update":
      return industry && isServiceInvoiceIndustry(industry) ? PERMISSIONS.ordersCreate : null;
  }
}

/** Branch selection and allowed fields are bound to the approved payload. */
export function parseAiProductWriteEnvelope(action: AiProductAction, payload: Record<string, unknown>) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const { locationId, id, ...fields } = payload;
  const allowed: readonly string[] = WRITE_FIELDS[action];
  if (typeof locationId !== "string" || !PRODUCT_ITEM_UUID.test(locationId) ||
      Object.keys(fields).length === 0 || Object.keys(fields).some((key) => !allowed.includes(key))) return null;
  const needsId = allowed.includes("id");
  if (needsId ? typeof id !== "string" || !PRODUCT_ITEM_UUID.test(id) : id !== undefined) return null;
  return { locationId: locationId.toLowerCase(), id: typeof id === "string" ? id.toLowerCase() : null, fields };
}
