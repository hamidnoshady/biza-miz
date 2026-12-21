// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { CosmeticsManager } from "./cosmetics-manager";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("../knowledge-help", () => ({
  KnowledgeHelpButton: ({ section }: { section: string }) => <button type="button">راهنما {section}</button>,
}));
vi.mock("./batches-section", () => ({
  BatchesSection: () => <div>بخش بچ‌ها و انقضا</div>,
}));
vi.mock("./merchandising-section", () => ({
  MerchandisingSection: () => <div>بخش برند و ماتریس</div>,
}));

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/locations/active") {
      return { ok: true, status: 200, json: async () => ({ active: { id: "loc-1", name: "شعبه اصلی" }, locations: [{ id: "loc-1", name: "شعبه اصلی" }], canSwitch: false }) };
    }
    if (url === "/api/cosmetics/items") {
      return { ok: true, status: 200, json: async () => ({ items: [{ id: "i-1" }, { id: "i-2" }] }) };
    }
    if (url === "/api/cosmetics/reports/near-expiry") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rows: [
            {
              itemId: "i-1",
              itemName: "کرم ضدآفتاب",
              parentName: null,
              batchNumber: "B-101",
              expiryDate: "2026-11-01",
              quantity: "3",
              bucket: "expired",
            },
            {
              itemId: "i-2",
              itemName: "سرم ویتامین سی",
              parentName: null,
              batchNumber: "B-102",
              expiryDate: "2027-01-10",
              quantity: "5",
              bucket: "under30",
            },
          ],
        }),
      };
    }
    if (url === "/api/cosmetics/brands") {
      return { ok: true, status: 200, json: async () => ({ brands: [{ id: "b-1" }] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CosmeticsManager V20", () => {
  it("loads cosmetics APIs, renders reports link and help button, and switches between tabs", async () => {
    render(
      <MoneyProvider unit="toman">
        <CosmeticsManager />
      </MoneyProvider>,
    );

    await waitFor(() => expect(screen.getByText("بخش بچ‌ها و انقضا")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("منقضی: ۱")).toBeTruthy());
    expect(screen.getByText("۱ بچ منقضی نیازمند اقدام")).toBeTruthy();
    expect(screen.getByRole("link", { name: /گزارش‌های آماده/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /برند و ماتریس/ }));
    expect(screen.getByText("بخش برند و ماتریس")).toBeTruthy();
  });
});
