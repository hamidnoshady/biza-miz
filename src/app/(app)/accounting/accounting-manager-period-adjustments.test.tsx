// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AccountingManager, type AccountRow } from "./accounting-manager";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("loads the shared account list for both new adjustment pickers and excludes non-postable accounts", async () => {
  const accounts: AccountRow[] = [
    { id: "expense", code: "5101", name: "هزینهٔ اجاره", type: "expense", parent_code: "5100", is_postable: true },
    { id: "liability", code: "2101", name: "بدهی اجاره", type: "liability", parent_code: "2100", is_postable: true },
    { id: "group", code: "5100", name: "گروه هزینه‌ها", type: "expense", parent_code: null, is_postable: false },
  ];
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/ledger/accounts") return Response.json({ accounts });
    if (url === "/api/locations/active") {
      return Response.json({ active: { id: "branch-1" }, locations: [{ id: "branch-1", name: "شعبهٔ مرکزی" }] });
    }
    if (url.startsWith("/api/ledger/period-adjustments?")) {
      return Response.json({ schedules: [], total: 0, summary: { activeCount: 0, approvedTotal: "0", recognizedTotal: "0", failedCount: 0 } });
    }
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<AccountingManager role="owner" section="period-adjustments" permissions={["ledger.view", "ledger.propose"]}
    currentUserId="user-owner" />);
  fireEvent.click(await screen.findByRole("button", { name: "برنامهٔ جدید" }));
  const drawer = await screen.findByRole("dialog", { name: "برنامهٔ تعدیل جدید" });
  expect(fetchMock.mock.calls.filter(([url]) => url === "/api/ledger/accounts")).toHaveLength(1);

  for (const [label, selected] of [["حساب هزینه", "5101 · هزینهٔ اجاره"], ["حساب بدهی", "2101 · بدهی اجاره"]]) {
    const picker = within(drawer).getByRole("button", { name: label });
    fireEvent.click(picker);
    const list = await screen.findByRole("listbox");
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(within(list).getByRole("option", { name: "5101 · هزینهٔ اجاره" })).toBeTruthy();
    expect(within(list).getByRole("option", { name: "2101 · بدهی اجاره" })).toBeTruthy();
    expect(within(list).queryByRole("option", { name: /گروه هزینه‌ها/ })).toBeNull();
    fireEvent.click(within(list).getByRole("option", { name: selected }));
    expect(picker.textContent).toContain(selected);
  }
});
