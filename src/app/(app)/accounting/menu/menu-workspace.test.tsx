// @vitest-environment jsdom

/**
 * The café menu workspace shell in the approved V19 dialect
 * (`docs/design/bizamiz-products-v19.html`, cafe mode):
 *
 * - the four section tabs carry real counts from the loaded tree,
 * - the dark metric strip is computed from the menu, not fixtures,
 * - tiles 3 and 4 are the section switches, so the numbers double as
 *   navigation,
 * - and a read-only member still sees the strip (it is information, not a
 *   control) but no create action.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MenuTreePayload } from "@/lib/restaurant-menu";
import { MenuWorkspace } from "./menu-workspace";

const TREE: MenuTreePayload = {
  categories: [
    { id: "c1", name: "نوشیدنی", tax_rate: 0, is_active: true, sort_order: 0 },
    { id: "c2", name: "شیرینی", tax_rate: 0, is_active: false, sort_order: 1 },
  ],
  items: [
    {
      id: "i1",
      category_id: "c1",
      name: "اسپرسو",
      description: null,
      sku: null,
      price: 120_000,
      image_url: null,
      image_media_id: null,
      is_active: true,
      sort_order: 0,
      target_margin_percent: null,
    },
    {
      id: "i2",
      category_id: "c2",
      name: "کیک شکلاتی",
      description: null,
      sku: null,
      price: 250_000,
      image_url: null,
      image_media_id: null,
      is_active: false,
      sort_order: 0,
      target_margin_percent: null,
    },
  ],
  modifierGroups: [
    { id: "g1", name: "شیر", min_select: 0, max_select: 1, is_active: true, sort_order: 0 },
  ],
  modifiers: [
    { id: "m1", group_id: "g1", name: "شیر بادام", price_delta: 30_000, is_active: true, sort_order: 0 },
  ],
  itemModifierGroups: [],
};

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/menu/price-history")) return reply({ latest: {} });
      return reply(TREE);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MenuWorkspace — the V19 café shell", () => {
  it("shows the tab counts and the metric strip computed from the menu", async () => {
    render(<MenuWorkspace canEdit />);

    // The strip lands with the data.
    await screen.findByText("کل آیتم‌های منو");

    expect(screen.getByText("فعال در صندوق")).toBeTruthy();
    expect(screen.getByText("تعداد دسته‌ها")).toBeTruthy();
    expect(screen.getByText("گروه‌های افزودنی")).toBeTruthy();

    // ۲ آیتم، ۱ فعال، ۱ ناموجود — from the payload above.
    expect(screen.getAllByText("۲ آیتم").length).toBeGreaterThan(0);
    expect(screen.getAllByText("۱ آیتم").length).toBeGreaterThan(0);
    expect(screen.getByText("۱ آیتم موقتاً ناموجود")).toBeTruthy();
    expect(screen.getByText("۲ دسته")).toBeTruthy();
    expect(screen.getByText("۱ دسته فعال در منو")).toBeTruthy();
    expect(screen.getAllByText("۱ گروه").length).toBeGreaterThan(0);

    // Every section tab carries the count of what it lists.
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent ?? "");
    expect(tabs.some((label) => label.includes("آیتم‌ها") && label.includes("۲"))).toBe(true);
    expect(tabs.some((label) => label.includes("دسته‌ها") && label.includes("۲"))).toBe(true);
    expect(tabs.some((label) => label.includes("افزودنی‌ها") && label.includes("۱"))).toBe(true);
  });

  it("makes the category and modifier tiles section switches", async () => {
    const user = userEvent.setup();
    render(<MenuWorkspace canEdit />);
    await screen.findByText("کل آیتم‌های منو");

    await user.click(screen.getByText("تعداد دسته‌ها").closest("button") as HTMLButtonElement);
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /دسته‌ها/ }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    expect(await screen.findByText("دسته‌بندی‌های منو")).toBeTruthy();

    await user.click(
      screen.getByText("گروه‌های افزودنی").closest("button") as HTMLButtonElement,
    );
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /افزودنی‌ها/ }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    expect(await screen.findByText("گروه‌های افزودنی و انتخاب‌های سفارشی")).toBeTruthy();
  });

  it("gives a read-only member the same strip and no create action", async () => {
    render(<MenuWorkspace canEdit={false} />);
    await screen.findByText("کل آیتم‌های منو");
    expect(screen.queryByRole("button", { name: /افزودن آیتم منو/ })).toBeNull();
    expect(screen.getByRole("button", { name: /به‌روزرسانی/ })).toBeTruthy();
  });
});
