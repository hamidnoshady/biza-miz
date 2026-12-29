import type { AutopilotExecutor, AutopilotExecutionResult } from "./ai-autopilot-executors";
import { aiProductWritePermission, hasUnsupportedProductFields, parseAiProductWriteEnvelope, type AiProductAction } from "./ai-product-actions";
import { aiActionServiceGate } from "./ai-service-activation";
import { withTenantTransaction } from "./db";
import { getBusinessIndustry } from "./industry-guard";
import { BarcodeConflictError } from "./item-barcodes-service";
import { findEmbeddedMediaDeep } from "./embedded-media-guard";
import { normalizeBarcode, barcodeEntryError } from "./barcode";
import type { ItemMetaPatch } from "./items-service";
import {
  isProductPublishStatus,
  normalizeProductDescription,
  PRODUCT_LONG_DESCRIPTION_MAX,
  PRODUCT_SHORT_DESCRIPTION_MAX,
} from "./product-content";
import { memberAccessForUser } from "./member-access";
import { updateMenuItem } from "./menu-service";
import { validateMenuItemPatch } from "./menu-validation";
import { PERMISSIONS } from "./permissions";
import { createProductRecord, ProductAttributeValidationError } from "./product-creation-service";
import { MAX_PRODUCT_GALLERY_MEDIA, parseProductCreateInput } from "./product-input";
import { PRODUCT_ITEM_UUID } from "./product-item-edit";
import { patchProductItem, replaceProductItemMedia } from "./product-item-edit-service";
import { parseServiceTemplateInput } from "./product-service-template-input";
import { createServiceTemplate, updateServiceTemplate } from "./product-service-templates";
import { resolveActiveLocationForUser } from "./setup-state";

const fail = (errorCode: string): AutopilotExecutionResult => ({ ok: false, errorCode, result: { error: errorCode } });
const success = (id: string): AutopilotExecutionResult => ({ ok: true, result: { id } });
const uuid = (value: unknown): value is string => typeof value === "string" && PRODUCT_ITEM_UUID.test(value);

const META_TEXT_FIELDS = [["sku", 100], ["barcode", 256], ["unit", 50], ["subUnit", 50], ["storageLocation", 200]] as const;
const META_NUMERIC_FIELDS = ["conversionFactor", "minOrderQty", "reorderReminderQty", "leadTimeDays", "taxSalePercent", "taxPurchasePercent"] as const;

/** Per-field catalogue PATCH validation; omitted fields stay untouched. */
function parseItemMetaPatch(fields: Record<string, unknown>):
  | { ok: true; patch: ItemMetaPatch }
  | { ok: false; error: string } {
  const patch: Record<string, unknown> = {};
  if (fields.name !== undefined) {
    if (typeof fields.name !== "string" || !fields.name.trim()) return { ok: false, error: "missing_fields" };
    const name = fields.name.trim();
    if (name.length > 200) return { ok: false, error: "text_too_long" };
    patch.name = name;
  }
  for (const [key, max] of META_TEXT_FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== "string") return { ok: false, error: "bad_request" };
    const trimmed = value?.trim() || null;
    if (trimmed && trimmed.length > max) return { ok: false, error: "text_too_long" };
    patch[key] = trimmed;
  }
  if (typeof patch.barcode === "string") {
    const barcode = normalizeBarcode(patch.barcode);
    if (barcodeEntryError(barcode)) return { ok: false, error: "invalid_barcode" };
    patch.barcode = barcode;
  }
  for (const key of ["isSellable", "isActive"] as const) {
    if (fields[key] === undefined) continue;
    if (typeof fields[key] !== "boolean") return { ok: false, error: "bad_request" };
    patch[key] = fields[key];
  }
  if (fields.publishStatus !== undefined) {
    if (!isProductPublishStatus(fields.publishStatus)) return { ok: false, error: "invalid_publish_status" };
    patch.publishStatus = fields.publishStatus;
  }
  for (const [key, max] of [
    ["shortDescription", PRODUCT_SHORT_DESCRIPTION_MAX],
    ["longDescription", PRODUCT_LONG_DESCRIPTION_MAX],
  ] as const) {
    if (fields[key] === undefined) continue;
    const normalized = normalizeProductDescription(fields[key], max);
    if (!normalized.ok) return { ok: false, error: normalized.reason };
    patch[key] = normalized.value;
  }
  if (fields.arrivalDate !== undefined) {
    const value = fields.arrivalDate;
    if (value === null || value === "") patch.arrivalDate = null;
    else if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const date = new Date(`${value}T00:00:00Z`);
      if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value || value.startsWith("0000-")) {
        return { ok: false, error: "invalid_arrival_date" };
      }
      patch.arrivalDate = value;
    } else return { ok: false, error: "invalid_arrival_date" };
  }
  for (const key of META_NUMERIC_FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) {
      patch[key] = null;
      continue;
    }
    if (typeof value !== "number" && typeof value !== "string") return { ok: false, error: "bad_request" };
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 ||
        (key === "conversionFactor" && number < 1e-9) ||
        (key === "leadTimeDays" && (!Number.isInteger(number) || number > 2_147_483_647)) ||
        ((key === "taxSalePercent" || key === "taxPurchasePercent") && number > 100) ||
        number >= 1e15) return { ok: false, error: "bad_request" };
    patch[key] = number;
  }
  return { ok: true, patch: patch as ItemMetaPatch };
}

export function productWrite(action: AiProductAction): AutopilotExecutor {
  return async ({ businessId, authorizedByUserId: userId, payload, operationId }) => {
    const input = parseAiProductWriteEnvelope(action, payload);
    if (!input || !userId) return fail("invalid_payload");
    const { locationId, id, fields } = input;
    if (findEmbeddedMediaDeep(fields)) return fail("embedded_media");
    const industry = await getBusinessIndustry(businessId);
    const required = aiProductWritePermission(action, industry);
    if (!industry || !required) return fail("unsupported_industry");
    const gate = await aiActionServiceGate(businessId, action);
    if (!gate.allowed) return fail(gate.error);
    const member = await memberAccessForUser(businessId, userId, locationId);
    if (!member?.isActive || !member.permissions.has(required) ||
        (action.startsWith("product.service.") && !member.permissions.has(PERMISSIONS.ordersView))) {
      return fail("permission_denied");
    }
    const branch = await resolveActiveLocationForUser(businessId, userId, locationId);
    if (branch?.id !== locationId) return fail("branch_forbidden");
    const scope = { businessId, locationId, userId, industry };

    try {
      switch (action) {
        case "product.item.create": {
          const parsed = parseProductCreateInput(fields);
          if (!parsed.ok) return fail("validation_failed");
          const created = await withTenantTransaction(businessId,
            (client) => createProductRecord(locationId, parsed.data, { businessId, userId }, client),
            { locationId, userId });
          return success(created.item.id);
        }
        case "product.item.update":
        case "product.vehicle.update": {
          if (!id) return fail("invalid_payload");
          const { isActive, ...meta } = fields;
          if ((isActive !== undefined && typeof isActive !== "boolean") ||
              hasUnsupportedProductFields(industry, fields)) {
            return fail("unsupported_field");
          }
          const parsed = parseItemMetaPatch(meta);
          if (!parsed.ok) return fail(parsed.error);
          if (typeof isActive === "boolean") parsed.patch.isActive = isActive;
          if (Object.keys(parsed.patch).length === 0) return fail("missing_fields");
          const updated = await patchProductItem(scope, id, parsed.patch);
          return "error" in updated ? fail(updated.error) : success(id);
        }
        case "product.item.media":
        case "product.vehicle.media": {
          const { coverMediaId, galleryMediaIds } = fields;
          if (!id || (coverMediaId !== null && !uuid(coverMediaId)) || !Array.isArray(galleryMediaIds) ||
              galleryMediaIds.length > MAX_PRODUCT_GALLERY_MEDIA || !galleryMediaIds.every(uuid)) {
            return fail("invalid_media_asset");
          }
          const updated = await replaceProductItemMedia(scope, id, coverMediaId?.toLowerCase() ?? null,
            [...new Set(galleryMediaIds.map((value) => value.toLowerCase()))]);
          return "error" in updated ? fail(updated.error) : success(id);
        }
        case "product.menu.update": {
          if (!id) return fail("invalid_payload");
          const parsed = validateMenuItemPatch(fields);
          if (!parsed.ok) return fail(parsed.error);
          const updated = await updateMenuItem(locationId, id, parsed.value, businessId, {
            changedBy: userId,
            source: "ai",
            sourceRef: operationId ?? null,
          });
          return updated.ok ? success(id) : fail(updated.error);
        }
        case "product.service.create":
        case "product.service.update": {
          const parsed = parseServiceTemplateInput(fields);
          if (!parsed.ok || (action === "product.service.update" &&
              (!Object.hasOwn(fields, "description") || !Object.hasOwn(fields, "priceRial")))) return fail("validation_failed");
          const template = action === "product.service.create"
            ? await createServiceTemplate(scope, parsed.data)
            : id ? await updateServiceTemplate(scope, id, parsed.data) : null;
          return template ? success(template.id) : fail("product_not_found");
        }
      }
    } catch (error) {
      if (error instanceof BarcodeConflictError) return fail("barcode_conflict");
      if (error instanceof ProductAttributeValidationError) return fail("validation_failed");
      throw error;
    }
  };
}
