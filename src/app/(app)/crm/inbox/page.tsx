import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { CrmSection } from "../crm-section";
import { canViewCrmSection, crmFallbackHref } from "../crm-routes";

/** CRM → صندوق گفتگو. The conversation and order-intake workspace (issue #1087). */
export default async function CrmInboxPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewCrmSection(permissions, "inbox")) redirect(crmFallbackHref(permissions));

  return <CrmSection section="inbox" role={access?.role ?? session.role} permissions={[...permissions]} />;
}
