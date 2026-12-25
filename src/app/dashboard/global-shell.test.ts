/**
 * The V10 shell is one skin over shared components, not a second shell.
 *
 * These source contracts keep the easiest regressions out: a per-app header,
 * a second AI composer, or a collapsed rail with a different menu.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SIDEBAR = readFileSync(fileURLToPath(new URL("./dashboard-sidebar.tsx", import.meta.url)), "utf8");
const TOPBAR = readFileSync(fileURLToPath(new URL("./global-topbar.tsx", import.meta.url)), "utf8");
const HOME = readFileSync(fileURLToPath(new URL("./dashboard-home.tsx", import.meta.url)), "utf8");
const DOCK = readFileSync(fileURLToPath(new URL("./dashboard-ai-dock.tsx", import.meta.url)), "utf8");
const SHELL = readFileSync(fileURLToPath(new URL("./workspace-shell.tsx", import.meta.url)), "utf8");
const BRANCH = readFileSync(fileURLToPath(new URL("./branch-switcher.tsx", import.meta.url)), "utf8");
const USER_MENU = readFileSync(fileURLToPath(new URL("./platform-user-menu.tsx", import.meta.url)), "utf8");

describe("V10 global shell", () => {
  it("applies the one rail on every authenticated route", () => {
    expect(SIDEBAR).toContain("const v10 = true;");
    expect(SIDEBAR).toContain("className={v10 ? styles.sidebar");
    expect(SHELL).toContain("<GlobalTopBar");
    expect(SHELL).toContain("globalTopBar={");
  });

  it("has exactly one general settings entry and no sidebar personalization duplicate", () => {
    expect(SIDEBAR).toContain("aria-label=\"تنظیمات\"");
    expect(SIDEBAR).not.toContain("شخصی‌سازی");
    expect((SIDEBAR.match(/href=\"\/settings\"/g) ?? []).length).toBe(1);
  });

  it("top bar actions open the existing dock rather than mounting chat", () => {
    expect(TOPBAR).toContain("DASHBOARD_FOCUS_EVENT");
    expect(TOPBAR).not.toContain("AiChatHub");
    expect(DOCK).toContain("AI_ASK_EVENT");
    expect(DOCK).toContain("AI_SCOPE_EVENT");
    expect(DOCK).toContain("DASHBOARD_FOCUS_EVENT");
    expect(DOCK).toContain("DASHBOARD_HISTORY_EVENT");
  });

  it("does not start kitchen dispatch for retail members with print permission", () => {
    expect(SHELL).toContain('KitchenDispatchAgentLoader enabled={hasModule(industry, "kitchen") && permissions.has(PERMISSIONS.printingExecute)}');
  });

  it("dashboard cards drive the one global dock through events", () => {
    expect(HOME).toContain("AI_ASK_EVENT");
    expect(HOME).toContain("AI_SCOPE_EVENT");
    expect(HOME).not.toContain("<DashboardAiDock");
  });

  it("collapses the branch control to a square icon, not a clipped pill", () => {
    expect(SIDEBAR).toContain("iconOnly={state === \"collapsed\"}");
    expect(BRANCH).toContain("iconOnly?: boolean");
    expect(BRANCH).toContain("h-11 w-[50px] min-h-11 justify-center p-0");
    expect(BRANCH).toContain("iconOnly ? null");
  });

  it("names the signed-in member at the top of the V10 profile menu", () => {
    expect(USER_MENU).toContain("{fullName}");
    expect(USER_MENU).toContain("{label}");
  });

  it("the rail has the V10 section vocabulary and tools", () => {
    expect(SIDEBAR).toContain("داشبورد هوشمند");
    expect(SIDEBAR).toContain("برنامه‌های کسب‌وکار");
    expect(SIDEBAR).toContain("گفتگوهای من");
    expect(SIDEBAR).toContain("بخش‌های");
  });
});
