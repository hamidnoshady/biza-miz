import { describe, expect, it } from "vitest";
import { authorizeEvidence, evidenceReason, parseEvidence, type EvidenceScope } from "./journal-evidence";

const scope: EvidenceScope = {
  businessId: "business", locationIds: ["front"], actorId: "author",
  canViewLedger: true, canViewMedia: true, canPropose: true, canApprove: false,
};
const assetId = "aaaaaaaa-1111-2222-3333-123456789012";

describe("journal evidence boundary", () => {
  it("accepts asset IDs and titles only, never user-supplied attribution or URLs", () => {
    expect(parseEvidence([{ assetId, title: "  فاکتور  ", attachedBy: "other", url: "ignored" }]))
      .toEqual([{ assetId, title: "فاکتور" }]);
    for (const bad of [null, [], [{}], [{ assetId: 1 }], [{ assetId, title: " " }], [{ assetId, title: "x".repeat(201) }]]) {
      expect(() => parseEvidence(bad)).toThrow();
    }
    expect(() => parseEvidence([{ assetId }, { assetId: assetId.toUpperCase() }])).toThrow("duplicate_evidence");
  });

  it("rejects missing or blank reasons instead of silently amending the posted record", () => {
    for (const bad of [null, undefined, 2, " ", "x".repeat(501)]) expect(() => evidenceReason(bad)).toThrow();
    expect(evidenceReason("  رسید تکمیلی  ")).toBe("رسید تکمیلی");
  });

  it("denies all actions without both read grants or without branch access", () => {
    for (const action of ["read", "add", "remove"] as const) {
      for (const missing of [{ canViewMedia: false }, { canViewLedger: false }, { locationIds: [] }]) {
        expect(() => authorizeEvidence({ ...scope, ...missing }, "draft", "front", "author", action)).toThrow();
      }
      expect(() => authorizeEvidence(scope, "draft", null, "author", action)).toThrow();
    }
  });

  it("keeps the reviewer read-only on a proposal, and only its proposer may edit", () => {
    const reviewer = { ...scope, actorId: "reviewer", canApprove: true };
    expect(() => authorizeEvidence(reviewer, "draft", "front", "author", "read")).not.toThrow();
    for (const action of ["add", "remove"] as const) {
      expect(() => authorizeEvidence(scope, "draft", "front", "author", action)).not.toThrow();
      expect(() => authorizeEvidence(reviewer, "draft", "front", "author", action)).toThrow();
      expect(() => authorizeEvidence({ ...scope, canPropose: false }, "draft", "front", "author", action)).toThrow();
      expect(() => authorizeEvidence(reviewer, "rejection", "front", "author", action)).toThrow();
    }
    expect(() => authorizeEvidence(scope, "draft", "front", "other", "read")).toThrow();
  });

  it("only permits an approver to append, never remove, on a posted entry", () => {
    const reviewer = { ...scope, canApprove: true, canPropose: false };
    expect(() => authorizeEvidence(scope, "entry", "front", null, "add")).toThrow();
    expect(() => authorizeEvidence(reviewer, "entry", "front", null, "add")).not.toThrow();
    expect(() => authorizeEvidence(reviewer, "entry", "front", null, "remove")).toThrow();
  });
});
