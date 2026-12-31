/**
 * Issue #981 — faithful Persian messages for Desktop update fleet routes.
 * A stale recent-auth session is handled by the shared step-up replay; every
 * other domain error keeps its own meaning instead of collapsing into one
 * generic failure sentence.
 */
export function isRecentAuthRequired(
  status: number,
  data: { error?: string },
): boolean {
  return status === 403 && data.error === "recent_auth_required";
}

const UPDATES_ERROR_LABELS: Record<string, string> = {
  bad_request: "درخواست نامعتبر است؛ ورودی‌ها را بررسی کنید.",
  forbidden: "دسترسی لازم برای این عملیات را ندارید.",
  unauthorized: "نشست شما منقضی شده است؛ دوباره وارد شوید.",
  invalid_business: "شناسهٔ کسب‌وکار معتبر نیست.",
  invalid_device: "شناسهٔ دستگاه معتبر نیست.",
  invalid_target: "کسب‌وکار، شعبه یا دستگاه انتخاب‌شده معتبر نیست.",
  target_not_found: "کسب‌وکار، شعبه یا دستگاه انتخاب‌شده پیدا نشد.",
  version_conflict: "سیاست در این فاصله توسط مدیر دیگری تغییر کرده است؛ نسخهٔ تازه بارگذاری شد.",
  invalid_expected_version: "نسخهٔ سیاست معتبر نیست؛ صفحه را تازه کنید.",
  unknown_policy_key: "کلید سیاست ناشناخته است.",
  invalid_policy_value: "مقدار یکی از فیلدهای سیاست معتبر نیست.",
  empty_change: "هیچ تغییری برای ذخیره وجود ندارد.",
  reason_required: "دلیل تغییر باید بین ۳ تا ۵۰۰ نویسه باشد.",
  release_not_found: "انتشار انتخاب‌شده پیدا نشد؛ فهرست انتشارها تازه شد.",
  release_exists: "این نسخه پیش‌تر ثبت شده است.",
  invalid_release_state: "وضعیت انتشار معتبر نیست.",
  invalid_rollout_percentage: "درصد انتشار برای این مرحله مجاز نیست.",
  active_device_not_found: "دستگاه فعال پیدا نشد؛ ممکن است لغو دسترسی شده باشد.",
  invalid_expiry: "مدت اعتبار درخواست معتبر نیست.",
  not_found: "مورد درخواستی پیدا نشد.",
  release_version_mismatch: "نسخه یا امضای انتشار با داده‌های ثبت‌شده هم‌خوانی ندارد.",
};

export function updatesErrorMessage(
  code: string | undefined,
  fallback: string,
): string {
  if (code && UPDATES_ERROR_LABELS[code]) return UPDATES_ERROR_LABELS[code];
  return fallback;
}
