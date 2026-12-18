import { ProductAddSection } from "@/app/dashboard/products/product-add-section";
import { requireProductWorkspace } from "@/app/dashboard/products/workspace-context";

/** «افزودن محصول» — the V20 full-bleed Product studio for ALL business types. */
export default async function ProductAddPage() {
  const { draftScope, industry, apiBase } = await requireProductWorkspace({ edit: true });
  // The approved V20 studio draws its own command header, cockpit, panel and
  // side rail inside the full-bleed Products V20 shell (WorkspaceShell), so
  // the page renders the studio directly with no PageShell/PageHeader wrapper.
  return <ProductAddSection draftScope={draftScope} industry={industry} apiBase={apiBase} />;
}
