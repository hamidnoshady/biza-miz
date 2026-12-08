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
const CSS = read("./v18.css");

describe("V18 shell contract", () => {
  it("is server-gated and only takes over the dashboard in this phase", () => {
    expect(SHELL).toContain("uiV18Enabled()");
    expect(SHELL).toContain('requestPathname === "/dashboard"');
    expect(SHELL).toContain("<V18Sidebar");
    expect(SHELL).toContain('variant={v18 ? "v18" : "v16"}');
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

  it("stylesheet is scoped, token-exact and free of !important", () => {
    expect(CSS).not.toMatch(/!important\s*;/);
    for (const token of ["#ffffff", "#fafafa", "#ebebeb", "#171717", "#4d4d4d", "#297a3a"]) {
      expect(CSS).toContain(token);
    }
    expect(CSS).toContain(".v18-root");
    expect(CSS).toContain(".v18-popover");
  });
});
