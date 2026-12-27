import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { WatchV20Workspace } from "@/app/dashboard/watch/v20/watch-v20";

export default async function WatchPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive || !member.permissions.has("inventory.view")) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "watch");

  const canImportExcel =
    member.permissions.has("data.import") && member.permissions.has("inventory.adjust");

  return <WatchV20Workspace canImportExcel={canImportExcel} canEditProduct={member.permissions.has("menu.edit")} />;
}
