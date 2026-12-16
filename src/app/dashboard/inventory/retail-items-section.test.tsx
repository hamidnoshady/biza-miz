// @vitest-environment jsdom

/** The retail catalogue reads `/api/stock/items`, whose money fields are camelCase. */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { formatMoney } from "@/lib/money";
import { RetailItemsSection } from "./retail-items-section";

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
});
