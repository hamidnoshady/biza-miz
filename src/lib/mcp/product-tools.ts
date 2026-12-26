import { PRODUCT_PUBLISH_STATUSES } from "../product-content";
import { MAX_PRODUCT_GALLERY_MEDIA } from "../product-input";
import { SERVICE_TEMPLATE_KINDS } from "../product-service-template-input";

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const locationId = { type: "string", description: "Branch UUID." };
const id = { type: "string" };
const name = { type: "string" };
const content = {
  name,
  sku: { type: "string" },
  isSellable: { type: "boolean" },
  publishStatus: { type: "string", enum: [...PRODUCT_PUBLISH_STATUSES] },
  shortDescription: { type: "string" },
  longDescription: { type: "string" },
};
const service = {
  name,
  kind: { type: "string", enum: [...SERVICE_TEMPLATE_KINDS] },
  description: nullableString,
  priceRial: { ...nullableString, description: "Integer Rial as text." },
  isActive: { type: "boolean" },
};

function schema(properties: Record<string, unknown>, required: string[]) {
  return { type: "object", properties: { locationId, ...properties }, required: ["locationId", ...required], additionalProperties: false };
}

export const PRODUCT_WRITE_TOOLS = [
  {
    name: "write_product_item_create",
    actionType: "product.item.create",
    english: "Create a simple retail product without opening stock. No price updates to existing items.",
    destructive: false,
    inputSchema: schema({ ...content, unit: { type: "string" }, sellPrice: { type: "integer", minimum: 1 } }, ["name"]),
  },
  {
    name: "write_product_item_update",
    actionType: "product.item.update",
    english: "Patch product identity, descriptions, publication and taxes. Barcode, active variant status and ordering fields apply to variant trades only. No stock or sale price changes.",
    destructive: false,
    inputSchema: schema({
      id, ...content, barcode: { type: "string" }, isActive: { type: "boolean" },
      unit: { type: "string" }, subUnit: { type: "string" }, conversionFactor: { type: "number" },
      minOrderQty: { type: "number" }, reorderReminderQty: { type: "number" }, leadTimeDays: { type: "integer" },
      storageLocation: { type: "string" }, arrivalDate: { type: "string", description: "ISO YYYY-MM-DD." },
      taxSalePercent: { type: "number", minimum: 0, maximum: 100 }, taxPurchasePercent: { type: "number", minimum: 0, maximum: 100 },
    }, ["id"]),
  },
  {
    name: "write_product_item_media",
    actionType: "product.item.media",
    english: "Replace the product cover and entire ordered gallery with existing tenant image IDs. Null cover or empty gallery clears it.",
    destructive: true,
    inputSchema: schema({
      id,
      coverMediaId: nullableString,
      galleryMediaIds: { type: "array", items: { type: "string" }, maxItems: MAX_PRODUCT_GALLERY_MEDIA },
    }, ["id", "coverMediaId", "galleryMediaIds"]),
  },
  {
    name: "write_product_vehicle_update",
    actionType: "product.vehicle.update",
    english: "Edit a vehicle catalogue model only. No VIN, serial unit, plate, price, document or cost changes.",
    destructive: false,
    inputSchema: schema({
      id, name, sku: content.sku, isSellable: content.isSellable, publishStatus: content.publishStatus,
      shortDescription: content.shortDescription, longDescription: content.longDescription,
      taxSalePercent: { type: "number", minimum: 0, maximum: 100 },
      taxPurchasePercent: { type: "number", minimum: 0, maximum: 100 },
    }, ["id"]),
  },
  {
    name: "write_product_vehicle_media",
    actionType: "product.vehicle.media",
    english: "Replace the cover and ordered gallery on a vehicle model. Does not alter vehicle documents.",
    destructive: true,
    inputSchema: schema({
      id,
      coverMediaId: nullableString,
      galleryMediaIds: { type: "array", items: { type: "string" }, maxItems: MAX_PRODUCT_GALLERY_MEDIA },
    }, ["id", "coverMediaId", "galleryMediaIds"]),
  },
  {
    name: "write_product_menu_update",
    actionType: "product.menu.update",
    english: "Patch menu item name, description, image or active status; never price.",
    destructive: false,
    inputSchema: schema({ id, name, sku: content.sku, description: { type: "string" }, isActive: { type: "boolean" }, imageMediaId: nullableString }, ["id"]),
  },
  {
    name: "write_product_service_create",
    actionType: "product.service.create",
    english: "Create a service, package or retainer template without stock or shipping.",
    destructive: false,
    inputSchema: schema(service, ["name", "kind", "isActive"]),
  },
  {
    name: "write_product_service_update",
    actionType: "product.service.update",
    english: "Replace a service template. Use get_product first and preserve fields not requested for change.",
    destructive: false,
    inputSchema: schema({ id, ...service }, ["id", ...Object.keys(service)]),
  },
] as const;
