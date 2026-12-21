// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoneyProvider } from "@/components/money/money-context";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";
import { SpecialV20Shell } from "./special-shell";

const hoisted = vi.hoisted(() => ({
  pathname: "/accounting/jewelry",
  searchParams: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => hoisted.pathname,
  useSearchParams: () => hoisted.searchParams,
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/components/navigation/navigation-pending", () => ({
  NavigationPendingIndicator: () => null,
}));
vi.mock("@/components/tours/tour-provider", () => ({
  TourProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("../offline-banner", () => ({ OfflineBanner: () => null }));
vi.mock("../backup-health-notice", () => ({ BackupHealthNotice: () => null }));
vi.mock("../platform-user-menu", () => ({
  PlatformUserMenu: ({ fullName }: { fullName: string }) => <div>{fullName}</div>,
}));
vi.mock("../shift-panel", () => ({ ShiftButton: () => <button type="button">شیفت</button> }));
vi.mock("../v18/v18-notifications", () => ({
  V18Notifications: () => <button type="button">اعلان‌ها</button>,
}));

const GROUPS = [
  {
    key: "catalog",
    label: "کالاها و انبار",
    entries: [
      { label: "طلا و جواهر", href: "/accounting/jewelry" },
      { label: "ساعت", href: "/accounting/watch" },
    ],
  },
];

beforeEach(() => {
  hoisted.pathname = "/accounting/jewelry";
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ wallet: { balanceRial: 15_000_000 } }),
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SpecialV20Shell", () => {
  it("renders sidebar nav groups, route breadcrumb, search event trigger, notifications, and children", () => {
    const searchHandler = vi.fn();
    window.addEventListener(V18_SEARCH_EVENT, searchHandler);

    render(
      <MoneyProvider unit="toman">
        <SpecialV20Shell
          groups={GROUPS}
          account="biz-1:user-1"
          fullName="حمید نوشادی"
          role="owner"
          canRunShift
          isPinRole={false}
          cloudSync={{ enabled: true, remoteUrl: "https://cloud.bizamiz.ir" }}
          notificationBranch="loc-1"
          siteInbox={false}
        >
          <div>محتوای صفحه طلا و جواهر</div>
        </SpecialV20Shell>
      </MoneyProvider>,
    );

    expect(screen.getByText("محتوای صفحه طلا و جواهر")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "مسیر صفحه" }).textContent).toContain("طلا و جواهر");
    expect(screen.getByRole("button", { name: "اعلان‌ها" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /جستجو در کالاهای طلا/ }));
    expect(searchHandler).toHaveBeenCalledTimes(1);

    window.removeEventListener(V18_SEARCH_EVENT, searchHandler);
  });
});
