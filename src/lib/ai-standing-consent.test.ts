import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_CATALOG, ACTION_TYPES, resolveActionEndpoint } from "./ai";
import { requiresHumanApproval } from "./ai-approval-policy";
import { aiActionPermission } from "./ai-capabilities";
import type { SessionPayload } from "./auth-edge";
import { canActInLocation, type MembershipContext } from "./authorize";
import { query } from "./db";
import { PERMISSIONS } from "./permissions";
import {
  authorizeStandingConsentUse, grantStandingConsent, hasStandingConsent,
  permitsStandingConsent, revokeStandingConsent, standingConsentScope,
} from "./ai-standing-consent";

vi.mock("./db", () => ({ query: vi.fn(), withTenantTransaction: (_businessId: string, run: () => unknown) => run() }));
vi.mock("./authorize", () => ({ canActInLocation: vi.fn() }));
vi.mock("./setup-state", () => ({ resolveActiveLocation: vi.fn() }));

const auditId = "11111111-1111-4111-8111-111111111111";
const payload = { taskId: "22222222-2222-4222-8222-222222222222", status: "done" };
const actor = { businessId: "business-a", actorUserId: "actor-a", locationId: "location-a" };
const claimed = { id: auditId, actorUserId: actor.actorUserId, actionType: "task.status", payload };
const permissions = new Set([PERMISSIONS.workspaceManage]);
const target = { action_type: "task.status", proposal_payload: payload };
const db = vi.mocked(query);
const rows = (...data: Record<string, unknown>[]) => ({ rows: data }) as never;

beforeEach(() => vi.resetAllMocks());

describe("scoped standing consent", () => {
  it("only admits task status with a real task ID and status-only payload", () => {
    expect(permitsStandingConsent("task.status", payload, permissions)).toBe(true);
    expect(resolveActionEndpoint(ACTION_CATALOG["task.status"], payload)).toBe(`/api/workspace/tasks/${payload.taskId}`);
    expect(permitsStandingConsent("task.status", { ...payload, assigneeUserId: "other" }, permissions)).toBe(false);
    expect(permitsStandingConsent("task.status", { ...payload, status: "deleted" }, permissions)).toBe(false);
    expect(permitsStandingConsent("task.status", { ...payload, taskId: "bad" }, permissions)).toBe(false);
  });

  it("hard-rejects gated, other known, and retired or unknown verbs even with domain permission", async () => {
    for (const type of ACTION_TYPES.filter((type) => type !== "task.status")) {
      expect(permitsStandingConsent(type, payload, new Set([aiActionPermission(type) ?? ""])), type).toBe(false);
    }
    const gated = ACTION_TYPES.find(requiresHumanApproval)!;
    db.mockResolvedValueOnce(rows({ ...target, action_type: gated }));
    expect(await grantStandingConsent(actor, auditId, new Set([aiActionPermission(gated) ?? ""]), null)).toBeNull();
    expect(db).toHaveBeenCalledTimes(1);
    expect(await authorizeStandingConsentUse(actor, { ...claimed, actionType: "retired" }, permissions)).toBe(false);
    expect(db).toHaveBeenCalledTimes(1);
  });

  it("denies cross-actor use and an RBAC downgrade before looking for a grant", async () => {
    expect(await authorizeStandingConsentUse(actor, { ...claimed, actorUserId: "actor-b" }, permissions)).toBe(false);
    expect(await authorizeStandingConsentUse(actor, claimed, new Set())).toBe(false);
    expect(db).not.toHaveBeenCalled();
  });

  it("does not fall back to a business-wide grant after losing branch access", async () => {
    const session = { businessId: actor.businessId, sub: actor.actorUserId, activeLocationId: actor.locationId } as SessionPayload;
    const membership = { locationScope: "selected" } as MembershipContext;
    vi.mocked(canActInLocation).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await standingConsentScope(session, membership)).toBeNull();
    expect(await standingConsentScope(session, membership)).toEqual(actor);
    expect(canActInLocation).toHaveBeenCalledWith(membership, actor.locationId);
  });

  it("binds the proposal and grant to the tenant, actor and exact branch", async () => {
    db.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows());
    expect(await hasStandingConsent(actor, auditId, "task.status", permissions)).toBe(false);
    expect(db.mock.calls[0][1]).toEqual([actor.businessId, actor.actorUserId, auditId]);
    expect(db.mock.calls[1][1]).toEqual([actor.businessId, actor.actorUserId, "task.status", actor.locationId]);
    expect(db.mock.calls[1][0]).toContain("location_id IS NULL OR location_id = $4::uuid");
  });

  it("covers another eligible task in the same scope without binding the grant to the first task", async () => {
    const other = { ...payload, taskId: "33333333-3333-4333-8333-333333333333" };
    db.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows({ id: "grant" })).mockResolvedValueOnce(rows());
    expect(await grantStandingConsent(actor, auditId, permissions, null)).toBe("grant");
    db.mockResolvedValueOnce(rows({ ...target, proposal_payload: other })).mockResolvedValueOnce(rows({ id: "grant" }));
    expect(await hasStandingConsent(actor, "44444444-4444-4444-8444-444444444444", "task.status", permissions)).toBe(true);
    expect(db.mock.calls[4][1]).toEqual([actor.businessId, actor.actorUserId, "task.status", actor.locationId]);
  });

  it("rechecks expiry and revocation when authorizing the claimed proposal, not just at preflight", async () => {
    db.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows({ id: "grant" }));
    expect(await hasStandingConsent(actor, auditId, "task.status", permissions)).toBe(true);
    db.mockResolvedValueOnce(rows());
    expect(await authorizeStandingConsentUse(actor, claimed, permissions)).toBe(false);
    expect(db.mock.calls[2][0]).toContain("revoked_at IS NULL");
    expect(db.mock.calls[2][0]).toContain("expires_at > clock_timestamp()");
    expect(db.mock.calls[2][0]).toContain("FOR UPDATE");
    expect(db).toHaveBeenCalledTimes(3);
  });

  it("audits creation, use and exact-actor revocation", async () => {
    db.mockResolvedValueOnce(rows(target)).mockResolvedValueOnce(rows({ id: "grant" })).mockResolvedValueOnce(rows());
    const expiresAt = "2027-01-01T00:00:00.000Z";
    expect(await grantStandingConsent(actor, auditId, permissions, expiresAt)).toBe("grant");
    expect(db.mock.calls[1][1]).toEqual([actor.businessId, actor.actorUserId, "task.status", actor.locationId, expiresAt]);
    expect(db.mock.calls[2][1]).toContain("ai.standing_consent.granted");
    db.mockResolvedValueOnce(rows({ id: "grant" })).mockResolvedValueOnce(rows());
    expect(await authorizeStandingConsentUse(actor, claimed, permissions)).toBe(true);
    expect(db.mock.calls[4][1]).toContain("ai.standing_consent.used");
    db.mockResolvedValueOnce(rows({ id: "grant", action_type: "task.status", location_id: actor.locationId })).mockResolvedValueOnce(rows());
    await revokeStandingConsent(actor, "grant");
    expect(db.mock.calls[5][1]).toEqual([actor.businessId, actor.actorUserId, "grant"]);
    expect(db.mock.calls[6][1]).toContain("ai.standing_consent.revoked");
  });
});
