import { NextRequest, NextResponse } from "next/server";
import { requireAnyPermission, withTenantScope } from "@/lib/auth";
import { barcodeEntryError, normalizeBarcode } from "@/lib/barcode";
import { BarcodeConflictError } from "@/lib/item-barcodes-service";
import type { ItemMetaPatch } from "@/lib/items-service";
import { PRODUCT_ITEM_UUID } from "@/lib/product-item-edit";
import { PERMISSIONS } from "@/lib/permissions";
import { patchProductItem, type ProductVariantPatch } from "@/lib/product-item-edit-service";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";
import {
  isProductPublishStatus,
  normalizeProductDescription,
  PRODUCT_LONG_DESCRIPTION_MAX,
  PRODUCT_SHORT_DESCRIPTION_MAX,
} from "@/lib/product-content";
import { EMBEDDED_MEDIA_MESSAGE, findEmbeddedMedia } from "@/lib/embedded-media-guard";
import { readBoundedJson } from "@/lib/product-attributes";
import { productItemEditContext, type ProductItemRouteContext } from "../edit-context";

const textFields = [["sku", 100], ["barcode", 256], ["unit", 50], ["subUnit", 50], ["storageLocation", 200]] as const;
const numericFields = ["conversionFactor", "minOrderQty", "reorderReminderQty", "leadTimeDays", "taxSalePercent", "taxPurchasePercent"] as const;
const retailOnlyFields = ["barcode", "unit", "subUnit", "storageLocation", "conversionFactor", "minOrderQty", "reorderReminderQty", "leadTimeDays", "arrivalDate", "isActive", "variants"];

const invalid = (error: string, field?: string) => NextResponse.json({ error, field }, { status: 400 });
const embedded = (field: string) => NextResponse.json({ error: "embedded_media", field, message: EMBEDDED_MEDIA_MESSAGE }, { status: 400 });

/** Writes catalogue metadata only; price, stock and physical specialist records stay on their native audited paths. */
export const PATCH = withTenantScope(async (request: NextRequest, context: ProductItemRouteContext) => {
  const { session, membership, error } = await requireAnyPermission(PERMISSIONS.menuEdit, PERMISSIONS.vehiclesEdit);
  if (error) return error;
  const access = await productItemEditContext(context, session, membership);
  if ("error" in access) return access.error;
  const expectedLocation = request.headers.get("x-product-location-id");
  if (expectedLocation !== null && expectedLocation !== access.scope.locationId) {
    return NextResponse.json({ error: "branch_changed" }, { status: 409 });
  }
  const json = await readBoundedJson(request, 128 * 1024);
  if (!json.ok) {
    return NextResponse.json({ error: json.error }, { status: json.error === "payload_too_large" ? 413 : 400 });
  }
  const input: unknown = json.value;
  if (typeof input !== "object" || !input || Array.isArray(input)) return invalid("bad_request");
  const body = input as Record<string, unknown>;
  const patch: ItemMetaPatch = {};
  if (!isProductWorkspaceIndustry(access.scope.industry)) {
    const field = retailOnlyFields.find((key) => body[key] !== undefined);
    if (field) return invalid("unsupported_field", field);
  }

  if (body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim()) return invalid("missing_fields");
    if (findEmbeddedMedia(body.name)) return embedded("name");
    patch.name = body.name.trim();
    if (patch.name.length > 200) return invalid("text_too_long", "name");
  }
  for (const [key, max] of textFields) {
    const value = body[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== "string") return invalid("bad_request", key);
    if (findEmbeddedMedia(value)) return embedded(key);
    const trimmed = value?.trim() || null;
    if (trimmed && trimmed.length > max) return invalid("text_too_long", key);
    patch[key] = trimmed;
  }
  if (patch.barcode) {
    patch.barcode = normalizeBarcode(patch.barcode);
    const message = barcodeEntryError(patch.barcode);
    if (message) return NextResponse.json({ error: "invalid_barcode", field: "barcode", message }, { status: 400 });
  }

  for (const key of ["isSellable", "isActive"] as const) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== "boolean") return invalid("bad_request", key);
    patch[key] = body[key];
  }
  if (body.imageMediaId !== undefined) {
    const id = body.imageMediaId;
    if (id !== null && (typeof id !== "string" || !PRODUCT_ITEM_UUID.test(id))) return invalid("invalid_media_asset", "imageMediaId");
    patch.imageMediaId = id === null ? null : id.toLowerCase();
  }
  if (body.publishStatus !== undefined) {
    if (!isProductPublishStatus(body.publishStatus)) return invalid("invalid_publish_status");
    patch.publishStatus = body.publishStatus;
  }
  for (const [key, max] of [
    ["shortDescription", PRODUCT_SHORT_DESCRIPTION_MAX],
    ["longDescription", PRODUCT_LONG_DESCRIPTION_MAX],
  ] as const) {
    if (body[key] === undefined) continue;
    const normalized = normalizeProductDescription(body[key], max);
    if (!normalized.ok) {
      return normalized.reason === "embedded_media" ? embedded(key) : invalid(normalized.reason, key);
    }
    patch[key] = normalized.value;
  }

  const arrivalDate = body.arrivalDate;
  if (arrivalDate !== undefined) {
    if (arrivalDate === null || arrivalDate === "") patch.arrivalDate = null;
    else if (typeof arrivalDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(arrivalDate)) {
      const date = new Date(`${arrivalDate}T00:00:00Z`);
      if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== arrivalDate || arrivalDate.startsWith("0000-")) {
        return invalid("invalid_arrival_date");
      }
      patch.arrivalDate = arrivalDate;
    } else return invalid("invalid_arrival_date");
  }

  for (const key of numericFields) {
    const value = body[key];
    if (value === undefined) continue;
    if (value === null || (typeof value === "string" && !value.trim())) {
      patch[key] = null;
      continue;
    }
    if (typeof value !== "number" && typeof value !== "string") return invalid("bad_request", key);
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 ||
        (key === "conversionFactor" && number < 1e-9) ||
        (key === "leadTimeDays" && (!Number.isInteger(number) || number > 2_147_483_647)) ||
        ((key === "taxSalePercent" || key === "taxPurchasePercent") && number > 100) ||
        number >= 1e15) return invalid("bad_request", key);
    patch[key] = number;
  }

  const variants: ProductVariantPatch[] = [];
  if (body.variants !== undefined) {
    if (!Array.isArray(body.variants) || body.variants.length > 100) return invalid("invalid_variants");
    const seen = new Set<string>();
    for (const raw of body.variants as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return invalid("invalid_variants");
      const variant = raw as Record<string, unknown>;
      if (typeof variant.id !== "string" || !PRODUCT_ITEM_UUID.test(variant.id)) return invalid("invalid_variants");
      const id = variant.id.toLowerCase();
      if (seen.has(id)) return invalid("invalid_variants");
      seen.add(id);
      const changes: ProductVariantPatch = { id };
      for (const key of ["sku", "barcode"] as const) {
        const value = variant[key];
        if (value === undefined) continue;
        if (value !== null && typeof value !== "string") return invalid("invalid_variants", key);
        if (findEmbeddedMedia(value)) return embedded(key);
        const trimmed = value?.trim() || null;
        if (trimmed && trimmed.length > (key === "sku" ? 100 : 256)) return invalid("text_too_long", key);
        changes[key] = trimmed;
      }
      if (changes.barcode) {
        changes.barcode = normalizeBarcode(changes.barcode);
        if (barcodeEntryError(changes.barcode)) return invalid("invalid_barcode", "barcode");
      }
      const image = variant.imageMediaId;
      if (image !== undefined) {
        if (image !== null && (typeof image !== "string" || !PRODUCT_ITEM_UUID.test(image))) return invalid("invalid_media_asset", "imageMediaId");
        changes.imageMediaId = image === null ? null : image.toLowerCase();
      }
      if (variant.isActive !== undefined) {
        if (typeof variant.isActive !== "boolean") return invalid("invalid_variants", "isActive");
        changes.isActive = variant.isActive;
      }
      if (Object.keys(changes).length === 1) return invalid("invalid_variants");
      variants.push(changes);
    }
  }
  if (!variants.length && !Object.keys(patch).length) return invalid("missing_fields");

  try {
    const result = await patchProductItem(access.scope, access.id, patch, variants);
    if ("error" in result) {
      return NextResponse.json({ error: result.error }, { status: result.error === "item_not_found" ? 404 : 400 });
    }
    return NextResponse.json({ ok: true, item: result.item, variants: result.variants });
  } catch (error) {
    if (error instanceof BarcodeConflictError) {
      return NextResponse.json({ error: "barcode_conflict", field: "barcode", message: error.message }, { status: 409 });
    }
    throw error;
  }
});
