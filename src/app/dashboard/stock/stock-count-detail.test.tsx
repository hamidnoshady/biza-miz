// @vitest-environment jsdom

/**
 * Retail stock count detail must be requested for the warehouse selected in
 * the list, not implicitly the member's active location.
 */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { StockCountSection } from "./stock-count-section";

configure({ asyncUtilTimeout: 5000 });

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

const request = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  request.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/stock/counts/count-1")) {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          count: {
            id: "count-1",
            note: null,
            countedAt: "2026-12-20T08:00:00Z",
            countedByName: "مدیر",
            entryId: null,
            reversedAt: null,
            lines: [],
          },
        },
      } as never;
    }
    if (url.startsWith("/api/stock/counts")) {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          counts: [
            {
              id: "count-1",
              note: null,
              countedAt: "2026-12-20T08:00:00Z",
              countedByName: "مدیر",
              lineCount: 1,
              shortageValue: "0",
              surplusValue: "0",
              reversed: false,
            },
          ],
          total: 1,
        },
      } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("retail StockCountSection warehouse-scoped detail", () => {
  it("requests the selected warehouse's count detail with locationId", async () => {
    render(
      <StockCountSection
        items={[{ id: "item-1", name: "کالا", quantity: "5" }]}
        onDone={() => {}}
        onError={() => {}}
        reload={() => {}}
        permissions={["inventory.view", "inventory.adjust"]}
        warehouses={[
          { id: "loc-1", name: "انبار اول" },
          { id: "loc-2", name: "انبار دوم" },
        ]}
        selectedWarehouseId="loc-2"
        onWarehouseChange={() => {}}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "جزئیات" }));

    await waitFor(() =>
      expect(
        request.mock.calls.some(
          ([path]) => String(path) === "/api/stock/counts/count-1?locationId=loc-2",
        ),
      ).toBe(true),
    );
  });
});
