// @vitest-environment jsdom

/**
 * Retail «ثبت رسید / حواله» — the warehouse item fetch retry must actually
 * retry.
 *
 * Regression: the items error banner's «تلاش مجدد» called
 * `setLocationId(locationId)` with the same value, which React bails out of,
 * so the effect never re-ran and the item picker stayed empty.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { DocumentFormSection } from "./document-form-section";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

// Native select at this boundary: the form owns the option list and the retry
// state machine; SearchableSelect's keyboard/filter behavior has its own tests.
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

const WAREHOUSE = {
  id: "loc-1",
  name: "انبار فروش",
  address: null,
  phone: null,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  item_count: "1",
  stock_value_rial: "0",
  low_stock_count: "0",
  last_movement_at: null,
  suppliers: [],
};

let levelCalls = 0;

beforeEach(() => {
  vi.clearAllMocks();
  levelCalls = 0;
  request.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url === "/api/stock/warehouses") {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: { warehouses: [WAREHOUSE] },
      } as never;
    }
    if (url.startsWith("/api/stock/stock-levels")) {
      levelCalls += 1;
      if (levelCalls === 1) {
        return { ok: false, status: 500, aborted: false, data: { error: "boom" } } as never;
      }
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          items: [
            {
              id: "item-1",
              name: "تی‌شرت",
              sku: "TS-1",
              tracking: "none",
              quantity: "5",
              unitCost: 12000,
            },
          ],
        },
      } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("retail DocumentFormSection stock-levels retry", () => {
  it("reloads warehouse items when the error banner's retry is clicked", async () => {
    render(<DocumentFormSection onCreated={() => {}} />);

    const retry = await screen.findByRole("button", { name: "تلاش مجدد" });
    expect(levelCalls).toBe(1);

    fireEvent.click(retry);

    await waitFor(() => expect(levelCalls).toBe(2));
    expect(await screen.findByRole("option", { name: "تی‌شرت (TS-1)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تلاش مجدد" })).toBeNull();
  });
});
