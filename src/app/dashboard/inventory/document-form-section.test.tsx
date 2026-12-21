// @vitest-environment jsdom

/**
 * «ثبت رسید / حواله» — the warehouse item fetch retry must actually retry.
 *
 * Regression: the items error banner's «تلاش مجدد» called
 * `switchWarehouse(locationId)`, which returns early when the warehouse is
 * unchanged, so the retry did nothing and the picker stayed empty.
 */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { DocumentForm } from "./document-form-section";

configure({ asyncUtilTimeout: 5000 });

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
  name: "انبار اصلی",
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
    if (url === "/api/inventory/warehouses") {
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: { warehouses: [WAREHOUSE] },
      } as never;
    }
    if (url.startsWith("/api/inventory/stock-levels")) {
      levelCalls += 1;
      if (levelCalls === 1) {
        return { ok: false, status: 500, aborted: false, data: { error: "boom" } } as never;
      }
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: { items: [{ id: "item-1", item_name: "آرد", unit: "kg" }] },
      } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("DocumentForm stock-levels retry", () => {
  it("reloads warehouse items when the error banner's retry is clicked", async () => {
    render(<DocumentForm onCreated={() => {}} />);

    // First stock-levels read fails → error banner with the retry control.
    const retry = await screen.findByRole("button", { name: "تلاش مجدد" });
    expect(levelCalls).toBe(1);

    fireEvent.click(retry);

    await waitFor(() => expect(levelCalls).toBe(2));
    // Second read succeeds: the item is offered and the error banner is gone.
    expect(await screen.findByRole("option", { name: "آرد (kg)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "تلاش مجدد" })).toBeNull();
  });
});
