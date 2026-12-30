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
