import type { SessionPayload } from "./auth";
import { accessibleLocationsFor } from "./setup-state";
import { PERMISSIONS } from "./permissions";
import { EvidenceError, type EvidenceScope } from "./journal-evidence";

/** Never trust a location, Workspace entitlement, role or actor from a request body. */
export async function evidenceScope(session: SessionPayload, permissions: ReadonlySet<string>): Promise<EvidenceScope> {
  const canViewLedger = permissions.has(PERMISSIONS.ledgerView);
  const canViewMedia = permissions.has(PERMISSIONS.mediaView);
  if (!canViewLedger || !canViewMedia) throw new EvidenceError("forbidden", 403);
  const { locations } = await accessibleLocationsFor(session);
  return {
    businessId: session.businessId, actorId: session.sub, locationIds: locations.map((l) => l.id),
    canViewLedger, canViewMedia,
    canPropose: permissions.has(PERMISSIONS.ledgerPropose),
    canApprove: permissions.has(PERMISSIONS.ledgerApprove),
  };
}
