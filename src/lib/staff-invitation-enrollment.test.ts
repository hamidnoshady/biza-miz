import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({
  query: vi.fn(),
  getPool: vi.fn(),
  withTenant: vi.fn(),
  withoutTenantScope: vi.fn(),
  withoutTenantScopeTransaction: vi.fn(),
}));

vi.mock("./team-service", () => {
  class TeamError extends Error {
    status: number;
    constructor(code: string, status = 400) {
      super(code);
      this.status = status;
    }
  }
  return {
    TeamError,
    completeInvitationAcceptance: vi.fn(),
    revokeInvitation: vi.fn(),
    setPin: vi.fn(),
    setPassword: vi.fn(),
    verifyPassword: vi.fn(),
  };
});

import { query, withoutTenantScope } from "./db";
import { TeamError, setPassword, setPin, verifyPassword } from "./team-service";
import {
  completeStaffInviteEnrollment,
  type StaffInviteContinuationMember,
} from "./staff-invitation-service";

const baseMember: StaffInviteContinuationMember = {
  userId: "user-1",
  businessId: "biz-1",
  invitationId: "inv-1",
  businessSlug: "cafe",
  businessSubdomain: "cafe",
  role: "cashier",
  fullName: "علی",
  platformUserId: "pu-1",
  locationId: "loc-1",
  hasPassword: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(query).mockResolvedValue({ rows: [{ has_pin: false }] } as never);
  const db = vi.mocked(withoutTenantScope);
  db.mockImplementation(async (_reason: string, fn: () => unknown) =>
    fn() as never,
  );
});

describe("member-set credential after verified first login — issue #1581", () => {
  it("lets a PIN-role invitee set their own PIN through the canonical credential service", async () => {
    await completeStaffInviteEnrollment(baseMember, {
      pin: "۱۲۳۴",
      pinConfirm: "1234",
    });
    expect(setPin).toHaveBeenCalledWith("biz-1", "user-1", "1234", "user-1", {
      selfService: true,
    });
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("refuses to let a replayed continuation cookie replace an existing PIN", async () => {
    vi.mocked(query).mockResolvedValueOnce({ rows: [{ has_pin: true }] } as never);
    await expect(
      completeStaffInviteEnrollment(baseMember, { pin: "5678", pinConfirm: "5678" }),
    ).rejects.toMatchObject({ message: "already_enrolled" });
    expect(setPin).not.toHaveBeenCalled();
  });

  it("rejects an invalid or mismatched PIN before writing anything", async () => {
    await expect(
      completeStaffInviteEnrollment(baseMember, { pin: "12", pinConfirm: "12" }),
    ).rejects.toMatchObject({ message: "invalid_pin" });
    await expect(
      completeStaffInviteEnrollment(baseMember, { pin: "1234", pinConfirm: "4321" }),
    ).rejects.toMatchObject({ message: "pin_mismatch" });
    expect(setPin).not.toHaveBeenCalled();
  });

  it("never accepts a PIN for a privileged role", async () => {
    const manager = { ...baseMember, role: "manager" as const };
    await expect(
      completeStaffInviteEnrollment(manager, { pin: "1234", pinConfirm: "1234" }),
    ).rejects.toMatchObject({ message: "password_too_short" });
    expect(setPin).not.toHaveBeenCalled();
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("sets a strong password for a passwordless privileged invitee", async () => {
    const manager = { ...baseMember, role: "admin" as const, hasPassword: false };
    await completeStaffInviteEnrollment(manager, {
      password: "Strong-Passw0rd!",
      passwordConfirm: "Strong-Passw0rd!",
    });
    expect(setPassword).toHaveBeenCalledWith(
      "biz-1",
      "user-1",
      "Strong-Passw0rd!",
      "user-1",
    );
  });

  it("requires the existing password for an identity that already has one", async () => {
    const manager = { ...baseMember, role: "accountant" as const, hasPassword: true };
    await expect(
      completeStaffInviteEnrollment(manager, { password: "Another-Passw0rd!" }),
    ).rejects.toMatchObject({ message: "current_password_required" });

    vi.mocked(verifyPassword).mockResolvedValueOnce(false);
    await expect(
      completeStaffInviteEnrollment(manager, { currentPassword: "wrong" }),
    ).rejects.toMatchObject({ message: "invalid_credentials" });

    vi.mocked(verifyPassword).mockResolvedValueOnce(true);
    await completeStaffInviteEnrollment(manager, { currentPassword: "right-password" });
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("refuses mismatched password confirmation and weak passwords", async () => {
    const manager = { ...baseMember, role: "manager" as const };
    await expect(
      completeStaffInviteEnrollment(manager, {
        password: "Strong-Passw0rd!",
        passwordConfirm: "Different-Passw0rd!",
      }),
    ).rejects.toMatchObject({ message: "password_mismatch" });
    expect(setPassword).not.toHaveBeenCalled();
  });

  it("propagates hybrid credential-authority refusals instead of bypassing them", async () => {
    vi.mocked(setPin).mockRejectedValueOnce(new TeamError("login_managed_by_cloud", 409));
    await expect(
      completeStaffInviteEnrollment(baseMember, { pin: "1234", pinConfirm: "1234" }),
    ).rejects.toMatchObject({ message: "login_managed_by_cloud" });
  });
});
