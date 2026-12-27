import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { productItemEditPermission } from "@/lib/product-item-edit";
import { isServiceInvoiceIndustry } from "@/lib/service-invoice";
import { ServiceTemplateDetailPage } from "@/app/dashboard/products/service-template-pages";
import { MenuProductEditor } from "../new/menu-product-editor";
import { ProductEditor } from "./product-editor";

/** Catalogue IDs are item IDs (including the vehicle's model, never its serial).
 * Menu IDs belong to the separate, branch-scoped POS catalogue. */
export default async function ProductEditPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  if (!access?.isActive) redirect("/accounting");
  const industry = await getBusinessIndustry(session.businessId);
  const { id } = await params;
  const scope = `${session.businessId}:${session.activeLocationId ?? session.locationId}:${id}`;
  if (industry && isServiceInvoiceIndustry(industry)) return <ServiceTemplateDetailPage id={id} />;
  if (industry === "food_service") {
    await requireModuleForPage(session.businessId, "menu");
    if (!access.permissions.has(PERMISSIONS.menuView)) redirect("/accounting");
    return <MenuProductEditor key={scope} id={id} canEdit={access.permissions.has(PERMISSIONS.menuEdit)} />;
  }
  const permission = productItemEditPermission(industry);
  if (!industry || !permission || !access.permissions.has(permission)) redirect("/accounting/products");
  return <ProductEditor key={scope} id={id} industry={industry} />;
}
