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
    disabled,
    ariaLabel,
  }: {
    value: string;
    onChange: (iso: string) => void;
    disabled?: boolean;
    ariaLabel?: string;
  }) => (
    <input
      data-testid="jalali-date-picker"
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

import { ClientCampaignsSection } from "./client-campaigns-section";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

describe("campaign editor dates", () => {
  it("uses the Jalali picker and sends the campaign window as ISO", async () => {
    const writes: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method && init.method !== "GET") {
          writes.push({ url: target, body: String(init.body ?? "") });
          return reply({ campaign: { id: "c1" } });
        }
        if (target.includes("/calendar")) return reply({ events: [], nextOffset: null });
        if (target.includes("/api/crm/briefs")) return reply({ briefs: [] });
        if (target.includes("/api/crm/proposals")) return reply({ proposals: [] });
        return reply({ campaigns: [] });
      }),
    );
    const user = userEvent.setup();
    render(<ClientCampaignsSection canManage canDelete />);

    await user.click(await screen.findByRole("button", { name: /کمپین تازه/ }));
    await user.click(screen.getByText("جستجوی کارفرمای کمپین"));
    fireEvent.change(screen.getByLabelText("عنوان کمپین"), {
      target: { value: "کمپین بهاره" },
    });
    fireEvent.change(screen.getByLabelText("تاریخ آغاز کمپین"), {
      target: { value: "2026-11-01" },
    });
    fireEvent.change(screen.getByLabelText("تاریخ پایان کمپین"), {
      target: { value: "2026-11-30" },
    });

    // The calendar's own two filters share the picker; the editor's two are named.
    expect(screen.getByLabelText("تاریخ آغاز کمپین")).toBeTruthy();
    expect(screen.getByLabelText("تاریخ پایان کمپین")).toBeTruthy();
    expect(document.querySelector('input[type="date"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: "ذخیره" }));
    await waitFor(() => expect(writes).toHaveLength(1));

    const body = JSON.parse(writes[0].body) as Record<string, unknown>;
    expect(writes[0].url).toBe("/api/crm/client-campaigns");
    expect(body.partyId).toBe(PARTY);
    expect(body.title).toBe("کمپین بهاره");
    expect(body.startDate).toBe("2026-11-01");
    expect(body.endDate).toBe("2026-11-30");
  });
});
