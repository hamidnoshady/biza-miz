// @vitest-environment jsdom

/**
 * #1382 — Superadmin coupon catalogue card: guarded create/edit with optimistic
 * tokens, status transitions, draft retention across list refreshes, search and
 * server paging, and read-only capability behavior.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import { todayIsoDate } from "@/lib/jalali";
import type { PlatformCapability } from "@/lib/platform-admin";
import { CapabilityContext } from "../../_lib/capability-context";
import { BillingTabBar } from "./tab-bar";
import { CouponManagerCard } from "./coupon-manager-card";
import { UnsavedChangesProvider } from "./unsaved-changes-provider";

const COUPON_ID = "22222222-2222-4222-8222-222222222222";
const UPDATED_AT = "2026-12-31T12:00:00.000Z";

function response(data: unknown, status = 200) {
  if (status < 400) return { ok: true, status, data, code: undefined };
  const body =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  const code = typeof body?.error === "string" ? body.error : undefined;
  return { ok: false, status, code, body };
}

const COUPON = {
  id: COUPON_ID,
  code: "NOWRUZ-1405",
  description: "تخفیف نوروز",
  discountKind: "percent",
  percentBasisPoints: 2000,
  amountRial: null,
  minTermMonths: 1,
  validFrom: "2026-03-01T00:00:00.000Z",
  validUntil: null,
  maxRedemptions: 100,
  maxRedemptionsPerBusiness: 1,
  redeemedCount: 3,
  status: "active",
  createdBy: "admin-1",
  createdAt: "2026-02-01T10:00:00.000Z",
  updatedAt: UPDATED_AT,
  stats: {
    activeHolds: 2,
    redemptionRows: 3,
    releasedAttempts: 1,
    redeemedDiscountRial: 15_000_000,
    remainingCapacity: 95,
  },
};

function renderCard(capabilities: PlatformCapability[] = ["billing.view", "billing.manage"], onChange = vi.fn()) {
  render(
    <AppRouterContext.Provider value={router as never}>
      <CapabilityContext.Provider value={capabilities}>
        <UnsavedChangesProvider>
          <CouponManagerCard />
          <BillingTabBar active="overview" onChange={onChange} can={() => true} />
        </UnsavedChangesProvider>
      </CapabilityContext.Provider>
    </AppRouterContext.Provider>,
  );
  return { onChange };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/platform/billing/coupons");
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
      return response({
        coupons: [COUPON],
        total: 1,
        limit: 25,
        offset: 0,
        query: "",
        status: "",
      });
    }
    if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
      return response({ coupon: COUPON });
    }
    return response({});
  });
});

afterEach(() => cleanup());

describe("CouponManagerCard", () => {
  it("lists coupons with redemption stats and hides write controls for view-only admins", async () => {
    renderCard(["billing.view"]);
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    expect(within(article).getByText("NOWRUZ-1405")).toBeTruthy();
    expect(within(article).getByText("۲۰٪")).toBeTruthy();
    expect(within(article).getByText("۱٬۵۰۰٬۰۰۰ تومان")).toBeTruthy();
    expect(within(article).getByText("۹۵")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "فرم ایجاد کوپن" })).toBeNull();
    expect(within(article).queryByRole("button", { name: /ویرایش/ })).toBeNull();
    expect(screen.getByText(/دسترسی شما فقط خواندنی است/)).toBeTruthy();
  });

  it("loads and toggles coupon detail redemption and audit history for view-only admins", async () => {
    mocks.platformFetch.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/platform/billing/coupons?") ) {
        return response({
          coupons: [COUPON],
          total: 1,
          limit: 25,
          offset: 0,
          query: "",
          status: "",
        });
      }
      if (url.startsWith("/api/platform/billing/coupons/detail?id=")) {
        return response({
          coupon: COUPON,
          redemptions: [
            {
              id: "44444444-4444-4444-8444-444444444444",
              businessId: "33333333-3333-4333-8333-333333333333",
              businessName: "کسب‌وکار نمونه",
              quoteId: null,
              status: "redeemed",
              amountRial: 5_000_000,
              reservedUntil: "2026-12-31T12:30:00.000Z",
              redeemedAt: "2026-12-31T12:05:00.000Z",
              createdAt: "2026-12-31T12:00:00.000Z",
            },
          ],
          audit: [
            {
              id: "99",
              action: "billing.coupon.updated",
              entityId: COUPON_ID,
              payload: null,
              createdAt: "2026-12-31T12:00:00.000Z",
              actorName: "مدیر پلتفرم",
              actorRole: "superadmin",
            },
          ],
          limits: { history: 50 },
        });
      }
      return response({});
    });
    renderCard(["billing.view"]);
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    fireEvent.click(within(article).getByRole("button", { name: /جزئیات و تاریخچه/ }));
    expect(await screen.findByText("کسب‌وکار نمونه")).toBeTruthy();
    expect(screen.getByText("تاریخچهٔ تغییرات کوپن")).toBeTruthy();
    expect(screen.getByText("ویرایش کوپن")).toBeTruthy();
    expect(screen.getByText(/مصرف‌شده ·/)).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(([url]) =>
        String(url).includes(`/api/platform/billing/coupons/detail?id=${COUPON_ID}`),
      ),
    ).toBe(true);

    fireEvent.click(within(article).getByRole("button", { name: /جزئیات و تاریخچه/ }));
    expect(screen.queryByText("کسب‌وکار نمونه")).toBeNull();
  });

  it("creates a coupon with normalized code, Toman-to-Rial conversion and Tehran validity boundaries", async () => {
    let posted: Record<string, unknown> | null = null;
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        return response({ coupons: [COUPON], total: 1, limit: 25, offset: 0, query: "", status: "" });
      }
      if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
        posted = init.body as Record<string, unknown>;
        return response({ coupon: { ...COUPON, code: "NOWRUZ-1405" } });
      }
      return response({});
    });
    renderCard();
    await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });

    const form = screen.getByRole("form", { name: "فرم ایجاد کوپن" });
    fireEvent.change(within(form).getByLabelText(/^کد کوپن/), {
      target: { value: "  nowruz-1405 " },
    });
    fireEvent.change(within(form).getByLabelText(/^توضیح/), {
      target: { value: "کمپین نوروز" },
    });
    fireEvent.change(within(form).getByLabelText(/^درصد تخفیف/), {
      target: { value: "20" },
    });
    fireEvent.change(within(form).getByLabelText(/^سقف کل مصرف/), {
      target: { value: "50" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "ثبت کوپن" }));

    await waitFor(() => expect(posted).not.toBeNull());
    expect(posted).toMatchObject({
      action: "create",
      code: "NOWRUZ-1405",
      description: "کمپین نوروز",
      discountKind: "percent",
      percentBasisPoints: 2000,
      amountRial: null,
      minTermMonths: 1,
      validUntil: null,
      maxRedemptions: 50,
      maxRedemptionsPerBusiness: 1,
      status: "paused",
      validFrom: new Date(`${todayIsoDate()}T00:00:00+03:30`).toISOString(),
    });
    expect(await screen.findByText(/کوپن «NOWRUZ-1405» ثبت شد/)).toBeTruthy();
  });

  it("supports fixed discounts validated as Toman and rejects invalid client input before POST", async () => {
    renderCard();
    await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    const form = screen.getByRole("form", { name: "فرم ایجاد کوپن" });
    fireEvent.change(within(form).getByLabelText(/^کد کوپن/), {
      target: { value: "bad code" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "ثبت کوپن" }));
    expect(await screen.findByText(/کد کوپن باید ۲ تا ۶۴ نویسه/)).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(([, init]) => (init as { method?: string })?.method === "POST"),
    ).toBe(false);

    fireEvent.change(within(form).getByLabelText(/^کد کوپن/), {
      target: { value: "fixed-10" },
    });
    fireEvent.change(within(form).getByLabelText("نوع تخفیف"), {
      target: { value: "fixed" },
    });
    expect(within(form).queryByLabelText(/^درصد تخفیف/)).toBeNull();
    fireEvent.change(within(form).getByLabelText(/^مبلغ تخفیف/), {
      target: { value: "500000" },
    });
    const postedBodies: Record<string, unknown>[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        return response({ coupons: [COUPON], total: 1, limit: 25, offset: 0, query: "", status: "" });
      }
      if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
        postedBodies.push(init.body as Record<string, unknown>);
        return response({ coupon: { ...COUPON, code: "FIXED-10", discountKind: "fixed" } });
      }
      return response({});
    });
    fireEvent.click(within(form).getByRole("button", { name: "ثبت کوپن" }));
    await waitFor(() => expect(postedBodies).toHaveLength(1));
    expect(postedBodies[0]).toMatchObject({
      discountKind: "fixed",
      amountRial: 5_000_000,
      percentBasisPoints: null,
    });
  });

  it("edits with optimistic tokens, preserves dirty drafts across refresh, and updates tokens on conflict", async () => {
    const conflictUpdatedAt = "2026-12-31T12:05:00.000Z";
    const updateBodies: Record<string, unknown>[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        return response({ coupons: [COUPON], total: 1, limit: 25, offset: 0, query: "", status: "" });
      }
      if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
        const body = init.body as Record<string, unknown>;
        updateBodies.push(body);
        if (updateBodies.length === 1) {
          return response(
            {
              error: "coupon_conflict",
              current: { ...COUPON, updatedAt: conflictUpdatedAt, redeemedCount: 4 },
            },
            409,
          );
        }
        return response({ coupon: { ...COUPON, description: body.description } });
      }
      return response({});
    });
    renderCard();
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    fireEvent.click(within(article).getByRole("button", { name: /ویرایش/ }));

    const editForm = screen.getByRole("form", { name: "فرم ویرایش کوپن" });
    fireEvent.change(within(editForm).getByLabelText(/^توضیح/), {
      target: { value: "پیش‌نویس من" },
    });
    fireEvent.click(screen.getByRole("button", { name: "بازخوانی فهرست کوپن‌ها" }));
    await waitFor(() =>
      expect(
        mocks.platformFetch.mock.calls.some(
          ([url, init]) =>
            url.startsWith("/api/platform/billing/coupons?") &&
            (init as { method?: string })?.method !== "POST",
        ),
      ).toBe(true),
    );
    expect((within(editForm).getByLabelText(/^توضیح/) as HTMLInputElement).value).toBe(
      "پیش‌نویس من",
    );

    fireEvent.click(within(editForm).getByRole("button", { name: "ذخیرهٔ تغییرات کوپن" }));
    expect(await screen.findByText(/هم‌زمان توسط عملیات دیگری/)).toBeTruthy();
    expect(updateBodies[0]).toMatchObject({
      action: "update",
      id: COUPON_ID,
      expectedUpdatedAt: UPDATED_AT,
      expectedRedeemedCount: 3,
      description: "پیش‌نویس من",
      percentBasisPoints: 2000,
    });
    expect(updateBodies[0]).not.toHaveProperty("code");

    fireEvent.click(within(editForm).getByRole("button", { name: "ذخیرهٔ تغییرات کوپن" }));
    await waitFor(() => expect(updateBodies).toHaveLength(2));
    expect(updateBodies[1]).toMatchObject({
      expectedUpdatedAt: conflictUpdatedAt,
      expectedRedeemedCount: 4,
    });
    expect(await screen.findByText(/کوپن «NOWRUZ-1405» ذخیره شد/)).toBeTruthy();
  });

  it("pauses coupons with optimistic tokens and reports the transition", async () => {
    const transitions: Record<string, unknown>[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        return response({ coupons: [COUPON], total: 1, limit: 25, offset: 0, query: "", status: "" });
      }
      if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
        const body = init.body as Record<string, unknown>;
        transitions.push(body);
        const status = body.action === "retire" ? "retired" : body.action === "pause" ? "paused" : "active";
        return response({ coupon: { ...COUPON, status } });
      }
      return response({});
    });
    renderCard();
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    fireEvent.click(within(article).getByRole("button", { name: /توقف/ }));
    await waitFor(() => expect(transitions).toHaveLength(1));
    expect(transitions[0]).toMatchObject({
      action: "pause",
      id: COUPON_ID,
      expectedUpdatedAt: UPDATED_AT,
      expectedRedeemedCount: 3,
    });
    expect(await screen.findByText(/متوقف شد/)).toBeTruthy();
  });

  it("guards dirty edit cancellation through the shared unsaved dialog", async () => {
    renderCard();
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    fireEvent.click(within(article).getByRole("button", { name: /ویرایش/ }));
    const editForm = screen.getByRole("form", { name: "فرم ویرایش کوپن" });
    fireEvent.change(within(editForm).getByLabelText(/^توضیح/), {
      target: { value: "پیش‌نویس لغو" },
    });

    fireEvent.click(within(editForm).getByRole("button", { name: "انصراف از ویرایش" }));
    expect((await screen.findByRole("dialog")).textContent).toContain("تغییرات ذخیره‌نشده");
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));
    expect(
      (within(screen.getByRole("form", { name: "فرم ویرایش کوپن" })).getByLabelText(
        /^توضیح/,
      ) as HTMLInputElement).value,
    ).toBe("پیش‌نویس لغو");

    fireEvent.click(screen.getByRole("button", { name: "انصراف از ویرایش" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "ترک صفحه و حذف تغییرات" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "فرم ویرایش کوپن" })).toBeNull());
    expect(article).toBeTruthy();
  });

  it("guards same-coupon lifecycle actions while its edit is dirty and acts only after confirmed discard", async () => {
    const transitions: Record<string, unknown>[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        return response({ coupons: [COUPON], total: 1, limit: 25, offset: 0, query: "", status: "" });
      }
      if (url === "/api/platform/billing/coupons" && init?.method === "POST") {
        transitions.push(init.body as Record<string, unknown>);
        return response({ coupon: { ...COUPON, status: "paused" } });
      }
      return response({});
    });
    renderCard();
    const article = await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    fireEvent.click(within(article).getByRole("button", { name: /ویرایش/ }));
    const editForm = screen.getByRole("form", { name: "فرم ویرایش کوپن" });
    fireEvent.change(within(editForm).getByLabelText(/^توضیح/), {
      target: { value: "پیش‌نویس توقف" },
    });

    fireEvent.click(within(article).getByRole("button", { name: /توقف/ }));
    expect((await screen.findByRole("dialog")).textContent).toContain("تغییرات ذخیره‌نشده");
    expect(transitions).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));
    expect(transitions).toHaveLength(0);
    expect(
      (within(screen.getByRole("form", { name: "فرم ویرایش کوپن" })).getByLabelText(
        /^توضیح/,
      ) as HTMLInputElement).value,
    ).toBe("پیش‌نویس توقف");

    fireEvent.click(within(article).getByRole("button", { name: /توقف/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "ترک صفحه و حذف تغییرات" }));
    await waitFor(() => expect(transitions).toHaveLength(1));
    expect(transitions[0]).toMatchObject({ action: "pause", id: COUPON_ID });
    await waitFor(() => expect(screen.queryByRole("form", { name: "فرم ویرایش کوپن" })).toBeNull());
    expect(await screen.findByText(/متوقف شد/)).toBeTruthy();
  });

  it("guards create-form navigation through the shared unsaved dialog", async () => {
    const { onChange } = renderCard();
    await screen.findByRole("article", { name: "کوپن NOWRUZ-1405" });
    const form = screen.getByRole("form", { name: "فرم ایجاد کوپن" });
    const code = within(form).getByLabelText(/^کد کوپن/) as HTMLInputElement;
    const tab = screen.getByRole("button", { name: "تعرفه مصرف و اعتبار" });

    fireEvent.change(code, { target: { value: "DRAFT" } });
    fireEvent.click(tab);
    expect((await screen.findByRole("dialog")).textContent).toContain("تغییرات ذخیره‌نشده");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));

    fireEvent.change(code, { target: { value: "" } });
    fireEvent.click(tab);
    expect(onChange).toHaveBeenCalledWith("usage");
  });

  it("searches, filters by status and pages results using server params", async () => {
    const requests: string[] = [];
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.startsWith("/api/platform/billing/coupons?") && (init?.method ?? "GET") === "GET") {
        requests.push(url);
        const parsed = new URL(url, "https://example.test");
        const offset = Number(parsed.searchParams.get("offset") ?? "0");
        const query = parsed.searchParams.get("q") ?? "";
        return response({
          coupons: [
            {
              ...COUPON,
              code: query ? "SEARCHED" : offset === 0 ? "NOWRUZ-1405" : "PAGE-TWO",
            },
          ],
          total: query ? 1 : 60,
          limit: 25,
          offset,
          query,
          status: parsed.searchParams.get("status") ?? "",
        });
      }
      return response({});
    });
    renderCard();
    expect(await screen.findByText("نمایش ۱ تا ۱ از ۶۰ کوپن.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    await waitFor(() => expect(requests.some((url) => url.includes("offset=25"))).toBe(true));
    expect(await screen.findByRole("article", { name: "کوپن PAGE-TWO" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("وضعیت"), { target: { value: "paused" } });
    await waitFor(() =>
      expect(requests.some((url) => url.includes("status=paused") && url.includes("offset=0"))).toBe(
        true,
      ),
    );

    fireEvent.change(screen.getByLabelText(/جستجوی کوپن/), {
      target: { value: "کمپین" },
    });
    fireEvent.click(screen.getByRole("button", { name: "جستجو" }));
    await waitFor(() =>
      expect(
        requests.some((url) => {
          const decoded = decodeURIComponent(url);
          return decoded.includes("q=کمپین") && decoded.includes("offset=0");
        }),
      ).toBe(true),
    );
    expect(await screen.findByRole("article", { name: "کوپن SEARCHED" })).toBeTruthy();
  });
});
