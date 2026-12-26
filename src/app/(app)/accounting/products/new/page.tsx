import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { isServiceInvoiceIndustry } from "@/lib/service-invoice";
import { ServiceTemplateCreatePage } from "@/app/dashboard/products/service-template-pages";
import { MenuProductEditor } from "./menu-product-editor";
import { ProductAddSection } from "@/app/dashboard/products/product-add-section";
import { requireProductWorkspace, specialistCreateEntry, automotiveCreateEntry } from "@/app/dashboard/products/workspace-context";
import { SpecialistProductCreate } from "@/app/dashboard/products/specialist-product-create";
import { AutomotiveWorkspace } from "@/app/dashboard/automotive/automotive-workspace";

/** «افزودن محصول» — the V20 full-bleed Product studio for ALL business types. */
export default async function ProductAddPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const currentIndustry = await getBusinessIndustry(session.businessId);
  if (currentIndustry && isServiceInvoiceIndustry(currentIndustry)) return <ServiceTemplateCreatePage />;
  if (currentIndustry === "food_service") {
    await requireModuleForPage(session.businessId, "menu");
    const access = await memberAccessFor(session);
    if (!access?.isActive || !access.permissions.has(PERMISSIONS.menuView) || !access.permissions.has(PERMISSIONS.menuEdit)) redirect("/accounting");
    return <MenuProductEditor />;
  }
  if (currentIndustry === "jewelry" || currentIndustry === "watch") {
    const entry = await specialistCreateEntry();
    if (!entry) redirect("/accounting/products");
    return (
      <div className="v18-surface-root">
        <div className="v18-page-content">
          <SpecialistProductCreate key={entry.draftScope} {...entry} />
        </div>
      </div>
    );
  }
  if (currentIndustry === "automotive") {
    if (!(await automotiveCreateEntry())) redirect("/accounting/products");
    return <AutomotiveWorkspace initialSection="acquire" />;
  }
  const { draftScope, industry, apiBase } = await requireProductWorkspace({ edit: true });
  // The approved V20 studio draws its own command header, cockpit, panel and
  // side rail inside the full-bleed Products V20 shell (WorkspaceShell), so
  // the page renders the studio directly with no PageShell/PageHeader wrapper.
  return <ProductAddSection draftScope={draftScope} industry={industry} apiBase={apiBase} />;
}
