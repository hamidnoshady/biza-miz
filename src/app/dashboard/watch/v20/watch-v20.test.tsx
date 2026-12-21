// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { WatchV20Workspace } from "./watch-v20";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../../knowledge-help", () => ({
  KnowledgeHelpButton: ({ section }: { section: string }) => <button type="button">راهنما {section}</button>,
}));
vi.mock("../../item-audit-panel", () => ({
  ItemAuditPanel: ({ itemId }: { itemId: string }) => <div>تاریخچه {itemId}</div>,
}));
vi.mock("../../customer-picker", () => ({
  CustomerPicker: () => <div>انتخاب مشتری</div>,
}));
vi.mock("../../jalali-date-picker", () => ({
  JalaliDatePicker: ({ value }: { value: string }) => <input aria-label="تاریخ شمسی" value={value} readOnly />,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/locations/active") {
      return { ok: true, status: 200, json: async () => ({ active: { id: "loc-1", name: "شعبه ولیعصر" }, locations: [{ id: "loc-1", name: "شعبه ولیعصر" }], canSwitch: false }) };
    }
    if (url === "/api/watch/items") {
      return { ok: true, status: 200, json: async () => ({ items: [{ id: "m-1", name: "تیسوت PRX", sku: "T137" }] }) };
    }
    if (url === "/api/watch/units") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          units: [
            {
              id: "u-1",
              itemId: "m-1",
              itemName: "تیسوت PRX",
              serialNumber: "TS-9901",
              status: "in_stock",
              unitCost: 340_000_000,
              warrantyMonths: 24,
              soldAt: null,
              warrantyStart: null,
              warrantyEnd: null,
              preOwned: false,
              conditionGrade: null,
              boxAndPapers: false,
            },
          ],
        }),
      };
    }
    if (url === "/api/watch/units/u-1/transfer") {
      return { ok: true, status: 200, json: async () => ({ destinations: [] }) };
    }
    if (url === "/api/watch/repairs") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          tickets: [
            {
              id: "t-1",
              ticketNumber: 101,
              serialId: "u-1",
              itemDescription: "سرویس لونژین",
              reportedIssue: "تنظیم موتور",
              status: "in_progress",
              underWarranty: false,
              nonCoveredReason: null,
              laborCharge: 15_000_000,
              vatPercent: 10,
              estimatedTotalRial: 20_000_000,
              estimatedLaborRial: 15_000_000,
              estimatedPartsRial: 5_000_000,
              estimatedDiscountRial: 0,
              estimatedVatRial: 0,
              estimateVersion: 1,
              estimateApprovedVersion: null,
              estimateApprovedAt: null,
              closedAt: null,
              createdAt: "2026-12-20T10:00:00Z",
            },
          ],
        }),
      };
    }
    if (url === "/api/watch/repairs/t-1") {
      return { ok: true, status: 200, json: async () => ({ parts: [] }) };
    }
    if (url === "/api/watch/returns") return { ok: true, status: 200, json: async () => ({ returns: [] }) };
    if (url === "/api/watch/reservations") return { ok: true, status: 200, json: async () => ({ reservations: [] }) };
    if (url === "/api/watch/reminders") return { ok: true, status: 200, json: async () => ({ reminders: [] }) };
    if (url === "/api/watch/reports") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          warranty: { rows: [], counts: { active: 1, expiring: 0, expired: 0 } },
          repairs: { rows: [], byStatus: {}, totals: { revenue: 0, partsCost: 0, margin: 0 } },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WatchV20Workspace", () => {
  it("fetches watch APIs, honors canImportExcel prop, switches tabs, and opens drawers with tabs", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel />
      </MoneyProvider>,
    );

    await waitFor(() => {
      expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0);
    });

    expect(screen.getByRole("link", { name: /ورود از اکسل/ })).toBeTruthy();

    // Open unit detail drawer and switch drawer tabs
    fireEvent.click(screen.getAllByText("تیسوت PRX")[0]);
    const preOwnedTab = await screen.findByRole("tab", { name: "سند دست‌دوم" });
    expect(preOwnedTab.getAttribute("data-detail-tab")).toBe("preowned");
    fireEvent.click(preOwnedTab);
    expect(preOwnedTab.getAttribute("aria-selected")).toBe("true");

    // Switch to repairs tab
    fireEvent.click(screen.getByRole("tab", { name: /تعمیرات/ }));
    expect(screen.getAllByText(/سرویس لونژین/).length).toBeGreaterThan(0);
  });

  it("hides Excel import link when canImportExcel is false", async () => {
    render(
      <MoneyProvider unit="toman">
        <WatchV20Workspace canImportExcel={false} />
      </MoneyProvider>,
    );
    await waitFor(() => expect(screen.getAllByText("تیسوت PRX").length).toBeGreaterThan(0));
    expect(screen.queryByRole("link", { name: /ورود از اکسل/ })).toBeNull();
  });
});
