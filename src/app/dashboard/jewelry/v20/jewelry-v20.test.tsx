// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { JewelryV20Workspace } from "./jewelry-v20";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../knowledge-help", () => ({
  KnowledgeHelpButton: ({ section }: { section: string }) => <button type="button">راهنما {section}</button>,
}));
vi.mock("../../item-audit-panel", () => ({
  ItemAuditPanel: ({ itemId }: { itemId: string }) => <div>تاریخچه {itemId}</div>,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/locations/active") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          active: { id: "loc-1", name: "گالری مرکزی" },
          locations: [{ id: "loc-1", name: "گالری مرکزی" }],
          canSwitch: false,
        }),
      };
    }
    if (url === "/api/jewelry/items") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [
            {
              id: "item-1",
              name: "دستبند کارتیه",
              sku: "GLD-1801",
              isActive: true,
              purity: "18",
              grossWeight: "12.50",
              netWeight: "12.00",
              unitCostPerGram: "45000000",
              status: "in_stock",
              stoneCost: 0,
              consignorId: null,
              consignorName: null,
            },
          ],
        }),
      };
    }
    if (url === "/api/jewelry/items/item-1") {
      return { ok: true, status: 200, json: async () => ({ stones: [] }) };
    }
    if (url === "/api/jewelry/prices") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          prices: [
            {
              id: "price-1",
              purity: "18",
              priceDate: "2026-12-20",
              pricePerGram: 48_000_000,
              source: "manual",
            },
          ],
        }),
      };
    }
    if (url === "/api/jewelry/consignors") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          consignors: [{ id: "con-1", name: "کارگاه مهرگان", phone: "09121112233", notes: null }],
        }),
      };
    }
    if (url === "/api/jewelry/reports/weight-counts") {
      return { ok: true, status: 200, json: async () => ({ reconciliation: [], counts: [] }) };
    }
    if (url === "/api/jewelry/reports/consignors") {
      return { ok: true, status: 200, json: async () => ({ summaries: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("JewelryV20Workspace", () => {
  it("loads real jewelry endpoints, switches tabs, and opens item detail drawer with drawer-tabs", async () => {
    render(
      <MoneyProvider unit="toman">
        <JewelryV20Workspace canEditProduct />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("دستبند کارتیه").length).toBeGreaterThan(0);
    });

    const calledUrls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(calledUrls).toContain("/api/jewelry/items");
    expect(calledUrls).toContain("/api/jewelry/prices");
    expect(calledUrls).toContain("/api/jewelry/consignors");

    // Open item detail drawer and switch drawer tabs
    fireEvent.click(screen.getAllByText("دستبند کارتیه")[0]);
    const stonesTab = await screen.findByRole("tab", { name: "سنگ‌ها و مخراج" });
    expect(stonesTab.getAttribute("data-detail-tab")).toBe("stones");
    expect(screen.getByRole("link", { name: "جزئیات محصول" }).getAttribute("href")).toBe("/accounting/products/item-1");
    fireEvent.click(stonesTab);
    expect(stonesTab.getAttribute("aria-selected")).toBe("true");

    const historyTab = screen.getByRole("tab", { name: "تاریخچهٔ قطعه" });
    fireEvent.click(historyTab);
    expect(screen.getByText("تاریخچه item-1")).toBeTruthy();

    // Switch workspace tab to consignors
    fireEvent.click(screen.getByRole("tab", { name: /امانت‌گذاران/ }));
    expect(screen.getAllByText("کارگاه مهرگان").length).toBeGreaterThan(0);
  });

  it("surfaces drawer submission errors inside the open SpecialDrawer above the backdrop", async () => {
    const prevImpl = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/jewelry/prices" && init?.method === "POST") {
        return { ok: false, status: 400, json: async () => ({ message: "نرخ طلا نامعتبر است" }) };
      }
      return prevImpl(input, init);
    });

    render(
      <MoneyProvider unit="toman">
        <JewelryV20Workspace />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("دستبند کارتیه").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: /ثبت نرخ امروز/ }));
    const dialog = screen.getByRole("dialog", { name: "ثبت نرخ امروز طلا" });
    const priceInput = dialog.querySelector("input[inputmode='numeric']") as HTMLInputElement;
    fireEvent.change(priceInput, { target: { value: "5000000" } });
    fireEvent.submit(dialog.querySelector("form")!);

    await waitFor(() => expect(dialog.textContent).toContain("نرخ طلا نامعتبر است"));
  });
});
