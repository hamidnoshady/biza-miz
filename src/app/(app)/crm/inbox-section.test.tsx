// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InboxSection } from "./inbox-section";

vi.mock("@/app/dashboard/jalali-date-picker", () => ({ JalaliDatePicker: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("marks the selected status visually and semantically without clearing the independent sync filter", async () => {
  const request = vi.fn(async (_url: string) => Response.json({ conversations: [], active: null }));
  vi.stubGlobal("fetch", request);
  render(<InboxSection />);
  const filters = within(screen.getByRole("group", { name: "فیلتر وضعیت گفتگو" }));
  const all = filters.getByRole("button", { name: "همه", pressed: true });
  const unread = filters.getByRole("button", { name: "خوانده‌نشده", pressed: false });
  const sync = filters.getByRole("button", { name: "خطای همگام‌سازی", pressed: false });
  expect(all.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  expect(unread.querySelector("svg")).toBeNull();

  fireEvent.click(sync);
  fireEvent.click(unread);
  expect(filters.getByRole("button", { name: "همه", pressed: false })).toBe(all);
  expect(filters.getByRole("button", { name: "خوانده‌نشده", pressed: true })).toBe(unread);
  expect(filters.getByRole("button", { name: "خطای همگام‌سازی", pressed: true })).toBe(sync);
  expect(all.querySelector("svg")).toBeNull();
  expect(unread.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  await waitFor(() => expect(request.mock.calls.some(([url]) =>
    url.includes("status=unread") && url.includes("sync=failed"),
  )).toBe(true));
});
