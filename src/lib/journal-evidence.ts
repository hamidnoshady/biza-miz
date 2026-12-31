import { isUuid } from "./uuid";

export type EvidenceTarget = "draft" | "entry" | "rejection";
export type EvidenceScope = {
  businessId: string;
  actorId: string;
  locationIds: readonly string[];
  canViewLedger: boolean;
  canViewMedia: boolean;
  canPropose: boolean;
  canApprove: boolean;
};
export type EvidenceInput = { assetId: string; title?: string };
export const EVIDENCE_LIMIT = 30;

export class EvidenceError extends Error {
  constructor(code: string, readonly status = 400) {
    super(code);
  }
}

export function parseEvidence(value: unknown): EvidenceInput[] {
  if (!Array.isArray(value) || !value.length || value.length > EVIDENCE_LIMIT) {
    throw new EvidenceError("invalid_evidence");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== "object" || !("assetId" in item) || !isUuid(item.assetId)) {
      throw new EvidenceError("invalid_evidence");
    }
    const assetId = item.assetId.toLowerCase();
    if (seen.has(assetId)) throw new EvidenceError("duplicate_evidence", 409);
    seen.add(assetId);
    if (!("title" in item)) return { assetId };
    if (typeof item.title !== "string" || !item.title.trim() || item.title.length > 200 || item.title.includes("\0")) {
      throw new EvidenceError("invalid_evidence_title");
    }
    return { assetId, title: item.title.trim() };
  });
}

export function evidenceReason(reason: unknown): string {
  if (typeof reason !== "string" || !reason.trim() || reason.length > 500 || reason.includes("\0")) {
    throw new EvidenceError("evidence_reason_required");
  }
  return reason.trim();
}

export function authorizeEvidence(
  scope: EvidenceScope, target: EvidenceTarget, locationId: string | null, author: string | null,
  action: "read" | "add" | "remove",
) {
  if (!scope.canViewLedger || !scope.canViewMedia) throw new EvidenceError("forbidden", 403);
  // A missing or retired branch must not become a tenant-wide fallback.
  if (!locationId || !scope.locationIds.includes(locationId)) throw new EvidenceError("document_not_found", 404);
  if (target !== "entry" && scope.actorId !== author && !scope.canApprove) throw new EvidenceError("forbidden", 403);
  if (action === "read") return;
  if (target === "draft" && scope.canPropose && scope.actorId === author) return;
  if (target === "entry" && action === "add" && scope.canApprove) return;
  throw new EvidenceError("forbidden", 403);
}
