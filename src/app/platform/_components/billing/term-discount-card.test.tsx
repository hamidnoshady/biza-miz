// @vitest-environment jsdom

/**
 * #1379 term-discount rules: edit 1/3/12-month percentages and the opt-in
 * coupon-stacking flag through the existing settings API, and preview the
 * canonical quote's pre-discount, savings, tax, final and monthly equivalent.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tomanLabel } from "@/lib/platform-money";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { TermDiscountCard } from "./term-discount-card";

function ok(data: unknown) {
  return { ok: true, status: 200, data };
}

const SETTINGS = {
  term_discount_bps_1: 0,
  term_discount_bps_3: 1000,
  term_discount_bps_12: 2000,
  coupon_stacking_enabled: false,
};

const SIMULATION = {
  planKey: "business",
  termMonths: 12,
  taxRateBps: 900,
  termDiscountRate: 0.2,
  stackingPolicy: "best_single",
  refusal: null,
  quote: {
    termMonths: 12,
    totals: {
      grossRial: 12_000_000,
      discountRial: 2_400_000,
      couponDiscountRial: 0,
      taxRial: 864_000,
      netRial: 10_464_000,
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
    if (url === "/api/platform/billing/settings" && init?.method === "PUT") {
      return ok({ settings: SETTINGS });
    }
    if (url === "/api/platform/billing/simulator" && init?.method === "POST") {
      return ok({ simulation: SIMULATION });
    }
    return ok({});
  });
});

afterEach(() => cleanup());

describe("TermDiscountCard", () => {
  it("loads existing 1/3/12-month rates and the stacking flag", async () => {
    render(<TermDiscountCard settings={SETTINGS} />);

    await waitFor(() => {
      expect(
        (screen.getByLabelText("تخفیف ترم ۱ ماهه (٪ — ۰ = غیرفعال)") as HTMLInputElement).value,
      ).toBe("۰");
      expect(
        (screen.getByLabelText("تخفیف ترم ۳ ماهه (٪ — ۰ = غیرفعال)") as HTMLInputElement).value,
      ).toBe("۱۰");
      expect(
        (screen.getByLabelText("تخفیف ترم ۱۲ ماهه (٪ — ۰ = غیرفعال)") as HTMLInputElement).value,
      ).toBe("۲۰");
    });
    expect(
      (screen.getByLabelText("اجازهٔ جمع تخفیف کوپن با تخفیف مدت (پیش‌فرض: خاموش)") as HTMLInputElement)
        .checked,
    ).toBe(false);
  });

  it("saves percentages as basis points and sends the stacking decision", async () => {
    const onSaved = vi.fn();
    render(<TermDiscountCard settings={SETTINGS} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText("تخفیف ترم ۱ ماهه (٪ — ۰ = غیرفعال)"), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByLabelText("تخفیف ترم ۳ ماهه (٪ — ۰ = غیرفعال)"), {
      target: { value: "12.5" },
    });
    fireEvent.change(screen.getByLabelText("تخفیف ترم ۱۲ ماهه (٪ — ۰ = غیرفعال)"), {
      target: { value: "25" },
    });
    fireEvent.click(
      screen.getByLabelText("اجازهٔ جمع تخفیف کوپن با تخفیف مدت (پیش‌فرض: خاموش)"),
    );
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تخفیف‌های مدت" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith("/api/platform/billing/settings", {
        method: "PUT",
        body: {
          termDiscountBps1: 0,
          termDiscountBps3: 1250,
          termDiscountBps12: 2500,
          couponStackingEnabled: true,
        },
      }),
    );
    expect(await screen.findByText("تنظیمات تخفیف مدت و سیاست کوپن ذخیره شد.")).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("rejects out-of-range percentages without sending a write", async () => {
    render(<TermDiscountCard settings={SETTINGS} />);

    fireEvent.change(screen.getByLabelText("تخفیف ترم ۱۲ ماهه (٪ — ۰ = غیرفعال)"), {
      target: { value: "101" },
    });
    fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تخفیف‌های مدت" }));

    expect(
      await screen.findByText("درصد تخفیف هر ترم باید عددی بین ۰ تا ۱۰۰ با حداکثر دو رقم اعشار باشد."),
    ).toBeTruthy();
    expect(
      mocks.platformFetch.mock.calls.some(([, init]) => init?.method === "PUT"),
    ).toBe(false);
  });

  it("previews pre-discount, savings, tax, final and monthly equivalent from the canonical quote", async () => {
    render(<TermDiscountCard settings={SETTINGS} />);

    fireEvent.change(screen.getByLabelText("کلید پلن"), { target: { value: "business" } });
    fireEvent.change(screen.getByLabelText("مدت دوره"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ پیش‌نمایش" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith("/api/platform/billing/simulator", {
        method: "POST",
        body: { mode: "plan", planKey: "business", termMonths: 12, policyVersion: 0 },
      }),
    );
    expect(await screen.findByText(tomanLabel(12_000_000))).toBeTruthy();
    expect(screen.getByText(tomanLabel(2_400_000))).toBeTruthy();
    expect(screen.getByText(tomanLabel(864_000))).toBeTruthy();
    expect(screen.getByText(tomanLabel(10_464_000))).toBeTruthy();
    expect(screen.getByText(tomanLabel(872_000))).toBeTruthy();
    expect(screen.getByText(/تخفیف مدت اعمال‌شده ۲۰٪/)).toBeTruthy();
  });

  it("shows the canonical refusal when the selected plan is not purchasable", async () => {
    mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url === "/api/platform/billing/simulator" && init?.method === "POST") {
        return ok({
          simulation: {
            ...SIMULATION,
            quote: null,
            refusal: "plan_not_purchasable",
          },
        });
      }
      return ok({});
    });
    render(<TermDiscountCard settings={SETTINGS} />);

    fireEvent.change(screen.getByLabelText("کلید پلن"), { target: { value: "retired" } });
    fireEvent.click(screen.getByRole("button", { name: "محاسبهٔ پیش‌نمایش" }));

    expect(await screen.findByText(/امتناع: پلن فعال نیست و قابل فروش نیست/)).toBeTruthy();
  });
});
