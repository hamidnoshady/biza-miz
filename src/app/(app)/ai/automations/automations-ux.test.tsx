// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { explainAutomationConditions, type AutomationConditionDoc } from "@/lib/ai-automations";
import { AutomationsManager } from "./automations-manager";
import AutomationsLoading from "./loading";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/ui", async (original) => ({
  ...await original<typeof import("@/app/dashboard/ui")>(), api: request,
}));
afterEach(() => { cleanup(); request.mockReset(); });

function listData<T>(automations: T[]) {
  return {
    automations,
    selectableFields: [{ field: "hour", label: "ساعت" }], selectableOperators: ["gte", "in", "between"],
    selectableActions: ["task.status"], selectableEventKinds: ["day_close"],
  };
}

const rule = {
  id: "rule", name: "نمونه", conditions: { all: [{ field: "hour", op: "gte", value: 1 }] },
  triggerKind: "manual", actionType: "task.status", enabled: true, approvalMode: "ask",
};

async function openManager() {
  const entry = { condition: rule.conditions.all[0], actual: 2, matched: true };
  request.mockImplementation(async (url: string) => ({ ok: true, data: url.endsWith("/preview") ? {
    preview: { evaluation: { all: [entry], any: [entry] }, facts: { hour: 2 }, wouldFire: true },
  } : listData([rule]) }));
  render(<AutomationsManager canAutoApply={false} />);
  return screen.findByRole("button", { name: "قاعدهٔ جدید" });
}

it("distinguishes both preview groups from a real execution and restores focus on close", async () => {
  await openManager();
  const trigger = screen.getByRole<HTMLButtonElement>("button", { name: "پیش‌نمایش" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger.disabled).toBe(true);
  trigger.blur();
  const drawer = await screen.findByRole("dialog", { name: /پیش‌نمایش/ });
  expect(within(drawer).getByText(/در صورت بررسی اکنون، اجرا می‌شد/)).toBeTruthy();
  expect(within(drawer).getByText(/پیش‌نمایش بدون اجرا/)).toBeTruthy();
  expect(within(drawer).getByRole("list", { name: /همهٔ شرط‌ها/ })).toBeTruthy();
  expect(within(drawer).getByRole("list", { name: /حداقل یک شرط/ })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(document.activeElement).toBe(trigger);
});

it("returns focus to the preview button when the preview request fails", async () => {
  await openManager();
  request.mockResolvedValueOnce({ ok: false, data: { error: "network_error" } });
  const trigger = screen.getByRole<HTMLButtonElement>("button", { name: "پیش‌نمایش" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(trigger.disabled).toBe(true);
  trigger.blur();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("preserves both groups of a compound rule and the preview after a rename", async () => {
  const conditions: AutomationConditionDoc = {
    all: [{ field: "hour", op: "gte", value: 1 }, { field: "weekday", op: "eq", value: 1 }],
    any: [
      { field: "payableTotalRial", op: "between", value: [-15, -5] },
      { field: "hour", op: "in", value: [6, 7] },
    ],
  };
  const facts = { hour: 2, weekday: 1, payableTotalRial: -10 };
  const original = { ...rule, conditions, locationId: "branch-1", actionPayload: { status: "done" } };
  let saved = original;
  request.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/preview")) {
      const { all, any, conditionsMet } = explainAutomationConditions(saved.conditions, facts);
      return { ok: true, data: { preview: { evaluation: { all, any }, facts, conditionsMet, wouldFire: conditionsMet } } };
    }
    if (url.endsWith("/rule") && init?.method === "PUT") {
      saved = JSON.parse(String(init.body)) as typeof original;
      return { ok: true, data: { automation: { ...saved, id: rule.id } } };
    }
    return { ok: true, data: listData([{ ...saved, id: rule.id }]) };
  });
  render(<AutomationsManager canAutoApply />);

  async function readPreview() {
    fireEvent.click(await screen.findByRole("button", { name: "پیش‌نمایش" }));
    const drawer = within(await screen.findByRole("dialog", { name: /پیش‌نمایش/ }));
    const groups = [/همهٔ شرط‌ها/, /حداقل یک شرط/].map((name) =>
      within(drawer.getByRole("list", { name })).getAllByRole("listitem").map((item) => item.textContent),
    );
    const result = drawer.getByText(/در صورت بررسی اکنون، اجرا/).textContent;
    fireEvent.keyDown(document, { key: "Escape" });
    return { groups, result };
  }

  expect(await screen.findByText(/شرط دیگر/)).toBeTruthy();
  const before = await readPreview();
  expect(before.groups.map((group) => group.length)).toEqual([2, 2]);
  expect(before.result).toBe("در صورت بررسی اکنون، اجرا می‌شد");
  fireEvent.click(screen.getByRole("button", { name: "ویرایش" }));
  expect(screen.getByText("شرط‌های ترکیبی بدون تغییر می‌مانند")).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: /فقط وقتی یک شرط/ })).toBeNull();
  fireEvent.change(screen.getByLabelText("نام قاعده"), { target: { value: "نام تازه" } });
  fireEvent.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرات" }));
  await screen.findByText("نام تازه");
  expect(saved).toMatchObject({ name: "نام تازه", locationId: original.locationId, actionPayload: original.actionPayload });
  expect(saved.conditions).toEqual(conditions);
  expect(await readPreview()).toEqual(before);
});

it.each([
  { state: "empty", rules: [], successText: /یک قاعدهٔ «هر وقت/ },
  { state: "populated", rules: [rule], successText: "نمونه" },
])("distinguishes a failed first load from a successful $state list after retry", async ({ rules, successText }) => {
  let fail = true;
  request.mockImplementation(async (url: string) => url === "/api/ai/automations" && fail
    ? { ok: false, data: {} }
    : { ok: true, data: listData(rules) });
  render(<AutomationsManager canAutoApply={false} />);
  const alert = await screen.findByRole("alert");
  expect(within(alert).getByText("فهرست قاعده‌ها بارگیری نشد")).toBeTruthy();
  expect(screen.queryByText(/یک قاعدهٔ «هر وقت/)).toBeNull();
  expect(screen.queryByText("بدون قاعده")).toBeNull();
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "قاعدهٔ جدید" });
  expect(add.disabled).toBe(true);
  fireEvent.click(add);
  expect(screen.queryByRole("dialog")).toBeNull();
  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: "تلاش دوباره" }));
  expect(await screen.findByText(successText)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(add.disabled).toBe(false);
  fireEvent.click(add);
  expect(screen.getByRole("dialog", { name: "قاعدهٔ جدید" })).toBeTruthy();
});

it("retains the last good list when refreshing fails and clears the stale notice after retry", async () => {
  let fail = false;
  request.mockImplementation(async (url: string) => url === "/api/ai/automations" && fail
    ? { ok: false, data: {} }
    : { ok: true, data: listData([rule]) });
  render(<AutomationsManager canAutoApply={false} />);
  const toggle = await screen.findByRole("button", { name: "غیرفعال کن" });
  fail = true;
  fireEvent.click(toggle);
  expect(await screen.findByText("آخرین فهرست بارگیری‌شده نمایش داده می‌شود.")).toBeTruthy();
  expect(screen.getByText("نمونه")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "قاعدهٔ جدید" }).disabled).toBe(false);
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
  await waitFor(() => expect(screen.queryByText("فهرست قاعده‌ها به‌روز نشد")).toBeNull());
  expect(screen.getByText("نمونه")).toBeTruthy();
});

it("returns focus to Delete after cancelling or failing a rule deletion", async () => {
  await openManager();
  function openConfirmation() {
    const trigger = screen.getByRole("button", { name: "حذف" });
    trigger.focus();
    fireEvent.click(trigger);
    const cancel = screen.getByRole("button", { name: "انصراف" });
    expect(document.activeElement).toBe(cancel);
    return cancel;
  }

  fireEvent.click(openConfirmation());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "حذف" }));
  expect(request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);

  openConfirmation();
  request.mockResolvedValueOnce({ ok: false, data: {} });
  fireEvent.click(screen.getByRole("button", { name: "تأیید حذف" }));
  expect(await screen.findByRole("button", { name: "حذف" })).toBe(document.activeElement);
  expect(screen.getByText("نمونه")).toBeTruthy();
  expect(request).toHaveBeenCalledWith("/api/ai/automations/rule", { method: "DELETE" });
});

it("marks the route loading state busy and renders a decorative V18 form skeleton", () => {
  const { container } = render(<AutomationsLoading />);
  const loading = screen.getByText("در حال بارگیری قاعده‌ها").parentElement!;
  expect(loading.getAttribute("aria-busy")).toBe("true");
  const skeleton = loading.querySelector(':scope > [aria-hidden="true"]');
  expect(skeleton?.querySelectorAll(":scope > .v18-skeleton")).toHaveLength(1);
  expect(skeleton?.querySelectorAll(":scope > div > .v18-skeleton")).toHaveLength(8);
  expect(container.querySelector("table, form, input, button")).toBeNull();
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
