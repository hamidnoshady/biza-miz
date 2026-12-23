// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DASHBOARD_FOCUS_EVENT, DASHBOARD_HISTORY_EVENT } from "@/lib/dashboard-events";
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

describe("V18AiDock dense-screen clearance", () => {
  it("renders no floating trigger on dense laptop screens and opens from the shell focus event", async () => {
    const user = userEvent.setup();
    render(<V18AiDock />);

    expect(screen.queryByLabelText("پیام به دستیار")).toBeNull();
    expect(screen.queryByRole("button", { name: "بازکردن دستیار هوشمند" })).toBeNull();

    act(() => {
      window.dispatchEvent(new CustomEvent(DASHBOARD_FOCUS_EVENT));
    });
    expect(await screen.findByLabelText("پیام به دستیار")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "جمع کردن کادر گفتگو" }));
    await waitFor(() => expect(screen.queryByLabelText("پیام به دستیار")).toBeNull());
  });

  it("keeps the assistant reachable from the sidebar history action without a floating trigger", async () => {
    pathname = "/accounting/orders/history";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ conversations: [] }) })),
    );
    render(<V18AiDock />);

    expect(screen.queryByLabelText("پیام به دستیار")).toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent(DASHBOARD_HISTORY_EVENT));
    });
    expect(await screen.findByLabelText("پیام به دستیار")).toBeTruthy();
  });

  it("keeps the full dock on non-dense screens", async () => {
    pathname = "/accounting/inventory";
    render(<V18AiDock />);

    expect(await screen.findByLabelText("پیام به دستیار")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "بازکردن دستیار هوشمند" })).toBeNull();
  });
});
