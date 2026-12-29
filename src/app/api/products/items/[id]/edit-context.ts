import { NextResponse } from "next/server";
import type { SessionPayload } from "@/lib/auth";
import type { MembershipContext } from "@/lib/authorize";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { productItemEditPermission, PRODUCT_ITEM_UUID } from "@/lib/product-item-edit";
import type { ProductItemEditScope } from "@/lib/product-item-edit-service";

export type ProductItemRouteContext = { params: Promise<{ id: string }> };

export async function productItemEditContext(
  context: ProductItemRouteContext,
  session: SessionPayload,
  membership: MembershipContext,
): Promise<
  { error: NextResponse } | { id: string; scope: ProductItemEditScope }
> {
  const industry = await getBusinessIndustry(session.businessId);
  const permission = productItemEditPermission(industry);
  if (!industry || !permission) {
    return { error: NextResponse.json({ error: "industry_mismatch" }, { status: 403 }) } as const;
  }
  if (!membership.permissions.has(permission)) {
    return {
      error: NextResponse.json(
        { error: "forbidden", code: "MISSING_PERMISSION", permission },
        { status: 403 },
      ),
    } as const;
  }
  const { id } = await context.params;
  if (!PRODUCT_ITEM_UUID.test(id)) {
    return { error: NextResponse.json({ error: "item_not_found" }, { status: 404 }) } as const;
  }
  const location = await resolveActiveLocation(session);
  if (!location) return { error: NextResponse.json({ error: "no_location" }, { status: 409 }) } as const;
  return {
    id,
    scope: { businessId: session.businessId, locationId: location.id, industry, userId: session.sub },
  } as const;
}
