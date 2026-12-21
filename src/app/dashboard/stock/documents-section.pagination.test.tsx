// @vitest-environment jsdom

/**
 * Retail «رسید و حواله‌های انبار» — the register's keyset pagination.
 *
 * Regression: fetchList depended on nextCursor and the mount/filter effect
 * depended on fetchList, so receiving a cursor recreated fetchList, reset the
 * cursor and refetched page one forever; «نمایش بیشتر» could never append.
 */
import { cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { DocumentsSection } from "./documents-section";

configure({ asyncUtilTimeout: 5000 });

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

const SEARCH_PARAMS = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => SEARCH_PARAMS,
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/accounting/inventory",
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

const request = vi.mocked(api);

function doc(id: string, recipient: string) {
  return {
    id,
    kind: "receipt" as const,
    location_id: "loc-1",
    location_name: "انبار مرکزی",
    recipient,
    document_number: null,
    internal_voucher_number: null,
    voucher_number: id,
    business_date: "2026-12-20",
    location_timezone: "Asia/Tehran",
    reversed_of: null,
    reversal_reason: null,
    is_reversal: false,
    note: null,
    total_value_rial: "1000",
    created_at: "2026-12-20T08:00:00Z",
    created_by_name: "مدیر",
    line_count: 1,
    posted: true,
  };
}

let listCalls: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  listCalls = [];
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
              item_count: "1",
              stock_value_rial: "0",
              low_stock_count: "0",
              last_movement_at: null,
            },
          ],
        },
      } as never;
    }
    if (url.startsWith("/api/stock/warehouse-documents/creators")) {
      return { ok: true, status: 200, aborted: false, data: { creators: [] } } as never;
    }
    if (url.startsWith("/api/stock/warehouse-documents?")) {
      listCalls.push(url);
      const parsed = new URL(url, "http://localhost");
      if (parsed.searchParams.get("cursor") === "cursor-2") {
        return {
          ok: true,
          status: 200,
          aborted: false,
          data: { documents: [doc("doc-2", "گیرنده دوم")], hasMore: false, nextCursor: null },
        } as never;
      }
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: { documents: [doc("doc-1", "گیرنده اول")], hasMore: true, nextCursor: "cursor-2" },
      } as never;
    }
    return { ok: true, status: 200, aborted: false, data: {} } as never;
  });
});

afterEach(() => cleanup());

describe("retail DocumentsSection pagination", () => {
  it("fetches page one once and appends page two via «نمایش بیشتر»", async () => {
    render(<DocumentsSection />);

    expect(await screen.findByText("گیرنده اول")).toBeTruthy();
    expect(listCalls).toHaveLength(1);

    fireEvent.click(await screen.findByRole("button", { name: /نمایش بیشتر/ }));

    expect(await screen.findByText("گیرنده دوم")).toBeTruthy();
    await waitFor(() => expect(listCalls).toHaveLength(2));
    expect(listCalls[1]).toContain("cursor=cursor-2");
    // Both pages remain visible; the first page was not replaced.
    expect(screen.getByText("گیرنده اول")).toBeTruthy();
  });
});
