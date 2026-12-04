/**
 * The V9 shell is a skin over shared components, not a second shell.
 *
 * These source contracts keep the two easiest regressions out: styling another
 * route with the dashboard rail, and growing a second AI composer because the
 * top bar/sidebar needed a chat entry point.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SIDEBAR = readFileSync(fileURLToPath(new URL("./dashboard-sidebar.tsx", import.meta.url)), "utf8");
const TOPBAR = readFileSync(fileURLToPath(new URL("./v9-dashboard-topbar.tsx", import.meta.url)), "utf8");
const HOME = readFileSync(fileURLToPath(new URL("./dashboard-home.tsx", import.meta.url)), "utf8");
const DOCK = readFileSync(fileURLToPath(new URL("./dashboard-ai-dock.tsx", import.meta.url)), "utf8");

describe("V9 shell parity", () => {
  it("applies the V9 rail only on the dashboard surface", () => {
    expect(SIDEBAR).toContain("const v9 = assistantRoute;");
    expect(SIDEBAR).toContain("className={v9 ? styles.sidebar");
    expect(SIDEBAR).toContain("v9={v9}");
  });

  it("top bar actions open the existing dock rather than mounting chat", () => {
    expect(TOPBAR).toContain("DASHBOARD_FOCUS_EVENT");
    expect(TOPBAR).toContain("DASHBOARD_HISTORY_EVENT");
    expect(TOPBAR).not.toContain("AiChatHub");
    expect(DOCK).toContain("DASHBOARD_FOCUS_EVENT");
    expect(DOCK).toContain("DASHBOARD_HISTORY_EVENT");
  });

  it("sidebar customization opens the same drawer the page renders", () => {
    expect(HOME).toContain("DASHBOARD_CUSTOMIZE_EVENT");
    expect(SIDEBAR).toContain("DASHBOARD_CUSTOMIZE_EVENT");
  });

  it("the V9 rail has the reference's section vocabulary and tools", () => {
    expect(SIDEBAR).toContain("داشبورد هوشمند");
    expect(SIDEBAR).toContain("برنامه‌های کسب‌وکار");
    expect(SIDEBAR).toContain("گفتگوهای من");
    expect(SIDEBAR).toContain("شخصی‌سازی");
  });
});
