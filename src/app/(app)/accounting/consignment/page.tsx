import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { ConsignmentManager } from "@/app/dashboard/consignment/consignment-manager";

export default async function ConsignmentPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "fashion_apparel");
  if (!member.permissions.has(PERMISSIONS.inventoryView)) redirect("/dashboard");
  const canEdit = member.permissions.has(PERMISSIONS.inventoryAdjust);

  return <ConsignmentManager canEdit={canEdit} canSettle={canEdit && member.permissions.has(PERMISSIONS.ledgerPost)} />;
}
