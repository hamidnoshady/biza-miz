import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { isServiceInvoiceIndustry } from "@/lib/service-invoice";
import { resolveActiveLocation } from "@/lib/setup-state";
import { InfoIcon } from "lucide-react";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { NonStockCatalogue } from "@/app/dashboard/products/non-stock-catalogue";
import { V18PageHeader } from "@/app/dashboard/v18/v18-page";
import { AutomotiveCatalogue } from "@/app/dashboard/products/automotive-catalogue";
import { SpecialistCatalogue } from "@/app/dashboard/products/specialist-catalogue";
import { ProductsListSection } from "@/app/dashboard/products/products-list-section";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { specialistCatalogueForPage, requireProductWorkspace } from "@/app/dashboard/products/workspace-context";

/**
 * «لیست محصولات» — the shared Accounting catalogue board across every
 * supported trade. A café reads its canonical POS menu, a service business
 * reads its branch-local templates, and neither enters the inventory guard.
 */
export default async function ProductsListPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const industry = await getBusinessIndustry(session.businessId);
  if (industry === "food_service" || (industry && isServiceInvoiceIndustry(industry))) {
    const menu = industry === "food_service";
    await requireModuleForPage(session.businessId, menu ? "menu" : "pos");
    const access = await memberAccessFor(session);
    if (!access?.isActive || !access.permissions.has(menu ? PERMISSIONS.menuView : PERMISSIONS.ordersView)) {
      redirect("/accounting/overview");
    }
    const location = await resolveActiveLocation(session);
    if (!location) {
      return (
        <div className="v18-surface-root">
          <div className="v18-page-content">
            <V18PageHeader title="محصولات" />
            <div className="v18-alert" role="status">
              <span className="v18-alert-icon" aria-hidden="true">
                <InfoIcon size={16} />
              </span>
              <div className="v18-alert-copy">
                <strong>شعبهٔ فعال انتخاب نشده</strong>
                <div>برای مشاهدهٔ فهرست، ابتدا یک شعبهٔ فعال انتخاب کنید.</div>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return (
      <NonStockCatalogue
        mode={menu ? "menu" : "service"}
        locationId={location.id}
        locationName={location.name}
        canEdit={access.permissions.has(menu ? PERMISSIONS.menuEdit : PERMISSIONS.ordersCreate)}
      />
    );
  }
  const specialist = await specialistCatalogueForPage();
  if (specialist?.industry === "automotive") {
    return (
      <AutomotiveCatalogue
        canCreate={specialist.canEdit}
        canEditProduct={specialist.canEditMeta}
        canSeeCost={specialist.canSeeCost}
        locationName={specialist.locationName}
        helpSlot={<KnowledgeHelpButton section="automotive" showLabel className="v18-btn is-sm" />}
      />
    );
  }
  if (specialist) {
    return (
      <SpecialistCatalogue
        industry={specialist.industry}
        canEdit={specialist.canEdit}
        canEditProduct={specialist.canEditMeta}
        canSeeCost={specialist.canSeeCost}
        locationName={specialist.locationName}
        helpSlot={<KnowledgeHelpButton section={specialist.industry} showLabel className="v18-btn is-sm" />}
      />
    );
  }
  const {
    apiBase,
    canEdit,
    canImport,
    canEditMeta,
    canManageStore,
    canSeeCost,
    canViewIntegrations,
    locationName,
  } = await requireProductWorkspace();
  return (
    <ProductsListSection
      apiBase={apiBase}
      canEditStock={canEdit}
      canEditMeta={canEditMeta}
      canManageStore={canManageStore}
      canImport={canImport}
      canViewIntegrations={canViewIntegrations}
      canSeeCost={canSeeCost}
      locationName={locationName}
      helpSlot={<KnowledgeHelpButton section="pos" showLabel className="v18-btn is-sm" />}
    />
  );
}
