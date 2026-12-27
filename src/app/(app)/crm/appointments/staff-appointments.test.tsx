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
