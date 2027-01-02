import { describe, expect, it } from "vitest";
import {
  DEFAULT_STAFF_INVITATION_TTL_MINUTES,
  buildStaffInviteSms,
  generateStaffInviteToken,
  hashStaffInviteToken,
  isStaffInviteToken,
  maskStaffPhone,
  parseStaffInviteToken,
  staffInvitationExpiry,
  staffInvitationStatus,
  staffInvitationTtlMinutes,
  staffInviteUrl,
  staffSmsReadiness,
  verifyStaffInviteToken,
} from "./staff-invitation";

describe("staff invitation lifetime", () => {
  it("defaults to 15 minutes and clamps/ignores bad configuration", () => {
    expect(staffInvitationTtlMinutes(undefined)).toBe(DEFAULT_STAFF_INVITATION_TTL_MINUTES);
    expect(staffInvitationTtlMinutes(null)).toBe(15);
    expect(staffInvitationTtlMinutes("")).toBe(15);
    expect(staffInvitationTtlMinutes("20")).toBe(20);
    expect(staffInvitationTtlMinutes(7)).toBe(7);
    expect(staffInvitationTtlMinutes("0")).toBe(1);
    expect(staffInvitationTtlMinutes("-30")).toBe(1);
    expect(staffInvitationTtlMinutes("99999")).toBe(1440);
    expect(staffInvitationTtlMinutes("soon")).toBe(15);
    expect(staffInvitationTtlMinutes("12.9")).toBe(12);
  });

  it("computes expiry from the supplied clock", () => {
    const now = new Date("2026-12-31T12:00:00.000Z");
    expect(staffInvitationExpiry(15, now).toISOString()).toBe("2026-12-31T12:15:00.000Z");
  });
});

describe("staff invitation token lifecycle", () => {
  it("generates a salted hashed sinv token with a lookup UUID", () => {
    const generated = generateStaffInviteToken();
    expect(isStaffInviteToken(generated.token)).toBe(true);
    const parsed = parseStaffInviteToken(generated.token);
    expect(parsed?.invitationId).toBe(generated.invitationId);
    expect(generated.tokenSalt).toMatch(/^[0-9a-f]{32}$/);
    expect(generated.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // The stored hash is salted, never the plaintext token.
    expect(generated.tokenHash).not.toContain(parsed!.secret);
    expect(generated.tokenHash).toBe(hashStaffInviteToken(generated.token, generated.tokenSalt));
  });

  it("salts each invite so equal secrets still hash differently", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const secret = generateStaffInviteToken(id).token.split("_")[2];
    const first = generateStaffInviteToken(id);
    const token = `sinv_${id}_${secret}`;
    const saltA = "a".repeat(32);
    const saltB = "b".repeat(32);
    expect(hashStaffInviteToken(token, saltA)).not.toBe(hashStaffInviteToken(token, saltB));
    expect(first.tokenHash).not.toBe(generateStaffInviteToken(id).tokenHash);
  });

  it("verifies only the exact token, row id, salt and stored hash", () => {
    const generated = generateStaffInviteToken();
    const { invitationId, tokenSalt, tokenHash, token } = generated;
    expect(verifyStaffInviteToken(token, invitationId, tokenSalt, tokenHash)).toBe(true);
    expect(
      verifyStaffInviteToken(token, "22222222-2222-4222-8222-222222222222", tokenSalt, tokenHash),
    ).toBe(false);
    expect(verifyStaffInviteToken(token, invitationId, "c".repeat(32), tokenHash)).toBe(false);
    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    expect(verifyStaffInviteToken(tampered, invitationId, tokenSalt, tokenHash)).toBe(false);
    expect(verifyStaffInviteToken("not-a-token", invitationId, tokenSalt, tokenHash)).toBe(false);
    expect(verifyStaffInviteToken(token, invitationId, "short", tokenHash)).toBe(false);
    expect(verifyStaffInviteToken(token, invitationId, tokenSalt, "bad-hash")).toBe(false);
  });

  it("rejects malformed tokens and decoys", () => {
    for (const token of [
      "",
      "sinv",
      "sinv_abc_def",
      "inv_11111111-1111-4111-8111-111111111111_" + "a".repeat(43),
      "sinv_11111111-1111-4111-8111-111111111111_short",
      "sinv_11111111-1111-4111-8111-111111111111_" + "a".repeat(43) + "_extra",
      null,
      undefined,
    ]) {
      expect(parseStaffInviteToken(token)).toBeNull();
      expect(isStaffInviteToken(token)).toBe(false);
    }
  });
});

describe("staff invitation truthful status", () => {
  const future = new Date(Date.now() + 10 * 60_000);
  const past = new Date(Date.now() - 60_000);

  it("maps delivery outcomes without claiming undelivered links were sent", () => {
    const base = { channel: "sms" as const, expiresAt: future, acceptedAt: null, revokedAt: null };
    expect(staffInvitationStatus({ ...base, deliveryStatus: "pending" })).toBe("pending");
    expect(staffInvitationStatus({ ...base, deliveryStatus: "sent" })).toBe("sent");
    expect(staffInvitationStatus({ ...base, deliveryStatus: "delivery_failed" })).toBe(
      "delivery_failed",
    );
  });

  it("reports expired, revoked, accepted and active in the right order", () => {
    expect(
      staffInvitationStatus({
        channel: "sms",
        deliveryStatus: "sent",
        expiresAt: past,
        acceptedAt: null,
        revokedAt: null,
      }),
    ).toBe("expired");
    expect(
      staffInvitationStatus({
        channel: "sms",
        deliveryStatus: "sent",
        expiresAt: future,
        acceptedAt: null,
        revokedAt: new Date(),
      }),
    ).toBe("revoked");
    expect(
      staffInvitationStatus({
        channel: "sms",
        deliveryStatus: "sent",
        expiresAt: future,
        acceptedAt: new Date(),
        revokedAt: null,
        memberIsActive: false,
      }),
    ).toBe("accepted");
    expect(
      staffInvitationStatus({
        channel: "sms",
        deliveryStatus: "sent",
        expiresAt: future,
        acceptedAt: new Date(),
        revokedAt: null,
        memberIsActive: true,
      }),
    ).toBe("active");
  });
});

describe("staff invitation presentation and SMS", () => {
  it("masks the phone and never exposes the full number", () => {
    expect(maskStaffPhone("+989121234567")).toBe("+98***4567");
    expect(maskStaffPhone("+989121234567")).not.toContain("0912");
    expect(maskStaffPhone(null)).toBe("");
    expect(maskStaffPhone("+981")).toBe("***");
  });

  it("builds the onboarding URL on the /staff-invite entry", () => {
    const url = staffInviteUrl("https://cafe.example.ir", "sinv_abc");
    expect(url).toBe("https://cafe.example.ir/staff-invite/sinv_abc");
  });

  it("builds a plain-text SMS carrying the business, validity and link", () => {
    const text = buildStaffInviteSms({
      businessName: "  کافه   بهار ",
      url: "https://cafe.example.ir/staff-invite/sinv_abc",
      expiresMinutes: 15,
    });
    expect(text).toContain("کافه بهار");
    expect(text).toContain("15");
    expect(text).toContain("https://cafe.example.ir/staff-invite/sinv_abc");
  });

  it("reports SMS readiness honestly", () => {
    expect(staffSmsReadiness({ configured: true, hasSendText: true })).toBe("send");
    expect(staffSmsReadiness({ configured: false, hasSendText: true })).toBe(
      "sms_not_configured",
    );
    expect(staffSmsReadiness({ configured: true, hasSendText: false })).toBe(
      "sms_not_configured",
    );
  });
});
