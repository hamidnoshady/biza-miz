import { describe, expect, it } from "vitest";
import { isSyncNowVerified, syncNowNotice } from "./server-sync-notice";

const VERIFIED = {
  state: "verified" as const,
  profile: { lastError: null },
  master: { status: "ok", pushed: 2, pulled: 3 },
  push: { status: "ok", pushed: 2 },
  pull: { status: "ok", pulled: 3 },
};

describe("server-sync «sync now» notice", () => {
  it("shows a clean success only for a verified round", () => {
    expect(isSyncNowVerified(VERIFIED)).toBe(true);
    expect(syncNowNotice(VERIFIED)).toContain("همگام‌سازی انجام شد");
    expect(syncNowNotice(VERIFIED)).not.toContain("بخشی ناموفق");
  });

  it("labels a profile failure as partial even when the steps report ok", () => {
    const data = {
      ...VERIFIED,
      state: "partial" as const,
      profile: { lastError: "site_profile_rejected: HTTP 503" },
    };
    expect(isSyncNowVerified(data)).toBe(false);
    expect(syncNowNotice(data)).toContain("بخشی ناموفق");
  });

  it("labels a payload without a verified state as partial (safe fallback)", () => {
    const { state: _omitted, ...legacy } = VERIFIED;
    expect(isSyncNowVerified(legacy)).toBe(false);
    expect(syncNowNotice(legacy)).toContain("بخشی ناموفق");
  });

  it("labels a disabled or backoff step as partial", () => {
    for (const status of ["disabled", "backoff", "error"]) {
      const data = {
        ...VERIFIED,
        state: "verified" as const,
        push: { status },
      };
      expect(isSyncNowVerified(data)).toBe(false);
      expect(syncNowNotice(data)).toContain("بخشی ناموفق");
    }
  });

  it("labels deferred, dead-lettered and conflicted step outcomes as partial", () => {
    for (const issue of [
      { deferred: 1 },
      { deadLettered: 1 },
      { conflict: 1 },
    ]) {
      const data = {
        ...VERIFIED,
        state: "verified" as const,
        pull: { status: "ok", pulled: 3, ...issue },
      };
      expect(isSyncNowVerified(data)).toBe(false);
      expect(syncNowNotice(data)).toContain("بخشی ناموفق");
    }
  });
});

import {
  blockedReasonCopy,
  FAILED_STEP_DETAIL,
  MANUAL_SYNC_COPY,
  manualSyncAction,
  syncErrorNotice,
  syncResultNotice,
  syncStepViews,
} from "./server-sync-notice";

describe("manual sync result and error copy", () => {
  it("maps the three manual controls to the reconcile actions", () => {
    expect(manualSyncAction("send")).toBe("send");
    expect(manualSyncAction("receive")).toBe("receive");
    expect(manualSyncAction("both")).toBe("sync-now");
    expect(MANUAL_SYNC_COPY.send.label).toBe("ارسال به ابر");
    expect(MANUAL_SYNC_COPY.receive.label).toBe("دریافت از ابر");
    expect(MANUAL_SYNC_COPY.both.label).toBe("همگام‌سازی اکنون (ارسال و دریافت)");
    expect(MANUAL_SYNC_COPY.send.directionTitle).toBe("این دستگاه ← سرور مرکزی:");
  });

  it("shows verified send counts only from the executed steps", () => {
    const notice = syncResultNotice(
      {
        state: "verified",
        profile: null,
        master: { status: "ok", pushed: 3 },
        push: { status: "ok", pushed: 12 },
        pull: null,
      },
      "send",
    );
    expect(notice.tone).toBe("positive");
    expect(notice.pillLabel).toBe("تأییدشده");
    expect(notice.title).toBe("ارسال کامل شد و تأیید شد");
    expect(notice.body).toContain("۱۲ رویداد");
    expect(notice.body).toContain("۳ تغییر مشتری/منو");
    expect(notice.body).toContain("چیزی از سرور مرکزی دریافت نشد");
    expect(notice.body).not.toContain("تنظیمات شعبه");
  });

  it("shows verified receive and both counts with Persian digits", () => {
    const receive = syncResultNotice(
      {
        state: "verified",
        profile: { lastError: null },
        master: { status: "ok", pulled: 2 },
        push: null,
        pull: { status: "ok", pulled: 5 },
      },
      "receive",
    );
    expect(receive.tone).toBe("positive");
    expect(receive.body).toContain("۵ رویداد");
    expect(receive.body).toContain("۲ تغییر مشتری/منو");
    expect(receive.body).toContain("چیزی به سرور مرکزی فرستاده نشد");
    expect(receive.body).not.toMatch(/[0-9]/);

    const both = syncResultNotice(VERIFIED, "both");
    expect(both.tone).toBe("positive");
    expect(both.body).toContain("ارسال: ۲ رویداد");
    expect(both.body).toContain("دریافت: تنظیمات شعبه، ۳ رویداد");
  });

  it("treats an HTTP 200 partial with a profile failure as a warning, never success", () => {
    const data = {
      state: "partial" as const,
      profile: { lastError: "site_profile_rejected: HTTP 503" },
      master: { status: "ok", pushed: 2, pulled: 3 },
      push: { status: "ok", pushed: 2 },
      pull: { status: "ok", pulled: 3 },
    };
    const notice = syncResultNotice(data, "both");
    expect(notice.tone).toBe("warn");
    expect(notice.pillLabel).toBe("ناقص");
    expect(notice.title).toBe("همگام‌سازی ناقص ماند");
    expect(notice.retryGuidance).toBe(true);
    expect(notice.steps).toHaveLength(4);
    expect(notice.steps?.find((step) => step.id === "profile")).toMatchObject({
      label: "تنظیمات شعبه از ابر",
      ok: false,
    });
    expect(notice.steps?.find((step) => step.id === "master")).toMatchObject({
      label: "تغییرات مشتری و منو",
      ok: true,
    });
    expect(notice.steps?.find((step) => step.id === "push")).toMatchObject({
      label: "ارسال رویدادها",
      ok: true,
    });
    expect(notice.steps?.find((step) => step.id === "pull")).toMatchObject({
      label: "دریافت رویدادها",
      ok: true,
    });
  });

  it("marks failed and outstanding steps with their Persian labels", () => {
    const steps = syncStepViews(
      {
        state: "partial",
        profile: null,
        master: { status: "ok", pushed: 1 },
        push: { status: "ok", pushed: 12, deferred: 2 },
        pull: { status: "error" },
      },
      "both",
    );
    expect(steps.find((step) => step.id === "push")).toMatchObject({ ok: false });
    expect(steps.find((step) => step.id === "push")?.detail).toContain("۲ در انتظار");
    expect(steps.find((step) => step.id === "pull")).toMatchObject({
      label: "دریافت رویدادها",
      ok: false,
    });
    expect(steps.find((step) => step.id === "push")?.detail).toContain("۲ در انتظار");
    expect(steps.find((step) => step.id === "pull")?.detail).toBe(FAILED_STEP_DETAIL);
    expect(FAILED_STEP_DETAIL).toBe("خطای ارتباط با سرور مرکزی");
  });

  it("uses the approved server-connection error for a failed master step too", () => {
    const steps = syncStepViews(
      {
        state: "partial",
        master: { status: "error" },
        push: null,
        pull: null,
      },
      "send",
    );
    expect(steps.find((step) => step.id === "master")).toMatchObject({
      ok: false,
      detail: "خطای ارتباط با سرور مرکزی",
    });
    expect(steps.find((step) => step.id === "master")?.detail).not.toContain("انجام نشد");
  });

  it("renders the approved result meta line with Persian digits", () => {
    const notice = syncResultNotice(
      VERIFIED,
      "both",
      new Date(2026, 11, 30, 11, 42),
    );
    expect(notice.meta).toBe("آخرین بررسی: امروز ۱۱:۴۲");
    const partial = syncResultNotice(
      { state: "partial", profile: { lastError: "x" }, master: { status: "ok" }, push: null, pull: null },
      "receive",
      new Date(2026, 11, 30, 9, 5),
    );
    expect(partial.meta).toBe("آخرین بررسی: امروز ۰۹:۰۵");
  });

  it("does not claim branch settings were received when the profile step was not executed", () => {
    const receive = syncResultNotice(
      {
        state: "verified",
        profile: null,
        master: { status: "ok", pulled: 2 },
        push: null,
        pull: { status: "ok", pulled: 5 },
      },
      "receive",
      new Date(2026, 11, 30, 11, 42),
    );
    expect(receive.tone).toBe("positive");
    expect(receive.body).toContain("۵ رویداد");
    expect(receive.body).not.toContain("تنظیمات شعبه");
    expect(receive.meta).toBe("آخرین بررسی: امروز ۱۱:۴۲");

    const both = syncResultNotice(
      {
        state: "verified",
        profile: null,
        master: { status: "ok", pushed: 2, pulled: 2 },
        push: { status: "ok", pushed: 2 },
        pull: { status: "ok", pulled: 5 },
      },
      "both",
      new Date(2026, 11, 30, 11, 42),
    );
    expect(both.tone).toBe("positive");
    expect(both.body).toContain("ارسال: ۲ رویداد");
    expect(both.body).toContain("دریافت: ۵ رویداد");
    expect(both.body).not.toContain("تنظیمات شعبه");
  });

  it("maps 409 busy, 503 lock and blocked reasons to Persian copy", () => {
    const busy = syncErrorNotice({ status: 409, error: "sync_in_progress" });
    expect(busy.tone).toBe("warn");
    expect(busy.title).toBe("همگام‌سازی دیگری در حال اجراست");

    const lock = syncErrorNotice({ status: 503, error: "sync_lock_unavailable" });
    expect(lock.tone).toBe("danger");
    expect(lock.title).toBe("سرویس همگام‌سازی موقتاً در دسترس نیست");

    for (const reason of [
      "not_configured",
      "pairing_pending",
      "credential_unsettled",
      "iam_failed",
      "something_else",
    ]) {
      const blocked = syncErrorNotice({
        status: 409,
        error: `sync_blocked: ${reason}`,
      });
      expect(blocked.tone).toBe("danger");
      expect(blocked.title).toBe("همگام‌سازی متوقف شد");
      expect(blocked.body).toBe(blockedReasonCopy(reason));
    }
    expect(blockedReasonCopy("not_configured")).not.toBe(
      blockedReasonCopy("pairing_pending"),
    );
    const approvedBlocked =
      "دسترسی این دستگاه از طرف سرور مرکزی تأیید نشد یا متوقف شده است. تا رفع محدودیت، ارسال و دریافت انجام نمی‌شود.";
    expect(blockedReasonCopy("credential_unsettled")).toBe(approvedBlocked);
    expect(blockedReasonCopy("iam_failed")).toBe(approvedBlocked);
    expect(blockedReasonCopy("something_else")).toBe(approvedBlocked);
  });

  it("falls back to a Persian error without echoing raw backend codes", () => {
    const notice = syncErrorNotice({ status: 500, error: "internal_weird_error" });
    expect(notice.tone).toBe("danger");
    expect(notice.body).toContain("ارتباط با سرور");
    expect(notice.body).not.toContain("internal_weird_error");
  });
});
