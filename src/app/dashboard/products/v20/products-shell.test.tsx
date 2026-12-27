// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRODUCTS_AI_SETTINGS_EVENT, ProductsV20Shell, type ProductsShellNavGroup } from "./products-shell";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";

const hoisted = vi.hoisted(() => ({
  search: "",
  pathname: "/accounting/products/new",
  setTheme: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(hoisted.search),
  usePathname: () => hoisted.pathname,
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

const GROUPS: ProductsShellNavGroup[] = [
  {
    key: "home",
    label: "میز کار",
    entries: [{ label: "داشبورد حسابداری", href: "/accounting/overview" }],
  },
  {
    key: "purchasing",
    label: "خرید و انبار",
    entries: [
      { label: "خرید و انبار", href: "/accounting/inventory" },
      { label: "لیست محصولات", href: "/accounting/products" },
      { label: "افزودن محصول", href: "/accounting/products/new" },
      { label: "لیست قیمت", href: "/accounting/products/prices" },
      { label: "ویژگی محصول", href: "/accounting/products/attributes" },
      { label: "بارکد و برچسب محصولات", href: "/accounting/products/barcode-templates" },
      { label: "گزارش‌های کالا", href: "/accounting/products/reports" },
    ],
  },
  {
    key: "people",
    label: "اشخاص",
    entries: [
      { label: "اشخاص", href: "/accounting/directory" },
      { label: "مشتریان", href: "/accounting/directory?view=customers" },
    ],
  },
  {
    key: "settings",
    label: "تنظیمات",
    entries: [{ label: "تنظیمات حسابداری", href: "/accounting/settings" }],
  },
];

const baseProps = {
  groups: GROUPS,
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
  hoisted.pathname = "/accounting/products/new";
  hoisted.setTheme.mockReset();
  stubMatchMedia(false);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/billing/wallet")) {
        return { ok: true, status: 200, json: async () => ({ wallet: { balanceRial: 1234500 } }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProductsV20Shell", () => {
  it("uses the service create entry for both navigation and breadcrumb", () => {
    const label = "افزودن الگوی خدمت";
    const groups = [{ key: "purchasing", label: "خرید و انبار", entries: [{ label, href: "/accounting/products/new" }] }];
    render(<ProductsV20Shell {...baseProps} groups={groups}><div /></ProductsV20Shell>);
    expect(screen.getByRole("link", { name: label }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText(label, { selector: "b" }).getAttribute("aria-current")).toBe("page");
  });

  it("renders the real accounting groups with the active add-product entry and helpers", async () => {
    render(
      <ProductsV20Shell {...baseProps}>
        <div>studio body</div>
      </ProductsV20Shell>,
    );
    expect(screen.getByText("studio body")).toBeTruthy();
    const sidebar = document.getElementById("products-v20-sidebar")!;
    expect(sidebar).toBeTruthy();
    expect(sidebar.getAttribute("aria-label")).toContain("منوی حسابداری");
    expect(within(sidebar).getByRole("link", { name: "بازگشت به میز کار حسابداری" }).getAttribute("href")).toBe("/dashboard");
    const active = within(sidebar).getByRole("link", { name: "افزودن محصول" });
    expect(active.getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).getByRole("link", { name: "لیست محصولات" }).getAttribute("href")).toBe("/accounting/products");
    // Real group counts appear in the collapsed badges.
    expect(within(sidebar).getAllByText("خرید و انبار").length).toBeGreaterThan(0);
    expect(within(sidebar).getAllByText("اشخاص").length).toBeGreaterThan(0);

    // Topbar breadcrumbs + search dispatch the shared command palette event.
    const productsCrumb = screen.getByRole("link", { name: "محصولات" });
    expect(productsCrumb.getAttribute("href")).toBe("/accounting/products");
    expect(screen.getByText("افزودن محصول", { selector: "b" }).getAttribute("aria-current")).toBe("page");
    let searched = 0;
    const onSearch = () => {
      searched += 1;
    };
    window.addEventListener(V18_SEARCH_EVENT, onSearch);
    fireEvent.click(screen.getByRole("button", { name: "جستجو در محصولات، کدها و منو" }));
    window.removeEventListener(V18_SEARCH_EVENT, onSearch);
    expect(searched).toBe(1);

    // Wallet is real: it renders the fetched balance in the business unit.
    await waitFor(() => expect(within(sidebar).getByText(/۱۲۳٬۴۵۰/)).toBeTruthy());
    expect(within(sidebar).getByText("ابر · متصل")).toBeTruthy();
    // The approved AI writing settings action is a sidebar action, not a route.
    let opened = 0;
    const onAi = () => {
      opened += 1;
    };
    window.addEventListener(PRODUCTS_AI_SETTINGS_EVENT, onAi);
    fireEvent.click(within(sidebar).getByRole("button", { name: "تنظیمات نوشتن با هوش مصنوعی" }));
    window.removeEventListener(PRODUCTS_AI_SETTINGS_EVENT, onAi);
    expect(opened).toBe(1);
  });

  it("filters groups, collapses groups, toggles theme and supports the mobile drawer", async () => {
    const user = userEvent.setup();
    render(
      <ProductsV20Shell {...baseProps}>
        <div>studio body</div>
      </ProductsV20Shell>,
    );
    const sidebar = document.getElementById("products-v20-sidebar")!;
    const filter = within(sidebar).getByRole("textbox", { name: "فیلتر منوی حسابداری" });
    await user.type(filter, "ویژگی");
    expect(within(sidebar).getByRole("link", { name: "ویژگی محصول" })).toBeTruthy();
    expect(within(sidebar).queryByRole("link", { name: "لیست محصولات" })).toBeNull();
    await user.click(within(sidebar).getByRole("button", { name: "پاک کردن فیلتر" }));
    expect(within(sidebar).getByRole("link", { name: "لیست محصولات" })).toBeTruthy();

    // Collapse an inactive group (the active group stays open so its row is visible).
    const toggle = within(sidebar).getByRole("button", { name: /میز کار/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(within(sidebar).getByRole("button", { name: "حالت تاریک" }));
    expect(hoisted.setTheme).toHaveBeenCalledWith("dark");

    // Desktop collapse persists through localStorage.
    await user.click(screen.getByRole("button", { name: "جمع کردن نوار کناری" }));
    expect(window.localStorage.getItem("biza:products-v20:sidebar")).toBe("1");
  });

  it("opens and closes the mobile drawer on toggle and Escape", async () => {
    stubMatchMedia(true);
    const user = userEvent.setup();
    render(
      <ProductsV20Shell {...baseProps}>
        <div>studio body</div>
      </ProductsV20Shell>,
    );
    const toggle = await screen.findByRole("button", { name: "باز کردن منو" });
    await user.click(toggle);
    expect(within(document.getElementById("products-v20-sidebar")!).getByRole("link", { name: "افزودن محصول" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("button", { name: "باز کردن منو" })).toBeTruthy();
  });

  it("adapts breadcrumbs, active nav entry, and studio-only AI action for /accounting/products sibling routes", () => {
    // Products root (/accounting/products): single current crumb "محصولات" and active "لیست محصولات".
    hoisted.pathname = "/accounting/products";
    const { rerender } = render(
      <ProductsV20Shell {...baseProps}>
        <div>catalogue body</div>
      </ProductsV20Shell>,
    );
    const sidebar = document.getElementById("products-v20-sidebar")!;
    expect(within(sidebar).getByRole("link", { name: "لیست محصولات" }).getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).getByRole("link", { name: "افزودن محصول" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByText("محصولات", { selector: "b" }).getAttribute("aria-current")).toBe("page");
    expect(within(sidebar).queryByRole("button", { name: "تنظیمات نوشتن با هوش مصنوعی" })).toBeNull();

    // Sibling subpages carry "محصولات" as link + current subpage crumb and activate their own nav row.
    const cases: Array<[string, string, string]> = [
      ["/accounting/products/prices", "لیست قیمت", "بروزرسانی قیمت‌ها"],
      ["/accounting/products/attributes", "ویژگی محصول", "ویژگی محصول"],
      ["/accounting/products/barcode-templates", "بارکد و برچسب محصولات", "بارکد و برچسب محصولات"],
      ["/accounting/products/reports", "گزارش‌های کالا", "گزارش‌های کالا"],
    ];
    for (const [route, navLabel, crumbLabel] of cases) {
      hoisted.pathname = route;
      rerender(
        <ProductsV20Shell {...baseProps}>
          <div>{route}</div>
        </ProductsV20Shell>,
      );
      const nav = document.getElementById("products-v20-sidebar")!;
      expect(within(nav).getByRole("link", { name: navLabel }).getAttribute("aria-current")).toBe("page");
      expect(within(nav).getByRole("link", { name: "لیست محصولات" }).getAttribute("aria-current")).toBeNull();
      expect(screen.getByRole("link", { name: "محصولات" }).getAttribute("href")).toBe("/accounting/products");
      expect(screen.getByText(crumbLabel, { selector: "b" }).getAttribute("aria-current")).toBe("page");
      expect(within(nav).queryByRole("button", { name: "تنظیمات نوشتن با هوش مصنوعی" })).toBeNull();
    }
  });
});
