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
  state?: "verified" | "partial";
  profile?: { lastError?: string | null } | null;
  master?: SyncNowStepResult | null;
  push?: SyncNowStepResult | null;
  pull?: SyncNowStepResult | null;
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
