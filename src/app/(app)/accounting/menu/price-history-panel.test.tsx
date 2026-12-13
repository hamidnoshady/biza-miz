// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/jalali-date-picker", () => ({
  JalaliDatePicker: ({
    value,
    onChange,
    ariaLabel,
  }: {
    value: string;
    onChange: (iso: string) => void;
    ariaLabel?: string;
  }) => (
    <input
      data-testid="jalali-date-picker"
      aria-label={ariaLabel}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import type { RestaurantMenuData } from "@/lib/restaurant-menu";
import { PriceHistoryPanel } from "./price-history-panel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

describe("price history date filters", () => {
  it("uses the Jalali picker and sends the chosen range as ISO dates", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const target = String(url);
        urls.push(target);
        if (target.startsWith("/api/team")) return reply({ members: [] });
        return reply({ rows: [] });
      }),
    );

    render(<PriceHistoryPanel data={{ categories: [] } as unknown as RestaurantMenuData} />);

    expect(screen.getAllByTestId("jalali-date-picker")).toHaveLength(2);
    expect(document.querySelector('input[type="date"]')).toBeNull();

    fireEvent.change(await screen.findByLabelText("از تاریخ"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(screen.getByLabelText("تا تاریخ"), {
      target: { value: "2026-11-30" },
    });

    await waitFor(() =>
      expect(
        urls.some(
          (url) => url.includes("from=2026-11-01") && url.includes("to=2026-11-30"),
        ),
      ).toBe(true),
    );
  });
});
