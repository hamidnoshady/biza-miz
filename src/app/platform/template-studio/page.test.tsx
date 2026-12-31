// @vitest-environment jsdom

/**
 * Issue #1590 — mounted Template Studio governance flow.
 *
 * Saving sends the server-validated typed template with expectedVersion;
 * publishing a recorded working copy that answers `403 recent_auth_required`
 * opens the shared step-up panel and replays the exact lifecycle body once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({ api: vi.fn(), can: vi.fn() }));

vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, api: mocks.api, useCan: () => mocks.can };
});

import TemplateStudioPage from "./page";
import { PLAYBOOK_CATALOG } from "@/lib/playbooks/catalog";

const LEAD = PLAYBOOK_CATALOG[0]!;

function ok(data: unknown) {
  return { ok: true, status: 200, data, aborted: false };
}

function record(overrides: Record<string, unknown> = {}) {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    templateKey: LEAD.key,
    template: LEAD,
    status: "published",
    version: 2,
    publishedVersion: 1,
    updatedBy: "admin-1",
    updatedAt: "2026-12-31T10:00:00.000Z",
    publishedAt: "2026-12-31T09:00:00.000Z",
    ...overrides,
  };
}

function revisions(rec = record()) {
  return [
    {
      version: rec.version,
      template: rec.template,
      createdBy: "admin-1",
      createdAt: "2026-12-31T10:00:00.000Z",
      publishedAt: rec.publishedVersion === rec.version ? "2026-12-31T10:00:00.000Z" : null,
      live: rec.publishedVersion === rec.version,
    },
    {
      version: 1,
      template: { ...LEAD, localized: { ...LEAD.localized, titleFa: "عنوان قبلی" } },
      createdBy: "admin-1",
      createdAt: "2026-12-31T09:00:00.000Z",
      publishedAt: "2026-12-31T09:00:00.000Z",
      live: rec.publishedVersion === 1,
    },
  ];
}

beforeEach(() => {
  mocks.api.mockReset();
  mocks.can.mockReset();
  mocks.can.mockImplementation(() => true);
});

afterEach(() => {
  cleanup();
});

describe("TemplateStudioPage", () => {
  it("loads the registry, previews synthetically and saves a typed draft with expectedVersion", async () => {
    let savedBody: Record<string, unknown> | null = null;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/template-studio" && (init?.method ?? "GET") === "GET") {
        return ok({ templates: [record()] });
      }
      if (url === "/api/platform/template-studio/preview") {
        return ok({
          publishable: true,
          problems: [],
          rows: [{ scenarioId: "solo:food_service", labelFa: "solo / food_service", visible: true, launchable: true, state: "available", reasonsFa: [] }],
        });
      }
      if (url === `/api/platform/template-studio/${LEAD.key}` && (init?.method ?? "GET") === "GET") {
        return ok({ template: record(), revisions: revisions() });
      }
      if (url === "/api/platform/template-studio" && init?.method === "POST") {
        savedBody = JSON.parse(String(init.body));
        return ok({ ok: true, id: "id", templateKey: LEAD.key, version: 3, created: false });
      }
      if (url.startsWith("/api/platform/template-studio/") && init?.method === "POST") {
        return ok({ ok: true, template: record({ version: 3, publishedVersion: 3 }) });
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<TemplateStudioPage />);
    await waitFor(() => expect(screen.getByDisplayValue(LEAD.localized.titleFa)).toBeTruthy());
    await waitFor(() => expect(screen.getByText("قابل انتشار")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("عنوان فارسی"), {
      target: { value: "پیگیری سریع سرنخ تازه" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ذخیرهٔ نسخهٔ/ }));

    await waitFor(() => expect(savedBody).not.toBeNull());
    expect(savedBody).toMatchObject({
      expectedVersion: 2,
      template: expect.objectContaining({
        key: LEAD.key,
        version: "1.0.1",
        localized: expect.objectContaining({ titleFa: "پیگیری سریع سرنخ تازه" }),
      }),
    });
    expect(screen.getByText(/پیش‌نویس ذخیره شد/)).toBeTruthy();
  });

  it("steps up on stale auth and replays the same publish request once", async () => {
    let publishedBody: Record<string, unknown> | null = null;
    let publishCalls = 0;
    let live = false;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/template-studio" && (init?.method ?? "GET") === "GET") {
        return ok({ templates: [record({ version: live ? 2 : 2, publishedVersion: live ? 2 : 1 })] });
      }
      if (url === "/api/platform/template-studio/preview") {
        return ok({ publishable: true, problems: [], rows: [] });
      }
      if (url === `/api/platform/template-studio/${LEAD.key}` && (init?.method ?? "GET") === "GET") {
        const rec = record({ publishedVersion: live ? 2 : 1 });
        return ok({ template: rec, revisions: revisions(rec) });
      }
      if (url === `/api/platform/template-studio/${LEAD.key}` && init?.method === "POST") {
        publishCalls += 1;
        publishedBody = JSON.parse(String(init.body));
        if (publishCalls === 1) {
          return { ok: false, status: 403, data: { error: "recent_auth_required" }, aborted: false };
        }
        live = true;
        return ok({ ok: true, template: record({ publishedVersion: 2 }) });
      }
      if (url.endsWith("/api/platform/auth/step-up")) return ok({ ok: true });
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<TemplateStudioPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "انتشار نسخه" })).toBeTruthy());
    await waitFor(() => expect(screen.getByText("قابل انتشار")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "انتشار نسخه" }));

    await waitFor(() => expect(screen.getByText("تأیید مجدد هویت")).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/رمز عبور فعلی/), { target: { value: "pw-123" } });
    fireEvent.click(screen.getByRole("button", { name: "تأیید و ادامه" }));

    await waitFor(() => expect(screen.getByText(/نسخهٔ .* منتشر شد/)).toBeTruthy());
    expect(publishCalls).toBe(2);
    expect(publishedBody).toEqual({ action: "publish", version: 2 });
  });

  it("shows faithful refusal text and does not open step-up", async () => {
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/platform/template-studio" && (init?.method ?? "GET") === "GET") {
        return ok({ templates: [record()] });
      }
      if (url === "/api/platform/template-studio/preview") {
        return ok({ publishable: true, problems: [], rows: [] });
      }
      if (url === `/api/platform/template-studio/${LEAD.key}` && (init?.method ?? "GET") === "GET") {
        return ok({ template: record(), revisions: revisions() });
      }
      if (url === `/api/platform/template-studio/${LEAD.key}` && init?.method === "POST") {
        return { ok: false, status: 400, data: { error: "version_not_bumped" }, aborted: false };
      }
      return { ok: false, status: 404, data: { error: "not_found" }, aborted: false };
    });

    render(<TemplateStudioPage />);
    await waitFor(() => expect(screen.getByRole("button", { name: "انتشار نسخه" })).toBeTruthy());
    await waitFor(() => expect(screen.getByText("قابل انتشار")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "انتشار نسخه" }));

    await waitFor(() => expect(screen.getByText(/نسخهٔ معنایی باید افزایش یابد/)).toBeTruthy());
    expect(screen.queryByText("تأیید مجدد هویت")).toBeNull();
  });
});
