// @vitest-environment jsdom

/** The retail catalogue reads `/api/stock/items`, whose money fields are camelCase. */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { formatMoney } from "@/lib/money";
import { RETAIL_ITEMS_PAGE_SIZE, RetailItemsSection } from "./retail-items-section";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode }) => <a {...props}>{children}</a>,
}));

const request = vi.mocked(api);

beforeEach(() => {
  vi.clearAllMocks();
  request.mockResolvedValue({
    ok: true,
    status: 200,
    aborted: false,
    data: {
      pagination: { page: 1, pageSize: RETAIL_ITEMS_PAGE_SIZE, pageCount: 1, totalCount: 1 },
      items: [
        {
          id: "item-1",
          name: "کالای نمونه",
          sku: "SKU-1",
          tracking: "none",
          quantity: "5.000000000",
          unitCost: 12000,
          unitPrice: 15000,
        },
      ],
    },
  } as never);
});

afterEach(() => cleanup());

describe("RetailItemsSection", () => {
  it("renders the camelCase unitCost and unitPrice the API returns", async () => {
    render(<RetailItemsSection locationId="location-1" />);

    expect(await screen.findByText("کالای نمونه")).toBeTruthy();
    expect(screen.getByText(formatMoney(12000, "toman"))).toBeTruthy();
    expect(screen.getByText(formatMoney(15000, "toman"))).toBeTruthy();
  });

  it("cancels a superseded branch read and ignores a late successful response", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    request.mockImplementationOnce(async () => {
      await pending;
      return {
        ok: true,
        data: {
          pagination: { page: 1, pageSize: 50, pageCount: 1, totalCount: 1 },
          items: [{ id: "old", name: "Old branch", tracking: "none", quantity: "1", unitCost: null, unitPrice: null }],
        },
      } as never;
    });
    const { rerender } = render(<RetailItemsSection locationId="location-1" />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const signal = request.mock.calls[0][1]?.signal;
    rerender(<RetailItemsSection locationId="location-2" />);
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText("کالای نمونه")).toBeTruthy();
    release();
    await pending;
    expect(screen.queryByText("Old branch")).toBeNull();
    expect(screen.getByText("کالای نمونه")).toBeTruthy();
  });

  it(`renders one page of ${RETAIL_ITEMS_PAGE_SIZE} catalogue rows and pages through the rest`, async () => {
    request.mockImplementation(async (path) => {
      const params = new URL(String(path), "http://localhost").searchParams;
      const page = Number(params.get("page"));
      const search = params.get("search");
      const indexes = search ? [119] : Array.from({ length: RETAIL_ITEMS_PAGE_SIZE }, (_, index) => (page - 1) * RETAIL_ITEMS_PAGE_SIZE + index);
      return {
        ok: true,
        status: 200,
        aborted: false,
        data: {
          pagination: { page, pageSize: RETAIL_ITEMS_PAGE_SIZE, pageCount: search ? 1 : 175, totalCount: search ? 1 : 8738 },
          items: indexes.map((index) => ({
            id: `item-${index}`,
            name: `کالای ${index}`,
            sku: `SKU-${index}`,
            tracking: "none",
            quantity: "5",
            unitCost: 12_000,
            unitPrice: 15_000,
          })),
        },
      } as never;
    });
    const user = userEvent.setup();
    render(<RetailItemsSection locationId="location-1" />);

    expect(await screen.findByText("کالای 0")).toBeTruthy();
    expect(screen.queryByText("کالای 60")).toBeNull();
    expect(screen.getByText(/صفحهٔ ۱ از ۱۷۵/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    await waitFor(() => expect(screen.getByText("کالای 60")).toBeTruthy());
    expect(screen.queryByText("کالای 0")).toBeNull();

    await user.type(screen.getByRole("searchbox", { name: "جستجوی کالاهای انبار" }), "SKU-119");
    expect(await screen.findByText("کالای 119")).toBeTruthy();
    expect(request).toHaveBeenLastCalledWith(
      "/api/stock/items?forCounts=false&locationId=location-1&search=SKU-119&page=1",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
