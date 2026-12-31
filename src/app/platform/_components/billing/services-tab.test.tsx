// @vitest-environment jsdom

/**
 * #1379 Services pricing workflow: an operator can publish staged 1/3/12-month
 * prepaid offers through the design-system confirmation dialog, and revise a
 * published offer by publishing a new version without mutating history.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { CapabilityContext } from "@/app/platform/_lib/capability-context";
import { BillingServicesTab } from "./services-tab";

const SERVICE = {
  kind: "app",
  key: "accounting",
  label: "حسابداری",
  description: "حسابداری",
  tariff: null,
  setupRial: 0,
  retention: null,
  eligible: false,
};

type Price = { version: number; priceRial: number; published: boolean };
type Term = 1 | 3 | 12;

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, data, code: undefined };
}

function setupByTerm(prices: Partial<Record<Term, Price | null>>) {
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (url === "/api/platform/services") return response({ services: [SERVICE], priceVersions: [] });
    if (url.startsWith("/api/platform/services/monthly-pricing")) {
      const parsed = new URL(url, "https://example.test");
      const queryTerm = Number(parsed.searchParams.get("termMonths") ?? 1) as Term;
      const price = prices[queryTerm] ?? null;
      if (init?.method === "POST") {
        const body = (init.body ?? {}) as {
          priceRial?: number;
          published?: boolean;
          termMonths?: number;
        };
        const term = (body.termMonths ?? queryTerm) as Term;
        const base = prices[term] ?? { version: 0, priceRial: 0, published: false };
        return response({
          price: {
            ...base,
            termMonths: term,
            version: base.version + 1,
            priceRial: body.priceRial ?? base.priceRial,
            published: body.published ?? true,
          },
        }, 201);
      }
      return response({ price: price ? { ...price, termMonths: queryTerm } : null });
    }
    return response({});
  });
}

function setup(price: Price) {
  setupByTerm({ 1: price });
}

function renderTab() {
  return render(
    <CapabilityContext.Provider value={["billing.manage"]}>
      <BillingServicesTab />
    </CapabilityContext.Provider>,
  );
}

async function chooseAccounting() {
  const select = await screen.findByLabelText("سرویس");
  fireEvent.change(select, { target: { value: "app:accounting" } });
  await screen.findByText("قیمت ماهانهٔ حسابداری");
}

afterEach(() => cleanup());
beforeEach(() => vi.clearAllMocks());

describe("Services prepaid offer publishing", () => {
  it("publishes a draft only after explicit confirmation and sends the versioned publish payload", async () => {
    setup({ version: 1, priceRial: 6_000_000, published: false });
    renderTab();
    await chooseAccounting();

    const publish = await screen.findByRole("button", { name: "انتشار قیمت ماهانه" });
    fireEvent.click(publish);
    expect(mocks.platformFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "انتشار" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/services/monthly-pricing",
        expect.objectContaining({
          method: "POST",
          body: {
            kind: "app", key: "accounting", termMonths: 1,
            priceRial: 6_000_000, expectedVersion: 1, published: true,
          },
        }),
      ),
    );
    expect(await screen.findByText("قیمت ماهانه منتشر شد.")).toBeTruthy();
    expect(screen.getByText("این قیمت منتشر شده است.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "انتشار قیمت ماهانه" })).toBeNull();
    const amount = screen.getByLabelText("مبلغ یک ماه (ریال)") as HTMLInputElement;
    expect(amount.disabled).toBe(true);
    expect(amount.value).toBe("۶٬۰۰۰٬۰۰۰");
  });

  it("starts a published offer read-only and exposes a separate new-version action", async () => {
    setup({ version: 2, priceRial: 6_000_000, published: true });
    renderTab();
    await chooseAccounting();

    expect(await screen.findByText("این قیمت منتشر شده است.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "انتشار قیمت ماهانه" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ذخیرهٔ پیش‌نویس" })).toBeNull();
    expect(screen.getByRole("button", { name: "انتشار قیمت ماهانهٔ جدید" })).toBeTruthy();
    const amount = screen.getByLabelText("مبلغ یک ماه (ریال)") as HTMLInputElement;
    expect(amount.disabled).toBe(true);
    expect(amount.value).toBe("۶٬۰۰۰٬۰۰۰");
  });

  it("publishes a new version from a published offer only after confirmation", async () => {
    setup({ version: 2, priceRial: 6_000_000, published: true });
    renderTab();
    await chooseAccounting();

    fireEvent.click(await screen.findByRole("button", { name: "انتشار قیمت ماهانهٔ جدید" }));
    const amount = screen.getByLabelText("مبلغ یک ماه (ریال)") as HTMLInputElement;
    expect(amount.disabled).toBe(false);
    fireEvent.change(amount, { target: { value: "7000000" } });
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    expect(amount.disabled).toBe(true);
    expect(amount.value).toBe("۶٬۰۰۰٬۰۰۰");

    fireEvent.click(screen.getByRole("button", { name: "انتشار قیمت ماهانهٔ جدید" }));
    fireEvent.change(screen.getByLabelText("مبلغ یک ماه (ریال)"), { target: { value: "7000000" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت و انتشار نسخهٔ جدید" }));
    expect(screen.getByText(/قیمت فعلی حسابداری/)).toBeTruthy();
    expect(mocks.platformFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "انتشار" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/services/monthly-pricing",
        expect.objectContaining({
          method: "POST",
          body: {
            kind: "app", key: "accounting", termMonths: 1,
            priceRial: 7_000_000, expectedVersion: 2, published: true,
          },
        }),
      ),
    );
    expect(await screen.findByText("نسخهٔ جدید قیمت ماهانه منتشر شد.")).toBeTruthy();
    expect(screen.getByText("این قیمت منتشر شده است.")).toBeTruthy();
    const updated = screen.getByLabelText("مبلغ یک ماه (ریال)") as HTMLInputElement;
    expect(updated.disabled).toBe(true);
    expect(updated.value).toBe("۷٬۰۰۰٬۰۰۰");
    expect(screen.getByRole("button", { name: "انتشار قیمت ماهانهٔ جدید" })).toBeTruthy();
  });

  it("publishes a three-month prepaid package for the selected term", async () => {
    setupByTerm({
      1: { version: 1, priceRial: 6_000_000, published: true },
      3: null,
    });
    renderTab();
    await chooseAccounting();
    await screen.findByText("این قیمت منتشر شده است.");

    fireEvent.change(screen.getByLabelText("مدت بستهٔ پیش‌پرداخت"), { target: { value: "3" } });
    const amount = await screen.findByLabelText("مبلغ بستهٔ ۳ ماهه (ریال)") as HTMLInputElement;
    await waitFor(() => expect(amount.disabled).toBe(false));
    expect(
      mocks.platformFetch.mock.calls.some(
        ([url]) => typeof url === "string" && url.includes("monthly-pricing?") && url.includes("termMonths=3"),
      ),
    ).toBe(true);

    fireEvent.change(amount, { target: { value: "15000000" } });
    fireEvent.click(screen.getByRole("button", { name: "انتشار بستهٔ ۳ ماهه" }));
    expect(screen.getByText(/بستهٔ ۳ ماهه حسابداری به مبلغ/)).toBeTruthy();
    expect(mocks.platformFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "انتشار" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/services/monthly-pricing",
        expect.objectContaining({
          method: "POST",
          body: {
            kind: "app", key: "accounting", termMonths: 3,
            priceRial: 15_000_000, expectedVersion: 0, published: true,
          },
        }),
      ),
    );
    expect(await screen.findByText("بستهٔ ۳ ماهه منتشر شد.")).toBeTruthy();
    expect(screen.getByText("این بستهٔ ۳ ماهه منتشر شده است.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "انتشار نسخهٔ جدید بستهٔ ۳ ماهه" })).toBeTruthy();
    const publishedAmount = screen.getByLabelText("مبلغ بستهٔ ۳ ماهه (ریال)") as HTMLInputElement;
    expect(publishedAmount.disabled).toBe(true);
    expect(publishedAmount.value).toBe("۱۵٬۰۰۰٬۰۰۰");
  });

  it("revisions a published twelve-month package after explicit confirmation", async () => {
    setupByTerm({
      1: { version: 2, priceRial: 6_000_000, published: true },
      12: { version: 2, priceRial: 200_000_000, published: true },
    });
    renderTab();
    await chooseAccounting();
    await screen.findByText("این قیمت منتشر شده است.");

    fireEvent.change(screen.getByLabelText("مدت بستهٔ پیش‌پرداخت"), { target: { value: "12" } });
    expect(await screen.findByText("این بستهٔ ۱۲ ماهه منتشر شده است.")).toBeTruthy();
    const input = screen.getByLabelText("مبلغ بستهٔ ۱۲ ماهه (ریال)") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(input.value).toBe("۲۰۰٬۰۰۰٬۰۰۰");

    fireEvent.click(screen.getByRole("button", { name: "انتشار نسخهٔ جدید بستهٔ ۱۲ ماهه" }));
    expect(input.disabled).toBe(false);
    fireEvent.change(input, { target: { value: "240000000" } });
    fireEvent.click(screen.getByRole("button", { name: "ثبت و انتشار نسخهٔ جدید" }));
    expect(screen.getByText(/قیمت فعلی بستهٔ ۱۲ ماهه حسابداری/)).toBeTruthy();
    expect(mocks.platformFetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "انتشار" }));

    await waitFor(() =>
      expect(mocks.platformFetch).toHaveBeenCalledWith(
        "/api/platform/services/monthly-pricing",
        expect.objectContaining({
          method: "POST",
          body: {
            kind: "app", key: "accounting", termMonths: 12,
            priceRial: 240_000_000, expectedVersion: 2, published: true,
          },
        }),
      ),
    );
    expect(await screen.findByText("نسخهٔ جدید بستهٔ ۱۲ ماهه منتشر شد.")).toBeTruthy();
    expect(screen.getByText("این بستهٔ ۱۲ ماهه منتشر شده است.")).toBeTruthy();
    const updated = screen.getByLabelText("مبلغ بستهٔ ۱۲ ماهه (ریال)") as HTMLInputElement;
    expect(updated.disabled).toBe(true);
    expect(updated.value).toBe("۲۴۰٬۰۰۰٬۰۰۰");
  });
});
