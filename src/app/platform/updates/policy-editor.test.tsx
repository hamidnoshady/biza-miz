// @vitest-environment jsdom

/**
 * Issue #981 — Superadmin update policy editor.
 *
 * The editor must show the effective policy plus recent audit history, replay
 * the same policy write after recent-auth step-up, refresh on optimistic
 * version conflicts, and keep domain errors faithful.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, api: mocks.api };
});

import { PolicyEditor, type PolicyDevice } from "./policy-editor";

const device: PolicyDevice = {
  siteDeviceId: "33333333-3333-4333-8333-333333333333",
  businessId: "11111111-1111-4111-8111-111111111111",
  locationId: "44444444-4444-4444-8444-444444444444",
  businessName: "فروشگاه نمونه",
  locationName: "شعبه مرکزی",
  deviceName: "صندوق ۱",
};

const overview = {
  platform: { scope: "platform", patch: {}, version: 2, reason: null, updatedAt: null },
  layers: [
    {
      scope: "business",
      patch: { automaticChecks: false },
      version: 2,
      reason: "تست",
      updatedAt: "2026-12-29T10:00:00.000Z",
      locationId: null,
      siteDeviceId: null,
    },
  ],
  history: [
    {
      id: "audit-1",
      at: "2026-12-30T10:00:00.000Z",
      adminId: "admin-1",
      adminName: "مدیر ارشد",
      entityId: "business:5",
      reason: "توقف اضطراری برای بررسی",
      target: { scope: "business", businessId: device.businessId },
      version: 5,
      set: { hold: true },
      clear: [],
      before: { hold: false },
      after: { hold: true },
    },
  ],
};

const effective = {
  policy: {
    automaticChecks: true,
    backgroundDownload: true,
    automaticInstall: "off",
    channel: "stable",
    hold: false,
  },
  sources: {
    automaticChecks: "default",
    backgroundDownload: "default",
    automaticInstall: "business",
    channel: "default",
    hold: "default",
  },
  policyVersion: 5,
  channel: "stable",
  targetVersion: "1.2.0",
  withheldReason: null,
};

function ok(data: unknown) {
  return { ok: true, status: 200, data, aborted: false };
}

function fail(status: number, error: string) {
  return { ok: false, status, data: { error }, aborted: false };
}

function renderEditor(overrides: Partial<React.ComponentProps<typeof PolicyEditor>> = {}) {
  const onSaved = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <PolicyEditor
      device={device}
      releases={[]}
      canManage
      open
      onOpenChange={onOpenChange}
      onSaved={onSaved}
      {...overrides}
    />,
  );
  return { onSaved, onOpenChange };
}

/**
 * The edit form is seeded and its reason cleared in a passive effect once the
 * business layer arrives. Wait for that seed (`automaticChecks: false` renders
 * as «خیر») before typing, so a slow runner cannot clear the reason after the
 * test has already filled it in.
 */
async function waitForEditFormSeeded() {
  await waitFor(
    () => {
      const [automaticChecks] = screen.getAllByRole("combobox") as HTMLSelectElement[];
      expect(automaticChecks.value).toBe("false");
    },
    { timeout: 5_000 },
  );
}

beforeEach(() => {
  mocks.api.mockReset();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
});

describe("PolicyEditor", () => {
  it("shows effective policy, audit history and the reason/version of the last write", async () => {
    mocks.api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/platform/updates/policy?")) return ok(overview);
      if (url.startsWith("/api/platform/updates/policy/effective?")) return ok(effective);
      return fail(404, "not_found");
    });

    renderEditor();

    await waitFor(() => expect(screen.getByText("تاریخچهٔ تغییرات سیاست")).toBeTruthy());
    expect(screen.getByText("سیاست مؤثر برای این دستگاه")).toBeTruthy();
    expect(screen.getByText(/توقف اضطراری برای بررسی/)).toBeTruthy();
    expect(screen.getByText(/مدیر ارشد/)).toBeTruthy();
    expect(screen.getAllByText(/کلیدهای تغییرکرده/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/نسخهٔ ۵/).length).toBeGreaterThan(0);
  });

  it("steps up on stale auth and replays the exact same policy write once", async () => {
    let putCalls = 0;
    const bodies: string[] = [];
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/platform/updates/policy?")) return ok(overview);
      if (url.startsWith("/api/platform/updates/policy/effective?")) return ok(effective);
      if (url.endsWith("/api/platform/updates/policy") && init?.method === "PUT") {
        putCalls += 1;
        bodies.push(String(init.body));
        if (putCalls === 1) return fail(403, "recent_auth_required");
        return ok({ layer: { scope: "business", patch: { automaticChecks: true }, version: 3, reason: "روشن کردن بررسی", updatedAt: "2026-12-31T00:00:00.000Z" } });
      }
      if (url.endsWith("/api/platform/auth/step-up")) return ok({ ok: true });
      return fail(404, "not_found");
    });

    const { onSaved } = renderEditor();
    await waitFor(() => expect(screen.getByText("نسخهٔ ۵")).toBeTruthy());
    await waitForEditFormSeeded();

    const reasonInput = screen.getByLabelText(/دلیل تغییر/) as HTMLInputElement;
    fireEvent.change(reasonInput, { target: { value: "روشن کردن بررسی" } });
    expect(reasonInput.value).toBe("روشن کردن بررسی");
    const saveButton = screen.getByRole("button", { name: "ذخیرهٔ سیاست این سطح" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    await waitFor(() => expect(putCalls).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    expect(screen.queryByText(/دسترسی لازم/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/رمز عبور فعلی/), { target: { value: "pw-123" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ادامه" }));

    await waitFor(() => expect(screen.getByText(/سیاست کسب‌وکار ذخیره شد/)).toBeTruthy());
    expect(putCalls).toBe(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(bodies[0])).toMatchObject({
      target: { scope: "business", businessId: device.businessId },
      reason: "روشن کردن بررسی",
      expectedVersion: 2,
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("reloads on a version conflict and reports it faithfully", async () => {
    let loadCount = 0;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith("/api/platform/updates/policy?")) {
        loadCount += 1;
        return ok(overview);
      }
      if (url.startsWith("/api/platform/updates/policy/effective?")) return ok(effective);
      if (url.endsWith("/api/platform/updates/policy") && init?.method === "PUT") {
        return fail(409, "version_conflict");
      }
      return fail(404, "not_found");
    });

    renderEditor();
    await waitFor(() => expect(screen.getByText("نسخهٔ ۵")).toBeTruthy());
    await waitForEditFormSeeded();
    fireEvent.change(screen.getByLabelText(/دلیل تغییر/), { target: { value: "تغییر هم‌زمان" } });
    const saveButton = screen.getByRole("button", { name: "ذخیرهٔ سیاست این سطح" }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    await waitFor(() =>
      expect(screen.getByText(/سیاست در این فاصله توسط مدیر دیگری تغییر کرده است/)).toBeTruthy(),
    );
    expect(loadCount).toBeGreaterThanOrEqual(2);
  });

  it("requires a reason before enabling the save action", async () => {
    mocks.api.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/platform/updates/policy?")) return ok({ ...overview, history: [] });
      if (url.startsWith("/api/platform/updates/policy/effective?")) return ok(effective);
      return fail(404, "not_found");
    });

    renderEditor();
    await waitFor(() => expect(screen.getByText("هنوز تغییر سیاستی ثبت نشده است.")).toBeTruthy());
    await waitForEditFormSeeded();
    const save = screen.getByRole("button", { name: "ذخیرهٔ سیاست این سطح" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/دلیل تغییر/), { target: { value: "  " } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/دلیل تغییر/), { target: { value: "دلیل معتبر" } });
    expect(save.disabled).toBe(false);
  });
});
