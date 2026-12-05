// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TenantAssistantFrame } from "./tenant-assistant-frame";

let pathname = "/dashboard";
let search = "";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(search),
}));
vi.mock("@/app/dashboard/ai/ai-chat-hub", () => ({
  AiChatHub: () => <span>full assistant</span>,
}));
vi.mock("@/app/dashboard/dashboard-ai-dock", () => ({
  GlobalAiDock: () => <span>global dock</span>,
}));
vi.mock("./ai-guided-tour-overlay", () => ({ AiGuidedTourOverlay: () => null }));

beforeEach(() => {
  search = "";
  vi.stubGlobal("matchMedia", vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["/dashboard", "/accounting/overview"])("leaves the Hybrid guest in charge on %s", (route) => {
  pathname = route;
  render(
    <TenantAssistantFrame account="business:member" enabled hybridSite aiProps={{ canAutoApply: false }}>
      <div>cloud pane</div>
    </TenantAssistantFrame>,
  );
  expect(screen.getByText("cloud pane").parentElement?.className).toBe("contents");
  expect(screen.queryByText("global dock")).toBeNull();
  expect(screen.queryByText("full assistant")).toBeNull();
});

it.each([
  ["/dashboard", false],
  ["/accounting/overview", false],
  ["/accounting/pos", true],
] as const)("mounts the one global dock on %s", (route, hybridSite) => {
  pathname = route;
  search = "";
  render(<TenantAssistantFrame account="business:member" enabled hybridSite={hybridSite} aiProps={{}}>
    <div>route content</div>
  </TenantAssistantFrame>);
  expect(screen.getByText("route content")).toBeTruthy();
  expect(screen.getByText("global dock")).toBeTruthy();
  expect(screen.queryByText("full assistant")).toBeNull();
});

it("keeps the management deep link on the full workspace", () => {
  pathname = "/dashboard";
  search = "aiPanel=memory";
  render(
    <TenantAssistantFrame account="business:member" enabled aiProps={{}}>
      <div>route content</div>
    </TenantAssistantFrame>,
  );
  expect(screen.getByText("full assistant")).toBeTruthy();
  expect(screen.queryByText("route content")).toBeNull();
});

it.each(["ctx=سلام", "conversation=abc"])("keeps %s in the global dock", (query) => {
  pathname = "/dashboard";
  search = query;
  render(
    <TenantAssistantFrame account="business:member" enabled aiProps={{}}>
      <div>route content</div>
    </TenantAssistantFrame>,
  );
  expect(screen.getByText("route content")).toBeTruthy();
  expect(screen.getByText("global dock")).toBeTruthy();
  expect(screen.queryByText("full assistant")).toBeNull();
});
