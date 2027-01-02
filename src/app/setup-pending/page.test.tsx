// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberAccessFor: vi.fn(),
  isSetupComplete: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...rest
  }: { children?: ReactNode; href: string } & Record<string, unknown>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light", setTheme: vi.fn() }),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/member-access", () => ({
  memberAccessFor: mocks.memberAccessFor,
}));
vi.mock("@/lib/setup-state", () => ({
  isSetupComplete: mocks.isSetupComplete,
}));

import SetupPendingPage from "./page";

beforeEach(() => {
  mocks.redirect.mockClear();
  mocks.getSession.mockResolvedValue({ businessId: "biz-1" });
  mocks.memberAccessFor.mockResolvedValue({
    isActive: true,
    permissions: new Set<string>(),
  });
  mocks.isSetupComplete.mockResolvedValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("/setup-pending", () => {
  it("offers an explicit account switch instead of a looping /login link", async () => {
    render(await SetupPendingPage());

    const switchLink = screen.getByRole("link", {
      name: /خروج و ورود با حساب دیگر/,
    });
    expect(switchLink.getAttribute("href")).toBe("/login?changeAccount=1");
    expect(screen.queryByRole("link", { name: "ورود" })).toBeNull();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("uses the V20 public shell and drops the internal-sounding QA line", async () => {
    render(await SetupPendingPage());

    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "تغییر تم روشن و تیره" }),
    ).toBeTruthy();
    expect(screen.queryByText(/هیچ اطلاعاتی از کسب‌وکار/)).toBeNull();
    expect(screen.getAllByText(/پس از تکمیل راه‌اندازی/).length).toBeGreaterThan(0);
  });
});
