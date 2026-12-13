// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const PARTY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

vi.mock("./customer-search", () => ({
  CustomerSearchField: ({
    onPick,
    ariaLabel,
  }: {
    onPick: (match: { id: string; name: string; phone: string | null }) => void;
    ariaLabel?: string;
  }) => (
    <button
      type="button"
      onClick={() => onPick({ id: PARTY, name: "کارفرمای الف", phone: null })}
    >
      {ariaLabel ?? "انتخاب کارفرما"}
    </button>
  ),
}));

vi.mock("@/app/dashboard/jalali-date-picker", () => ({
  JalaliDatePicker: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (iso: string) => void;
  }) => (
    <input
      data-testid="jalali-date-picker"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import { BriefsSection } from "./briefs-section";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

describe("brief editor dates", () => {
  it("uses the Jalali picker and sends start and delivery dates as ISO", async () => {
    const writes: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method && init.method !== "GET") {
          writes.push({ url: target, body: String(init.body ?? "") });
          return reply({ brief: { id: "b1" } });
        }
        if (target.includes("/relationships")) return reply({ relationships: [] });
        return reply({ briefs: [] });
      }),
    );
    const user = userEvent.setup();
    render(<BriefsSection canManage canDelete />);

    await user.click(await screen.findByRole("button", { name: /بریف تازه/ }));
    await user.click(screen.getByText("جست‌وجوی کارفرمای بریف"));
    fireEvent.change(screen.getByLabelText("عنوان بریف"), {
      target: { value: "کمپین نوروز" },
    });
    fireEvent.change(screen.getByLabelText("تاریخ شروع"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(screen.getByLabelText("تاریخ تحویل"), {
      target: { value: "2026-11-30" },
    });

    expect(screen.getAllByTestId("jalali-date-picker")).toHaveLength(2);
    expect(document.querySelector('input[type="date"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(writes).toHaveLength(1));

    const body = JSON.parse(writes[0].body) as Record<string, unknown>;
    expect(writes[0].url).toBe("/api/crm/briefs");
    expect(body.partyId).toBe(PARTY);
    expect(body.title).toBe("کمپین نوروز");
    expect(body.startDate).toBe("2026-11-01");
    expect(body.deliveryDate).toBe("2026-11-30");
  });
});
