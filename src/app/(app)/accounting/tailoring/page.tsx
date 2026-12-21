import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { PERMISSIONS } from "@/lib/permissions";
import { TailoringManager } from "@/app/dashboard/tailoring/tailoring-manager";

export default async function TailoringPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "fashion_apparel");
  const has = (permission: (typeof PERMISSIONS)[keyof typeof PERMISSIONS]) => member.permissions.has(permission);
  const canManage = has(PERMISSIONS.tailoringManage);
  const canMeasure = has(PERMISSIONS.tailoringMeasurements);
  if (!canManage && !canMeasure) redirect("/dashboard");

  return (
    <TailoringManager
      permissions={{
        canManage,
        canMeasure,
        canExport: canMeasure && has(PERMISSIONS.crmExport),
        canErase: canMeasure && has(PERMISSIONS.crmDelete),
        canRetention: canMeasure && has(PERMISSIONS.settingsManage),
        canViewOrders: has(PERMISSIONS.ordersView),
      }}
    />
  );
}
