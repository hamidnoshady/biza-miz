import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { FashionProductionManager } from "@/app/dashboard/production/fashion-production-manager";

export default async function ProductionOrdersPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "fashion_apparel");
  if (!member.permissions.has(PERMISSIONS.inventoryView)) redirect("/dashboard");

  return (
    <FashionProductionManager
      permissions={{
        canAdjust: member.permissions.has(PERMISSIONS.inventoryAdjust),
        canWriteOff: member.permissions.has(PERMISSIONS.ledgerApprove),
      }}
    />
  );
}
