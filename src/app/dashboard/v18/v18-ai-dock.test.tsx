// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { V18AiDock } from "./v18-ai-dock";

let pathname = "/dashboard";

vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/ai/persistent-tenant-ai", () => ({
  usePersistentTenantAiChat: () => ({
    input: "",
    busy: false,
    messages: [],
    runtimeMode: "auto",
    conversationId: null,
    applyingId: null,
    ensureGreeting: vi.fn(),
    setInput: vi.fn(),
    sendMessage: vi.fn(),
    setRequestAppFocus: vi.fn(),
    loadConversation: vi.fn(),
    startNewConversation: vi.fn(),
    cancelGeneration: vi.fn(),
    applyProposal: vi.fn(),
    dismissProposal: vi.fn(),
  }),
}));
vi.mock("@/components/ai/ai-markdown", () => ({ AiMarkdown: () => null }));

beforeEach(() => {
  pathname = "/dashboard";
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("1366px"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("V18AiDock dense-screen minimization", () => {
  it("starts minimized on dashboard/POS/history at laptop width and expands only on request", async () => {
    const user = userEvent.setup();
    render(<V18AiDock />);

    const trigger = await screen.findByRole("button", { name: "بازکردن دستیار هوشمند" });
    expect(trigger.className).toContain("v18-ai-mini");
    expect(screen.queryByLabelText("پیام به دستیار")).toBeNull();

    await user.click(trigger);
    expect(await screen.findByLabelText("پیام به دستیار")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "جمع کردن کادر گفتگو" }));
    expect(await screen.findByRole("button", { name: "بازکردن دستیار هوشمند" })).toBeTruthy();
  });

  it("keeps the full dock on non-dense screens", async () => {
    pathname = "/accounting/inventory";
    render(<V18AiDock />);

    expect(await screen.findByLabelText("پیام به دستیار")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "بازکردن دستیار هوشمند" })).toBeNull();
  });
});
