import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { accountingProductsHref } from "@/lib/app-routes";
import { getBusinessIndustry } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { isServiceTemplateId } from "@/lib/product-service-template-input";
import { getServiceTemplate } from "@/lib/product-service-templates";
import { isServiceInvoiceIndustry } from "@/lib/service-invoice";
import { resolveActiveLocation } from "@/lib/setup-state";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader, PageShell } from "../page-chrome";
import { InfoBox } from "../ui";
import { ServiceTemplateForm } from "./service-template-form";

async function requireServiceTemplatePageAccess(write = false) {
  const session = await getSession();
  if (!session) redirect("/login");
  const industry = await getBusinessIndustry(session.businessId);
  if (!industry || !isServiceInvoiceIndustry(industry)) notFound();
  const access = await memberAccessFor(session);
  if (!access?.isActive || !access.permissions.has(PERMISSIONS.ordersView)) redirect("/accounting/overview");
  const canEdit = access.permissions.has(PERMISSIONS.ordersCreate);
  if (write && !canEdit) redirect(accountingProductsHref());
  return { session, canEdit, location: await resolveActiveLocation(session) };
}

function MissingBranch() {
  return (
    <PageShell>
      <PageHeader title="الگوی خدمت" actions={<Link className={buttonVariants({ variant: "outline" })} href={accountingProductsHref()}>بازگشت به فهرست</Link>} />
      <InfoBox>برای دسترسی به الگوهای خدمت، ابتدا یک شعبهٔ فعال انتخاب کنید.</InfoBox>
    </PageShell>
  );
}

export async function ServiceTemplateCreatePage() {
  const { location } = await requireServiceTemplatePageAccess(true);
  if (!location) return <MissingBranch />;
  return <ServiceTemplateForm key={location.id} locationId={location.id} locationName={location.name} canEdit />;
}

export async function ServiceTemplateDetailPage({ id }: { id: string }) {
  const { session, canEdit, location } = await requireServiceTemplatePageAccess();
  if (!location) return <MissingBranch />;
  if (!isServiceTemplateId(id)) notFound();
  const template = await getServiceTemplate({ businessId: session.businessId, locationId: location.id }, id);
  if (!template) notFound();
  return (
    <ServiceTemplateForm
      key={`${location.id}:${template.id}`}
      locationId={location.id}
      locationName={location.name}
      canEdit={canEdit}
      template={template}
    />
  );
}
