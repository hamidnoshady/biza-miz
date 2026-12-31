// @vitest-environment jsdom

/**
 * Issue #903 §3 — mounted artifact actions.
 *
 * Deletion is recent-auth gated on the server. A stale session must open the
 * shared platform step-up prompt and replay the exact same DELETE after
 * verification, while protected-floor and not-found failures keep their own
 * faithful messages instead of being flattened into a storage error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
}));

vi.mock("../../../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../ui")>();
  return {
    ...actual,
    api: mocks.api,
  };
});

import { ArtifactActions } from "./artifact-actions";

beforeEach(() => {
  mocks.api.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("ArtifactActions", () => {
  it("steps up on stale auth and replays the same DELETE exactly once", async () => {
    let deleteCalls = 0;
    const onChanged = vi.fn();
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/artifacts/ref-1") && method === "DELETE") {
        deleteCalls += 1;
        if (deleteCalls === 1) {
          return {
            ok: false,
            status: 403,
            data: { error: "recent_auth_required", maxAgeSeconds: 900 },
            aborted: false,
          };
        }
        return { ok: true, status: 200, data: { deletedBytes: true }, aborted: false };
      }
      if (url.endsWith("/api/platform/auth/step-up")) {
        return { ok: true, status: 200, data: { ok: true }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<ArtifactActions id="biz-1" artifactRef="ref-1" onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "حذف" }));
    fireEvent.click(screen.getByRole("button", { name: "تأیید حذف" }));

    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    expect(screen.queryByText(/خطای ذخیره‌سازی/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/رمز عبور فعلی/), { target: { value: "pw-123" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ادامه" }));

    await waitFor(() =>
      expect(screen.getByText("نسخه حذف شد؛ ردیف آن برای تاریخچه باقی می‌ماند.")).toBeTruthy(),
    );
    expect(deleteCalls).toBe(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    const stepUpCall = mocks.api.mock.calls.find(([url]) =>
      String(url).endsWith("/api/platform/auth/step-up"),
    );
    expect(JSON.parse(String(stepUpCall?.[1]?.body))).toEqual({ password: "pw-123" });
  });

  it("reports the protected recovery floor instead of a generic storage failure", async () => {
    const onChanged = vi.fn();
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/artifacts/ref-1") && init?.method === "DELETE") {
        return {
          ok: false,
          status: 409,
          data: { error: "protected_copies" },
          aborted: false,
        };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<ArtifactActions id="biz-1" artifactRef="ref-1" onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "حذف" }));
    fireEvent.click(screen.getByRole("button", { name: "تأیید حذف" }));

    await waitFor(() =>
      expect(
        screen.getByText(/این آخرین نسخهٔ بازیابی‌شدهٔ محافظت‌شدهٔ این کسب‌وکار است/),
      ).toBeTruthy(),
    );
    expect(screen.queryByText(/خطای ذخیره‌سازی/)).toBeNull();
    expect(screen.queryByText("تأیید مجدد هویت")).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("reports a missing artifact distinctly", async () => {
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/artifacts/ref-1") && init?.method === "DELETE") {
        return {
          ok: false,
          status: 404,
          data: { error: "artifact_not_found" },
          aborted: false,
        };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<ArtifactActions id="biz-1" artifactRef="ref-1" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "حذف" }));
    fireEvent.click(screen.getByRole("button", { name: "تأیید حذف" }));

    await waitFor(() =>
      expect(screen.getByText("این نسخه پیدا نشد یا پیش‌تر حذف شده است.")).toBeTruthy(),
    );
  });
});
