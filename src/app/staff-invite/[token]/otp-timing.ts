import { toPersianDigits } from "@/lib/digits";

/** The staff-invite OTP resend window and default code lifetime. */
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const DEFAULT_OTP_TTL_SECONDS = 300;

/** mm:ss in Persian digits, e.g. ۴:۵۹. */
export function formatOtpClock(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return toPersianDigits(`${minutes}:${String(rest).padStart(2, "0")}`);
}

/** Expiry instant for a freshly sent (or re-sent) code. */
export function computeOtpExpiresAt(now: number, expiresInSeconds?: number): number {
  const seconds =
    typeof expiresInSeconds === "number" && expiresInSeconds >= 0
      ? expiresInSeconds
      : DEFAULT_OTP_TTL_SECONDS;
  return now + seconds * 1000;
}

/** Honest 429 copy: the limiter's own retry-after wins over a generic guess. */
export function rateLimitMessage(retryAfterMs: number | undefined | null): string {
  const ms =
    typeof retryAfterMs === "number" && retryAfterMs > 0 ? retryAfterMs : 0;
  if (ms <= 0) {
    return "تعداد درخواست‌ها زیاد بود؛ کمی بعد دوباره تلاش کنید.";
  }
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 90) {
    return `تعداد درخواست‌ها زیاد بود؛ ارسال دوباره تا ${toPersianDigits(String(seconds))} ثانیهٔ دیگر ممکن است.`;
  }
  return `تعداد درخواست‌ها زیاد بود؛ ارسال دوباره تا ${toPersianDigits(String(Math.ceil(seconds / 60)))} دقیقهٔ دیگر ممکن است.`;
}
