import { afterEach, describe, expect, it, vi } from "vitest";
import { SmsNotConfiguredError } from "./sms";
import { KavenegarError } from "./sms-kavenegar";
import { preparePhoneClaim } from "./iam/global-identity-service";
import type { SmsProviderHandle } from "./sms-config";

vi.mock("./db", () => ({
  query: vi.fn(),
  getPool: vi.fn(),
  withTenant: vi.fn(),
  withoutTenantScope: vi.fn(),
  withoutTenantScopeTransaction: vi.fn(),
}));

import {
  sendStaffInviteSms,
  staffInviteTtlFromEnv,
} from "./staff-invitation-service";

function fakeProvider(overrides: Partial<SmsProviderHandle> = {}): SmsProviderHandle {
  return {
    configured: true,
    provider: {
      sendOtp: vi.fn(async () => {}),
      sendText: vi.fn(async () => {}),
    },
    ...overrides,
  };
}

afterEach(() => {
  delete process.env.STAFF_INVITATION_TTL_MINUTES;
  vi.clearAllMocks();
});

describe("staff invitation SMS dispatch — issue #1581", () => {
  it("sends the plain-text link when a provider is configured", async () => {
    const handle = fakeProvider();
    const outcome = await sendStaffInviteSms({
      provider: handle,
      phoneE164: "+989121234567",
      message: "invite link",
    });
    expect(outcome).toEqual({ outcome: "sent" });
    expect(handle.provider.sendText).toHaveBeenCalledWith("+989121234567", "invite link");
  });

  it("keeps sms_not_configured honest without calling the provider", async () => {
    const sendText = vi.fn(async () => {});
    const handle: SmsProviderHandle = {
      configured: false,
      provider: { sendOtp: vi.fn(async () => {}), sendText },
    };
    const outcome = await sendStaffInviteSms({
      provider: handle,
      phoneE164: "+989121234567",
      message: "invite link",
    });
    expect(outcome).toEqual({ outcome: "sms_not_configured" });
    expect(sendText).not.toHaveBeenCalled();
  });

  it("refuses a provider that cannot send plain text", async () => {
    const handle: SmsProviderHandle = {
      configured: true,
      provider: { sendOtp: vi.fn(async () => {}) },
    };
    expect(
      await sendStaffInviteSms({
        provider: handle,
        phoneE164: "+989121234567",
        message: "invite link",
      }),
    ).toEqual({ outcome: "sms_not_configured" });
  });

  it("maps a missing-config error from the provider to sms_not_configured", async () => {
    const handle = fakeProvider({
      provider: {
        sendOtp: vi.fn(async () => {}),
        sendText: vi.fn(async () => {
          throw new SmsNotConfiguredError();
        }),
      },
    });
    expect(
      await sendStaffInviteSms({
        provider: handle,
        phoneE164: "+989121234567",
        message: "invite link",
      }),
    ).toEqual({ outcome: "sms_not_configured" });
  });

  it("treats a missing plain-text sender (Kavenegar 413) as sms_not_configured", async () => {
    const handle = fakeProvider({
      provider: {
        sendOtp: vi.fn(async () => {}),
        sendText: vi.fn(async () => {
          throw new KavenegarError(413);
        }),
      },
    });
    expect(
      await sendStaffInviteSms({
        provider: handle,
        phoneE164: "+989121234567",
        message: "invite link",
      }),
    ).toEqual({ outcome: "sms_not_configured" });
  });

  it("records a provider failure truthfully as delivery_failed", async () => {
    const handle = fakeProvider({
      provider: {
        sendOtp: vi.fn(async () => {}),
        sendText: vi.fn(async () => {
          throw new KavenegarError(418);
        }),
      },
    });
    expect(
      await sendStaffInviteSms({
        provider: handle,
        phoneE164: "+989121234567",
        message: "invite link",
      }),
    ).toEqual({ outcome: "delivery_failed", error: "kavenegar_418" });
  });

  it("maps an unknown dispatch error to a generic delivery_failed code", async () => {
    const handle = fakeProvider({
      provider: {
        sendOtp: vi.fn(async () => {}),
        sendText: vi.fn(async () => {
          throw new Error("network");
        }),
      },
    });
    expect(
      await sendStaffInviteSms({
        provider: handle,
        phoneE164: "+989121234567",
        message: "invite link",
      }),
    ).toEqual({ outcome: "delivery_failed", error: "sms_dispatch_failed" });
  });

  it("normalises Persian/Latin digits and formats to canonical E.164 mobile", () => {
    expect(preparePhoneClaim("۰۹۱۲۱۲۳۴۵۶۷")).toEqual({ ok: true, phoneE164: "+989121234567" });
    expect(preparePhoneClaim("0912 123 4567")).toEqual({ ok: true, phoneE164: "+989121234567" });
    expect(preparePhoneClaim("+98 912 123 4567")).toEqual({ ok: true, phoneE164: "+989121234567" });
    expect(preparePhoneClaim("00989121234567")).toEqual({ ok: true, phoneE164: "+989121234567" });
    expect(preparePhoneClaim("02112345678")).toEqual({ ok: false, error: "not_mobile" });
    expect(preparePhoneClaim("not-a-phone")).toEqual({ ok: false, error: "invalid_phone" });
  });

  it("reads the configurable lifetime from the environment with the 15-minute default", () => {
    expect(staffInviteTtlFromEnv()).toBe(15);
    process.env.STAFF_INVITATION_TTL_MINUTES = "30";
    expect(staffInviteTtlFromEnv()).toBe(30);
    process.env.STAFF_INVITATION_TTL_MINUTES = "0";
    expect(staffInviteTtlFromEnv()).toBe(1);
  });
});
