// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AutomationsManager } from "./automations-manager";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/ui", async (original) => ({
  ...await original<typeof import("@/app/dashboard/ui")>(), api: request,
}));
afterEach(() => { cleanup(); request.mockReset(); });

async function openManager() {
  const condition = { field: "hour", op: "gte", value: 1 };
  const entry = { condition, actual: 2, matched: true };
  request.mockImplementation(async (url: string) => ({ ok: true, data: url.endsWith("/preview") ? {
    preview: { evaluation: { all: [entry], any: [entry] }, facts: { hour: 2 }, wouldFire: true },
  } : {
    automations: [{ id: "rule", name: "نمونه", conditions: { all: [condition] }, triggerKind: "manual",
      actionType: "task.status", enabled: true, approvalMode: "ask" }],
    selectableFields: [{ field: "hour", label: "ساعت" }], selectableOperators: ["gte", "in", "between"],
    selectableActions: ["task.status"], selectableEventKinds: ["day_close"],
  } }));
  render(<AutomationsManager canAutoApply={false} />);
  return screen.findByRole("button", { name: "قاعدهٔ جدید" });
}

it("distinguishes both preview groups from a real execution", async () => {
  await openManager();
  fireEvent.click(screen.getByRole("button", { name: "پیش‌نمایش" }));
  expect(await screen.findByText(/در صورت بررسی اکنون، اجرا می‌شد/)).toBeTruthy();
  expect(screen.getByText(/پیش‌نمایش بدون اجرا/)).toBeTruthy();
  expect(screen.getByRole("list", { name: /همهٔ شرط‌ها/ })).toBeTruthy();
  expect(screen.getByRole("list", { name: /حداقل یک شرط/ })).toBeTruthy();
});

it("blocks invalid keyboard submissions, describes errors and restores focus on save", async () => {
  const add = await openManager();
  fireEvent.click(add);
  expect(add.getAttribute("aria-expanded")).toBe("true");
  const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
  const name = screen.getByLabelText(/نام قاعده/) as HTMLInputElement;
  change(name, "نمونه");
  change(screen.getByLabelText(/هر وقت/), "event");
  const cooldown = screen.getByLabelText(/حداقل فاصله بین دو اجرا/);
  function reject(input: HTMLElement) {
    fireEvent.submit(name.form!);
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  }
  for (const bad of ["0", "1441"]) {
    change(cooldown, bad);
    reject(cooldown);
  }
  change(cooldown, "1440");
  fireEvent.click(screen.getByLabelText(/فقط وقتی یک شرط/));
  const operator = screen.getByLabelText(/عملگر شرط/);
  change(operator, "in");
  const list = screen.getByLabelText("فهرست مقادیر");
  expect(list.getAttribute("inputmode")).toBe("text");
  change(list, Array(21).fill("۱").join("،"));
  reject(list);
  change(list, "1");
  change(operator, "between");
  const upper = screen.getByLabelText("بیشترین مقدار");
  change(upper, "24");
  reject(upper);
  change(upper, "23");
  expect(screen.getByRole("button", { name: "ساخت قاعده" }).getAttribute("type")).toBe("submit");
  fireEvent.submit(name.form!);
  await waitFor(() => expect(document.activeElement).toBe(add));
  expect(add.getAttribute("aria-expanded")).toBe("false");
});
