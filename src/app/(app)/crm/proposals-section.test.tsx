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

import { ProposalsSection } from "./proposals-section";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

describe("proposal editor dates", () => {
  it("uses the Jalali picker and sends the validity date as ISO", async () => {
    const writes: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method && init.method !== "GET") {
          writes.push({ url: target, body: String(init.body ?? "") });
          return reply({ proposal: { id: "p1" } });
        }
        if (target.includes("/api/crm/briefs")) return reply({ briefs: [] });
        if (target.includes("/relationships")) return reply({ relationships: [] });
        return reply({ proposals: [] });
      }),
    );
    const user = userEvent.setup();
    render(<ProposalsSection canManage canDelete />);

    await user.click(await screen.findByRole("button", { name: /پیشنهاد تازه/ }));
    await user.click(screen.getByText("جست‌وجوی کارفرما"));
    fireEvent.change(screen.getByLabelText("عنوان پیشنهاد"), {
      target: { value: "پیشنهاد کمپین" },
    });
    fireEvent.change(screen.getByLabelText("تاریخ پایان اعتبار پیشنهاد"), {
      target: { value: "2026-12-20" },
    });

    expect(screen.getByTestId("jalali-date-picker")).toBeTruthy();
    expect(document.querySelector('input[type="date"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: "ذخیرهٔ پیشنهاد" }));
    await waitFor(() => expect(writes).toHaveLength(1));

    const body = JSON.parse(writes[0].body) as Record<string, unknown>;
    expect(writes[0].url).toBe("/api/crm/proposals");
    expect(body.partyId).toBe(PARTY);
    expect(body.title).toBe("پیشنهاد کمپین");
    expect(body.validUntil).toBe("2026-12-20");
  });
});
