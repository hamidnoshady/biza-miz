// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../ui";
import { InventoryShellContext } from "./v20/inventory-shell-context";
import { RetailInventoryManager } from "./retail-inventory-manager";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("warehouse=wh-1") }));
vi.mock("../ui", async (original) => ({ ...await original<typeof import("../ui")>(), api: vi.fn() }));
vi.mock("../stock/stock-count-section", () => ({ StockCountSection: () => <span>Count ready</span> }));

afterEach(cleanup);

it("does not preload the entire count picker on the stock or catalogue tab", async () => {
  const calls: string[] = [];
  vi.mocked(api).mockImplementation(async (path) => {
    calls.push(path);
    return {
      ok: true, status: 200, aborted: false,
      data: {
        items: [], warehouses: [], pagination: { page: 1, pageSize: 50, pageCount: 1, totalCount: 0 },
        totals: { count: 0, lowStockCount: 0, outOfStockCount: 0, totalUnits: "0", totalValueRial: "0" },
      },
    } as never;
  });
  const view = (tab: string) => (
    <InventoryShellContext.Provider value={{ tab, setTab: vi.fn() }}>
      <RetailInventoryManager />
    </InventoryShellContext.Provider>
  );
  const { rerender } = render(view("stock-levels"));
  await waitFor(() => expect(calls.some((path) => path.startsWith("/api/stock/stock-levels?"))).toBe(true));
  expect(calls.some((path) => path.startsWith("/api/stock/items?"))).toBe(false);
  rerender(view("items"));
  await waitFor(() => expect(calls.some((path) => path.startsWith("/api/stock/items?"))).toBe(true));
  const reads = calls.filter((path) => path.startsWith("/api/stock/items?") || path.startsWith("/api/stock/stock-levels?"));
  expect(reads).toHaveLength(2);
  for (const path of reads) {
    const params = new URL(path, "http://localhost").searchParams;
    expect(params.get("page")).toBe("1");
    expect(params.get("locationId")).toBe("wh-1");
  }
  rerender(view("counts"));
  expect(await screen.findByText("Count ready")).toBeTruthy();
  expect(calls.filter((path) => path === "/api/stock/items?locationId=wh-1")).toHaveLength(1);
});
