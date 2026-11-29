import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { PageHeader } from "@/app/dashboard/page-chrome";
import { canViewCrmSection, crmFallbackHref } from "../crm-routes";
import { PlaybookGallery } from "../../playbooks/playbook-library";

/**
 * `/crm/templates` — the CRM's full ready-to-run playbook gallery (issue
 * #1590, inherited #1012). A real route under the CRM app; the app layout
 * supplies the shell/nav, and the page gate is the same `crm.view` the API
 * re-checks. Deep links (`?template=<key>`) and Back/Forward work.
 */
export default async function CrmTemplatesPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewCrmSection(permissions, "overview")) redirect(crmFallbackHref(permissions));

  return (
    <div className="space-y-4">
      <PageHeader
        title="قالب‌های آماده CRM"
        description="کارهای آماده برای پیگیری، پرونده مشتری و فروش. هر قالب فقط وقتی دکمه اجرا دارد که مجوز و پیش‌نیازهایش کامل باشد."
      />
      <PlaybookGallery app="crm" />
    </div>
  );
}
