// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { api } from "@/app/dashboard/ui";
import { describeRetailInventoryPage, parseRetailInventoryPage } from "@/lib/retail-inventory-page";
import { RetailInventoryManager } from "./retail-inventory-manager";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/ui/searchable-select", () => ({
  SearchableSelect: ({
    value,
    onChange,
    options,
    ariaLabel,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: { value: string; label: string }[];
    ariaLabel?: string;
  }) => (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

const request = vi.mocked(api);

const WAREHOUSES = [
  {
    id: "loc-central",
    name: "گالری مرکزی",
    address: null,
    phone: null,
    is_active: true,
    item_count: "13",
    stock_value_rial: "104000000",
    low_stock_count: "1",
    out_of_stock_count: "8",
    last_movement_at: null,
  },
  {
    id: "loc-west",
    name: "شعبه شهرک غرب",
    address: null,
    phone: null,
    is_active: true,
    item_count: "1",
    stock_value_rial: "4000000",
    low_stock_count: "0",
    out_of_stock_count: "0",
    last_movement_at: null,
  },
];

function levelsFor(locationId: string) {
  if (locationId === "loc-west") {
    return {
      locationId,
      items: [
        {
          id: "west-item",
          name: "بند شهرک غرب",
          sku: "WEST-1",
          tracking: "none",
          quantity: "4",
          unitCost: 1_000_000,
          reorderPoint: "2",
          valueRial: 4_000_000,
          category: "بند",
          level: "ok" as const,
        },
      ],
      totals: {
        count: 1,
        lowStockCount: 0,
        outOfStockCount: 0,
        totalUnits: "4",
        totalValueRial: "4000000",
      },
    };
  }
  return {
    locationId,
    items: [
      {
        id: "central-ok",
        name: "کالای مرکزی",
        sku: "CENTRAL-1",
        tracking: "none",
        quantity: "3",
        unitCost: 1_000_000,
        reorderPoint: "2",
        valueRial: 3_000_000,
        category: "بند",
        level: "ok" as const,
      },
      {
        id: "central-out",
        name: "کالای ناموجود مرکزی",
        sku: "CENTRAL-2",
        tracking: "none",
        quantity: "0",
        unitCost: 1_000_000,
        reorderPoint: "2",
        valueRial: 0,
        category: "بند",
        level: "out" as const,
      },
    ],
    totals: {
      count: 2,
      lowStockCount: 0,
      outOfStockCount: 1,
      totalUnits: "3",
      totalValueRial: "3000000",
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  request.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url === "/api/stock/warehouses") {
      return { ok: true, status: 200, aborted: false, data: { warehouses: WAREHOUSES } } as never;
    }
    if (url.startsWith("/api/stock/stock-levels")) {
      const params = new URL(url, "http://localhost").searchParams;
      const levels = levelsFor(params.get("locationId") ?? "");
      const page = parseRetailInventoryPage(params);
      if (page === undefined) throw new Error("Invalid stock page");
      const status = params.get("status") || "all";
      // Status narrows the page, not the warehouse totals used by the filter chips.
      const items = levels.items.filter((item) => status === "all" || item.level === status);
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: page === null ? levels : { ...levels, items, pagination: describeRetailInventoryPage(page, items.length) },
      } as never;
    }
    if (url === "/api/business-day") {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: { businessDay: { businessDate: "2026-12-23" } },
      } as never;
    }
    if (url.startsWith("/api/stock/items")) {
      return { ok: true, status: 200, aborted: false, data: { items: [] } } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("RetailInventoryManager branch scope", () => {
  it("scopes overview cards, chart and success filter to the selected warehouse", async () => {
    const user = userEvent.setup();
    render(
      <MoneyProvider unit="toman">
        <RetailInventoryManager role="owner" permissions={[]} industry="watch" />
      </MoneyProvider>,
    );

    const warehousePicker = (await screen.findByLabelText("انتخاب انبار جاری")) as HTMLSelectElement;
    await waitFor(() => expect(warehousePicker.value).toBe("loc-central"));

    await user.selectOptions(warehousePicker, "loc-west");
    await waitFor(() => expect(warehousePicker.value).toBe("loc-west"));
    expect(await screen.findByText("بند شهرک غرب")).toBeTruthy();

    const hero = screen.getByRole("region", { name: "خلاصهٔ موجودی و ارزش انبار" });
    await waitFor(() => {
      expect(within(hero).getByText(/۱ قلم فعال در ۱ انبار/)).toBeTruthy();
      expect(within(hero).getByRole("button", { name: /اقلام ناموجود/ }).textContent).toContain("۰");
      expect(within(hero).getByRole("button", { name: /کم‌موجودی/ }).textContent).toContain("۰");
      expect(within(hero).getByText("۱۰۰٪")).toBeTruthy();
    });

    const filters = screen.getByRole("group", { name: "فیلتر وضعیت موجودی" });
    expect(within(filters).getByRole("button", { name: /کافی/ }).textContent).toContain("۱");
    expect(within(filters).getByRole("button", { name: /ناموجود/ }).textContent).toContain("۰");

    await user.click(within(hero).getByRole("button", { name: /اقلام ناموجود/ }));
    expect(await screen.findByText("کالایی با این فیلترها پیدا نشد")).toBeTruthy();
    const outFilter = within(filters).getByRole("button", { name: /ناموجود/ });
    expect(outFilter.getAttribute("aria-pressed")).toBe("true");
    expect(outFilter.textContent).toContain("۰");
  });
});
