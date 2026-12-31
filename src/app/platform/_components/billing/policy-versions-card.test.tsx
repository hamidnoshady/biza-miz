// @vitest-environment jsdom

/**
 * #1379 — policy-version administration card: guarded create form and explicit
 * tenant enrolment with optimistic expected version.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
};
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));
vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { CapabilityContext } from "../../_lib/capability-context";
import { BillingTabBar } from "./tab-bar";
import { PolicyVersionsCard } from "./policy-versions-card";
import { UnsavedChangesProvider } from "./unsaved-changes-provider";

const BUSINESS = "11111111-1111-4111-8111-111111111111";

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, data, code: undefined };
}

const VERSION = {
  version: 2,
  status: "active",
  effectiveFrom: "2026-12-31T12:00:00.000Z",
  note: "سیاست زمستان",
  snapshot: { note: "test" },
  createdBy: "admin-1",
  createdAt: "2026-12-31T12:00:00.000Z",
};

function renderCard(onChange = vi.fn()) {
  render(
    <AppRouterContext.Provider value={router as never}>
      <CapabilityContext.Provider value={["billing.view", "billing.manage"]}>
        <UnsavedChangesProvider>
          <PolicyVersionsCard />
          <BillingTabBar active="policies" onChange={onChange} can={() => true} />
        </UnsavedChangesProvider>
      </CapabilityContext.Provider>
    </AppRouterContext.Provider>,
  );
  return { onChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/platform/billing?tab=policies");
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url === "/api/platform/billing/policy-versions" && (init?.method ?? "GET") === "GET") {
      return response({
        versions: [VERSION],
        businesses: [
          {
            id: BUSINESS,
            name: "کسب‌وکار الف",
            planKey: "business",
            enrollment: null,
          },
        ],
      });
    }
    if (
      url === `/api/platform/billing/businesses/${BUSINESS}/commercial-policy` &&
      init?.method === "PUT"
    ) {
      return response({
        policy: {
          businessId: BUSINESS,
          policyVersion: 2,
          enrolled: true,
          enrolledAt: "2026-12-31T12:10:00.000Z",
          source: "enrolled",
          independentApps: false,
          note: "ثبت‌نام",
        },
      });
    }
    return response({});
  });
});

afterEach(() => cleanup());

describe("PolicyVersionsCard", () => {
  it("lists versions and guards the create form through the shared unsaved dialog", async () => {
    const { onChange } = renderCard();
    expect(await screen.findByText(/سیاست زمستان/)).toBeTruthy();
    const note = screen.getByLabelText(/یادداشت سیاست/) as HTMLInputElement;
    const tab = screen.getByRole("button", { name: "تعرفه مصرف و اعتبار" });

    fireEvent.change(note, { target: { value: "پیش‌نویس جدید" } });
    fireEvent.click(tab);
    expect((await screen.findByRole("dialog")).textContent).toContain("تغییرات ذخیره‌نشده");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));

    fireEvent.change(note, { target: { value: "" } });
    fireEvent.click(tab);
    expect(onChange).toHaveBeenCalledWith("usage");
  });

  it("enrols a legacy business only after explicit submit with the expected version", async () => {
    renderCard();
    const select = (await screen.findByLabelText(/کسب‌وکار/)) as HTMLSelectElement;
    await screen.findByRole("option", { name: /کسب‌وکار الف/ });
    fireEvent.change(select, { target: { value: BUSINESS } });

    const note = (await screen.findByLabelText(/یادداشت ثبت‌نام/)) as HTMLInputElement;
    fireEvent.change(note, { target: { value: "ثبت‌نام" } });
    const save = screen.getByRole("button", { name: "ذخیرهٔ ثبت‌نام سیاست" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        `/api/platform/billing/businesses/${BUSINESS}/commercial-policy`,
        expect.objectContaining({
          method: "PUT",
          body: {
            policyVersion: 2,
            expectedPolicyVersion: 0,
            note: "ثبت‌نام",
            independentApps: false,
          },
        }),
      ),
    );
    expect(await screen.findByText(/ذخیره شد/)).toBeTruthy();
  });
});
