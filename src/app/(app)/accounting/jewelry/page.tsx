import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireIndustryForPage } from "@/lib/industry-guard";
import { JewelryV20Workspace } from "@/app/dashboard/jewelry/v20/jewelry-v20";

export default async function JewelryPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member?.isActive || !member.permissions.has("inventory.view")) redirect("/dashboard");
  await requireIndustryForPage(session.businessId, "jewelry");

  return <JewelryV20Workspace canEditProduct={member.permissions.has("menu.edit")} />;
}
