import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { requireIndustryForApi } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { setWatchModelSalePrice } from "@/lib/watch-model-price-service";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Updates one watch model's shelf sale price (Rial) and records immutable price history. */
export const PATCH = withTenantScope(
  async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
    const { session, error } = await requirePermission(PERMISSIONS.inventoryAdjust);
    if (error) return error;
    const industryError = await requireIndustryForApi(session, "watch");
    if (industryError) return industryError;

    const { id } = await context.params;
    if (!UUID_RE.test(id)) {
      return NextResponse.json({ error: "item_not_found" }, { status: 404 });
    }

    let body: { salePrice?: number; reason?: string | null };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "bad_request" }, { status: 400 });
    }

    const salePrice = Number(body.salePrice);
    if (!Number.isSafeInteger(salePrice) || salePrice <= 0) {
      return NextResponse.json(
        { error: "invalid_price", message: "قیمت فروش باید عدد صحیح و بیشتر از صفر باشد." },
        { status: 400 },
      );
    }

    const location = await resolveActiveLocation(session);
    if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

    const reason =
      typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 200) : null;

    try {
      const result = await setWatchModelSalePrice({
        businessId: session.businessId,
        locationId: location.id,
        itemId: id,
        salePrice,
        actorId: session.sub,
        source: "manual",
        reason,
      });
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === "item_not_found") {
        return NextResponse.json({ error: "item_not_found" }, { status: 404 });
      }
      return NextResponse.json({ error: "validation_failed", message: msg }, { status: 400 });
    }
  },
);
