import { PageHeader, PageShell } from "@/app/dashboard/page-chrome";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { SpecialistAttributes } from "@/app/dashboard/products/specialist-attributes";
import { AttributesSection } from "@/app/dashboard/products/attributes-section";
import { WooAttributeMapping } from "@/app/dashboard/products/woo-attribute-mapping";
import { requireProductWorkspace, specialistCatalogueForPage } from "@/app/dashboard/products/workspace-context";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";

const SPECIALIST_DESCRIPTIONS = {
  jewelry: "نمایش مشخصات وزن، عیار و سنگ‌های ثبت‌شده در سامانهٔ تخصصی طلا و جواهر شعبهٔ فعال؛ این نما فقط‌خواندنی است.",
  watch: "نمایش مشخصات فنی مدل‌های ثبت‌شده در سامانهٔ تخصصی ساعت شعبهٔ فعال؛ این نما فقط‌خواندنی است.",
  automotive: "نمایش مشخصات فنی خودروهای ثبت‌شده در سامانهٔ تخصصی خودرو شعبهٔ فعال؛ این نما فقط‌خواندنی است.",
} as const;

/** «ویژگی محصول» — the attribute master: cards, add and edit. */
export default async function AttributesPage() {
  const specialist = await specialistCatalogueForPage();
  if (specialist) return (
    <PageShell>
      <PageHeader
        title="مشخصات محصولات"
        description={SPECIALIST_DESCRIPTIONS[specialist.industry]}
        actions={<KnowledgeHelpButton section={specialist.industry} />}
      />
      <SpecialistAttributes industry={specialist.industry} />
    </PageShell>
  );
  const { canEdit, canManageStore, industry } = await requireProductWorkspace();
  // Attribute definitions are a variant-workspace concept. For a trade with no
  // variant catalogue (a café, a service business, construction) there is no
  // attribute book and no WooCommerce attribute mapping: the section says so
  // plainly instead of surfacing the shared API's 403 industry_mismatch as a
  // load error, and the store-mapping card is withheld for the same reason.
  const goodsWorkspace = isProductWorkspaceIndustry(industry);
  return (
    <PageShell>
      <PageHeader
        title="ویژگی محصول"
        description={goodsWorkspace
          ? (canEdit
              ? "نمایش و ویرایش ویژگی‌های محصول شعبه — رنگ، برند و هر ویژگی دیگری با مقدارهای مجازش."
              : "نمایش ویژگی‌های محصول شعبه و مقدارهای مجاز؛ این دسترسی فقط‌خواندنی است.")
          : "ویژگی‌های محصول بخشی از فضای کار کالا هستند و برای نوع کسب‌وکار شما تعریف نمی‌شوند."}
        actions={<KnowledgeHelpButton section="pos" />}
      />
      <AttributesSection canEdit={canEdit} industry={industry} />
      {goodsWorkspace && canManageStore ? <WooAttributeMapping /> : null}
    </PageShell>
  );
}
