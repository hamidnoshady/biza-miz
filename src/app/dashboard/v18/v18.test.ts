import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const SHELL = read("../workspace-shell.tsx");
const DASHBOARD = read("./v18-dashboard.tsx");
const AI_DOCK = read("./v18-ai-dock.tsx");
const PALETTE = read("./v18-command-palette.tsx");
const SIDEBAR = read("./v18-sidebar.tsx");
const PROFILE = read("../platform-user-menu.tsx");
const CSS = read("./tokens.css");
const APP_LAYOUT = read("../../../app/(app)/layout.tsx");
const UI = read("./v18-ui.tsx");

describe("V18 shell contract", () => {
  it("is server-gated and is the one global shell", () => {
    expect(SHELL).toContain("uiV18Enabled()");
    expect(SHELL).not.toContain('requestPathname === "/dashboard"');
    expect(SHELL).toContain("<V18Sidebar");
    expect(SHELL).toContain('skin={v18 ? "v18" : "v16"}');
    expect(SHELL).toContain('<WorkspaceChromeSwitch');
  });

  it("dashboard reads the real period endpoint and never carries sample data", () => {
    expect(DASHBOARD).toContain("/api/dashboard/home?period=");
    expect(DASHBOARD).toContain("initial: DashboardHomeData");
    expect(DASHBOARD).not.toMatch(/DASH_DATA|SUBAPP_RECORDS|sampleKpis|mockKpis/);
  });

  it("AI dock keeps the persistent engine and does not own Ctrl+K", () => {
    expect(AI_DOCK).toContain("usePersistentTenantAiChat");
    expect(AI_DOCK).toContain("/api/ai/conversations?limit=20&mode=dashboard");
    expect(AI_DOCK).not.toContain('event.key.toLowerCase() !== "k"');
  });

  it("hides the floating collapsed dock on dense screens at laptop width while keeping events", () => {
    expect(AI_DOCK).toContain("isDenseAssistantRoute");
    expect(AI_DOCK).toContain('max-width: 1366px');
    expect(AI_DOCK).toContain("return null");
    expect(AI_DOCK).not.toContain("v18-ai-mini");
    expect(CSS).not.toContain(".v18-ai-mini");
    expect(CSS).toContain('html[data-pos-fullscreen="1"] .v18-ai-dock');
  });

  it("command palette only calls real, permission-scoped endpoints", () => {
    expect(PALETTE).toContain("/api/parties?role=Customer&q=");
    expect(PALETTE).toContain("/api/workspace/search?q=");
    expect(PALETTE).toContain("/api/ai/conversations?mode=dashboard&q=");
    expect(PALETTE).not.toMatch(/searchData\s*=|mockSearch/);
  });

  it("sidebar uses the real branch, wallet and shift services", () => {
    expect(SIDEBAR).toContain("/api/locations/active");
    expect(SIDEBAR).toContain("/api/auth/switch-location");
    expect(SIDEBAR).toContain("/api/billing/wallet?ledger=0");
    expect(PROFILE).toContain("/api/shifts/active");
  });

  it("draws each app's own collapsible menu inside the global rail", () => {
    expect(SHELL).toContain("accountingWorkspaceGroups");
    expect(SHELL).toContain("crmNavGroupsForPermissions");
    expect(SHELL).toContain("growthNavItemsForPermissions");
    expect(SIDEBAR).toContain("v18-nav-group-toggle");
    expect(SIDEBAR).toContain("v18-nav-count");
    expect(SIDEBAR).toContain("v18-nav-filter");
    expect(SIDEBAR).toContain("بازگشت به میز کار");
  });

  it("ships the shared modal and slide-over primitives", () => {
    expect(UI).toContain("export function V18Modal");
    expect(UI).toContain("export function V18SlideOver");
    expect(UI).toContain("aria-modal");
    expect(UI).toContain("event.key === \"Escape\"");
  });

  it("ships the token stylesheet with the app route group too", () => {
    expect(APP_LAYOUT).toContain('import "../dashboard/v18/tokens.css"');
  });

  it("stylesheet is scoped, token-exact and free of !important", () => {
    expect(CSS).not.toMatch(/!important\s*;/);
    for (const token of ["#ffffff", "#fafafa", "#ebebeb", "#171717", "#4d4d4d", "#297a3a"]) {
      expect(CSS).toContain(token);
    }
    expect(CSS).toContain(".v18-root");
    expect(CSS).toContain(".v18-popover");
    // The component classes must win over the base reset.
    expect(CSS).toContain(":where(.v18-root, .v18-popover, .v18-surface-root) button");
    expect(CSS).toContain(".v18-slideover");
  });
});
