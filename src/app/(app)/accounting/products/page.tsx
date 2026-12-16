import { AutomotiveCatalogue } from "@/app/dashboard/products/automotive-catalogue";
import { SpecialistCatalogue } from "@/app/dashboard/products/specialist-catalogue";
import { ProductsListSection } from "@/app/dashboard/products/products-list-section";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { specialistCatalogueForPage, requireProductWorkspace } from "@/app/dashboard/products/workspace-context";

/**
 * «لیست محصولات» — the shared Accounting catalogue board across every
 * supported trade: café menu lives at `/accounting/menu`, and this route
 * projects each trade's native read API into the same header, KPI strip,
 * list toolbar, four-column table, mobile cards and left-edge drawer.
 */
export default async function ProductsListPage() {
  const specialist = await specialistCatalogueForPage();
  if (specialist?.industry === "automotive") {
    return (
      <AutomotiveCatalogue
        canCreate={specialist.canEdit}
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
