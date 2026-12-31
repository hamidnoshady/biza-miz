// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantLinkProvider } from "@/components/ai/ask-assistant";
import { GrowthAppShell } from "./growth-app-shell";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

afterEach(cleanup);

function renderOverview(v18Enabled: boolean) {
  vi.mocked(usePathname).mockReturnValue("/growth/overview");
  render(
    <AssistantLinkProvider enabled>
      <GrowthAppShell v18Enabled={v18Enabled}>
        <h1>رشد و بازاریابی</h1>
      </GrowthAppShell>
    </AssistantLinkProvider>,
  );
  expect(document.querySelectorAll("h1")).toHaveLength(1);
  return screen.getByRole("heading", { level: 1, name: "رشد و بازاریابی" });
}

describe("GrowthAppShell", () => {
  it("leaves the V18 overview in charge of its own heading and actions", () => {
    renderOverview(true);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps the legacy assistant prefill above the overview without adding another h1", () => {
    const heading = renderOverview(false);
    const assistant = screen.getByRole<HTMLAnchorElement>("link", { name: /دستیار/ });
    expect(assistant.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const url = new URL(assistant.href);
    expect(url.pathname).toBe("/dashboard");
    expect(url.searchParams.get("app")).toBe("growth");
    expect(url.searchParams.get("ctx")).toBe(
      "وضعیت بازاریابی را بررسی کن: کمپین‌های فعال، تخفیف مصرفی سی روز گذشته، مانده کارت هدیه و اعتبار فروشگاهی، و پورسانت فروشندگان.",
    );
  });

  it("keeps the shell heading on settings even with V18 enabled", () => {
    vi.mocked(usePathname).mockReturnValue("/growth/settings");
    render(
      <GrowthAppShell v18Enabled>
        <h2>برنامهٔ وفاداری</h2>
      </GrowthAppShell>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "تنظیمات رشد و بازاریابی" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "برنامهٔ وفاداری" })).toBeTruthy();
  });
});
