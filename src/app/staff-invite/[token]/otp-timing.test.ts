import { describe, expect, it } from "vitest";
import { toPersianDigits } from "@/lib/digits";
import {
  DEFAULT_OTP_TTL_SECONDS,
  OTP_RESEND_COOLDOWN_SECONDS,
  computeOtpExpiresAt,
  formatOtpClock,
  rateLimitMessage,
} from "./otp-timing";

describe("staff invite OTP timing", () => {
  it("formats the remaining clock in Persian digits without going negative", () => {
    expect(OTP_RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(DEFAULT_OTP_TTL_SECONDS).toBe(300);
    expect(formatOtpClock(299)).toBe(toPersianDigits("4:59"));
    expect(formatOtpClock(60)).toBe(toPersianDigits("1:00"));
    expect(formatOtpClock(0)).toBe(toPersianDigits("0:00"));
    expect(formatOtpClock(-12)).toBe(toPersianDigits("0:00"));
  });

  it("computes expiry from the server's TTL, defaulting to five minutes", () => {
    expect(computeOtpExpiresAt(10_000, 300)).toBe(310_000);
    expect(computeOtpExpiresAt(10_000, 0)).toBe(10_000);
    expect(computeOtpExpiresAt(10_000, undefined)).toBe(
      10_000 + DEFAULT_OTP_TTL_SECONDS * 1000,
    );
    expect(computeOtpExpiresAt(10_000, -1)).toBe(
      10_000 + DEFAULT_OTP_TTL_SECONDS * 1000,
    );
  });

  it("uses the server's retry-after window in the 429 message", () => {
    expect(rateLimitMessage(undefined)).toContain("کمی بعد دوباره تلاش کنید");
    expect(rateLimitMessage(45_000)).toContain(
      `${toPersianDigits("45")} ثانیهٔ دیگر`,
    );
    expect(rateLimitMessage(120_000)).toContain(
      `${toPersianDigits("2")} دقیقهٔ دیگر`,
    );
  });
});
