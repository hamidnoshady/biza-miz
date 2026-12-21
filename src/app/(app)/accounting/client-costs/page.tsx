import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { ClientCostsSection } from "@/app/(app)/accounting/client-costs-section";
import { PERMISSIONS } from "@/lib/permissions";

export default async function ClientCostsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive || !member.permissions.has(PERMISSIONS.ledgerView)) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "advertising_agency");

  const canRecord = member.permissions.has(PERMISSIONS.financeExpensesManage);
  const canRecharge = canRecord && member.permissions.has(PERMISSIONS.ordersCreate);

  return (
    <ClientCostsSection
      canChooseVendor={member.permissions.has(PERMISSIONS.partiesView)}
      canSettle={member.permissions.has(PERMISSIONS.financePayablesManage)}
      canRecord={canRecord}
      canRecharge={canRecharge}
      canSetPolicy={canRecord}
    />
  );
}
