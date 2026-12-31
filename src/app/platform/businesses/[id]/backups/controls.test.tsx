// @vitest-environment jsdom

/**
 * Issue #903 §3/§8 — the per-business policy, restore-approval and custody
 * panels. These tests pin what only the mounted console can show: that the
 * route a button calls is the existing platform route, that a stale session
 * answers `403 recent_auth_required` and replays the same mutation after
 * step-up, and that the passphrase used for legacy unlock is never left in the
 * form after the call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  caps: new Set<string>(),
}));

vi.mock("../../../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../ui")>();
  return {
    ...actual,
    api: mocks.api,
    useCan: () => (cap: string) => mocks.caps.has(cap),
  };
});

import { CustodyCard, PolicyOverrideCard, RestoreApprovalsCard } from "./controls";

const policy = {
  intervalHours: 24,
  retentionDays: 30,
  maxRetentionDays: 365,
  keepCount: 30,
  protectedCopies: 1,
  override: true,
  source: "managed",
  managedCloud: true,
  requireRestoreApproval: false,
  planKey: "pro",
};

beforeEach(() => {
  mocks.api.mockReset();
  mocks.caps.clear();
  mocks.caps.add("tenant_backup.policy");
});

afterEach(() => {
  cleanup();
});

describe("PolicyOverrideCard", () => {
  it("saves a bounded override, steps up on stale auth and replays the same request", async () => {
    let putCalls = 0;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/backups/policy") && method === "GET") {
        return { ok: true, status: 200, data: { policy, fleet: { ...policy, override: false } }, aborted: false };
      }
      if (url.endsWith("/backups/policy") && method === "PUT") {
        putCalls += 1;
        if (putCalls === 1) {
          return {
            ok: false,
            status: 403,
            data: { error: "recent_auth_required", maxAgeSeconds: 900 },
            aborted: false,
          };
        }
        return { ok: true, status: 200, data: { policy, fleet: policy }, aborted: false };
      }
      if (url.endsWith("/api/platform/auth/step-up")) {
        return { ok: true, status: 200, data: { ok: true }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<PolicyOverrideCard id="biz-1" onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/بازنویسی این کسب‌وکار/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/نگهداری \(روز\)/), { target: { value: "120" } });
    fireEvent.change(screen.getByLabelText(/دلیل بازنویسی/), { target: { value: "legal hold" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ بازنویسی سیاست" }));

    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/رمز عبور فعلی/), { target: { value: "pw-123" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ادامه" }));

    await waitFor(() => expect(screen.getByText(/بازنویسی سیاست این کسب‌وکار ذخیره شد/)).toBeTruthy());
    expect(putCalls).toBe(2);
    const stepUpCall = mocks.api.mock.calls.find(([url]) =>
      String(url).endsWith("/api/platform/auth/step-up"),
    );
    expect(JSON.parse(String(stepUpCall?.[1]?.body))).toEqual({ password: "pw-123" });
    const putCall = mocks.api.mock.calls.find(
      ([url, init]) => String(url).endsWith("/backups/policy") && init?.method === "PUT",
    );
    expect(JSON.parse(String(putCall?.[1]?.body))).toMatchObject({
      retentionDays: 120,
      note: "legal hold",
      requireRestoreApproval: false,
    });
  });

  it("requests an SMS challenge before verifying the code and replays the pending mutation", async () => {
    let putCalls = 0;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/backups/policy") && method === "GET") {
        return { ok: true, status: 200, data: { policy, fleet: { ...policy, override: false } }, aborted: false };
      }
      if (url.endsWith("/backups/policy") && method === "PUT") {
        putCalls += 1;
        if (putCalls === 1) {
          return {
            ok: false,
            status: 403,
            data: { error: "recent_auth_required", maxAgeSeconds: 900 },
            aborted: false,
          };
        }
        return { ok: true, status: 200, data: { policy, fleet: policy }, aborted: false };
      }
      if (url.endsWith("/api/platform/auth/step-up")) {
        const body = JSON.parse(String(init?.body)) as { action?: string; method?: string };
        if (body.action === "send_sms") {
          return {
            ok: true,
            status: 200,
            data: { status: "challenge_sent", maskedPhone: "+98***1234" },
            aborted: false,
          };
        }
        return { ok: true, status: 200, data: { ok: true }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<PolicyOverrideCard id="biz-1" onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/بازنویسی این کسب‌وکار/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/نگهداری \(روز\)/), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ بازنویسی سیاست" }));

    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/روش کد دومرحله‌ای/), {
      target: { value: "sms_otp" },
    });
    fireEvent.change(screen.getByLabelText(/یا کد دومرحله‌ای/), { target: { value: "123456" } });

    const verifyButton = screen.getByRole("button", { name: "تأیید و ادامه" }) as HTMLButtonElement;
    expect(verifyButton.disabled).toBe(true);
    expect(
      mocks.api.mock.calls.some(([url]) => String(url).endsWith("/api/platform/auth/step-up")),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "ارسال کد پیامکی" }));
    await waitFor(() => expect(screen.getByText("+98***1234")).toBeTruthy());
    expect(verifyButton.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/یا کد دومرحله‌ای/), { target: { value: "123456" } });
    expect(verifyButton.disabled).toBe(false);

    fireEvent.click(verifyButton);
    await waitFor(() => expect(screen.getByText(/بازنویسی سیاست این کسب‌وکار ذخیره شد/)).toBeTruthy());
    expect(putCalls).toBe(2);
    const stepUpBodies = mocks.api.mock.calls
      .filter(([url]) => String(url).endsWith("/api/platform/auth/step-up"))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(stepUpBodies).toEqual([
      { action: "send_sms" },
      { code: "123456", method: "sms_otp" },
    ]);
  });

  it("shows a specific error and does not allow SMS verification when the challenge is rate-limited", async () => {
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/backups/policy") && method === "GET") {
        return { ok: true, status: 200, data: { policy, fleet: policy }, aborted: false };
      }
      if (url.endsWith("/backups/policy") && method === "PUT") {
        return {
          ok: false,
          status: 403,
          data: { error: "recent_auth_required", maxAgeSeconds: 900 },
          aborted: false,
        };
      }
      if (url.endsWith("/api/platform/auth/step-up")) {
        return {
          ok: false,
          status: 429,
          data: { error: "rate_limited", retryAfterMs: 30000 },
          aborted: false,
        };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<PolicyOverrideCard id="biz-1" onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/بازنویسی این کسب‌وکار/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/نگهداری \(روز\)/), { target: { value: "120" } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ بازنویسی سیاست" }));
    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/روش کد دومرحله‌ای/), {
      target: { value: "sms_otp" },
    });
    fireEvent.change(screen.getByLabelText(/یا کد دومرحله‌ای/), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "ارسال کد پیامکی" }));

    await waitFor(() =>
      expect(screen.getByText(/درخواست کد پیامکی بیش از حد مجاز بود/)).toBeTruthy(),
    );
    expect(
      (screen.getByRole("button", { name: "تأیید و ادامه" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("does not fetch or show the editor without the owner-level policy capability", async () => {
    mocks.caps.clear();
    render(<PolicyOverrideCard id="biz-1" onChanged={vi.fn()} />);
    expect(screen.getByText(/دسترسی «تعیین سیاست پشتیبان‌گیری یک کسب‌وکار» لازم است/)).toBeTruthy();
    expect(mocks.api).not.toHaveBeenCalled();
  });
});

describe("RestoreApprovalsCard", () => {
  it("grants named consent and revokes it only after the second confirmation click", async () => {
    mocks.caps.add("tenant_backup.restore");
    const approval = {
      id: "approval-1",
      artifactRef: "ref-1",
      approvedBy: "admin-1",
      approvedAt: "2026-12-31T00:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
      consumedAt: null,
      note: "owner called",
    };
    let list = [] as typeof approval[];
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/backups/approvals") && method === "GET") {
        return { ok: true, status: 200, data: { approvals: list }, aborted: false };
      }
      if (url.endsWith("/backups/approvals") && method === "POST") {
        list = [approval];
        return { ok: true, status: 200, data: { ok: true, approval }, aborted: false };
      }
      if (url.includes("/backups/approvals?approvalId=approval-1") && method === "DELETE") {
        list = [];
        return { ok: true, status: 200, data: { ok: true }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<RestoreApprovalsCard id="biz-1" artifactRefs={["ref-1"]} />);
    await waitFor(() => expect(screen.getByText(/ثبت نشده است/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/شناسهٔ نسخه/), { target: { value: "ref-1" } });
    fireEvent.change(screen.getByLabelText(/یادداشت/), { target: { value: "owner called" } });
    fireEvent.click(screen.getByRole("button", { name: "صدور تأیید بازگردانی" }));

    await waitFor(() => expect(screen.getByText("ref-1")).toBeTruthy());
    const postCall = mocks.api.mock.calls.find(
      ([url, init]) => String(url).endsWith("/backups/approvals") && init?.method === "POST",
    );
    expect(JSON.parse(String(postCall?.[1]?.body))).toEqual({
      ref: "ref-1",
      ttlMinutes: 1440,
      note: "owner called",
    });

    fireEvent.click(screen.getByRole("button", { name: "لغو تأیید" }));
    expect(
      mocks.api.mock.calls.some(([, init]) => init?.method === "DELETE"),
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "تأیید لغو" }));
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some(
          ([url, init]) =>
            String(url).includes("approvalId=approval-1") && init?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });
});

describe("CustodyCard", () => {
  it("rotates the key and unlocks a legacy artifact without retaining the passphrase", async () => {
    mocks.caps.add("tenant_backup.verify");
    const custodyResponse = {
      custody: {
        scheme: "managed_envelope_v1",
        activeVersion: 2,
        versions: [
          { version: 2, status: "active", createdAt: "2026-12-01T00:00:00.000Z", retiredAt: null },
        ],
        legacyArtifacts: true,
      },
      coverage: {
        missingVersions: [],
        unreadableRefs: [],
        legacyRefs: ["legacy-1"],
        complete: false,
      },
    };
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/backups/custody") && method === "GET") {
        return { ok: true, status: 200, data: custodyResponse, aborted: false };
      }
      if (url.endsWith("/backups/custody") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { action: string };
        return {
          ok: true,
          status: 200,
          data: body.action === "rotate" ? { ok: true, version: 3 } : { ok: true, keyVersion: 2 },
          aborted: false,
        };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<CustodyCard id="biz-1" onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("legacy-1")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "چرخش نسل کلید" }));
    fireEvent.click(screen.getByRole("button", { name: "تأیید چرخش کلید" }));
    await waitFor(() => expect(screen.getByText(/نسل کلید ۳ ساخته شد/)).toBeTruthy());

    const refInput = screen.getByLabelText(/شناسهٔ نسخهٔ قدیمی/);
    const passInput = screen.getByLabelText(/گذرواژهٔ مالک/);
    fireEvent.change(refInput, { target: { value: "legacy-1" } });
    fireEvent.change(passInput, { target: { value: "owner-passphrase" } });
    fireEvent.click(screen.getByRole("button", { name: "باز کردن قفل و ارتقا" }));

    await waitFor(() => expect(screen.getByText(/به رمزنگاری مدیریت‌شده ارتقا یافت/)).toBeTruthy());
    expect((passInput as HTMLInputElement).value).toBe("");
    const unlockCall = mocks.api.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/backups/custody") &&
        init?.method === "POST" &&
        JSON.parse(String(init.body)).action === "unlock",
    );
    expect(JSON.parse(String(unlockCall?.[1]?.body))).toEqual({
      action: "unlock",
      ref: "legacy-1",
      passphrase: "owner-passphrase",
    });
  });
});
