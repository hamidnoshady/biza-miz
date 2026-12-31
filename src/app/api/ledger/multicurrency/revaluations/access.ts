import type { SessionPayload } from "@/lib/auth";
import { denialResponse, type MembershipContext } from "@/lib/authorize";
import { accessibleLocationsFor } from "@/lib/setup-state";

/** Revaluation includes historical and unassigned balances across the business. */
export async function revaluationScopeError(session: SessionPayload, membership: MembershipContext) {
  // authorize() maps any finite Hybrid allowlist (even one covering every
  // branch) to selected. A site pin likewise remains finite in a one-branch DB.
  if (membership.locationScope === "all") {
    const { locations, businessLocationCount, sitePinned } = await accessibleLocationsFor(session, { includeInactive: true });
    if (!sitePinned && locations.length > 0 && locations.length === businessLocationCount) return null;
  }
  return denialResponse({ ok: false, code: "LOCATION_FORBIDDEN", status: 403 });
}
