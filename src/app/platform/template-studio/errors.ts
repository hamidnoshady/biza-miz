/**
 * Issue #1590 — faithful Persian messages for Template Studio routes.
 * A stale recent-auth session is replayed through the shared step-up panel;
 * domain refusals keep their own meaning instead of a generic sentence.
 */
export function isRecentAuthRequired(status: number, data: { error?: string }): boolean {
  return status === 403 && data.error === "recent_auth_required";
}

const STUDIO_ERROR_LABELS: Record<string, string> = {
  unauthorized: "نشست شما منقضی شده است؛ دوباره وارد شوید.",
  forbidden: "دسترسی لازم برای این عملیات را ندارید.",
  not_found: "قالب یا نسخهٔ درخواستی پیدا نشد.",
  invalid_template: "تعریف قالب معتبر نیست؛ جزئیات فنی را بررسی کنید.",
  invalid_key: "شناسهٔ قالب معتبر نیست.",
  unknown_template_key: "این شناسه در کاتالوگ مرجع قالب‌ها وجود ندارد.",
  template_too_large: "تعریف قالب از حد مجاز بزرگ‌تر است.",
  version_conflict: "قالب در این فاصله تغییر کرده است؛ نسخهٔ تازه بارگذاری شد.",
  version_not_bumped: "برای تغییر قالب منتشرشده، نسخهٔ معنایی باید افزایش یابد.",
  immutable_binding: "اپ مالک و اتصال اجرای قالب را در این استودیو نمی‌توان تغییر داد.",
  not_publishable: "قالب هنوز شرایط انتشار را ندارد؛ خطاهای اعتبارسنجی و شبیه‌سازی را برطرف کنید.",
  already_published: "این نسخه همین حالا منتشرشده یا نسخهٔ زنده است.",
  invalid_content: "محتوای نسخه معتبر نیست؛ قالب را دوباره ذخیره کنید.",
  bad_request: "درخواست نامعتبر است؛ ورودی‌ها را بررسی کنید.",
  recent_auth_required: "برای این عملیات تأیید مجدد هویت لازم است.",
};

export function studioErrorMessage(code: string | undefined, fallback: string): string {
  if (code && STUDIO_ERROR_LABELS[code]) return STUDIO_ERROR_LABELS[code];
  return fallback;
}
