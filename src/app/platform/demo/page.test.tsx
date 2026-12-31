// @vitest-environment jsdom

/**
 * Issue #1343 — the «مدیریت دمو» console page.
 *
 * Pins the operator-facing contract: read-only operators see no terminate
 * controls; managers can end a live session only through the confirmation
 * dialog with an optional reason; filters and pagination drive the API query;
 * errors stay inside the dialog and a non-demo deployment explains itself
 * instead of showing an empty table as if the stack were healthy.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/platform/demo",
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children?: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("../ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../ui")>();
  return { ...actual, api: mocks.api };
});

import { CapabilityContext } from "../ui";
import { platformErrorText } from "@/lib/platform-errors";
import PlatformDemoPage from "./page";

const ACTIVE_ID = "22222222-2222-4222-8222-222222222222";
const EXPIRED_ID = "33333333-3333-4333-8333-333333333333";

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: ACTIVE_ID,
    businessId: "44444444-4444-4444-8444-444444444444",
    businessName: "فروشگاه نمونه",
    businessSubdomain: "demo-abc123",
    industry: "jewelry",
    templateVersion: "jewelry-v2",
    createdAt: "2026-12-31T10:00:00.000Z",
    expiresAt: "2026-12-31T11:00:00.000Z",
    revokedAt: null,
    provisioningState: "ready",
    cleanupState: "pending",
    status: "active",
    ...overrides,
  };
}

function listData(overrides: Record<string, unknown> = {}) {
  return {
    sessions: [session()],
    total: 1,
    limit: 25,
    offset: 0,
    query: "",
    status: "",
    industry: "",
    health: {
      total: 1,
      active: 1,
      provisioning: 0,
      cleanup: 0,
      expired: 0,
      revoked: 0,
      cleanupFailed: 0,
      cleanupOutstanding: 0,
    },
    industries: [
      {
        industry: "jewelry",
        total: 1,
        active: 1,
        provisioning: 0,
        templateVersions: ["jewelry-v2"],
        latestCreatedAt: "2026-12-31T10:00:00.000Z",
        latestExpiresAt: "2026-12-31T11:00:00.000Z",
      },
    ],
    deployment: { profile: "demo", databaseVerified: true },
    generatedAt: "2026-12-31T10:45:00.000Z",
    ...overrides,
  };
}

function ok(data: unknown, status = 200) {
  return { ok: true, status, data, aborted: false };
}

function fail(code: string, status = 400) {
  return { ok: false, status, data: { error: code }, aborted: false };
}

function renderPage(capabilities: Array<"demo.read" | "demo.manage">) {
  return render(
    <CapabilityContext.Provider value={capabilities}>
      <PlatformDemoPage />
    </CapabilityContext.Provider>,
  );
}

beforeEach(() => {
  mocks.api.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("the Demo management page", () => {
  it("renders the inventory for a read-only operator and hides terminate controls", async () => {
    mocks.api.mockResolvedValue(ok(listData()));
    renderPage(["demo.read"]);

    expect(await screen.findByText("فروشگاه نمونه")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "مدیریت دمو" })).toBeTruthy();
    expect(screen.getByText(/سطح دسترسی شما فقط مشاهده است/)).toBeTruthy();
    expect(screen.getByText("نسخه‌های قالب مشاهده‌شده به‌ازای صنعت")).toBeTruthy();
    expect(screen.getAllByText("طلا و جواهر").length).toBeGreaterThan(0);
    expect(screen.getAllByText("jewelry-v2").length).toBeGreaterThan(0);
    expect(screen.getByText("demo-abc123")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "پایان نشست" })).toBeNull();
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(mocks.api.mock.calls[0][0]).toBe("/api/platform/demo/sessions?limit=25&offset=0");
  });

  it("terminates a live session through the confirmation dialog and sends the reason", async () => {
    let terminated = false;
    mocks.api.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        terminated = true;
        return ok({ session: session({ status: "revoked", revokedAt: "2026-12-31T10:42:00.000Z" }) });
      }
      return ok(
        listData(
          terminated
            ? {
                sessions: [session({ status: "revoked", revokedAt: "2026-12-31T10:42:00.000Z" })],
              }
            : {},
        ),
      );
    });

    renderPage(["demo.read", "demo.manage"]);
    await screen.findByText("فروشگاه نمونه");
    expect(screen.getByRole("button", { name: "پایان نشست" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "پایان نشست" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("demo-abc123");
    fireEvent.change(within(dialog).getByLabelText("دلیل پایان نشست دمو"), {
      target: { value: "پایان دستی" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "پایان نشست" }));

    await waitFor(() => {
      expect(mocks.api).toHaveBeenCalledWith("/api/platform/demo/sessions", {
        method: "POST",
        body: JSON.stringify({ action: "terminate", id: ACTIVE_ID, reason: "پایان دستی" }),
      });
    });
    expect(await screen.findByText(/نشست دمو «فروشگاه نمونه» پایان یافت/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The list reloads after success.
    await waitFor(() => {
      const getCalls = mocks.api.mock.calls.filter((call) => call[0]?.startsWith("/api/platform/demo/sessions?"));
      expect(getCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("shows only one terminate button for live sessions, not expired or revoked ones", async () => {
    mocks.api.mockResolvedValue(
      ok(
        listData({
          sessions: [
            session(),
            session({ id: EXPIRED_ID, businessName: "دموی منقضی", businessSubdomain: "demo-old", status: "expired" }),
          ],
          total: 2,
        }),
      ),
    );
    renderPage(["demo.read", "demo.manage"]);
    await screen.findByText("دموی منقضی");
    expect(screen.getAllByRole("button", { name: "پایان نشست" })).toHaveLength(1);
  });

  it("keeps the dialog open and shows the translated error when termination conflicts", async () => {
    mocks.api.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return fail("demo_session_not_active", 409);
      return ok(listData());
    });
    renderPage(["demo.read", "demo.manage"]);
    await screen.findByText("فروشگاه نمونه");
    fireEvent.click(screen.getByRole("button", { name: "پایان نشست" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "پایان نشست" }));

    expect(await within(dialog).findByText(platformErrorText("demo_session_not_active"))).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    // A conflict triggers a refresh so the stale row can update.
    await waitFor(() => {
      const getCalls = mocks.api.mock.calls.filter((call) => call[0]?.startsWith("/api/platform/demo/sessions?"));
      expect(getCalls.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("drives status, industry, search and pagination through the API query", async () => {
    mocks.api.mockResolvedValue(ok(listData({ total: 30 })));
    renderPage(["demo.read"]);
    await screen.findByText("فروشگاه نمونه");

    fireEvent.change(screen.getByLabelText("فیلتر وضعیت نشست دمو"), {
      target: { value: "active" },
    });
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some((call) => String(call[0]).includes("status=active")),
      ).toBe(true),
    );

    fireEvent.change(screen.getByLabelText("فیلتر صنعت نشست دمو"), {
      target: { value: "jewelry" },
    });
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some((call) => String(call[0]).includes("industry=jewelry")),
      ).toBe(true),
    );

    fireEvent.change(screen.getByLabelText("جست‌وجو در نشست‌های دمو"), {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "اعمال فیلتر" }));
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some(
          (call) =>
            String(call[0]).includes("status=active") &&
            String(call[0]).includes("industry=jewelry") &&
            String(call[0]).includes("q=abc"),
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "بعدی" }));
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some(
          (call) =>
            String(call[0]).includes("offset=25") && String(call[0]).includes("q=abc"),
        ),
      ).toBe(true),
    );

    fireEvent.click(screen.getByRole("button", { name: "پاک‌کردن فیلترها" }));
    await waitFor(() =>
      expect(
        mocks.api.mock.calls.some(
          (call) =>
            String(call[0]) === "/api/platform/demo/sessions?limit=25&offset=0",
        ),
      ).toBe(true),
    );
  });

  it("explains a non-demo deployment and offers a retry instead of an empty table", async () => {
    mocks.api.mockResolvedValue(fail("demo_deployment_required", 404));
    renderPage(["demo.read"]);
    expect(await screen.findByText(platformErrorText("demo_deployment_required"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "تلاش دوباره" })).toBeTruthy();
    expect(screen.queryByText("نسخه‌های قالب مشاهده‌شده به‌ازای صنعت")).toBeNull();
  });

  it("shows an explicit empty state for a fresh demo stack", async () => {
    mocks.api.mockResolvedValue(
      ok(
        listData({
          sessions: [],
          total: 0,
          industries: [],
          health: {
            total: 0,
            active: 0,
            provisioning: 0,
            cleanup: 0,
            expired: 0,
            revoked: 0,
            cleanupFailed: 0,
            cleanupOutstanding: 0,
          },
        }),
      ),
    );
    renderPage(["demo.read"]);
    expect(await screen.findByText("هنوز نشست دمویی ثبت نشده است.")).toBeTruthy();
    expect(screen.getByText("هنوز نشست دمویی برای گزارش صنعت‌ها ثبت نشده است.")).toBeTruthy();
  });
});
