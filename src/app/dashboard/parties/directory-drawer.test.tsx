// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectoryDrawer, DirectoryPartyProfile, type DirectoryProfileRecord } from "./directory-drawer";

const customer: DirectoryProfileRecord = {
  id: "customer-1",
  displayName: "سارا احمدی",
  name: "سارا احمدی",
  role: "Customer",
  roles: ["Customer", "Supplier"],
  phone: "09121112233",
  accountingCode: "100001",
  generalInfo: { taxPercentage: 9.5, nationalId: "نامهربا" },
  restrictedFields: ["generalInfo.nationalId"],
  status: true,
  createdAt: "2026-12-20T10:30:00.000Z",
  updatedAt: "2026-12-22T12:00:00.000Z",
};

afterEach(cleanup);

it.each([360, 390])("keeps the RTL drawer inside the %ipx viewport excluding the scrollbar", (width) => {
  const available = width - 15;
  const clientWidth = vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(available);
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("visualViewport", undefined);
  try {
    render(<DirectoryDrawer title="شخص" description="اطلاعات" onClose={() => {}}>شخص</DirectoryDrawer>);
    expect(screen.getByRole("dialog").style.getPropertyValue("--directory-vv-width")).toBe(`${available}px`);
  } finally {
    clientWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});

describe("Accounting R3 read-only person profile", () => {
  it("keeps one roving tab stop, moves in RTL on arrow keys, and links the panel to its selected tab", async () => {
    const user = userEvent.setup();
    render(<DirectoryPartyProfile record={customer} canSeeLedger={false} canEdit={false} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual(["عمومی", "مالی", "فعالیت", "تنظیمات"]);
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");

    tabs[0].focus();
    await user.keyboard("{ArrowLeft}");
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1]);
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[1].id);
    expect(tabs[1].getAttribute("aria-controls")).toBe(panel.id);
    fireEvent.keyDown(tabs[1], { key: "End" });
    expect(tabs[3].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[3]);
  });

  it("shows the withheld notice and never leaks ledger or bank values without ledger access", async () => {
    const user = userEvent.setup();
    render(<DirectoryPartyProfile record={customer} canSeeLedger={false} canEdit={false} balanceText="۹۸۷ تومان" />);
    expect(screen.getByText(/اطلاعات محدودشده/)).toBeTruthy();
    expect(screen.getByText("۰۹۱۲۱۱۱۲۲۳۳")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "مالی" }));
    expect(screen.getByText("اجازهٔ مشاهدهٔ اطلاعات مالی را ندارید.")).toBeTruthy();
    expect(screen.queryByText(/۹۸۷ تومان|۱۰۰۰۰۱|۹٫۵/)).toBeNull();
  });

  it("prints a supplied signed balance LTR as received and admits when it is unavailable", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<DirectoryPartyProfile record={customer} canSeeLedger canEdit={false} balanceText="−۸۸۷٬۶۵۴٬۳۲۱٬۰۱۲٬۳۴۵ تومان" />);
    await user.click(screen.getByRole("tab", { name: "مالی" }));
    const amount = screen.getByText("−۸۸۷٬۶۵۴٬۳۲۱٬۰۱۲٬۳۴۵ تومان");
    expect(amount.getAttribute("dir")).toBe("ltr");
    expect(amount.tagName).toBe("BDI");

    rerender(<DirectoryPartyProfile record={customer} canSeeLedger canEdit={false} />);
    expect(screen.getByText("در دسترس نیست")).toBeTruthy();
    expect(screen.queryByText("۰ تومان")).toBeNull();
    await user.click(screen.getByRole("tab", { name: "تنظیمات" }));
    expect(within(screen.getByRole("tabpanel")).getByText("فقط خواندنی")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /ویرایش شخص/ })).toBeNull();
  });
});
