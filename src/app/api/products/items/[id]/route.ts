import { NextRequest, NextResponse } from "next/server";
import { withTenantScope } from "@/lib/auth";
import { readProductItemForEdit } from "@/lib/product-item-edit-service";
import { productItemEditContext, type ProductItemRouteContext } from "./edit-context";

/** Edit snapshot: the item, its variant children and the ordered gallery; no cost fields. */
export const GET = withTenantScope(async (_request: NextRequest, context: ProductItemRouteContext) => {
  const access = await productItemEditContext(context);
  if ("error" in access) return access.error;
  const product = await readProductItemForEdit(access.scope, access.id);
  if (!product) return NextResponse.json({ error: "item_not_found" }, { status: 404 });
  return NextResponse.json(product);
});
