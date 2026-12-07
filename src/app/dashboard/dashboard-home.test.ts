/**
 * `/dashboard` is the unified assistant home — every tenant lands here.
 *
 * The 2026-12 V9 home replaced the bare chat page with a data canvas whose AI
 * dock sends to the same persistent chat instance. The contract that matters
 * is unchanged: the entitlement is still enforced on the server, the page
 * composes a real component instead of returning an empty placeholder, and no
 * retired quick-report dashboard or `features.workspace` switch comes back.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PAGE_SOURCE = readFileSync(
  fileURLToPath(new URL("./page.tsx", import.meta.url)),
  "utf8",
);
const SHELL_SOURCE = readFileSync(
  fileURLToPath(new URL("./workspace-shell.tsx", import.meta.url)),
  "utf8",
);
const SIDEBAR_SOURCE = readFileSync(
  fileURLToPath(new URL("./dashboard-sidebar.tsx", import.meta.url)),
  "utf8",
);
const MAIN_SOURCE = readFileSync(
  fileURLToPath(new URL("./dashboard-main.tsx", import.meta.url)),
  "utf8",
);
const GATE_SOURCE = readFileSync(
  fileURLToPath(new URL("./app-availability-gate.tsx", import.meta.url)),
  "utf8",
);
const HOME_SOURCE = readFileSync(
  fileURLToPath(new URL("./dashboard-home.tsx", import.meta.url)),
  "utf8",
);
const SERVICE_SOURCE = readFileSync(
  fileURLToPath(new URL("../../lib/dashboard-home-service.ts", import.meta.url)),
  "utf8",
);
const SHARED_SOURCE = readFileSync(
  fileURLToPath(new URL("../../lib/dashboard-home-shared.ts", import.meta.url)),
  "utf8",
);
const SHELL_CSS = readFileSync(
  fileURLToPath(new URL("./v10-shell.module.css", import.meta.url)),
  "utf8",
);
const WALLET_SOURCE = readFileSync(
  fileURLToPath(new URL("./sidebar-wallet.tsx", import.meta.url)),
  "utf8",
);

/** Strip comments so assertions apply to code, not to explanations. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("the dashboard page — the unified assistant home", () => {
  it("renders the unified home with the server's first real payload", () => {
    const src = code(PAGE_SOURCE);
    expect(src).toContain("<DashboardHome initial={home} />");
    expect(src).toContain("buildDashboardHome(");
    expect(code(SHELL_SOURCE)).toContain("<TenantAssistantFrame");
    // The chat lives once, in the root provider; the page never mounts a
    // second hub or a retired quick-report dashboard.
    expect(src).not.toContain("<AiChatHub");
    expect(src).not.toContain("DashboardOverview");
    expect(src).not.toContain("OperationsOverview");
    expect(src).not.toContain("RetailOverview");
  });

  it("keeps the ai_assistant entitlement — locked tenants get the FeatureLock, nothing lost", () => {
    const src = code(PAGE_SOURCE);
    expect(src).toContain('featureLockedForPage(session.businessId, "ai_assistant")');
    expect(src).toContain("FeatureLock");
    expect(code(SHELL_SOURCE)).toContain("canManageAi(permissions");
    expect(code(SHELL_SOURCE)).toContain('member.role === "owner"');
  });

  it("filters every app scope by the member's own permission before it reads data", () => {
    const src = code(SERVICE_SOURCE);
    expect(src).toContain("PERMISSIONS.ledgerView");
    expect(src).toContain("PERMISSIONS.crmView");
    expect(src).toContain("PERMISSIONS.growthView");
    expect(src).toContain("PERMISSIONS.websiteView");
    expect(src).toContain("PERMISSIONS.workspaceView");
    // A refused scope is an honest unavailable state, never four zero cards.
    expect(src).toContain('emptyScope("accounting", "permission")');
    expect(src).toContain('emptyScope("crm", "permission")');
  });

  it("the cards drive the one global dock through events, not a second chat", () => {
    expect(code(HOME_SOURCE)).toContain("AI_ASK_EVENT");
    expect(code(HOME_SOURCE)).toContain("AI_SCOPE_EVENT");
    expect(code(HOME_SOURCE)).not.toContain("<DashboardAiDock");
    expect(code(HOME_SOURCE)).toContain("/api/dashboard/home?period=");
  });

  it("scopes its own RLS reads — a Server Component has no HTTP scope wrapper", () => {
    // The first staging render proved the failure mode: without this, the page
    // painted zero cards and only the client refresh showed the real numbers.
    const src = code(SERVICE_SOURCE);
    expect(src).toContain("withTenant(");
    expect(src).toContain("buildDashboardHomeInScope(input)");
    expect(src).toContain("input.session.locationId");
    expect(src).toContain("input.session.sub");
  });

  it("does not load the old dashboard's data or branch on the retired shell flag", () => {
    const src = code(PAGE_SOURCE);
    expect(src).not.toContain("getBackupHealth");
    expect(src).not.toContain("SETUP_STATE");
    expect(src).not.toContain("features.workspace");
    expect(src).not.toContain('features["workspace"]');
  });
});

describe("no `features.workspace` runtime checks anywhere in the shell", () => {
  it("the chrome reads no workspace shell variant or flag", () => {
    for (const [name, source] of [
      ["workspace-shell.tsx", SHELL_SOURCE],
      ["dashboard-sidebar.tsx", SIDEBAR_SOURCE],
      ["dashboard-main.tsx", MAIN_SOURCE],
      ["app-availability-gate.tsx", GATE_SOURCE],
    ] as const) {
      const src = code(source);
      expect(src, name).not.toContain("workspaceEnabled");
      expect(src, name).not.toContain("features.workspace");
      expect(src, name).not.toContain('"classic"');
      expect(src, name).not.toContain('"workspace"');
      expect(src, name).not.toContain("variant");
    }
  });
});


describe("V16 dashboard hierarchy and the shared chart layer", () => {
  it("uses the shared EvilCharts surface instead of the hand-rolled SVG", () => {
    const home = code(HOME_SOURCE);
    expect(home).toContain("BizamizSalesChart");
    expect(home).not.toContain("<svg");
    expect(home).not.toContain("dashboard-chart-fill");
    expect(home).toContain("chartType");
    expect(home).toContain('aria-label="نوع نمودار"');
  });

  it("reads the aligned prior-period series from the same server payload", () => {
    expect(code(SHARED_SOURCE)).toContain("previousPoints");
    expect(code(SERVICE_SOURCE)).toContain("dashboardPreviousPeriodWindow");
    expect(code(SERVICE_SOURCE)).toContain("previousSales");
    expect(code(SERVICE_SOURCE)).toContain("deltaFrom(");
    expect(code(SERVICE_SOURCE)).toContain("todayData");
  });

  it("keeps the V13 hierarchy: today strip, KPI delta/unit, segmented period and one action list", () => {
    const home = code(HOME_SOURCE);
    expect(home).toContain("todayStrip");
    expect(home).toContain("DeltaPill");
    expect(home).toContain("metricUnit");
    expect(home).toContain("periodControl");
    expect(home).toContain("periodButton");
    expect(home).toContain("اولویت‌های قابل اقدام");
    // The old multi-list explainer (data → explanation → decision → action)
    // and its duplicate prompt buttons are gone; the priorities list is the
    // one action list on the page.
    expect(home).not.toContain("از پرسش تا اجرا");
    expect(home).not.toContain("styles.steps");
  });
});

describe("V16 shell", () => {
  it("has exactly the two V16 rail widths and keeps branch/wallet independent", () => {
    const css = SHELL_CSS;
    expect(css).toContain("width: 256px");
    expect(css).toContain("width: 84px");
    expect(css).not.toContain("width: 264px");
    expect(css).not.toContain("width: 78px");
    expect(SIDEBAR_SOURCE).toContain("expanded ? 256 : 84");
    expect(SIDEBAR_SOURCE).toContain("SidebarWallet");
    expect(SIDEBAR_SOURCE).toContain("BranchSwitcher iconOnly={collapsed}");
  });

  it("keeps the wallet on its real API with honest loading and zero states", () => {
    const wallet = code(WALLET_SOURCE);
    expect(wallet).toContain("/api/billing/wallet?ledger=0");
    expect(wallet).toContain('status: "loading"');
    expect(wallet).toContain('status: "unavailable"');
    expect(wallet).toContain("Math.trunc(balance)");
    expect(wallet).toContain("creditSkeleton");
    // No fallback zero and no client-side wallet arithmetic.
    expect(wallet).not.toContain("balanceRial: 0");
    expect(wallet).not.toContain("+ ");
  });

  it("moves theme and wallet out of the header, leaving the rail to own them", () => {
    const topbar = readFileSync(
      fileURLToPath(new URL("./global-topbar.tsx", import.meta.url)),
      "utf8",
    );
    expect(code(topbar)).not.toContain("CreditBadge");
    expect(code(topbar)).not.toContain("ThemeToggle");
    expect(code(SIDEBAR_SOURCE)).toContain("ThemeToggle");
  });
});
