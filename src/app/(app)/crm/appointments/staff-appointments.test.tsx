// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StaffAppointments } from "./staff-appointments";

const day = {
  branch: "مرکزی", locationId: "branch", zone: "Asia/Tehran", today: "2026-12-27", day: "2026-12-27",
  canConfigure: true, agenda: [], followups: [], resources: [],
  services: [{ id: "visit", label: "مشاوره", active: true, published: true, revision: 3 }],
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each([
  ["تعویض لینک", "تأیید تعویض لینک", "publish"],
  ["ابطال لینک", "تأیید ابطال لینک", "revoke"],
])("requires an explicit decision before %s", async (label, confirm, kind) => {
  const request = vi.fn(async (_url: string, init?: RequestInit) => Response.json(init?.method === "POST" ? {} : day));
  vi.stubGlobal("fetch", request);
  render(<StaffAppointments />);
  const trigger = await screen.findByRole("button", { name: label });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog").textContent).toContain("مشاوره");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: confirm }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const writes = request.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(writes).toHaveLength(1);
  expect(writes[0][0]).toBe("/api/crm/appointments/settings");
  expect(JSON.parse(String(writes[0][1]?.body))).toEqual({ kind, id: "visit", revision: 3, locationId: "branch" });
});

it("keeps focus on a follow-up until its other day loads, then restores it on close", async () => {
  const date = "2099-01-03";
  const row = {
    id: "booking", service_id: "visit", customer_id: "customer", customer: "مراجع", resource: "همکار",
    version: 1, service_label: "مشاوره", status: "requested", source: "public", price_rial: null,
    starts_at: `${date}T08:30:00Z`, ends_at: `${date}T09:00:00Z`, events: [],
  };
  const before = { ...day, followups: [row] };
  const after = { ...before, day: date, agenda: [row] };
  let finish!: (response: Response) => void;
  const next = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal("fetch", vi.fn((url: string) => url.includes(`day=${date}`) ? next : Promise.resolve(Response.json(before))));
  render(<StaffAppointments />);
  const followup = await screen.findByRole("button", { name: /مشاوره.*درخواست شده/ });
  followup.focus();
  fireEvent.click(followup);
  expect(document.activeElement).toBe(followup);
  expect(screen.queryByRole("dialog")).toBeNull();

  finish(Response.json(after));
  const drawer = await screen.findByRole("dialog", { name: "مشاوره" });
  expect(drawer.contains(document.activeElement)).toBe(true);
  const actions = within(drawer).getByRole("group", { name: "اقدام‌های نوبت" });
  const confirm = within(actions).getByRole("button", { name: "تأیید" });
  expect(confirm.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(confirm);
  expect(confirm.getAttribute("aria-pressed")).toBe("true");
  expect(within(confirm).getByText("✓").getAttribute("aria-hidden")).toBe("true");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(followup);
});

it.each([true, false])("keeps the legacy shell as the only H1 when legacyHeading=%s", (legacyHeading) => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(day)));
  render(<StaffAppointments legacyHeading={legacyHeading}/>);
  expect(screen.getByRole("heading", { level: legacyHeading ? 2 : 1, name: "نوبت خدمات" })).toBeTruthy();
  if (legacyHeading) expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
});
