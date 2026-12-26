import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { CrmSection } from "../crm-section";
import { canViewCrmSection, crmFallbackHref } from "../crm-routes";

/**
 * `/crm/overview` — the CRM app's home (میز کار ارتباط با مشتری).
 *
 * A real route, never a rewrite of `/dashboard/crm`, and it does not redirect
 * onward: `/crm/overview` → `/crm/overview/overview` is precisely the loop the
 * old rewrite table could produce.
 *
 * Owner/manager only: the dashboard aggregates the whole customer base's spend,
 * the pipeline's expected value and consent coverage. A cashier who lands here
 * from a bookmark is sent to the directory rather than out of the app.
 *
 * The page's V18 shell (canonical two-row command header, KPI tiles, panels,
 * featured playbooks, skeletons) is owned by `overview-section.tsx` inside
 * `.v18-surface-root`; `crm-app-shell.tsx` renders no legacy header above this
 * route, so the migrated home carries exactly one `<h1>`. This file stays a
 * pure gate: session, section permission, then the section screen.
 */
export default async function CrmOverviewPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewCrmSection(permissions, "overview")) redirect(crmFallbackHref(permissions));

  return <CrmSection section="overview" role={access?.role ?? session.role} permissions={[...permissions]} />;
}
