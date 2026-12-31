// @vitest-environment jsdom

/**
 * #1379 Services pricing workflow: an operator can publish an unpublished
 * monthly app offer through the design-system confirmation dialog, and a
 * published offer stays locked instead of silently accepting edits.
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

function response(data: unknown, status = 200) {
  return { ok: status < 400, status, data, code: undefined };
}

function setup(price: { version: number; priceRial: number; published: boolean }) {
  mocks.platformFetch.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (url === "/api/platform/services") return response({ services: [SERVICE], priceVersions: [] });
    if (url.startsWith("/api/platform/services/monthly-pricing")) {
      if (init?.method === "POST") {
        return response({ price: { ...price, version: price.version + 1, priceRial: 6_000_000, published: true } }, 201);
      }
      return response({ price });
    }
    return response({});
  });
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

describe("Services monthly offer publishing", () => {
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
          body: { kind: "app", key: "accounting", priceRial: 6_000_000, expectedVersion: 1, published: true },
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

  it("keeps a published offer read-only with no publish action", async () => {
    setup({ version: 2, priceRial: 6_000_000, published: true });
    renderTab();
    await chooseAccounting();

    expect(await screen.findByText("این قیمت منتشر شده است.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "انتشار قیمت ماهانه" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ذخیرهٔ پیش‌نویس" })).toBeNull();
    const amount = screen.getByLabelText("مبلغ یک ماه (ریال)") as HTMLInputElement;
    expect(amount.disabled).toBe(true);
    expect(amount.value).toBe("۶٬۰۰۰٬۰۰۰");
  });
});
