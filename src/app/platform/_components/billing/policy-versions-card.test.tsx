// @vitest-environment jsdom

/**
 * #1379 — policy-version administration card: guarded create form, explicit
 * tenant enrolment with optimistic version + revision token, draft retention
 * across list refreshes, and complete business search/paging.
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

const BUSINESS_ROW = {
  id: BUSINESS,
  name: "کسب‌وکار الف",
  planKey: "business",
  enrollment: null,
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
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
    if (
      url.startsWith("/api/platform/billing/policy-versions?") &&
      (init?.method ?? "GET") === "GET"
    ) {
      return response({
        versions: [VERSION],
        businesses: [BUSINESS_ROW],
        businessTotal: 1,
        businessLimit: 25,
        businessOffset: 0,
        businessQuery: "",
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

  it("enrols a legacy business only after explicit submit with the expected version and revision token", async () => {
    renderCard();
    const select = (await screen.findByLabelText("کسب‌وکار")) as HTMLSelectElement;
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
            expectedEnrolledAt: null,
            note: "ثبت‌نام",
            independentApps: false,
          },
        }),
      ),
    );
    expect(await screen.findByText(/ذخیره شد/)).toBeTruthy();
  });

  it("keeps a dirty enrolment draft when a version refresh runs after retire", async () => {
    let retired = false;
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (
        url.startsWith("/api/platform/billing/policy-versions?") &&
        (init?.method ?? "GET") === "GET"
      ) {
        return response({
          versions: [{ ...VERSION, status: retired ? "retired" : "active" }],
          businesses: [BUSINESS_ROW],
          businessTotal: 1,
          businessLimit: 25,
          businessOffset: 0,
          businessQuery: "",
        });
      }
      if (url === "/api/platform/billing/policy-versions" && init?.method === "POST") {
        const body = (init.body ?? {}) as { action?: string };
        if (body.action === "retire") retired = true;
        return response({ policyVersion: { ...VERSION, status: "retired" } });
      }
      return response({});
    });

    renderCard();
    const select = (await screen.findByLabelText("کسب‌وکار")) as HTMLSelectElement;
    await screen.findByRole("option", { name: /کسب‌وکار الف/ });
    fireEvent.change(select, { target: { value: BUSINESS } });

    const note = (await screen.findByLabelText(/یادداشت ثبت‌نام/)) as HTMLInputElement;
    const independent = screen.getByLabelText(
      /برنامه‌های مستقل فعال باشد/,
    ) as HTMLInputElement;
    fireEvent.change(note, { target: { value: "یادداشت در حال ویرایش" } });
    fireEvent.click(independent);

    fireEvent.click(screen.getByRole("button", { name: "بازنشسته‌سازی" }));
    expect(await screen.findByText(/بازنشسته شد/)).toBeTruthy();
    await waitFor(() =>
      expect(
        mocks.platformFetch.mock.calls.some(
          ([url, init]) =>
            url.startsWith("/api/platform/billing/policy-versions?") &&
            (init?.method ?? "GET") === "GET",
        ),
      ).toBe(true),
    );
    expect(note.value).toBe("یادداشت در حال ویرایش");
    expect(independent.checked).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows total count and supports server search and paging without silent truncation", async () => {
    const requests: string[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (
        url.startsWith("/api/platform/billing/policy-versions?") &&
        (init?.method ?? "GET") === "GET"
      ) {
        requests.push(url);
        const parsed = new URL(url, "https://example.test");
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        const query = parsed.searchParams.get("q") ?? "";
        return response({
          versions: [VERSION],
          businesses: [
            {
              ...BUSINESS_ROW,
              name: query ? "کسب‌وکار جستجوشده" : offset === 0 ? "کسب‌وکار الف" : "کسب‌وکار صفحهٔ دوم",
            },
          ],
          businessTotal: query ? 1 : 60,
          businessLimit: 25,
          businessOffset: offset,
          businessQuery: query,
        });
      }
      return response({});
    });

    renderCard();
    expect(await screen.findByText("نمایش ۱ تا ۱ از ۶۰ کسب‌وکار.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    await waitFor(() =>
      expect(requests.some((url) => url.includes("offset=25"))).toBe(true),
    );
    expect(await screen.findByRole("option", { name: /کسب‌وکار صفحهٔ دوم/ })).toBeTruthy();

    const search = screen.getByLabelText(/جستجوی کسب‌وکار/) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "بانک" } });
    fireEvent.click(screen.getByRole("button", { name: "جستجو" }));
    await waitFor(() =>
      expect(
        requests.some((url) => {
          const decoded = decodeURIComponent(url);
          return decoded.includes("q=بانک") && decoded.includes("offset=0");
        }),
      ).toBe(true),
    );
    expect(await screen.findByText(/برای «بانک»/)).toBeTruthy();
  });
});
