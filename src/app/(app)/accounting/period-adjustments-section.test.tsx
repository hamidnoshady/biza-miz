// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import type { PeriodAdjustmentListResult, PeriodAdjustmentScheduleDetail } from "@/lib/period-adjustments-service";
import { PeriodAdjustmentsSection } from "./period-adjustments-section";

const schedule = {
  id: "schedule-1", businessId: "business-1", locationId: "branch-1", type: "accrued_expense",
  name: "هزینهٔ اجاره", memo: "شرح اجاره", frequency: "monthly", startDate: "2025-04-01", endDate: null,
  approvedTotal: 1100, status: "draft", currencyCode: null, accounts: {}, counterpartyId: null,
  initialEntryId: null, currentVersion: 1, nextOccurrenceDate: null, lastRecognizedAt: null,
  createdBy: null, createdAt: "2025-04-01", updatedAt: "2025-04-01",
} satisfies PeriodAdjustmentScheduleDetail["schedule"];

function stubFetch() {
  const api = vi.fn(async (url: string) => {
    if (url.endsWith("/locations/active")) {
      return Response.json({ active: { id: schedule.locationId }, locations: [{ id: schedule.locationId, name: "شعبهٔ مرکزی" }] });
    }
    if (url.endsWith(`/${schedule.id}`)) {
      return Response.json({ schedule, plan: { occurrences: [], total: schedule.approvedTotal }, occurrences: [] });
    }
    const query = new URL(url, "https://example.test").searchParams;
    const filtered = query.has("status");
    const second = query.get("offset") === "50";
    return Response.json({
      schedules: filtered ? [] : [{
        ...schedule, name: second ? "هزینهٔ آب" : schedule.name,
        recognizedTotal: 800, occurrenceCount: 3, failedCount: 1, counterpartyName: "طرف‌حساب آزمایشی",
      }],
      total: filtered ? 0 : 51,
      summary: filtered
        ? { activeCount: 0, approvedTotal: "0", recognizedTotal: "0", failedCount: 0 }
        : { activeCount: 8, approvedTotal: "9007199254740993", recognizedTotal: "1200", failedCount: 7 },
    } satisfies PeriodAdjustmentListResult);
  });
  vi.stubGlobal("fetch", api);
  return api;
}

function renderSection(canPropose = true) {
  render(<MoneyProvider unit="rial"><PeriodAdjustmentsSection accounts={[]} busy={false} refreshKey={0}
    run={async () => false} canPropose={canPropose} canPost={false} /></MoneyProvider>);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PeriodAdjustmentsSection", () => {
  it("shows exact summary amounts across pages and resets pagination on a filter change", async () => {
    const api = stubFetch();
    renderSection();
    const first = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    expect(within(first).getAllByRole("columnheader")).toHaveLength(5);
    expect(within(first).getByText("۸۰۰ ریال")).toBeTruthy();
    expect(screen.getByText("۹٬۰۰۷٬۱۹۹٬۲۵۴٬۷۴۰٬۹۹۳ ریال")).toBeTruthy();
    expect(screen.getByText("۱٬۲۰۰ ریال")).toBeTruthy();
    expect(within(screen.getByRole("list", { name: "برنامه‌های تعدیلات پایان دوره" })).getByText(schedule.name)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "صفحهٔ بعد" }));
    const second = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    expect(within(second).getByText("هزینهٔ آب")).toBeTruthy();
    expect(screen.getByText("۱٬۲۰۰ ریال")).toBeTruthy();
    expect(screen.getByText("۵۱ تا ۵۱ از ۵۱ برنامه")).toBeTruthy();

    fireEvent.click(within(screen.getByRole("group", { name: "فیلتر وضعیت" })).getByRole("button", { name: "فعال" }));
    expect(await screen.findByText("برنامه‌ای با این فیلترها یافت نشد.")).toBeTruthy();
    expect(api.mock.calls.at(-1)?.[0]).toContain("offset=0&status=active");
    const filters = screen.getByRole("group", { name: "فیلتر وضعیت" });
    fireEvent.click(within(filters).getByRole("button", { name: "همهٔ وضعیت‌ها" }));
    const register = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(register).getByRole("button", { name: "مرتب‌سازی بر اساس تاریخ شروع" }));
    const sorted = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    expect(within(sorted).getByRole("columnheader", { name: "تاریخ شروع" }).getAttribute("aria-sort")).toBe("ascending");
    expect(api.mock.calls.at(-1)?.[0]).toContain("offset=0&startDateOrder=asc");
  });

  it("keeps detail and edit in a single drawer, with labeled Jalali inputs", async () => {
    stubFetch();
    renderSection();
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });
    expect(within(drawer).getByText("طرف‌حساب آزمایشی")).toBeTruthy();
    fireEvent.click(within(drawer).getByRole("button", { name: "ویرایش برنامه" }));
    expect(screen.getByRole("dialog", { name: "ویرایش برنامهٔ تعدیل" })).toBe(drawer);
    expect(within(drawer).getByRole("textbox", { name: "نام برنامه" })).toHaveProperty("value", schedule.name);
    expect(within(drawer).getByLabelText("تاریخ شروع").classList.contains("v19-date-trigger")).toBe(true);
    expect(within(drawer).getByLabelText("تاریخ پایان (اختیاری)").classList.contains("v19-date-trigger")).toBe(true);
    fireEvent.click(within(drawer).getByRole("button", { name: "بازگشت به جزئیات" }));
    expect(screen.getByRole("dialog", { name: schedule.name })).toBe(drawer);
  });

  it("keeps lifecycle and edit actions hidden for a read-only viewer", async () => {
    stubFetch();
    renderSection(false);
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    expect(screen.queryByRole("button", { name: "برنامهٔ جدید" })).toBeNull();
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });
    for (const name of ["ویرایش برنامه", "فعال‌سازی", "لغو برنامه"]) {
      expect(within(drawer).queryByRole("button", { name })).toBeNull();
    }
  });
});
