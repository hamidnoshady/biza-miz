// @vitest-environment jsdom

/**
 * #1379 — remaining editable billing forms (Rules, Spend, Retention) report
 * dirty state into the shared guard, so anchors, tab-bar buttons and reset/
 * save paths behave like the already-wired billing forms.
 */
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Link from "next/link";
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

import { CapabilityContext } from "@/app/platform/_lib/capability-context";
import { isGuardDirty } from "@/components/navigation/unsaved-changes-guard";
import { BillingRulesTab, BillingSpendTab } from "./commercial-tabs";
import { BillingRetentionTab } from "./services-tab";
import { BillingTabBar } from "./tab-bar";
import { UnsavedChangesProvider } from "./unsaved-changes-provider";

const BUSINESS = "7f9c2b1e-4d3a-4e8f-9a1b-2c3d4e5f6a7b";

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, data, code: undefined };
}

function renderGuarded(ui: ReactNode, active: "rules" | "spend" | "retention", onChange = vi.fn()) {
  const result = render(
    <AppRouterContext.Provider value={router as never}>
      <UnsavedChangesProvider>
        {ui}
        <Link href="/platform/billing?tab=usage">رفتن به تب مصرف</Link>
        <BillingTabBar active={active} onChange={onChange} can={() => true} />
      </UnsavedChangesProvider>
    </AppRouterContext.Provider>,
  );
  return { ...result, onChange };
}

const RULES_SETTINGS = {
  invoice_prefix: "INV",
  default_due_days: 7,
  default_grace_days: 3,
  rounding: "ceil",
  minimum_top_up_rial: 100000,
  overage_policy: "charge",
  default_spend_action: "warn_only",
  tax_rate_bps: 900,
  invoice_footer: "شکرگزاریم",
  term_discount_bps_1: 0,
  term_discount_bps_3: 1000,
  term_discount_bps_12: 2000,
  coupon_stacking_enabled: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/platform/billing?tab=rules");
});

afterEach(() => cleanup());

describe("Rules tab unsaved guard", () => {
  it("guards an anchor and tab-bar button while dirty and disarms when the draft returns to baseline", async () => {
    mocks.platformFetch.mockImplementation(async (url: string) => {
      if (url === "/api/platform/billing/settings") {
        return response({ settings: RULES_SETTINGS });
      }
      return response({});
    });

    const { onChange } = renderGuarded(<BillingRulesTab />, "rules");
    const prefix = (await screen.findByLabelText("پیشوند فاکتور")) as HTMLInputElement;
    await waitFor(() => expect(prefix.value).toBe("INV"));

    fireEvent.change(prefix, { target: { value: "SALES" } });
    fireEvent.click(screen.getByRole("link", { name: "رفتن به تب مصرف" }));
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "۱ فرم در این صفحه تغییرات ذخیره‌نشده دارد",
    );
    expect(router.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    const tabButton = screen.getByRole("button", { name: "تعرفه مصرف و اعتبار" });
    fireEvent.click(tabButton);
    await screen.findByRole("dialog");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));

    fireEvent.change(prefix, { target: { value: "INV" } });
    fireEvent.click(tabButton);
    expect(onChange).toHaveBeenCalledWith("usage");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("clears dirty state after a successful save and settings refetch", async () => {
    let settings = { ...RULES_SETTINGS };
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url === "/api/platform/billing/settings" && init?.method === "PUT") {
        const body = (init.body ?? {}) as { invoicePrefix?: string };
        settings = {
          ...settings,
          invoice_prefix: (body.invoicePrefix ?? settings.invoice_prefix).trim() || "INV",
        };
        return response({ settings });
      }
      if (url === "/api/platform/billing/settings") {
        return response({ settings });
      }
      return response({});
    });

    const { onChange } = renderGuarded(<BillingRulesTab />, "rules");
    const prefix = (await screen.findByLabelText("پیشوند فاکتور")) as HTMLInputElement;
    await waitFor(() => expect(prefix.value).toBe("INV"));
    fireEvent.change(prefix, { target: { value: " SALES " } });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ قواعد تجاری" }));
    expect(await screen.findByText("قواعد تجاری ذخیره شد.")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/settings",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({ invoicePrefix: "SALES" }),
        }),
      ),
    );
    await waitFor(() => expect(prefix.value).toBe("SALES"));
    await waitFor(() => expect(isGuardDirty()).toBe(false));

    fireEvent.click(screen.getByRole("button", { name: "تعرفه مصرف و اعتبار" }));
    expect(onChange).toHaveBeenCalledWith("usage");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Spend tab unsaved guard", () => {
  const POLICY = {
    businessId: BUSINESS,
    monthlyBudgetRial: 10_000_000,
    thresholds: [50, 75, 90],
    actionAtLimit: "warn_only",
  };
  const SPEND = {
    breakdown: {
      periodMonth: "2026-12",
      walletUsageDebitsRial: 1_000_000,
      spendRefundsRial: 0,
      allowanceUsedRial: 2_000_000,
      aiDebtIncurredRial: 0,
      totalSpendRial: 3_000_000,
    },
    evaluation: {
      percent: 30,
      crossedThresholds: [],
      warned: false,
      blocked: false,
      throttled: false,
    },
  };

  it("loads a clean baseline per selected business, guards tab buttons when dirty, and resets after save", async () => {
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url === "/api/platform/billing/spend" && init?.method === "PUT") {
        return response({ policy: POLICY, spend: SPEND });
      }
      if (url === "/api/platform/billing/spend") {
        return response({
          businesses: [{ id: BUSINESS, name: "کسب‌وکار الف", planKey: "pro" }],
          policies: [],
        });
      }
      if (url.startsWith("/api/platform/billing/spend?businessId=")) {
        return response({ policy: POLICY, spend: SPEND });
      }
      return response({});
    });

    const { onChange } = renderGuarded(<BillingSpendTab />, "spend");
    const select = (await screen.findByLabelText("انتخاب کسب‌وکار")) as HTMLSelectElement;
    await screen.findByRole("option", { name: /کسب‌وکار الف/ });
    fireEvent.change(select, { target: { value: BUSINESS } });
    const budget = (await screen.findByLabelText(/بودجهٔ ماهانه/)) as HTMLInputElement;
    await waitFor(() =>
      expect(
        mocks.platformFetch.mock.calls.some(
          ([url]) => url === `/api/platform/billing/spend?businessId=${BUSINESS}`,
        ),
      ).toBe(true),
    );

    const tabButton = screen.getByRole("button", { name: "سرویس‌ها و نرخ ساعتی" });
    fireEvent.click(tabButton);
    expect(onChange).toHaveBeenCalledWith("services");
    expect(screen.queryByRole("dialog")).toBeNull();
    onChange.mockClear();

    fireEvent.change(budget, { target: { value: "12000000" } });
    fireEvent.click(tabButton);
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "۱ فرم در این صفحه تغییرات ذخیره‌نشده دارد",
    );
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));

    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ سیاست سقف هزینه" }));
    expect(await screen.findByText("سیاست سقف هزینه ذخیره شد.")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/spend",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({ businessId: BUSINESS, monthlyBudgetRial: 12_000_000 }),
        }),
      ),
    );
    await waitFor(() => expect(isGuardDirty()).toBe(false));
    fireEvent.click(tabButton);
    expect(onChange).toHaveBeenCalledWith("services");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Retention tab unsaved guard", () => {
  const SERVICE = {
    kind: "app",
    key: "accounting",
    label: "حسابداری",
    description: "حسابداری",
    tariff: null,
    setupRial: 0,
    retention: {
      autoPurgeEnabled: true,
      retentionDays: 30,
      notificationLeadDays: 7,
      exportGraceDays: 7,
      policyVersion: 2,
      source: "platform",
    },
    eligible: true,
  };

  it("seeds a clean baseline when a service is selected, guards both navigation paths, and clears dirty after save", async () => {
    let service = SERVICE;
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
      if (url === "/api/platform/services") {
        return response({ services: [service] });
      }
      if (url === "/api/platform/services/retention" && init?.method === "PUT") {
        const body = (init.body ?? {}) as {
          autoPurgeEnabled?: boolean;
          retentionDays?: number | null;
          notificationLeadDays?: number;
          exportGraceDays?: number;
        };
        service = {
          ...SERVICE,
          retention: {
            ...SERVICE.retention,
            autoPurgeEnabled: body.autoPurgeEnabled ?? SERVICE.retention.autoPurgeEnabled,
            retentionDays: body.retentionDays ?? SERVICE.retention.retentionDays,
            notificationLeadDays: body.notificationLeadDays ?? SERVICE.retention.notificationLeadDays,
            exportGraceDays: body.exportGraceDays ?? SERVICE.retention.exportGraceDays,
          },
        };
        return response({ ok: true });
      }
      return response({});
    });

    const { onChange } = renderGuarded(
      <CapabilityContext.Provider value={["retention.manage"]}>
        <BillingRetentionTab />
      </CapabilityContext.Provider>,
      "retention",
    );
    const select = (await screen.findByLabelText("سرویس")) as HTMLSelectElement;
    await screen.findByRole("option", { name: /حسابداری/ });
    fireEvent.change(select, { target: { value: "app:accounting" } });

    const note = (await screen.findByLabelText("یادداشت سیاست (اختیاری)")) as HTMLInputElement;
    await waitFor(() => expect(note.disabled).toBe(false));

    const tabButton = screen.getByRole("button", { name: "قواعد و تنظیمات" });
    fireEvent.click(tabButton);
    expect(onChange).toHaveBeenCalledWith("rules");
    expect(screen.queryByRole("dialog")).toBeNull();
    onChange.mockClear();

    fireEvent.change(note, { target: { value: "یادداشت موقت" } });
    fireEvent.click(screen.getByRole("link", { name: "رفتن به تب مصرف" }));
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "۱ فرم در این صفحه تغییرات ذخیره‌نشده دارد",
    );
    fireEvent.click(screen.getByRole("button", { name: "ماندن در صفحه" }));

    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ سیاست نگهداری" }));
    expect(
      await screen.findByText(/سیاست نگهداری به‌روزرسانی شد/),
    ).toBeTruthy();
    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/services/retention",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({
            kind: "app",
            key: "accounting",
            note: "یادداشت موقت",
          }),
        }),
      ),
    );
    await waitFor(() => expect(note.value).toBe(""));
    await waitFor(() => expect(isGuardDirty()).toBe(false));

    fireEvent.click(screen.getByRole("button", { name: "قواعد و تنظیمات" }));
    expect(onChange).toHaveBeenCalledWith("rules");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
