// @vitest-environment jsdom

/**
 * Issue #981 — mounted update fleet controls.
 *
 * A rollout change that answers `403 recent_auth_required` must open the shared
 * step-up prompt and replay the same PATCH after verification instead of
 * collapsing into a generic failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, api: mocks.api, useCan: () => () => true };
});

import UpdatesPage from "./page";

const RELEASE_ID = "22222222-2222-4222-8222-222222222222";

const release = {
  id: RELEASE_ID,
  version: "1.2.0",
  buildCommit: "abcdef0123456789",
  buildId: "build-1",
  channel: "stable",
  status: "published",
  rolloutState: "internal",
  rolloutPercentage: 0,
  releasedAt: "2026-12-30T10:00:00.000Z",
  minimumSupportedVersion: null,
  mandatory: false,
  manifestSignature: "sig",
  installer: { url: "https://example.test/installer.exe", sha256: "a".repeat(64), size: 1048576, signatureRequired: true, expectedPublisher: "Bizamiz", expectedPublisherThumbprint: "A".repeat(40) },
  database: { migrationVersion: null, minimumSchemaVersion: null, maximumSchemaVersion: null, backupRequired: false },
  releaseNotes: [],
  recovery: { knownGoodVersion: null, notes: null },
};

const fleet = {
  devices: [],
  releases: [release],
  summary: { installations: 0, upToDate: 0, updateAvailable: 0, offline: 0, problems: 0 },
};

function ok(data: unknown) {
  return { ok: true, status: 200, data, aborted: false };
}

beforeEach(() => {
  mocks.api.mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
});

describe("UpdatesPage", () => {
  it("steps up on stale auth and replays the same rollout PATCH once", async () => {
    let patchCalls = 0;
    const bodies: string[] = [];
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/updates" && (init?.method ?? "GET") === "GET") return ok(fleet);
      if (url === `/api/platform/updates/releases/${RELEASE_ID}` && init?.method === "PATCH") {
        patchCalls += 1;
        bodies.push(String(init.body));
        if (patchCalls === 1) {
          return { ok: false, status: 403, data: { error: "recent_auth_required" }, aborted: false };
        }
        return ok({ release: { ...release, rolloutState: "pilot", rolloutPercentage: 5 } });
      }
      if (url.endsWith("/api/platform/auth/step-up")) return ok({ ok: true });
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<UpdatesPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "آزمایشی ۵٪" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "آزمایشی ۵٪" }));

    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/رمز عبور فعلی/), { target: { value: "pw-123" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ادامه" }));

    await waitFor(() => expect(screen.getByText(/انتشار آزمایشی ۵٪ نسخه 1.2.0 ثبت شد/)).toBeTruthy());
    expect(patchCalls).toBe(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(bodies[0])).toEqual({
      status: "published",
      rolloutState: "pilot",
      rolloutPercentage: 5,
    });
  });

  it("shows a faithful rollout error without opening step-up", async () => {
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/updates" && (init?.method ?? "GET") === "GET") return ok(fleet);
      if (url === `/api/platform/updates/releases/${RELEASE_ID}` && init?.method === "PATCH") {
        return { ok: false, status: 400, data: { error: "invalid_rollout_percentage" }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<UpdatesPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "آزمایشی ۵٪" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "آزمایشی ۵٪" }));

    await waitFor(() =>
      expect(screen.getByText(/درصد انتشار برای این مرحله مجاز نیست/)).toBeTruthy(),
    );
    expect(screen.queryByText("تأیید مجدد هویت")).toBeNull();
  });
});
