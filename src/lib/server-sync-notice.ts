import { toPersianDigits } from "./digits";

export interface SyncNowStepResult {
  status?: string;
  pushed?: number;
  pulled?: number;
  deferred?: number;
  deadLettered?: number;
  conflict?: number;
  error?: string;
}

export interface SyncNowResponse {
  ok?: boolean;
  direction?: "send" | "receive" | "both";
  state?: "verified" | "partial";
  profile?: { lastError?: string | null } | null;
  master?: SyncNowStepResult | null;
  push?: SyncNowStepResult | null;
  pull?: SyncNowStepResult | null;
  error?: string;
  blocked?: string;
}

/** A step's `ok` only counts when no deferred/dead-lettered/conflicted work remains. */
export function isSyncNowVerified(data: SyncNowResponse): boolean {
  if (data.state !== "verified") return false;
  if (data.profile?.lastError) return false;
  return [data.master, data.push, data.pull].every((step) => {
    if (step == null) return true;
    return (
      step.status === "ok" &&
      (step.deferred ?? 0) === 0 &&
      (step.deadLettered ?? 0) === 0 &&
      (step.conflict ?? 0) === 0
    );
  });
}

/**
 * Issue #1115 — the existing «sync now» notice. It must never present a
 * partial round (failed profile refresh, disabled/backoff step, deferred or
 * dead-lettered events, master conflicts) as a clean success.
 */
export function syncNowNotice(data: SyncNowResponse): string {
  const pushed = data.push?.pushed ?? 0;
  const pulled = data.pull?.pulled ?? 0;
  const master = (data.master?.pushed ?? 0) + (data.master?.pulled ?? 0);
  const partial = !isSyncNowVerified(data);
  return (
    `همگام‌سازی انجام شد — ${toPersianDigits(String(pushed))} ارسال، ` +
    `${toPersianDigits(String(pulled))} دریافت، ` +
    `${toPersianDigits(String(master))} تغییر مشتری/منو` +
    (partial ? " (بخشی ناموفق — جزئیات در وضعیت زیر)" : ".")
  );
}


/** The three operator-facing manual sync directions. */
export type ManualSyncKind = "send" | "receive" | "both";

export interface ManualSyncCopy {
  label: string;
  busyLabel: string;
  loadingText: string;
  confirmTitle: string;
  confirmBody: string;
  confirmLabel: string;
  directionTitle: string;
  directionBody: string;
  verifiedTitle: string;
  partialTitle: string;
}

/** Approved V20 copy deck for the manual sync controls. */
export const MANUAL_SYNC_COPY: Record<ManualSyncKind, ManualSyncCopy> = {
  send: {
    label: "ارسال به ابر",
    busyLabel: "در حال ارسال…",
    loadingText: "در حال ارسال تغییرات به ابر… دکمه‌ها تا پایان غیرفعال‌اند.",
    confirmTitle: "ارسال تغییرات به ابر؟",
    confirmBody:
      "مشتری‌ها، منوی کافه و رویدادهای فروش این دستگاه (از جمله تغییراتی که قبلاً ناموفق مانده‌اند) همین حالا به سرور مرکزی فرستاده می‌شوند. در این مرحله چیزی از ابر دریافت نمی‌شود.",
    confirmLabel: "بله، ارسال کن",
    directionTitle: "این دستگاه ← سرور مرکزی:",
    directionBody:
      "تغییرات مشتری و منو و رویدادهای فروش را می‌فرستد؛ چیزی دریافت نمی‌کند.",
    verifiedTitle: "ارسال کامل شد و تأیید شد",
    partialTitle: "ارسال ناقص ماند",
  },
  receive: {
    label: "دریافت از ابر",
    busyLabel: "در حال دریافت…",
    loadingText: "در حال دریافت تغییرات از ابر… دکمه‌ها تا پایان غیرفعال‌اند.",
    confirmTitle: "دریافت تغییرات از ابر؟",
    confirmBody:
      "تنظیمات شعبه، مشتری‌ها، منو و رویدادهای فروش سرور مرکزی همین حالا روی این دستگاه اعمال می‌شوند. در این مرحله چیزی به ابر فرستاده نمی‌شود.",
    confirmLabel: "بله، دریافت کن",
    directionTitle: "سرور مرکزی ← این دستگاه:",
    directionBody:
      "تنظیمات شعبه، مشتری و منو و رویدادهای ابر را اعمال می‌کند؛ چیزی نمی‌فرستد.",
    verifiedTitle: "دریافت کامل شد و تأیید شد",
    partialTitle: "دریافت ناقص ماند",
  },
  both: {
    label: "همگام‌سازی اکنون (ارسال و دریافت)",
    busyLabel: "در حال همگام‌سازی…",
    loadingText: "در حال ارسال و دریافت تغییرات… دکمه‌ها تا پایان غیرفعال‌اند.",
    confirmTitle: "ارسال و دریافت هم‌زمان؟",
    confirmBody:
      "اول تغییرات این دستگاه به سرور مرکزی فرستاده می‌شود، بعد تنظیمات شعبه، مشتری‌ها، منو و رویدادهای ابر روی این دستگاه اعمال می‌شوند.",
    confirmLabel: "بله، هر دو را انجام بده",
    directionTitle: "هر دو جهت:",
    directionBody: "همان دکمهٔ قبلی — اول ارسال، بعد دریافت، در یک مرحله.",
    verifiedTitle: "همگام‌سازی کامل شد و تأیید شد",
    partialTitle: "همگام‌سازی ناقص ماند",
  },
};

export function manualSyncAction(kind: ManualSyncKind): "send" | "receive" | "sync-now" {
  return kind === "both" ? "sync-now" : kind;
}

export type SyncStepId = "profile" | "master" | "push" | "pull";

export interface SyncStepView {
  id: SyncStepId;
  label: string;
  ok: boolean;
  detail: string;
}

const STEP_LABELS: Record<SyncStepId, string> = {
  profile: "تنظیمات شعبه از ابر",
  master: "تغییرات مشتری و منو",
  push: "ارسال رویدادها",
  pull: "دریافت رویدادها",
};

function hasOutstanding(step: SyncNowStepResult): boolean {
  return (
    (step.deferred ?? 0) > 0 ||
    (step.deadLettered ?? 0) > 0 ||
    (step.conflict ?? 0) > 0
  );
}

function issueDetail(step: SyncNowStepResult): string {
  const parts: string[] = [];
  if ((step.deferred ?? 0) > 0) parts.push(`${toPersianDigits(String(step.deferred))} در انتظار`);
  if ((step.deadLettered ?? 0) > 0) parts.push(`${toPersianDigits(String(step.deadLettered))} کنارگذاشته`);
  if ((step.conflict ?? 0) > 0) parts.push(`${toPersianDigits(String(step.conflict))} تداخل`);
  return parts.length > 0 ? `؛ ${parts.join("، ")}` : "";
}

export const FAILED_STEP_DETAIL = "خطای ارتباط با سرور مرکزی";

function masterDetail(step: SyncNowStepResult, kind: ManualSyncKind): string {
  if (step.status !== "ok") return FAILED_STEP_DETAIL;
  const pushed = toPersianDigits(String(step.pushed ?? 0));
  const pulled = toPersianDigits(String(step.pulled ?? 0));
  const counts =
    kind === "send"
      ? `${pushed} تغییر ارسال شد`
      : kind === "receive"
        ? `${pulled} تغییر دریافت شد`
        : `${pushed} ارسال، ${pulled} دریافت`;
  return `${counts}${issueDetail(step)}.`;
}

function eventDetail(step: SyncNowStepResult, direction: "push" | "pull"): string {
  if (step.status !== "ok") return FAILED_STEP_DETAIL;
  const count = toPersianDigits(String(direction === "push" ? (step.pushed ?? 0) : (step.pulled ?? 0)));
  return `${count} رویداد ${direction === "push" ? "ارسال" : "دریافت"} شد${issueDetail(step)}.`;
}

/** Only the steps this direction actually ran, in the copy deck's order. */
export function syncStepViews(data: SyncNowResponse, kind: ManualSyncKind): SyncStepView[] {
  const steps: SyncStepView[] = [];
  if (data.profile != null) {
    const ok = !data.profile.lastError;
    steps.push({
      id: "profile",
      label: STEP_LABELS.profile,
      ok,
      detail: ok ? "تنظیمات شعبه دریافت و اعمال شد." : "تنظیمات شعبه دریافت نشد.",
    });
  }
  if (data.master != null) {
    steps.push({
      id: "master",
      label: STEP_LABELS.master,
      ok: data.master.status === "ok" && !hasOutstanding(data.master),
      detail: masterDetail(data.master, kind),
    });
  }
  if (data.push != null) {
    steps.push({
      id: "push",
      label: STEP_LABELS.push,
      ok: data.push.status === "ok" && !hasOutstanding(data.push),
      detail: eventDetail(data.push, "push"),
    });
  }
  if (data.pull != null) {
    steps.push({
      id: "pull",
      label: STEP_LABELS.pull,
      ok: data.pull.status === "ok" && !hasOutstanding(data.pull),
      detail: eventDetail(data.pull, "pull"),
    });
  }
  return steps;
}

export interface SyncResultNotice {
  tone: "positive" | "warn" | "danger";
  title: string;
  pillLabel?: string;
  pillTone?: "positive" | "warn" | "danger";
  body: string;
  steps?: SyncStepView[];
  retryGuidance?: boolean;
  errorCode?: string;
  /** Result meta line from the approved deck: «آخرین بررسی: امروز ۱۱:۴۲». */
  meta?: string;
}

/** Approved result meta line with Persian digits, e.g. «آخرین بررسی: امروز ۱۱:۴۲». */
export function lastCheckedMeta(date: Date = new Date()): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `آخرین بررسی: امروز ${toPersianDigits(hours)}:${toPersianDigits(minutes)}`;
}

function verifiedSummary(data: SyncNowResponse, kind: ManualSyncKind): string {
  const n = (value: number | undefined) => toPersianDigits(String(value ?? 0));
  if (kind === "send") {
    return `${n(data.push?.pushed)} رویداد و ${n(data.master?.pushed)} تغییر مشتری/منو به سرور مرکزی فرستاده شد. چیزی از سرور مرکزی دریافت نشد.`;
  }
  // The branch profile is only claimed when the route actually returned a
  // profile result; a future/partial payload without one must not pretend the
  // settings were received.
  const branchPrefix = data.profile != null ? "تنظیمات شعبه، " : "";
  if (kind === "receive") {
    return `${branchPrefix}${n(data.pull?.pulled)} رویداد و ${n(data.master?.pulled)} تغییر مشتری/منو از سرور مرکزی دریافت و اعمال شد. چیزی به سرور مرکزی فرستاده نشد.`;
  }
  return `ارسال: ${n(data.push?.pushed)} رویداد و ${n(data.master?.pushed)} تغییر مشتری/منو · دریافت: ${branchPrefix}${n(data.pull?.pulled)} رویداد و ${n(data.master?.pulled)} تغییر مشتری/منو.`;
}

/**
 * Translate a 200 response from the reconcile route. `state:"partial"` is never
 * presented as success, even though the HTTP status is 200.
 */
export function syncResultNotice(
  data: SyncNowResponse,
  kind: ManualSyncKind,
  now: Date = new Date(),
): SyncResultNotice {
  const copy = MANUAL_SYNC_COPY[kind];
  const meta = lastCheckedMeta(now);
  if (isSyncNowVerified(data)) {
    return {
      tone: "positive",
      title: copy.verifiedTitle,
      pillLabel: "تأییدشده",
      pillTone: "positive",
      body: verifiedSummary(data, kind),
      meta,
    };
  }
  return {
    tone: "warn",
    title: copy.partialTitle,
    pillLabel: "ناقص",
    pillTone: "warn",
    body: "مرحله‌های موفق ذخیره شدند. این مرحله‌ها انجام نشدند:",
    steps: syncStepViews(data, kind),
    retryGuidance: true,
    meta,
  };
}

export function blockedReasonCopy(reason: string): string {
  if (reason === "not_configured") {
    return "این دستگاه هنوز به سرور مرکزی متصل نشده است. ابتدا اتصال را در همین صفحه کامل کنید.";
  }
  if (reason === "pairing_pending") {
    return "جفت‌سازی این دستگاه با سرور مرکزی هنوز کامل نشده است؛ تا تکمیل آن، ارسال و دریافت انجام نمی‌شود.";
  }
  // Approved deck maps credential_unsettled/iam_failed and any other blocked
  // reason to the same sentence; keep them in lockstep with the design copy.
  return "دسترسی این دستگاه از طرف سرور مرکزی تأیید نشد یا متوقف شده است. تا رفع محدودیت، ارسال و دریافت انجام نمی‌شود.";
}

/** Map the route's 409/503 and transport failures to the approved Persian copy. */
export function syncErrorNotice(input: {
  status: number;
  error?: string;
  blocked?: string;
}): SyncResultNotice {
  const blocked =
    input.blocked?.trim() ||
    (input.error?.startsWith("sync_blocked:")
      ? input.error.slice("sync_blocked:".length).trim()
      : "");
  if (input.status === 409 && blocked) {
    return {
      tone: "danger",
      title: "همگام‌سازی متوقف شد",
      body: blockedReasonCopy(blocked),
    };
  }
  if (input.status === 409 && input.error === "sync_in_progress") {
    return {
      tone: "warn",
      title: "همگام‌سازی دیگری در حال اجراست",
      body: "یک همگام‌سازی از پنجرهٔ دیگر یا همگام‌سازی خودکار همین حالا در حال اجراست. چند لحظه صبر کنید و دوباره تلاش کنید. هیچ تغییری ارسال یا دریافت نشد.",
    };
  }
  if (input.status === 503 && input.error === "sync_lock_unavailable") {
    return {
      tone: "danger",
      title: "سرویس همگام‌سازی موقتاً در دسترس نیست",
      body: "نوبت همگام‌سازی روی سرور مرکزی پاسخ نداد. هیچ تغییری ارسال یا دریافت نشد؛ کمی بعد دوباره تلاش کنید.",
    };
  }
  return {
    tone: "danger",
    title: "همگام‌سازی انجام نشد",
    body: "ارتباط با سرور برقرار نشد یا پاسخ نامعتبر بود. اتصال به سرور مرکزی را بررسی کنید و دوباره تلاش کنید.",
    errorCode: input.error ?? "network_error",
  };
}
