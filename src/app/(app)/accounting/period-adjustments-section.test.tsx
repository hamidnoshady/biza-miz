// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function stubLifecycleFetch(
  overrides: Partial<PeriodAdjustmentScheduleDetail["schedule"]> = {},
  options: { gate?: Promise<void>; refusal?: string } = {},
) {
  const current = { ...schedule, ...overrides };
  const api = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/locations/active")) {
      return Response.json({ active: { id: current.locationId }, locations: [{ id: current.locationId, name: "شعبهٔ مرکزی" }] });
    }
    const method = init?.method ?? "GET";
    if (url.endsWith(`/${current.id}`) && method === "GET") {
      return Response.json({ schedule: current, plan: { occurrences: [], total: current.approvedTotal }, occurrences: [] });
    }
    if (url.includes(`/${current.id}`) && method !== "GET") {
      if (options.gate) await options.gate;
      if (options.refusal) return Response.json({ error: options.refusal }, { status: 409 });
      return Response.json({});
    }
    return Response.json({
      schedules: [{ ...current, recognizedTotal: 0, occurrenceCount: 0, failedCount: 0, counterpartyName: null }],
      total: 1,
      summary: { activeCount: 0, approvedTotal: String(current.approvedTotal), recognizedTotal: "0", failedCount: 0 },
    } satisfies PeriodAdjustmentListResult);
  });
  vi.stubGlobal("fetch", api);
  return api;
}

function renderLifecycleSection() {
  render(<MoneyProvider unit="rial"><PeriodAdjustmentsSection accounts={[]} busy={false} refreshKey={0}
    run={async () => false} canPropose canPost /></MoneyProvider>);
}

function mutationCalls(api: ReturnType<typeof stubLifecycleFetch>, method: string) {
  return api.mock.calls.filter(([, init]) => (init?.method ?? "GET") === method);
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

  it("confirms cancellation in the drawer, sends nothing on back, and sends once with a named consequence", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const api = stubLifecycleFetch({ status: "active" }, { gate });
    renderLifecycleSection();
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });

    fireEvent.click(within(drawer).getByRole("button", { name: "لغو برنامه" }));
    const alert = await screen.findByRole("alertdialog", { name: "تأیید لغو برنامه" });
    expect(alert.textContent).toContain(schedule.name);
    expect(alert.textContent).toContain("نادیده گرفته می‌شوند");
    expect(alert.textContent).toContain("برگشت‌پذیر نیست");
    expect(mutationCalls(api, "PATCH")).toHaveLength(0);

    fireEvent.click(within(alert).getByRole("button", { name: "بازگشت" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(mutationCalls(api, "PATCH")).toHaveLength(0);

    fireEvent.click(within(drawer).getByRole("button", { name: "لغو برنامه" }));
    const confirm = await screen.findByRole("button", { name: "تأیید لغو برنامه" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm.getAttribute("aria-busy")).toBe("true"));
    expect(mutationCalls(api, "PATCH")).toHaveLength(1);
    release();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mutationCalls(api, "PATCH")).toHaveLength(1);
    expect(mutationCalls(api, "PATCH")[0]?.[1]?.body).toBe(JSON.stringify({ action: "cancel" }));
  });

  it("shows a completion refusal inside its confirmation and gives a recovery step", async () => {
    const api = stubLifecycleFetch({ status: "active" }, { refusal: "schedule_has_unposted_occurrences" });
    renderLifecycleSection();
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });
    fireEvent.click(within(drawer).getByRole("button", { name: "پایان برنامه" }));
    const confirmation = await screen.findByRole("alertdialog", { name: "تأیید پایان برنامه" });
    const confirm = within(confirmation).getByRole("button", { name: "تأیید پایان برنامه" });
    confirm.focus();
    fireEvent.click(confirm);

    const error = await within(confirmation).findByRole("alert");
    expect(error.textContent).toContain("نوبت‌های ثبت‌نشده");
    expect(error.textContent).toContain("به جزئیات برنامه بازگردید");
    expect(document.activeElement).toBe(confirmation);
    expect(mutationCalls(api, "PATCH")).toHaveLength(1);
    fireEvent.click(within(confirmation).getByRole("button", { name: "بازگشت" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(drawer).queryByRole("alert")).toBeNull();
  });

  it("uses phone calendar targets and keeps Escape inside the drawer", async () => {
    vi.stubGlobal("innerWidth", 360);
    const api = stubFetch();
    renderSection();
    await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    const callsBefore = api.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "برنامهٔ جدید" }));
    const drawer = await screen.findByRole("dialog", { name: "برنامهٔ تعدیل جدید" });
    const name = within(drawer).getByRole("textbox", { name: "نام برنامه" });
    fireEvent.change(name, { target: { value: "پیش‌نویس تعدیل" } });

    const trigger = within(drawer).getByLabelText("تاریخ شروع");
    fireEvent.click(trigger);
    const calendar = await screen.findByRole("dialog", { name: "انتخاب تاریخ شمسی" });
    for (const button of within(calendar).getAllByRole("button")) {
      expect(button.style.minHeight).toBe("44px");
      expect(button.style.minWidth).toBe("44px");
    }
    fireEvent.keyDown(document.activeElement ?? drawer, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "انتخاب تاریخ شمسی" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "برنامهٔ تعدیل جدید" })).toBe(drawer);
    expect(document.activeElement).toBe(trigger);
    expect(within(drawer).getByRole("textbox", { name: "نام برنامه" })).toHaveProperty("value", "پیش‌نویس تعدیل");
    expect(api.mock.calls.length).toBe(callsBefore);
  });

  it("protects a dirty draft with a discard decision before closing", async () => {
    const api = stubFetch();
    renderSection();
    await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    const callsBefore = api.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "برنامهٔ جدید" }));
    const drawer = await screen.findByRole("dialog", { name: "برنامهٔ تعدیل جدید" });
    const name = within(drawer).getByRole("textbox", { name: "نام برنامه" });
    fireEvent.change(name, { target: { value: "پیش‌نویس ذخیره‌نشده" } });
    name.focus();
    fireEvent.keyDown(name, { key: "Escape" });

    const alert = await screen.findByRole("alertdialog", { name: "تغییرات ذخیره‌نشده" });
    expect(screen.getByRole("dialog", { name: "برنامهٔ تعدیل جدید" })).toBe(drawer);
    fireEvent.click(within(alert).getByRole("button", { name: "ادامهٔ ویرایش" }));
    expect(screen.queryByRole("alertdialog", { name: "تغییرات ذخیره‌نشده" })).toBeNull();
    const retained = within(drawer).getByRole("textbox", { name: "نام برنامه" });
    expect(retained).toHaveProperty("value", "پیش‌نویس ذخیره‌نشده");

    retained.focus();
    fireEvent.keyDown(retained, { key: "Escape" });
    const discard = await screen.findByRole("alertdialog", { name: "تغییرات ذخیره‌نشده" });
    fireEvent.click(within(discard).getByRole("button", { name: "دور انداختن تغییرات" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "برنامهٔ تعدیل جدید" })).toBeNull());
    expect(api.mock.calls.length).toBe(callsBefore);
  });

  it("explains the initial posting before activating a prepaid schedule", async () => {
    const api = stubLifecycleFetch({ status: "draft", type: "prepaid_expense" });
    renderLifecycleSection();
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });

    fireEvent.click(within(drawer).getByRole("button", { name: "فعال‌سازی" }));
    const alert = await screen.findByRole("alertdialog", { name: "تأیید فعال‌سازی برنامه" });
    expect(alert.textContent).toContain("سند اولیه");
    expect(alert.textContent).toContain(schedule.name);
    expect(mutationCalls(api, "PATCH")).toHaveLength(0);

    fireEvent.click(within(alert).getByRole("button", { name: "تأیید فعال‌سازی" }));
    await waitFor(() => expect(mutationCalls(api, "PATCH")).toHaveLength(1));
    expect(mutationCalls(api, "PATCH")[0]?.[1]?.body).toBe(JSON.stringify({ action: "activate" }));
  });

  it("confirms posting due occurrences and completion with explicit consequences", async () => {
    const api = stubLifecycleFetch({ status: "active" });
    renderLifecycleSection();
    const table = await screen.findByRole("table", { name: "برنامه‌های تعدیلات پایان دوره" });
    fireEvent.click(within(table).getByRole("button", { name: `جزئیات برنامهٔ ${schedule.name}` }));
    const drawer = await screen.findByRole("dialog", { name: schedule.name });

    fireEvent.click(within(drawer).getByRole("button", { name: "ثبت نوبت‌های سررسیدشده" }));
    const generateAlert = await screen.findByRole("alertdialog", { name: "تأیید ثبت نوبت‌های سررسیدشده" });
    expect(generateAlert.textContent).toContain("سند حسابداری");
    expect(generateAlert.textContent).toContain(schedule.name);
    expect(mutationCalls(api, "POST")).toHaveLength(0);
    fireEvent.click(within(generateAlert).getByRole("button", { name: "تأیید ثبت نوبت‌ها" }));
    await waitFor(() => expect(mutationCalls(api, "POST")).toHaveLength(1));
    expect(mutationCalls(api, "POST")[0]?.[0]).toContain(`/${schedule.id}/generate`);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    fireEvent.click(within(drawer).getByRole("button", { name: "پایان برنامه" }));
    const completeAlert = await screen.findByRole("alertdialog", { name: "تأیید پایان برنامه" });
    expect(completeAlert.textContent).toContain("دیگر نوبتی");
    expect(completeAlert.textContent).toContain("ثبت‌نشده");
    expect(mutationCalls(api, "PATCH")).toHaveLength(0);
    fireEvent.click(within(completeAlert).getByRole("button", { name: "تأیید پایان برنامه" }));
    await waitFor(() => expect(mutationCalls(api, "PATCH")).toHaveLength(1));
    expect(mutationCalls(api, "PATCH")[0]?.[1]?.body).toBe(JSON.stringify({ action: "complete" }));
  });
});
