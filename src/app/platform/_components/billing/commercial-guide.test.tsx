// @vitest-environment jsdom

/**
 * #1379 — shared billing explanations and cross-links, explicit-zero vs
 * unavailable formatting, and the billing-tab unsaved-change guard.
 */
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

import { BillingCommercialGuide } from "./commercial-guide";
import { BillingTabBar } from "./tab-bar";
import { UnsavedChangesProvider, useUnsavedForm } from "./unsaved-changes-provider";
import { limitText, planAiCreditText, planPriceText } from "./plans-tab";
import { AiRatesCard, parseUsdRialRateInput, usdRialRateStatusText } from "./usage-tab";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));
vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

afterEach(() => cleanup());
beforeEach(() => {
  vi.clearAllMocks();
  window.history.pushState({}, "", "/platform/billing?tab=plans");
});

describe("shared commercial guide", () => {
  it("explains packaging and links to consumption, setup time, simulator and coupon manager", () => {
    render(<BillingCommercialGuide active="plans" />);
    expect(screen.getByText(/بسته‌بندی و سقف‌ها/)).toBeTruthy();
    const usage = screen.getByRole("link", { name: "تعرفه مصرف و اعتبار" });
    expect(usage.getAttribute("href")).toBe("/platform/billing?tab=usage");
    expect(screen.getByRole("link", { name: "سرویس‌ها و نرخ ساعتی" }).getAttribute("href")).toBe(
      "/platform/billing?tab=services",
    );
    expect(screen.getByRole("link", { name: /شبیه‌ساز تجاری/ }).getAttribute("href")).toBe(
      "/platform/billing?tab=simulator",
    );
    expect(screen.getByRole("link", { name: /مدیریت کوپن‌ها/ }).getAttribute("href")).toBe(
      "/platform/billing/coupons",
    );
    const copy = screen.getByLabelText("راهنمای بسته‌بندی و سقف‌ها (پلن‌ها و بسته‌ها)").textContent ?? "";
    expect(copy).toContain("نرخ تبدیل دلار باید بزرگ‌تر از صفر باشد");
    expect(copy).not.toContain("در همهٔ این بخش‌ها «۰ صریح» (رایگان)");
  });

  it("explains consumption and links back to packaging without linking to itself", () => {
    render(<BillingCommercialGuide active="usage" />);
    expect(screen.getByText(/مصرف واقعی/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "پلن‌ها و بسته‌ها" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "تعرفه مصرف و اعتبار" })).toBeNull();
  });
});

describe("explicit zero vs unavailable", () => {
  it("separates a missing plan price from an explicit free zero", () => {
    expect(planPriceText(null)).toContain("تعیین نشده");
    expect(planPriceText(0)).toContain("رایگان صریح");
    expect(planPriceText(1_200_000)).toContain("۱۲۰٬۰۰۰ تومان");
  });

  it("separates an unset AI credit from an explicit zero allowance", () => {
    expect(planAiCreditText(null)).toContain("تعیین نشده");
    expect(planAiCreditText(0)).toContain("۰ صریح");
    expect(planAiCreditText(500_000)).toContain("اعتبار AI");
  });

  it("keeps null limits unlimited and renders zero as an explicit zero quota", () => {
    expect(limitText(null)).toBe("نامحدود");
    expect(limitText(0)).toBe("۰ (بدون سهمیه)");
    expect(limitText(12)).toBe("۱۲");
  });
});

describe("FX conversion rate schema semantics", () => {
  it("allows blank as unset but rejects zero/negative because the FX schema requires > 0", () => {
    expect(parseUsdRialRateInput("")).toBeNull();
    expect(parseUsdRialRateInput("   ")).toBeNull();
    expect(parseUsdRialRateInput("0")).toBe("invalid");
    expect(parseUsdRialRateInput("-5")).toBe("invalid");
    expect(parseUsdRialRateInput("700000")).toBe(700_000);
  });

  it("labels unset or zero FX as unset, never as free", () => {
    expect(usdRialRateStatusText(null)).toContain("تعیین نشده");
    expect(usdRialRateStatusText(0)).toContain("تعیین نشده");
    expect(usdRialRateStatusText(0)).not.toContain("رایگان");
    expect(usdRialRateStatusText(700_000)).toContain("۷۰۰٬۰۰۰");
  });

  it("submits blank FX as usdRialRate: null alongside valid other AI fields", async () => {
    const user = userEvent.setup();
    mocks.platformFetch.mockResolvedValue({ ok: true, status: 200, data: { ai: {} } });
    const rates = {
      messaging: { rate: { smsRialPerSegment: 1000, emailRialPerSend: 500 } },
      media: { billingEnabled: false, dailyFlatRial: 0, dailyPerGbRial: 0, freeQuotaMb: 0, enhancePriceRial: 0 },
      ai: {
        usdRialRate: null,
        gatewayCostingEnabled: false,
        inputCostRialPerMillion: 100,
        outputCostRialPerMillion: 200,
        revenueMarginPercent: 10,
        maxTurnRial: 50_000,
      },
    };
    render(
      <AiRatesCard
        rates={rates}
        canManage
        busy={false}
        onBusy={vi.fn()}
        onSaved={vi.fn()}
        onError={vi.fn()}
      />,
    );

    expect((screen.getByLabelText(/نرخ تبدیل دلار به ریال/) as HTMLInputElement).value).toBe("");
    await user.click(screen.getByRole("button", { name: /ذخیرهٔ تعرفهٔ هوش مصنوعی/ }));

    await vi.waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/billing/rates",
        expect.objectContaining({
          method: "PUT",
          body: expect.objectContaining({
            ai: expect.objectContaining({ usdRialRate: null }),
          }),
        }),
      ),
    );
  });

  it("still rejects zero FX without submitting", async () => {
    const user = userEvent.setup();
    mocks.platformFetch.mockClear();
    const onError = vi.fn();
    const rates = {
      messaging: { rate: { smsRialPerSegment: 1000, emailRialPerSend: 500 } },
      media: { billingEnabled: false, dailyFlatRial: 0, dailyPerGbRial: 0, freeQuotaMb: 0, enhancePriceRial: 0 },
      ai: {
        usdRialRate: null,
        gatewayCostingEnabled: false,
        inputCostRialPerMillion: 100,
        outputCostRialPerMillion: 200,
        revenueMarginPercent: 10,
        maxTurnRial: 50_000,
      },
    };
    render(
      <AiRatesCard
        rates={rates}
        canManage
        busy={false}
        onBusy={vi.fn()}
        onSaved={vi.fn()}
        onError={onError}
      />,
    );

    await user.type(screen.getByLabelText(/نرخ تبدیل دلار به ریال/), "0");
    await user.click(screen.getByRole("button", { name: /ذخیرهٔ تعرفهٔ هوش مصنوعی/ }));

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(expect.stringContaining("بزرگ‌تر از صفر")));
    expect(mocks.platformFetch).not.toHaveBeenCalled();
  });
});

function DirtyForm() {
  const [value, setValue] = useState("business");
  useUnsavedForm(value !== "business");
  return (
    <div>
      <input aria-label="نام پلن" value={value} onChange={(event) => setValue(event.target.value)} />
      <Link href="/platform/billing?tab=usage">تب مصرف</Link>
    </div>
  );
}

describe("billing tab unsaved-change guard", () => {
  it("blocks an in-app link and shows one shared dialog only after a form becomes dirty", async () => {
    const user = userEvent.setup();
    render(
      <AppRouterContext.Provider value={router as never}>
        <UnsavedChangesProvider>
          <DirtyForm />
        </UnsavedChangesProvider>
      </AppRouterContext.Provider>,
    );

    await user.click(screen.getByRole("link", { name: "تب مصرف" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.clear(screen.getByLabelText("نام پلن"));
    await user.type(screen.getByLabelText("نام پلن"), "pro");
    await user.click(screen.getByRole("link", { name: "تب مصرف" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("۱ فرم در این صفحه تغییرات ذخیره‌نشده دارد");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("guards billing tab-bar button navigation and only switches tabs after explicit leave", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <AppRouterContext.Provider value={router as never}>
        <UnsavedChangesProvider>
          <DirtyForm />
          <BillingTabBar active="plans" onChange={onChange} can={() => true} />
        </UnsavedChangesProvider>
      </AppRouterContext.Provider>,
    );

    const tabButton = screen.getByRole("button", { name: "تعرفه مصرف و اعتبار" });
    await user.click(tabButton);
    expect(onChange).toHaveBeenCalledWith("usage");
    onChange.mockClear();

    await user.clear(screen.getByLabelText("نام پلن"));
    await user.type(screen.getByLabelText("نام پلن"), "pro");
    await user.click(tabButton);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("۱ فرم در این صفحه تغییرات ذخیره‌نشده دارد");
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "ماندن در صفحه" }));
    expect(onChange).not.toHaveBeenCalled();

    await user.click(tabButton);
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "ترک صفحه و حذف تغییرات" }));
    expect(onChange).toHaveBeenCalledWith("usage");
  });
});
