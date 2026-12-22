/**
 * Source contracts for the unified full-bleed V20 Products workspace shell.
 *
 * `/accounting/products` and every sibling route under `/accounting/products/*`
 * render inside `ProductsV20Shell` from `WorkspaceShell` with no global V18/V16
 * chrome. `/accounting/products/new` draws no `PageShell`/`PageHeader` because
 * the studio owns the command header, cockpit, panel and side rail; nested
 * `.v18-page-content` padding on sibling catalogue pages is neutralized in
 * `products-shell.module.css` so there is no double padding.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const DASHBOARD = resolve(HERE, "..", "..");
const read = (rel: string) => readFileSync(join(DASHBOARD, rel), "utf8");

const PAGE = readFileSync(
  resolve(DASHBOARD, "..", "(app)", "accounting", "products", "new", "page.tsx"),
  "utf8",
);
const WORKSPACE_SHELL = read("workspace-shell.tsx");
const SWITCH = read("workspace-chrome-switch.tsx");
const SHELL = read("products/v20/products-shell.tsx");
const SHELL_CSS = read("products/v20/products-shell.module.css");
const STUDIO = read("products/v20/product-studio.tsx");
const MODEL = read("products/v20/studio-model.ts");

describe("products add page renders in the V20 studio shell", () => {
  it("page renders the studio without PageShell or PageHeader", () => {
    // The specialist branches keep their own PageShell; the shared trade-goods
    // studio renders directly with no PageShell/PageHeader wrapper.
    expect(PAGE).toContain("return <ProductAddSection draftScope={draftScope} industry={industry} apiBase={apiBase} />;");
    const studioBranch = PAGE.slice(PAGE.indexOf("requireProductWorkspace({ edit: true })"));
    expect(studioBranch).not.toContain("<PageShell");
    expect(studioBranch).not.toContain("<PageHeader");
  });

  it("WorkspaceShell branches the shared products studio onto ProductsV20Shell", () => {
    expect(WORKSPACE_SHELL).toContain("isProductsStudioPathname(requestPathname)");
    expect(WORKSPACE_SHELL).toContain("productsStudioEnabled = true");
    expect(WORKSPACE_SHELL).toContain("<ProductsV20Shell");
    expect(WORKSPACE_SHELL).toContain("initialProductsStudio={productsStudioShell}");
    expect(WORKSPACE_SHELL).toContain("productsStudioEnabled={productsStudioEnabled}");
    expect(WORKSPACE_SHELL).toContain("accountingWorkspaceGroups({ permissions, navItems: flattenNav(navItems), industry })");
    expect(SWITCH).toContain("isProductsStudioPathname");
    expect(SWITCH).toContain("productsStudioEnabled && isProductsStudioPathname(live)");
    expect(SHELL_CSS).toContain(".pageContent :global(.v18-page-content)");
    expect(SHELL).toContain("PRODUCTS_CRUMB_LABELS");
  });

  it("keeps real providers, gates and shared platform pieces around the shell", () => {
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
    expect(SHELL).toContain('href="/dashboard"');
    expect(SHELL).toContain("بازگشت به میز کار");
    expect(SHELL).toContain("فیلتر بخش‌های منو...");
    expect(SHELL).toContain("data-workspace-sidebar");
    expect(SHELL).toContain("max-width: 769px");
  });
});

describe("V20 Products studio contract", () => {
  it("renders the seven approved steps, cockpit, drafts rail and drawers", () => {
    for (const label of [
      "مشخصات اصلی",
      "قیمت‌گذاری",
      "واحدها",
      "توضیحات و انتشار",
      "سفارش",
      "مالیات",
      "تنوع‌ها",
    ]) {
      expect(STUDIO).toContain(label);
    }
    expect(STUDIO).toContain("وضعیت زندهٔ محصول");
    expect(STUDIO).toContain("آمادگی انتشار");
    expect(STUDIO).toContain("پیش‌نویس‌ها");
    expect(STUDIO).toContain("MediaStudioDrawer");
    expect(STUDIO).toContain("AiSettingsDrawer");
    expect(STUDIO).toContain("BarcodeScanDrawer");
    expect(STUDIO).toContain("JalaliDatePicker");
    expect(STUDIO).toContain("ProductContentFields");
    expect(STUDIO).toContain("RetailPriceAdvisor");
    expect(STUDIO).toContain("VariantPanel");
    expect(STUDIO).toContain("ProductPublicationPanel");
  });

  it("keeps real endpoints and draft isolation in the studio model", () => {
    expect(STUDIO).toContain("/api/products/attributes");
    expect(STUDIO).toContain("/api/products/items");
    expect(STUDIO).toContain("apiBase");
    expect(STUDIO).toContain("arrivalDate: form.arrivalDate || null");
    expect(MODEL).toContain("products-add-drafts:v3");
    expect(MODEL).toContain("products-add-drafts:v2");
    expect(MODEL).toContain("migrateDraftAttributeValues");
  });

  it("does not reintroduce the retired V18 form chrome or pre-V20 tab bar", () => {
    expect(STUDIO).not.toContain("SectionCard");
    expect(STUDIO).not.toContain("<TabBar");
    expect(STUDIO).not.toContain("TabPanel");
    expect(STUDIO).not.toContain("@/components/ui/button");
    expect(STUDIO).not.toContain("animate-spin");
  });
});
