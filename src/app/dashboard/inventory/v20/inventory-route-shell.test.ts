/**
 * Source contracts for the full-bleed V20 inventory shell.
 *
 * `/accounting/inventory` must render inside `InventoryV20Shell` (from
 * `WorkspaceShell`) with no global V18/V16 chrome and no `PageShell`; the
 * sidebar is the only section switcher and keeps the approved labels, groups
 * and counts (14 perpetual / 8 periodic / 10 retail).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  INVENTORY_TABS,
  INVENTORY_TAB_GROUPS,
  PERPETUAL_ONLY_TABS,
  visibleInventoryTabs,
} from "../inventory-nav";
import { RETAIL_INVENTORY_TAB_GROUPS, RETAIL_INVENTORY_TABS } from "../retail-nav";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DASHBOARD = resolve(HERE, "..", "..");
const read = (rel: string) => readFileSync(join(DASHBOARD, rel), "utf8");

const PAGE = readFileSync(
  resolve(DASHBOARD, "..", "(app)", "accounting", "inventory", "page.tsx"),
  "utf8",
);
const WORKSPACE_SHELL = read("workspace-shell.tsx");
const FOOD_MANAGER = read("inventory/food-service-inventory-manager.tsx");
const RETAIL_MANAGER = read("inventory/retail-inventory-manager.tsx");
const SHELL = read("inventory/v20/inventory-shell.tsx");
const CONTEXT = read("inventory/v20/inventory-shell-context.tsx");
const UI = read("inventory/v20/inventory-v20-ui.tsx");

describe("inventory route renders in the full-bleed V20 shell", () => {
  it("page uses no PageShell and renders the shared InventoryManager", () => {
    expect(PAGE).not.toMatch(/<PageShell/);
    expect(PAGE).not.toContain('from "@/app/dashboard/page-chrome"');
    expect(PAGE).toContain("<InventoryManager");
  });

  it("WorkspaceShell branches `/accounting/inventory` onto InventoryV20Shell and skips V18 chrome", () => {
    expect(WORKSPACE_SHELL).toContain("isInventoryWorkspacePathname(requestPathname)");
    expect(WORKSPACE_SHELL).toContain("<InventoryV20Shell");
    expect(WORKSPACE_SHELL).toContain("<WorkspaceChromeSwitch");
    expect(WORKSPACE_SHELL).toContain("initialInventory={inventoryShell}");
    expect(WORKSPACE_SHELL).toContain("<TenantAssistantFrame");
    const inventoryBranch = WORKSPACE_SHELL.slice(
      WORKSPACE_SHELL.indexOf("const inventoryChrome"),
      WORKSPACE_SHELL.indexOf("const standardChrome"),
    );
    // The inventory topbar search dispatches V18_SEARCH_EVENT, so the
    // palette must be mounted in the inventory shell whether or not UI_V18 is on.
    expect(inventoryBranch).toContain("{commandPalette}");
    expect(inventoryBranch).not.toContain("{!v18 ? commandPalette : null}");
    expect(WORKSPACE_SHELL).toContain("<AppAvailabilityGate");
    expect(WORKSPACE_SHELL).toContain("<DeploymentCapabilityGate");
    expect(WORKSPACE_SHELL).toContain("<AssistantLinkProvider");
  });

  it("keeps the real providers and gates around the inventory shell", () => {
    for (const provider of [
      "<LockProvider",
      "<MoneyProvider",
      "<NotificationPushBinding",
      "<SessionExpiryListener",
      "<OfflineQueueProvider",
      "<BugReportProvider",
      "<NavigationPendingProvider",
      "<TenantAssistantFrame",
    ]) {
      expect(WORKSPACE_SHELL).toContain(provider);
    }
    expect(SHELL).toContain("/api/billing/wallet?ledger=0");
    expect(SHELL).toContain("V18Notifications");
    expect(SHELL).toContain("PlatformUserMenu");
    expect(SHELL).toContain("ShiftButton");
    expect(SHELL).toContain("useTheme");
  });

  it("the sidebar is the only section switcher; no rail survives in the managers or shell", () => {
    for (const source of [FOOD_MANAGER, RETAIL_MANAGER, SHELL, UI]) {
      expect(source).not.toContain("InventorySectionRail");
    }
    expect(FOOD_MANAGER).not.toContain("setSectionOpen");
    expect(FOOD_MANAGER).not.toContain("sectionOpen");
    expect(RETAIL_MANAGER).not.toContain("setSectionOpen");
    expect(RETAIL_MANAGER).not.toContain("sectionOpen");
    expect(FOOD_MANAGER).toContain("useInventoryWorkspaceTab");
    expect(RETAIL_MANAGER).toContain("useInventoryWorkspaceTab");
    expect(CONTEXT).toContain("InventoryShellContext");
  });

  it("shell carries the approved back link, filter, theme and mobile drawer controls", () => {
    expect(SHELL).toContain('href="/accounting"');
    expect(SHELL).toContain('aria-label="بازگشت به میز کار حسابداری"');
    expect(SHELL).toContain("بازگشت به میز کار");
    expect(SHELL).toContain("فیلتر بخش‌های انبار…");
    expect(SHELL).toContain('aria-label="فیلتر منوی انبار"');
    expect(SHELL).toContain('aria-label="پاک کردن فیلتر"');
    expect(SHELL).toContain('event.key === "Escape"');
    expect(SHELL).toContain("max-width: 900px");
    expect(SHELL).toContain("data-workspace-sidebar");
  });
});

describe("approved sidebar labels, groups and counts", () => {
  it("hospitality labels and groups match the approved HTML", () => {
    expect(INVENTORY_TABS.map((tab) => tab.label)).toEqual([
      "لیست انبارها",
      "موجودی انبار",
      "انبارگردانی",
      "بستن دوره",
      "ثبت رسید / حواله",
      "رسید و حواله‌های انبار",
      "سند انبار",
      "اقلام انبار",
      "تولید",
      "دستورالعمل مصرف",
      "تأمین‌کنندگان",
      "خرید",
      "ضایعات",
      "انتقال بین انبارها",
      "بارکد و لیبل",
    ]);
    expect(INVENTORY_TAB_GROUPS.map((group) => group.label)).toEqual([
      "انبارها",
      "سند انبار",
      "اقلام و عملیات",
    ]);
  });

  it("counts are 14 perpetual, 8 periodic and 10 retail", () => {
    expect(visibleInventoryTabs("perpetual")).toHaveLength(14);
    expect(visibleInventoryTabs("periodic")).toHaveLength(8);
    expect(RETAIL_INVENTORY_TABS).toHaveLength(10);
    expect(PERPETUAL_ONLY_TABS).toHaveLength(7);
  });

  it("retail labels, order and groups match the approved HTML", () => {
    expect(RETAIL_INVENTORY_TABS.map((tab) => tab.label)).toEqual([
      "موجودی انبار",
      "لیست انبارها",
      "ثبت رسید / حواله",
      "رسید و حواله‌ها",
      "اقلام انبار",
      "انبارگردانی",
      "موجودی اول دوره",
      "خرید",
      "برگشت کالا",
      "گزارش‌ها",
    ]);
    expect(RETAIL_INVENTORY_TAB_GROUPS).toEqual(["انبار", "سند انبار", "اقلام"]);
  });
});
