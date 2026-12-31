import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { GrowthSection } from "../growth-section";
import { canViewGrowthSection, growthFallbackHref } from "../growth-routes";

/**
 * `/growth/overview` — the Growth & Marketing app's home (میز کار رشد).
 *
 * A real route, so it is never a rewrite of an older path and never redirects
 * onward to `/growth/overview/overview`.
 *
 * Owner/manager only: the dashboard aggregates commission (compensation) data,
 * the same reason the ledger's payroll tab is not for a manager. A cashier or
 * an accountant who lands here from a bookmark is sent to the first surface
 * they may open, inside the app rather than out of it.
 *
 * The page's V18 shell (canonical two-row command header, KPI tiles, panels,
 * featured playbooks, skeletons) is owned by `overview-section.tsx` inside
 * `.v18-surface-root`; `growth-app-shell.tsx` renders no legacy header above
 * this route, so the migrated home carries exactly one `<h1>`. This file
 * stays a pure gate: session, section permission, then the section screen.
 */
export default async function GrowthOverviewPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set();
  if (!canViewGrowthSection(permissions, "overview")) redirect(growthFallbackHref(permissions));

  return <GrowthSection section="overview" permissions={[...permissions]} />;
}
