// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import type { FieldBoard } from "@/lib/aec-field-catalogue";
import { FieldScreen } from "./field-screen";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function reply(data: unknown) {
  return { ok: true, status: 200, json: async () => data } as unknown as Response;
}

const board: FieldBoard = {
  today: "2026-11-20",
  todayJalali: "۲۹ آبان ۱۴۰۵",
  project: { id: "p1", name: "برج نمونه", status: "active", statusLabel: "فعال" },
  capabilities: ["procurement"],
  checklists: [],
  suggestions: { rfiNumber: "RFI-001" },
  queues: {
    siteLog: { todayLogged: false, todayLogId: null },
    snags: { openCount: 0, rows: [] },
    inspections: { openCount: 0, rows: [] },
    rfis: { openCount: 0, rows: [] },
    tasks: { openCount: 0, rows: [] },
    deliveries: {
      pendingCount: 1,
      rows: [
        {
          id: "commit-1",
          title: "سیمان",
          number: "PO-001",
          status: "approved",
          dateJalali: null,
          daysRemaining: null,
          chip: null,
          action: "open",
        },
      ],
    },
    drawings: { rows: [] },
    submittals: { waitingCount: 0, rows: [] },
  },
};

describe("field screen dates", () => {
  it("uses the Jalali picker for the RFI and delivery dates while sending ISO", async () => {
    const writes: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const target = String(url);
        if (init?.method === "POST") {
          writes.push({ url: target, body: String(init.body ?? "") });
          if (target.endsWith("/rfis")) return reply({ rfi: { id: "r1" } });
          return reply({});
        }
        return reply({ board });
      }),
    );
    const user = userEvent.setup();
    render(<FieldScreen projectId="p1" />);

    await screen.findByText(/برج نمونه/);
    await user.click(screen.getByRole("button", { name: /پرسش فنی \(RFI\)/ }));
    fireEvent.change(screen.getByLabelText("مهلت پاسخ (شمسی)"), {
      target: { value: "2026-11-25" },
    });
    fireEvent.change(screen.getByLabelText("موضوع"), {
      target: { value: "جزئیات اتصال" },
    });

    expect(screen.getByTestId("jalali-date-picker")).toBeTruthy();
    expect(document.querySelector('input[type="date"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: "ثبت و ارسال پرسش" }));
    await waitFor(() => expect(writes.some((write) => write.url.endsWith("/rfis"))).toBe(true));

    const created = writes.find((write) => write.url.endsWith("/rfis"))!;
    expect(JSON.parse(created.body)).toMatchObject({
      subject: "جزئیات اتصال",
      dueDate: "2026-11-25",
    });

    await waitFor(() => expect(screen.queryByLabelText("مهلت پاسخ (شمسی)")).toBeNull());
    await user.click(screen.getByRole("button", { name: /ثبت تحویل مصالح/ }));
    fireEvent.change(screen.getByLabelText("تاریخ تحویل (شمسی)"), {
      target: { value: "2026-11-22" },
    });
    await user.click(screen.getByRole("button", { name: "ثبت تحویل" }));

    await waitFor(() =>
      expect(
        writes.some((write) => write.url.includes("/commitments/commit-1/deliveries")),
      ).toBe(true),
    );
    const delivered = writes.find((write) =>
      write.url.includes("/commitments/commit-1/deliveries"),
    )!;
    expect(JSON.parse(delivered.body)).toMatchObject({ deliveredOn: "2026-11-22" });
  });
});
