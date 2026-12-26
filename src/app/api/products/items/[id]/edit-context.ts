import { NextResponse } from "next/server";
import { requireMember, requirePermission } from "@/lib/auth";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { resolveActiveLocation } from "@/lib/setup-state";
import { productItemEditPermission, PRODUCT_ITEM_UUID } from "@/lib/product-item-edit";
import type { ProductItemEditScope } from "@/lib/product-item-edit-service";

export type ProductItemRouteContext = { params: Promise<{ id: string }> };

export async function productItemEditContext(context: ProductItemRouteContext): Promise<
  { error: NextResponse } | { id: string; scope: ProductItemEditScope }
> {
  const member = await requireMember();
  if (member.error) return { error: member.error } as const;
  const industry = await getBusinessIndustry(member.session.businessId);
  const permission = productItemEditPermission(industry);
  if (!industry || !permission) {
    return { error: NextResponse.json({ error: "industry_mismatch" }, { status: 403 }) } as const;
  }
  const { session, error } = await requirePermission(permission);
  if (error) return { error } as const;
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
