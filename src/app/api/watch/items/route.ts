import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { requireIndustryForApi } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { listItems } from "@/lib/items-service";
import {
  listWatchAttributes,
  type WatchItemAttributesInput,
} from "@/lib/watch-attributes-service";
import { createWatchModel } from "@/lib/specialist-product-creation";
import { canSeeCatalogueCost } from "@/lib/catalogue-cost-policy";

/** The watch catalogue: one `tracking: 'serial'` item per model; its physical units live under /api/watch/units. */
export const GET = withTenantScope(async () => {
  const { session, membership, error } = await requirePermission(PERMISSIONS.inventoryView);
  if (error) return error;
  const industryError = await requireIndustryForApi(session, "watch");
  if (industryError) return industryError;

  const canSeeCost = canSeeCatalogueCost(membership.permissions);
  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ items: [], canSeeCost });

  // Phase 6 (issue #795): the models list carries the structured
  // attributes, one extra query for the whole catalogue.
  const [items, attributes] = await Promise.all([
    listItems(location.id),
    listWatchAttributes(location.id),
  ]);
  return NextResponse.json({
    canSeeCost,
    items: items
      .filter((i) => i.tracking === "serial")
      .map((i) => ({ ...i, salePrice: i.salePriceRial, attributes: attributes.get(i.id) ?? null })),
  });
});

export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.inventoryAdjust);
  if (error) return error;
  const industryError = await requireIndustryForApi(session, "watch");
  if (industryError) return industryError;

  let body: {
    name?: string;
    expectedLocationId?: string;
    sku?: string | null;
    serviceIntervalMonths?: number | null;
    salePrice?: number | null;
    attributes?: WatchItemAttributesInput | null;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const name = body.name?.trim();
  if (!name) return NextResponse.json({ error: "missing_fields" }, { status: 400 });

  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });
  // A draft opened in another branch must never silently create in the newly
  // selected branch. Existing native clients may omit this optional check.
  if (body.expectedLocationId != null && body.expectedLocationId !== location.id) {
    return NextResponse.json({ error: "location_changed" }, { status: 409 });
  }

  try {
    const item = await createWatchModel({
      businessId: session.businessId,
      locationId: location.id,
      userId: session.sub,
      name,
      sku: body.sku?.trim() || null,
      serviceIntervalMonths: body.serviceIntervalMonths == null ? null : Number(body.serviceIntervalMonths),
      salePrice: body.salePrice == null ? null : Number(body.salePrice),
      attributes: body.attributes ?? null,
    });
    return NextResponse.json({ ok: true, item });
  } catch (err) {
    return NextResponse.json({ error: "validation_failed", message: (err as Error).message }, { status: 400 });
  }
});
