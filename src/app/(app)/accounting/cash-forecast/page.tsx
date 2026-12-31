import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { effectiveFeatures } from "@/lib/features";
import { memberAccessFor } from "@/lib/member-access";
import { accountingFallbackHref } from "../accounting-routes";
import { canOpenLedger, canViewAccountingSection } from "../accounting-nav";
import { AccountingStaffOverview } from "../accounting-staff-overview";
import { PERMISSIONS } from "@/lib/permissions";
import { Forecast } from "./forecast";

export default async function CashForecastPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const member = await memberAccessFor(session);
  if (!member) redirect("/accounting");
  const permissions = member.permissions;
  if (canOpenLedger(permissions)) {
    if (!canViewAccountingSection(permissions, "dashboard")) redirect(accountingFallbackHref());
    const features = await effectiveFeatures(session.businessId);
    if (features.ledger ?? true) return <Forecast canEdit={permissions.has(PERMISSIONS.ledgerPost)} />;
  }
  return <AccountingStaffOverview businessId={session.businessId} member={member} />;
}
