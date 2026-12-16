import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { requireFeatureForPage } from "@/lib/features";
import {
  getBusinessIndustry,
  requireModuleForPage,
} from "@/lib/industry-guard";
import { hasModule } from "@/lib/industry-profile";
import {
  inventoryModuleForWorkspace,
  inventoryWorkspaceModel,
} from "@/lib/inventory-workspace";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import { InventoryManager } from "@/app/dashboard/inventory/inventory-manager";

/**
 * The single inventory door for every industry.
 *
 * Hospitality and retail have different stock records (`inventory_items` and
 * `items`) and posting safeguards, so the appropriate data adapter remains in
 * place. They no longer have competing user-facing URLs or sidebar entries:
 * every business opens this canonical inventory workspace.
 *
 * The workspace renders inside its own full-bleed V20 shell (`InventoryV20Shell`
 * in `WorkspaceShell`) — no `PageShell` and no global V18 chrome. The help
 * control is passed into the workspace's command header.
 */
export default async function InventoryPage() {
  const session = await getSession();
  if (!session) redirect("/login");

  const [industry, member] = await Promise.all([
    getBusinessIndustry(session.businessId),
    memberAccessFor(session),
  ]);
  if (!member?.isActive || !member.permissions.has("inventory.view")) redirect("/dashboard");
  const model = inventoryWorkspaceModel(
    Boolean(industry && hasModule(industry, "inventory")),
  );
  await requireModuleForPage(
    session.businessId,
    inventoryModuleForWorkspace(model),
  );
  if (model === "food-service")
    await requireFeatureForPage(session.businessId, "inventory");

  return (
    <InventoryManager
      role={member?.role ?? session.role}
      model={model}
      permissions={member ? [...member.permissions] : undefined}
      industry={industry ?? undefined}
      helpAction={<KnowledgeHelpButton section="inventory" />}
    />
  );
}
