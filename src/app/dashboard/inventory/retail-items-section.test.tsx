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

  it(`renders one page of ${RETAIL_ITEMS_PAGE_SIZE} catalogue rows and pages through the rest`, async () => {
    request.mockResolvedValue({
      ok: true,
      status: 200,
      aborted: false,
      data: {
        items: Array.from({ length: 120 }, (_, index) => ({
          id: `item-${index}`,
          name: `کالای ${index}`,
          sku: `SKU-${index}`,
          tracking: "none",
          quantity: "5",
          unitCost: 12_000,
          unitPrice: 15_000,
        })),
      },
    } as never);
    const user = userEvent.setup();
    render(<RetailItemsSection locationId="location-1" />);

    expect(await screen.findByText("کالای 0")).toBeTruthy();
    expect(screen.queryByText("کالای 60")).toBeNull();
    expect(screen.getByText(/صفحهٔ ۱ از ۳/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    await waitFor(() => expect(screen.getByText("کالای 60")).toBeTruthy());
    expect(screen.queryByText("کالای 0")).toBeNull();
  });
});
