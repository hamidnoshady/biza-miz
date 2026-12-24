// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { api } from "@/app/dashboard/ui";
import {
  STOCK_TABLE_PAGE_SIZE,
  StockLevelsSection,
} from "./stock-levels-section";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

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
    <select aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const request = vi.mocked(api);

function makeItems(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `item-${index}`,
    name: `کالای ${index}`,
    sku: `SKU-${index}`,
    tracking: "none",
    quantity: "5",
    unitCost: 1_000,
    reorderPoint: "2",
    valueRial: 5_000,
    valueRialText: "5000",
    level: "ok" as const,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  request.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url === "/api/stock/warehouses") {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          warehouses: [
            {
              id: "loc-1",
              name: "انبار مرکزی",
              address: null,
              phone: null,
              is_active: true,
              created_at: "2026-01-01T00:00:00Z",
              item_count: "120",
              stock_value_rial: "600000",
              low_stock_count: "0",
              out_of_stock_count: "4",
              last_movement_at: null,
            },
          ],
        },
      } as never;
    }
    if (url.startsWith("/api/stock/stock-levels")) {
      const params = new URL(url, "http://localhost").searchParams;
      const page = Number(params.get("page"));
      const matching = makeItems(120).filter((item) => item.sku.includes(params.get("search") ?? ""));
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          locationId: "loc-1",
          pagination: { page, pageSize: STOCK_TABLE_PAGE_SIZE, pageCount: Math.ceil(matching.length / STOCK_TABLE_PAGE_SIZE), totalCount: matching.length },
          items: matching.slice((page - 1) * STOCK_TABLE_PAGE_SIZE, page * STOCK_TABLE_PAGE_SIZE),
          totals: {
            count: 120,
            lowStockCount: 0,
            outOfStockCount: 4,
            totalUnits: "600",
            totalValueRial: "600000",
          },
        },
      } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("StockLevelsSection large catalogue", () => {
  it(`renders one page of ${STOCK_TABLE_PAGE_SIZE} rows at a time and pages through the rest`, async () => {
    const user = userEvent.setup();
    render(
      <MoneyProvider unit="toman">
        <StockLevelsSection />
      </MoneyProvider>,
    );

    expect(await screen.findByText("کالای 0")).toBeTruthy();
    expect(screen.queryByText("کالای 60")).toBeNull();
    expect(screen.getAllByText(/۴ ناموجود/).length).toBeGreaterThan(0);
    expect(screen.getByText(/صفحهٔ ۱ از ۳/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    await waitFor(() => expect(screen.getByText("کالای 60")).toBeTruthy());
    expect(screen.queryByText("کالای 0")).toBeNull();
    expect(screen.getByText(/صفحهٔ ۲ از ۳/)).toBeTruthy();
    expect(request).toHaveBeenCalledWith(expect.stringContaining("&page=2"), expect.anything());
    await user.type(screen.getByRole("searchbox", { name: "جستجوی کالا" }), "SKU-119");
    expect(await screen.findByText("کالای 119")).toBeTruthy();
    expect(screen.getAllByText(/۴ ناموجود/).length).toBeGreaterThan(0);
    expect(request).toHaveBeenLastCalledWith(expect.stringMatching(/search=SKU-119.*&page=1$/), expect.anything());
  });
});
