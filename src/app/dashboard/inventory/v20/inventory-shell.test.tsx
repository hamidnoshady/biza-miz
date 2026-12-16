// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InventoryV20Shell } from "./inventory-shell";
import { useInventoryWorkspaceTab } from "./inventory-shell-context";

const hoisted = vi.hoisted(() => ({
  search: "",
  setTheme: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(hoisted.search),
  usePathname: () => "/accounting/inventory",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: hoisted.setTheme }),
}));
vi.mock("../../branch-switcher", () => ({ BRANCH_CHANGED_EVENT: "biza:branch-changed" }));
vi.mock("../../platform-user-menu", () => ({
  PlatformUserMenu: ({ fullName, role }: { fullName: string; role: string }) => (
    <div data-testid="profile-menu">
      {fullName} · {role}
    </div>
  ),
}));
vi.mock("../../shift-panel", () => ({ ShiftButton: () => <div data-testid="shift-button" /> }));
vi.mock("../../v18/v18-notifications", () => ({
  V18Notifications: () => <button type="button" aria-label="اعلان‌ها">bell</button>,
}));
vi.mock("../../offline-banner", () => ({ OfflineBanner: () => null }));
vi.mock("../../backup-health-notice", () => ({ BackupHealthNotice: () => null }));
vi.mock("@/components/navigation/navigation-pending", () => ({
  NavigationPendingIndicator: () => null,
}));
vi.mock("@/components/tours/tour-provider", () => ({
  TourProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function TabProbe() {
  const [tab] = useInventoryWorkspaceTab("warehouses");
  return <div data-testid="active-tab">{tab}</div>;
}

const baseProps = {
  account: "biz:user",
  fullName: "میلاد دهقانی",
  role: "owner",
  canRunShift: true,
  isPinRole: false,
  cloudSync: { enabled: true, remoteUrl: "https://cloud.example.test" },
  notificationBranch: null,
  siteInbox: false,
};

function stubMatchMedia(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

beforeEach(() => {
  hoisted.search = "";
  hoisted.setTheme.mockReset();
  stubMatchMedia(false);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/billing/wallet")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ wallet: { balanceRial: 1234500 } }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const HOSP_PERPETUAL = [
  "لیست انبارها",
  "موجودی انبار",
  "انبارگردانی",
  "ثبت رسید / حواله",
  "رسید و حواله‌های انبار",
  "سند انبار",
  "اقلام انبار",
  "تولید",
  "دستورالعمل مصرف",
  "تأمین‌کنندگان",
  "خرید",
  "ضایعات",
  "انتقال بین انبارها",
  "بارکد و لیبل",
];

const HOSP_PERIODIC = [
  "لیست انبارها",
  "موجودی انبار",
  "بستن دوره",
  "رسید و حواله‌های انبار",
  "اقلام انبار",
  "دستورالعمل مصرف",
  "تأمین‌کنندگان",
  "خرید",
];

const RETAIL_TEN = [
  "موجودی انبار",
  "لیست انبارها",
  "ثبت رسید / حواله",
  "رسید و حواله‌ها",
  "اقلام انبار",
  "انبارگردانی",
  "موجودی اول دوره",
  "خرید",
  "برگشت کالا",
  "گزارش‌ها",
];

describe("InventoryV20Shell — approved sidebar", () => {
  it("hospitality perpetual: 14 sections in the approved groups, real back link, filter and collapse", async () => {
    const user = userEvent.setup();
    render(
      <InventoryV20Shell {...baseProps} model="food-service" system="perpetual">
        <TabProbe />
      </InventoryV20Shell>,
    );

    const nav = screen.getByRole("navigation", { name: "منوی انبار" });
    const back = within(nav).getByRole("link", { name: "بازگشت به میز کار حسابداری" });
    expect(back.getAttribute("href")).toBe("/accounting");
    expect(back.textContent).toContain("بازگشت به میز کار");

    for (const label of HOSP_PERPETUAL) {
      expect(within(nav).getByRole("button", { name: label })).toBeTruthy();
    }
    expect(within(nav).queryByRole("button", { name: "بستن دوره" })).toBeNull();

    const heads = within(nav)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-expanded"));
    expect(heads.map((head) => head.textContent?.replace(/[۰-۹]/g, "").trim())).toEqual([
      "انبارها",
      "سند انبار",
      "اقلام و عملیات",
    ]);
    expect(heads[0].textContent).toContain("۳");
    expect(heads[1].textContent).toContain("۳");
    expect(heads[2].textContent).toContain("۸");

    // Active item uses aria-current; selecting another updates the workspace.
    expect(within(nav).getByRole("button", { name: "لیست انبارها" }).getAttribute("aria-current")).toBe("page");
    await user.click(within(nav).getByRole("button", { name: "اقلام انبار" }));
    expect(screen.getByTestId("active-tab").textContent).toBe("items");
    expect(within(nav).getByRole("button", { name: "اقلام انبار" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("button", { name: "لیست انبارها" }).getAttribute("aria-current")).toBeNull();

    // Group collapse is real state (aria-expanded flips).
    const warehousesHead = heads[0];
    await user.click(warehousesHead);
    expect(warehousesHead.getAttribute("aria-expanded")).toBe("false");
    await user.click(warehousesHead);
    expect(warehousesHead.getAttribute("aria-expanded")).toBe("true");

    // Filter narrows items and groups; clear restores.
    const filter = screen.getByLabelText("فیلتر منوی انبار") as HTMLInputElement;
    expect(filter.placeholder).toBe("فیلتر بخش‌های انبار…");
    await user.type(filter, "موجودی");
    expect(within(nav).getByRole("button", { name: "موجودی انبار" })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: "اقلام انبار" })).toBeNull();
    expect(
      within(nav)
        .getAllByRole("button")
        .some((button) => button.getAttribute("aria-expanded") !== null && button.textContent?.includes("سند انبار")),
    ).toBe(false);
    await user.click(screen.getByRole("button", { name: "پاک کردن فیلتر" }));
    expect(filter.value).toBe("");
    expect(within(nav).getByRole("button", { name: "اقلام انبار" })).toBeTruthy();

    // Real member and cloud-sync data; wallet resolves from the real endpoint.
    expect(screen.getByTestId("profile-menu").textContent).toContain("میلاد دهقانی");
    expect(screen.getByLabelText("همگام‌سازی ابری: ابر · متصل")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByLabelText(/اعتبار حساب:/).textContent).toContain("۱۲۳٬۴۵۰ تومان");
    });

    // Theme button calls next-themes.
    fireEvent.click(screen.getByRole("button", { name: "حالت تاریک" }));
    expect(hoisted.setTheme).toHaveBeenCalledWith("dark");
  });

  it("hospitality periodic: exactly 8 approved sections", () => {
    render(
      <InventoryV20Shell {...baseProps} model="food-service" system="periodic">
        <TabProbe />
      </InventoryV20Shell>,
    );
    const nav = screen.getByRole("navigation", { name: "منوی انبار" });
    for (const label of HOSP_PERIODIC) {
      expect(within(nav).getByRole("button", { name: label })).toBeTruthy();
    }
    for (const hidden of [
      "انبارگردانی",
      "ثبت رسید / حواله",
      "سند انبار",
      "تولید",
      "ضایعات",
      "انتقال بین انبارها",
      "بارکد و لیبل",
    ]) {
      expect(within(nav).queryByRole("button", { name: hidden })).toBeNull();
    }
  });

  it("retail: exactly the approved 10 sections and groups", () => {
    render(
      <InventoryV20Shell {...baseProps} model="retail" system={null}>
        <TabProbe />
      </InventoryV20Shell>,
    );
    const nav = screen.getByRole("navigation", { name: "منوی انبار" });
    for (const label of RETAIL_TEN) {
      expect(within(nav).getByRole("button", { name: label })).toBeTruthy();
    }
    const heads = within(nav)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-expanded"));
    expect(heads.map((head) => head.textContent?.replace(/[۰-۹]/g, "").trim())).toEqual([
      "انبار",
      "سند انبار",
      "اقلام",
    ]);
    expect(heads[0].textContent).toContain("۴");
    expect(heads[1].textContent).toContain("۲");
    expect(heads[2].textContent).toContain("۴");
    expect(screen.getByTestId("active-tab").textContent).toBe("stock-levels");
  });

  it("opens the ?tab= deep link and reports an unavailable wallet honestly", async () => {
    hoisted.search = "tab=waste";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })),
    );
    render(
      <InventoryV20Shell {...baseProps} model="food-service" system="perpetual">
        <TabProbe />
      </InventoryV20Shell>,
    );
    expect(screen.getByTestId("active-tab").textContent).toBe("waste");
    await waitFor(() => {
      expect(screen.getByLabelText(/اعتبار حساب:/).textContent).toContain("بدون دسترسی");
    });
  });

  it("mobile: the drawer opens from the topbar, closes on Escape, and the toggle reflects state", async () => {
    stubMatchMedia(true);
    render(
      <InventoryV20Shell {...baseProps} model="food-service" system="perpetual">
        <TabProbe />
      </InventoryV20Shell>,
    );
    const aside = document.getElementById("inventory-v20-sidebar")!;
    const toggle = screen.getByRole("button", { name: "باز کردن منو" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(aside.className).not.toMatch(/mobileOpen/i);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(aside.className).toMatch(/mobileOpen/i);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});
