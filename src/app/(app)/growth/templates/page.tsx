import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { PageHeader } from "@/app/dashboard/page-chrome";
import { canViewGrowthSection, growthFallbackHref } from "../growth-routes";
import { PlaybookGallery } from "../../playbooks/playbook-library";

/**
 * `/growth/templates` — the Growth app's full ready-to-run playbook gallery
 * (issue #1590, inherited #1012). Growth stays the owner of outbound work: the
 * gallery links to canonical campaigns/messaging, never a parallel sender.
 */
export default async function GrowthTemplatesPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewGrowthSection(permissions, "overview")) redirect(growthFallbackHref(permissions));

  return (
    <div className="space-y-4">
      <PageHeader
        title="قالب‌های آماده رشد و بازاریابی"
        description="نتایج کسب‌وکار (فروش بیشتر، بازگشت مشتری، وفاداری) و مسیر اجرای هر قالب؛ ارسال فقط با رضایت، تأیید و کانال پیکربندی‌شده."
      />
      <PlaybookGallery app="growth" />
    </div>
  );
}
