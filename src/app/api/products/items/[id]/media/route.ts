import { NextRequest, NextResponse } from "next/server";
import { requireAnyPermission, withTenantScope } from "@/lib/auth";
import { PRODUCT_ITEM_UUID } from "@/lib/product-item-edit";
import { PERMISSIONS } from "@/lib/permissions";
import { replaceProductItemMedia } from "@/lib/product-item-edit-service";
import { MAX_PRODUCT_GALLERY_MEDIA } from "@/lib/product-input";
import { readBoundedJson } from "@/lib/product-attributes";
import { productItemEditContext, type ProductItemRouteContext } from "../edit-context";

const isMediaId = (value: unknown): value is string => typeof value === "string" && PRODUCT_ITEM_UUID.test(value);

/** Replaces both the cover and the ordered gallery, or leaves both unchanged. */
export const PUT = withTenantScope(async (request: NextRequest, context: ProductItemRouteContext) => {
  const { session, membership, error } = await requireAnyPermission(PERMISSIONS.menuEdit, PERMISSIONS.vehiclesEdit);
  if (error) return error;
  const access = await productItemEditContext(context, session, membership);
  if ("error" in access) return access.error;
  const expectedLocation = request.headers.get("x-product-location-id");
  if (expectedLocation !== null && expectedLocation !== access.scope.locationId) {
    return NextResponse.json({ error: "branch_changed" }, { status: 409 });
  }
  const json = await readBoundedJson(request, 16 * 1024);
  if (!json.ok) {
    return NextResponse.json({ error: json.error }, { status: json.error === "payload_too_large" ? 413 : 400 });
  }
  const body: unknown = json.value;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { coverMediaId, galleryMediaIds } = body as Record<string, unknown>;
  if ((coverMediaId !== null && !isMediaId(coverMediaId)) || !Array.isArray(galleryMediaIds) ||
      galleryMediaIds.length > MAX_PRODUCT_GALLERY_MEDIA || !galleryMediaIds.every(isMediaId)) {
    return NextResponse.json({ error: "invalid_media_asset" }, { status: 400 });
  }
  const result = await replaceProductItemMedia(
    access.scope, access.id, coverMediaId?.toLowerCase() ?? null,
    [...new Set(galleryMediaIds.map((id) => id.toLowerCase()))],
  );
  if ("error" in result) {
    return NextResponse.json({ error: result.error }, { status: result.error === "item_not_found" ? 404 : 400 });
  }
  return NextResponse.json({ ok: true, ...result });
});
