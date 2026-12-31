import type { WorkspaceNavGroup } from "./accounting-workspace";
import { describe, expect, it } from "vitest";
import {
  ACCOUNTING_SECTIONS,
  accountingSectionsFor,
  canViewAccountingSection,
  LEDGER_WORKSPACE_LABEL,
} from "./accounting-nav";
import { PERMISSIONS, roleBasePermissions } from "@/lib/permissions";
import type { Role } from "@/lib/auth";
import { ENABLED_INDUSTRIES, type Industry } from "@/lib/industries";
import { accessibleNavItemsFor } from "@/lib/tenant-navigation";
import { flattenNav } from "@/lib/nav-tree";
import { PRODUCT_WORKSPACE_SECTIONS } from "@/lib/product-workspace";
import {
  ACCOUNTING_HOME,
  ACCOUNTING_SECTION_KEYS,
  accountingSectionHref,
} from "./accounting-routes";
import {
  accountingOverviewShortcuts,
  accountingWorkspaceGroups,
  isLedgerWorkspacePathname,
  ledgerWorkspaceToolGroups,
  LEDGER_WORKSPACE_GROUP_KEY,
  LEDGER_WORKSPACE_SECTION_KEYS,
  LEDGER_WORKSPACE_SUBGROUPS,
  workspaceEntryIsActive,
  type WorkspaceNavEntry,
} from "./accounting-workspace";
import { partyDirectoryHref } from "@/lib/party-directory";
import {
  ACCOUNTING_WORKSPACE_HREFS,
  accountingProductsHref,
} from "@/lib/app-routes";

/** Every href the composed menu offers, in menu order. */
function accountingWorkspaceHrefs(groups: readonly WorkspaceNavGroup[]): string[] {
  return groups.flatMap((group) => group.entries.map((entry) => entry.href));
}


/**
 * Accounting is the business's primary workspace.
 *
 * The regression these assertions exist to prevent is the one they were
 * written for: «حسابداری» opening straight into the ledger rail, with every
 * other work area of the business living in a second main menu at
 * `/dashboard/*`. Then a second one: the ledger as a long disclosure bolted
 * onto the menu — sixteen rows, a chevron and a remembered open/closed state.
 * So the contract is:
 *
 *  1. the menu is a *complete* work menu, not the ledger alone;
 *  2. «فضای کار حسابداری» is ONE ordinary link inside it — same row skin as
 *     every other entry, no disclosure, no nested panel — whose href is the
 *     workspace page at `/accounting/ledger`;
 *  3. the workspace page lists every permitted ledger tool at its canonical
 *     route, filtered by the same permission helper the pages enforce;
 *  4. the business entries are adopted from the nav the shell already gated —
 *     never re-declared here, so a page the member cannot open cannot appear.
 */

/** A business nav the way the shell hands it over: already filtered, flattened. */
const BUSINESS_NAV = [
  { label: "داشبورد", href: "/overview" },
  { label: "سفارش‌ها", href: ACCOUNTING_WORKSPACE_HREFS.orders },
  { label: "صندوق (فروش)", href: ACCOUNTING_WORKSPACE_HREFS.pos },
  { label: "انبار", href: ACCOUNTING_WORKSPACE_HREFS.inventory },
  {
    label: "محصولات",
    href: ACCOUNTING_WORKSPACE_HREFS.products,
    iconKey: ACCOUNTING_WORKSPACE_HREFS.products,
  },
  { label: "لیست قیمت", href: accountingProductsHref("prices") },
  { label: "گزارش‌ها", href: ACCOUNTING_WORKSPACE_HREFS.reports },
  { label: "مرکز آموزش", href: "/knowledge" },
];

/**
 * The rail is driven by effective permissions now. These helpers keep the
 * tests reading in terms of roles, because what they pin is the migration
 * invariant: each built-in preset must see exactly the rail its old role list
 * produced.
 */
function of(role: Role | "none"): ReadonlySet<string> {
  return new Set<string>(role === "none" ? [] : roleBasePermissions(role));
}

function groupsFor(role: Role | "none", navItems = BUSINESS_NAV, industry?: Industry | null) {
  return accountingWorkspaceGroups({ permissions: of(role), navItems, industry });
}

describe("the Accounting workspace menu", () => {
  it("opens on a complete overview, not on the ledger", () => {
    const groups = groupsFor("owner");
    // The very first entry of the very first group is the app's home.
    expect(groups[0].entries[0].href).toBe(accountingSectionHref("dashboard"));
    // …and the ledger is not the first thing in the menu any more.
    expect(groups[0].key).not.toBe(LEDGER_WORKSPACE_GROUP_KEY);
  });

  it("exposes the business's primary work areas, not only the ledger", () => {
    const hrefs = accountingWorkspaceHrefs(groupsFor("owner"));
    for (const expected of [
      ACCOUNTING_WORKSPACE_HREFS.orders,
      ACCOUNTING_WORKSPACE_HREFS.pos,
      ACCOUNTING_WORKSPACE_HREFS.inventory,
      ACCOUNTING_WORKSPACE_HREFS.products,
      ACCOUNTING_WORKSPACE_HREFS.reports,
    ]) {
      expect(
        hrefs,
        `«حسابداری» must expose ${expected} as a primary work area`,
      ).toContain(expected);
    }
  });

  it("keeps income in the sales group and uses the same report permission as the page", () => {
    const group = groupsFor("owner").find((item) => item.key === "sales");
    expect(group?.entries).toContainEqual({ label: "درآمدها", href: "/accounting/income", section: "income" });
    const restricted = accountingWorkspaceGroups({
      permissions: new Set([PERMISSIONS.ledgerView]), navItems: BUSINESS_NAV,
    });
    expect(accountingWorkspaceHrefs(restricted)).not.toContain("/accounting/income");
  });

  // Issue #1128 §D — the agency's reimbursable-cost register gets a group of its
  // own rather than a slot in «عملیات»: a dealership's vehicles are what it sells,
  // whereas an agency's operations are its projects and campaigns, which live in
  // the CRM and Workspace. Pinned in both directions, because the group's whole
  // claim is that it exists for one trade and for no other.
  it("has no agency group for a business whose nav does not carry one", () => {
    // BUSINESS_NAV is the café's. An empty group is suppressed, so the group
    // cannot appear for a trade that has no such page — and cannot invent an
    // entry the shell never gated in.
    const groups = groupsFor("owner");
    expect(groups.map((group) => group.key)).not.toContain("agency");
    expect(accountingWorkspaceHrefs(groups)).not.toContain(
      ACCOUNTING_WORKSPACE_HREFS.clientCosts,
    );
  });

  it("adopts the agency's cost register into its own group", () => {
    const groups = groupsFor("owner", [
      ...BUSINESS_NAV,
      { label: "هزینه‌های کارفرما", href: ACCOUNTING_WORKSPACE_HREFS.clientCosts },
    ]);
    const agency = groups.find((group) => group.key === "agency");
    expect(agency, "the agency group must appear once its page is in the nav").toBeDefined();
    expect(agency?.label).toBe("امور آژانس");
    expect(agency?.entries.map((entry) => entry.href)).toEqual([
      ACCOUNTING_WORKSPACE_HREFS.clientCosts,
    ]);
    // Adopted, never re-declared: the label the member sees is the nav's own.
    expect(agency?.entries[0].label).toBe("هزینه‌های کارفرما");
  });

  it("groups the workspace and bank accounts beneath «عملیات حسابداری»", () => {
    const groups = groupsFor("owner");
    const ledger = groups.find((group) => group.key === LEDGER_WORKSPACE_GROUP_KEY);
    expect(ledger?.label).toBe("عملیات حسابداری");
    expect(ledger?.description).toBeUndefined();
    expect(ledger?.entries).toEqual([
      {
        label: LEDGER_WORKSPACE_LABEL,
        href: "/accounting/ledger",
        section: "ledger",
      },
      {
        label: "حساب بانکی",
        href: "/accounting/financial-accounts?kind=bank",
        section: "financial-accounts",
      },
    ]);
    // Keep the group after the people directory and before reports.
    const keys = groups.map((group) => group.key);
    expect(keys.indexOf(LEDGER_WORKSPACE_GROUP_KEY)).toBeGreaterThan(keys.indexOf("people"));
    expect(keys.indexOf(LEDGER_WORKSPACE_GROUP_KEY)).toBeLessThan(keys.indexOf("reports"));
    expect(groups.length).toBeGreaterThan(1);
  });

  it("keeps Accounting settings in one final app-owned group", () => {
    const groups = groupsFor("owner");
    const settingsHref = accountingSectionHref("settings");
    const containingGroups = groups.filter((group) =>
      group.entries.some((entry) => entry.href === settingsHref),
    );

    expect(containingGroups.map((group) => group.key)).toEqual(["settings"]);
    expect(
      containingGroups[0].entries.find((entry) => entry.href === settingsHref)
        ?.label,
    ).toBe("تنظیمات حسابداری");
  });

  it("gives every accounting section a home: a menu row or the workspace page", () => {
    // The menu rows plus the workspace door plus the tools the workspace page
    // lists must between them account for every section an owner may open — a
    // section with no home is a section that silently vanished from the app.
    const menuHrefs = new Set(accountingWorkspaceHrefs(groupsFor("owner")));
    const toolHrefs = new Set(
      ledgerWorkspaceToolGroups(of("owner")).flatMap((group) =>
        group.entries.map((entry) => entry.href),
      ),
    );
    for (const section of accountingSectionsFor(of("owner"))) {
      const href = accountingSectionHref(section.key);
      expect(
        menuHrefs.has(href) || toolHrefs.has(href),
        `section "${section.key}" has no entry in the Accounting menu or on the workspace page`,
      ).toBe(true);
    }
  });

  it("adopts only pages the shell already granted this member", () => {
    // The same role, a nav with no انبار (a trade that has none, or a member
    // who may not open it): the entry simply is not there. One gate.
    const hrefs = accountingWorkspaceHrefs(
      groupsFor(
        "owner",
        BUSINESS_NAV.filter(
          (item) => item.href !== ACCOUNTING_WORKSPACE_HREFS.inventory,
        ),
      ),
    );
    expect(hrefs).not.toContain(ACCOUNTING_WORKSPACE_HREFS.inventory);
    expect(hrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.products);
  });

  it("never adopts a page that is not a work area", () => {
    const hrefs = accountingWorkspaceHrefs(groupsFor("owner"));
    expect(hrefs).not.toContain("/knowledge");
  });

  it("respects the per-section role gate on the workspace page", () => {
    // Payroll needs `payroll.view` (compensation data): the owner, the admin
    // and the accountant presets hold it by default, the manager's does not —
    // unless the business grants them the key — so a manager's workspace page
    // has the other tools without it.
    const managerTools = ledgerWorkspaceToolGroups(of("manager")).flatMap((group) => group.entries);
    expect(managerTools.map((entry) => entry.href)).not.toContain(accountingSectionHref("payroll"));
    expect(managerTools.map((entry) => entry.href)).toContain(accountingSectionHref("trial-balance"));
    const ownerTools = ledgerWorkspaceToolGroups(of("owner")).flatMap((group) => group.entries);
    expect(ownerTools.map((entry) => entry.href)).toContain(accountingSectionHref("payroll"));
    // And the section's own gate is what a hand-typed URL meets — hidden on
    // the page and denied at the door are the same permission, not two.
    expect(canViewAccountingSection(of("manager"), "payroll")).toBe(false);
    expect(canViewAccountingSection(of("owner"), "payroll")).toBe(true);
  });

  it("restricts a non-accounting role to their authorized business groups without the ledger", () => {
    const cashierGroups = groupsFor("cashier");
    const cashierHrefs = accountingWorkspaceHrefs(cashierGroups);
    expect(cashierHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.orders);
    expect(cashierHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.pos);
    // No workspace door, no tool links — and the door is denied server-side too.
    expect(cashierHrefs).not.toContain(accountingSectionHref("ledger"));
    expect(cashierHrefs).not.toContain(accountingSectionHref("trial-balance"));
    expect(ledgerWorkspaceToolGroups(of("cashier"))).toEqual([]);
    expect(canViewAccountingSection(of("cashier"), "ledger")).toBe(false);
    expect(canViewAccountingSection(of("cashier"), "trial-balance")).toBe(false);
  });

  it("gives a member without the ledger door the overview as the menu's first row, with the till still its own row (issue #1124)", () => {
    for (const role of ["cashier", "waiter", "kitchen"] as const) {
      const groups = groupsFor(role);
      expect(groups[0].key, role).toBe("home");
      expect(groups[0].entries.map((entry) => entry.href), role).toEqual([ACCOUNTING_HOME]);
    }
    expect(accountingWorkspaceHrefs(groupsFor("cashier"))).toContain(ACCOUNTING_WORKSPACE_HREFS.pos);
    // The owner keeps the full dashboard row under its own label.
    expect(groupsFor("owner")[0].entries[0].label).toBe("داشبورد حسابداری");
    // A member the app has nothing for gets no menu at all.
    expect(groupsFor("none", [])).toEqual([]);
  });

  it("offers a ledger-less member shortcuts to what their role may open, never to the books (issue #1124)", () => {
    const shortcuts = accountingOverviewShortcuts({ permissions: of("cashier"), navItems: BUSINESS_NAV });
    const hrefs = shortcuts.flatMap((group) => group.entries.map((entry) => entry.href));
    expect(hrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.pos);
    expect(hrefs).not.toContain(ACCOUNTING_HOME);
    expect(hrefs).not.toContain(accountingSectionHref("ledger"));
    expect(hrefs).not.toContain(accountingSectionHref("trial-balance"));
    expect(shortcuts.map((group) => group.key)).not.toContain("home");
    expect(accountingOverviewShortcuts({ permissions: of("none"), navItems: [] })).toEqual([]);
  });

  it("offers exactly one people directory, plus filtered deep links", () => {
    const groups = groupsFor("owner");
    const people = groups.find((group) => group.key === "people");
    expect(people).toBeDefined();
    // One entry per *view*, all of them the one route.
    for (const entry of people!.entries) {
      expect(entry.href.split("?")[0]).toBe(accountingSectionHref("directory"));
    }
    expect(people!.entries.map((entry) => entry.href)).toEqual([
      accountingSectionHref("directory"),
      partyDirectoryHref("customers"),
      partyDirectoryHref("suppliers"),
    ]);
  });

  it("has no duplicate entries — one href, one row", () => {
    const hrefs = accountingWorkspaceHrefs(groupsFor("owner"));
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

describe("the «فضای کار حسابداری» workspace page's tool list", () => {
  it("lists every ledger tool under its named division", () => {
    // The regression: the ledger was sixteen rows in the sidebar with no
    // internal structure. Its five divisions live on the workspace page now,
    // and every tool keeps its canonical route.
    const groups = ledgerWorkspaceToolGroups(of("owner"));
    expect(groups.map((group) => group.label)).toEqual([
      "دفتر و اسناد",
      "دریافتنی و پرداختنی",
      "وجوه و هزینه",
      "سرمایه و مالکیت",
      "دوره، مالیات و حقوق",
    ]);
    for (const group of groups) {
      expect(group.entries.length).toBeGreaterThan(0);
      for (const entry of group.entries) {
        expect(entry.href).toBe(accountingSectionHref(entry.section!));
      }
    }
  });

  it("is an arrangement of the ledger tools, never a second list", () => {
    const fromPage = ledgerWorkspaceToolGroups(of("owner"))
      .flatMap((group) => group.entries.map((entry) => entry.href))
      .sort();
    const canonical = LEDGER_WORKSPACE_SECTION_KEYS.map((key) =>
      accountingSectionHref(key),
    ).sort();
    expect(fromPage).toEqual(canonical);
    // …and each tool sits in exactly one division.
    expect(new Set(fromPage).size).toBe(fromPage.length);
  });

  it("drops a division the member's role empties, rather than showing an empty heading", () => {
    // Payroll needs `payroll.view`, which the manager preset lacks; a manager
    // keeps «دوره، مالیات و حقوق» (it still holds دوره‌های مالی و مالیات) but
    // never an empty heading.
    for (const role of ["owner", "manager", "accountant"] as const) {
      for (const group of ledgerWorkspaceToolGroups(of(role))) {
        expect(group.entries.length, `«${group.label}» is empty for ${role}`).toBeGreaterThan(0);
      }
    }
    // …and payroll is genuinely absent from the manager's page, not merely
    // hidden by the renderer: the same helper the section gate reads.
    const managerTools = ledgerWorkspaceToolGroups(of("manager"))
      .flatMap((group) => group.entries)
      .map((entry) => entry.section);
    expect(managerTools).not.toContain("payroll");
    expect(managerTools).toContain("vat");
  });
});

describe("the multicurrency workspace (ارز و تسعیر) in the ledger", () => {
  // «ارز و تسعیر» is a ledger tool: it sits in the books division, opens under
  // the ledger door, and its APIs check `ledger.view` (reads) and `ledger.post`
  // (writes). The menu and the page read the same permission helper, so these
  // assertions pin the one rule for every role — not a separate copy.
  const multicurrencyHref = accountingSectionHref("multicurrency");

  it("keeps the canonical route and its own division", () => {
    expect(multicurrencyHref).toBe("/accounting/multicurrency");
    const books = LEDGER_WORKSPACE_SUBGROUPS.find((subGroup) => subGroup.key === "ledger-books");
    expect(books?.keys).toContain("multicurrency");
  });

  it("lists the tool for every role that holds the ledger door, and only them", () => {
    for (const role of ["owner", "admin", "accountant", "manager"] as const) {
      const hrefs = ledgerWorkspaceToolGroups(of(role))
        .flatMap((group) => group.entries)
        .map((entry) => entry.href);
      expect(hrefs, `${role} should see «ارز و تسعیر»`).toContain(multicurrencyHref);
      expect(canViewAccountingSection(of(role), "multicurrency"), role).toBe(true);
    }
    for (const role of ["cashier", "waiter", "kitchen"] as const) {
      expect(canViewAccountingSection(of(role), "multicurrency"), role).toBe(false);
      expect(
        ledgerWorkspaceToolGroups(of(role)).flatMap((group) => group.entries).map((entry) => entry.href),
        role,
      ).not.toContain(multicurrencyHref);
    }
  });

  it("disappears from the page and the door when ledger.view is revoked, even for an owner's other grants", () => {
    const revoked = new Set(of("owner"));
    revoked.delete(PERMISSIONS.ledgerView);
    expect(canViewAccountingSection(revoked, "multicurrency")).toBe(false);
    expect(ledgerWorkspaceToolGroups(revoked)).toEqual([]);
    expect(accountingWorkspaceHrefs(accountingWorkspaceGroups({ permissions: revoked, navItems: BUSINESS_NAV }))).not.toContain(
      multicurrencyHref,
    );
  });

  it("lights the ledger row on its own routes and on nothing else", () => {
    expect(isLedgerWorkspacePathname(multicurrencyHref)).toBe(true);
    expect(isLedgerWorkspacePathname(`${multicurrencyHref}/`)).toBe(true);
    expect(isLedgerWorkspacePathname("/accounting/overview")).toBe(false);
    expect(isLedgerWorkspacePathname("/accounting/reports")).toBe(false);
    expect(isLedgerWorkspacePathname("/accounting/multicurrency-archive")).toBe(false);
  });
});

describe("the ledger workspace's own section list", () => {
  it("names only real sections, none of them twice", () => {
    for (const key of LEDGER_WORKSPACE_SECTION_KEYS) {
      expect(ACCOUNTING_SECTION_KEYS).toContain(key);
    }
    expect(new Set(LEDGER_WORKSPACE_SECTION_KEYS).size).toBe(
      LEDGER_WORKSPACE_SECTION_KEYS.length,
    );
  });

  it("leaves app-level areas and the workspace door itself out of the tool list", () => {
    // Home, the workspace page, people, reports, growth analysis and app
    // settings are focused homes of their own; none is buried among ledger
    // tools — and every section still has a home (menu row or workspace page).
    for (const outside of [
      "dashboard",
      "ledger",
      "directory",
      "financial-reports",
      "growth",
      "settings",
    ]) {
      expect(LEDGER_WORKSPACE_SECTION_KEYS).not.toContain(outside);
    }
  });
});

describe("the taxpayer register on the ledger workspace", () => {
  // «صورتحساب مؤدیان» is a ledger tool gated by its own door, tax.view. The
  // workspace page and the menu must both follow that door, and neither may
  // invent a second rule of its own.
  it("is listed on the workspace page only for members who hold tax.view", () => {
    expect(of("owner").has(PERMISSIONS.taxView)).toBe(true);
    expect(of("cashier").has(PERMISSIONS.taxView)).toBe(false);

    const listed = (role: Role) =>
      ledgerWorkspaceToolGroups(of(role)).flatMap((group) => group.entries.map((entry) => entry.section));
    expect(listed("owner")).toContain("tax-invoices");
    expect(listed("cashier")).not.toContain("tax-invoices");
  });

  it("is not a separate menu row: the one ledger link covers it, and that link lights on its page", () => {
    // The menu carries one ledger link. Its tools, the taxpayer register
    // included, are listed on the workspace page, so no second row appears.
    for (const role of ["owner", "cashier"] as const) {
      const rows = groupsFor(role).flatMap((group) => group.entries).filter((entry) => entry.section === "tax-invoices");
      expect(rows, role).toHaveLength(0);
    }
    const [ledgerRow] = groupsFor("owner").flatMap((group) => group.entries).filter((entry) => entry.section === "ledger");
    expect(workspaceEntryIsActive(ledgerRow, "/accounting/tax-invoices", "")).toBe(true);
    expect(workspaceEntryIsActive(ledgerRow, "/accounting/overview", "")).toBe(false);
  });
});

describe("the ledger tool divisions", () => {
  it("gives every ledger tool exactly one division, and the tool set is exactly these twenty-five", () => {
    // The contract, written out: a tool added or dropped must change this list
    // on purpose. The tool set is derived from the divisions, so this is the one
    // place the membership is pinned — not a second copy of it.
    //
    // Issue #862 added the two money-container tools («حساب‌های مالی»,
    // «انتقال وجه») to the funds division, beside the payments they are the
    // counterparts of.
    // Issue #1323 added «اسناد دوره‌ای» beside the manual journal it drafts
    // into. Issue #1321 adds «تسویه‌های پایان دوره» alongside recurring vouchers.
    const expected = [
      "trial-balance", "entries", "vouchers", "manual", "recurring-vouchers", "period-adjustments", "multicurrency", "chart-of-accounts", "dimensions",
      "receivables", "payables", "installments", "cheques",
      "receipts", "financial-accounts", "transfers", "expenses", "reconciliation", "fixed-assets", "intangible-assets",
      "shareholders", "fiscal-periods", "opening-balances", "vat", "tax-invoices", "payroll",
    ];
    const placed = LEDGER_WORKSPACE_SUBGROUPS.flatMap((subGroup) => subGroup.keys);
    expect(new Set(placed).size).toBe(placed.length);
    expect([...LEDGER_WORKSPACE_SECTION_KEYS].sort()).toEqual([...expected].sort());
    expect([...placed].sort()).toEqual([...expected].sort());
    // The order inside each division is what the page and the in-page rail
    // show, so it is pinned too: the rail's siblings follow this order.
    expect(LEDGER_WORKSPACE_SUBGROUPS.map((subGroup) => subGroup.keys)).toEqual([
      ["trial-balance", "entries", "vouchers", "manual", "recurring-vouchers", "period-adjustments", "multicurrency", "chart-of-accounts", "dimensions"],
      ["receivables", "payables", "installments", "cheques"],
      ["receipts", "financial-accounts", "transfers", "expenses", "reconciliation", "fixed-assets", "intangible-assets"],
      ["shareholders"],
      ["fiscal-periods", "opening-balances", "vat", "tax-invoices", "payroll"],
    ]);
  });

  it("names each division once", () => {
    const keys = LEDGER_WORKSPACE_SUBGROUPS.map((subGroup) => subGroup.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

/**
 * One «you are here» rule for the menu that draws these groups.
 *
 * The Accounting app's contextual sidebar is the one renderer of these groups.
 * The active rule is still kept separately because the workspace row stands
 * for sixteen pages, filtered directory views and nested product pages are the
 * places a raw prefix match gets wrong.
 */
describe("which menu entry is the page you are on", () => {
  const entry = (href: string, extra: Partial<WorkspaceNavEntry> = {}): WorkspaceNavEntry => ({
    label: "x",
    href,
    ...extra,
  });

  it("matches a plain entry on its own path and anything nested under it", () => {
    const orders = entry("/accounting/orders");
    const history = entry(ACCOUNTING_WORKSPACE_HREFS.ordersHistory);
    expect(workspaceEntryIsActive(orders, "/accounting/orders", "")).toBe(true);
    expect(workspaceEntryIsActive(orders, "/accounting/orders/42", "")).toBe(true);
    expect(workspaceEntryIsActive(orders, "/accounting/reports", "")).toBe(false);
    // The archive sits under the queue's prefix but is its own row.
    expect(workspaceEntryIsActive(history, ACCOUNTING_WORKSPACE_HREFS.ordersHistory, "")).toBe(true);
    expect(workspaceEntryIsActive(orders, ACCOUNTING_WORKSPACE_HREFS.ordersHistory, "")).toBe(false);
  });

  it("does not let a prefix match spill past a path boundary", () => {
    // `/accounting/order-templates` is a different page, not a child.
    expect(
      workspaceEntryIsActive(entry("/accounting/orders"), "/accounting/orders-archive", ""),
    ).toBe(false);
  });

  it("lights «محصولات» for a product record but not its sibling tools", () => {
    const products = entry(ACCOUNTING_WORKSPACE_HREFS.products);
    expect(workspaceEntryIsActive(products, ACCOUNTING_WORKSPACE_HREFS.products, "")).toBe(true);
    expect(workspaceEntryIsActive(products, `${ACCOUNTING_WORKSPACE_HREFS.products}/bd911978-ef08-4faf-80b2-d221f29eb133`, "")).toBe(true);
    expect(workspaceEntryIsActive(products, accountingProductsHref("new"), "")).toBe(false);
    expect(
      workspaceEntryIsActive(products, `${ACCOUNTING_WORKSPACE_HREFS.products}/prices`, ""),
    ).toBe(false);
  });

  it("keeps «میز کار» exact, so it is not lit by every dashboard page", () => {
    const home = entry("/dashboard");
    expect(workspaceEntryIsActive(home, "/dashboard", "")).toBe(true);
    expect(workspaceEntryIsActive(home, "/dashboard/pos", "")).toBe(false);
  });

  it("lights the workspace row on its landing page and its owned tool routes", () => {
    const workspace = entry(accountingSectionHref("ledger"), {
      section: "ledger",
    });
    expect(workspaceEntryIsActive(workspace, "/accounting/ledger", "")).toBe(true);
    for (const key of LEDGER_WORKSPACE_SECTION_KEYS) {
      expect(
        workspaceEntryIsActive(workspace, accountingSectionHref(key), ""),
        `the workspace row must light on ${key} unless it has its own row`,
      ).toBe(key !== "financial-accounts");
    }
    expect(isLedgerWorkspacePathname("/accounting/ledger")).toBe(true);
  });

  it("keeps the workspace row dark on unrelated Accounting areas", () => {
    const workspace = entry(accountingSectionHref("ledger"), { section: "ledger" });
    for (const path of [
      "/accounting/overview",
      "/accounting/directory",
      "/accounting/orders",
      "/accounting/orders/42",
      "/accounting/pos",
      "/accounting/inventory",
      "/accounting/reports",
      "/accounting/settings",
    ]) {
      expect(
        workspaceEntryIsActive(workspace, path, ""),
        `the workspace row must stay dark on ${path}`,
      ).toBe(false);
      expect(isLedgerWorkspacePathname(path), `${path} is not a ledger workspace route`).toBe(false);
    }
  });

  it("lets a `?view=` deep link own its view, and the parent own the default", () => {
    const all = entry(partyDirectoryHref(), { section: "directory" });
    const customers = entry(partyDirectoryHref("customers"), { section: "directory" });
    const pathname = partyDirectoryHref().split("?")[0];
    expect(workspaceEntryIsActive(all, pathname, "")).toBe(true);
    expect(workspaceEntryIsActive(customers, pathname, "")).toBe(false);
    expect(workspaceEntryIsActive(customers, pathname, "view=customers")).toBe(true);
    expect(workspaceEntryIsActive(all, pathname, "view=customers")).toBe(false);
  });

  it("keeps the parent row lit for the explicit default `?view=all` (issue #1554)", () => {
    // `/accounting/directory?view=all` is the bare directory — `partyDirectoryHref`
    // omits the parameter for «همه اشخاص» — so a user-edited URL must not leave
    // the whole rail dark.
    const all = entry(partyDirectoryHref("all"), { section: "directory" });
    const customers = entry(partyDirectoryHref("customers"), { section: "directory" });
    const suppliers = entry(partyDirectoryHref("suppliers"), { section: "directory" });
    const pathname = partyDirectoryHref().split("?")[0];

    expect(workspaceEntryIsActive(all, pathname, "view=all")).toBe(true);
    expect(workspaceEntryIsActive(customers, pathname, "view=all")).toBe(false);
    expect(workspaceEntryIsActive(suppliers, pathname, "view=all")).toBe(false);

    // The named views keep their own active state, with and without the default.
    expect(workspaceEntryIsActive(customers, pathname, "view=customers")).toBe(true);
    expect(workspaceEntryIsActive(suppliers, pathname, "view=suppliers")).toBe(true);
    expect(workspaceEntryIsActive(all, pathname, "view=suppliers")).toBe(false);
    expect(workspaceEntryIsActive(customers, pathname, "view=suppliers")).toBe(false);
  });

  it("lights exactly one directory row for every directory view", () => {
    const groups = accountingWorkspaceGroups({ permissions: of("owner"), navItems: [] });
    const directoryRows = groups
      .flatMap((group) => group.entries)
      .filter((candidate) => candidate.section === "directory");
    const pathname = partyDirectoryHref().split("?")[0];

    for (const search of ["", "view=all", "view=customers", "view=suppliers"]) {
      const lit = directoryRows.filter((row) => workspaceEntryIsActive(row, pathname, search));
      expect(lit, search || "(no query)").toHaveLength(1);
    }
    expect(
      directoryRows.filter((row) => workspaceEntryIsActive(row, pathname, "view=all"))[0].href,
    ).toBe(partyDirectoryHref("all"));
  });

  it("never lights two entries of the real menu at once", () => {
    const groups = accountingWorkspaceGroups({ permissions: of("owner"), navItems: [] });
    const entries = groups.flatMap((group) => group.entries);
    for (const current of entries) {
      const [pathname, search = ""] = current.href.split("?");
      const lit = entries.filter((candidate) =>
        workspaceEntryIsActive(candidate, pathname, search),
      );
      expect(lit.map((item) => item.href)).toEqual([current.href]);
    }
  });

  it("lights exactly one entry on every tool route too", () => {
    // The tools are not in the menu any more — the workspace row is the one
    // «you are here» that stands for them, and nothing else may light beside it.
    const groups = accountingWorkspaceGroups({ permissions: of("owner"), navItems: [] });
    const entries = groups.flatMap((group) => group.entries);
    for (const key of LEDGER_WORKSPACE_SECTION_KEYS) {
      const lit = entries.filter((candidate) =>
        workspaceEntryIsActive(candidate, accountingSectionHref(key), ""),
      );
      expect(lit.map((item) => item.href)).toEqual([
        key === "financial-accounts"
          ? "/accounting/financial-accounts?kind=bank"
          : accountingSectionHref("ledger"),
      ]);
    }
  });
});

describe("specialist trades show their dedicated workspace under operations only, with no duplicate hrefs", () => {
  const ALL_FEATURES = new Proxy({} as Record<string, boolean>, { get: () => true });
  const PRODUCT_SUBROUTE_HREFS = PRODUCT_WORKSPACE_SECTIONS.map((section) => section.href).filter(
    (href) => href !== ACCOUNTING_WORKSPACE_HREFS.products,
  );

  function realNavFor(industry: Industry) {
    const permissions = new Set(roleBasePermissions("owner"));
    const tree = accessibleNavItemsFor(industry, { settingsTabs: [] }, "owner", permissions, ALL_FEATURES);
    return flattenNav(tree);
  }

  it.each(ENABLED_INDUSTRIES)("%s has one Products list in purchasing", (industry) => {
    const groups = accountingWorkspaceGroups({ permissions: of("owner"), navItems: realNavFor(industry) });
    const purchasing = groups.find((group) => group.key === "purchasing");
    expect(purchasing?.entries.filter(({ href }) => href === ACCOUNTING_WORKSPACE_HREFS.products)).toHaveLength(1);
  });

  it.each([
    { industry: "jewelry" as const, href: "/accounting/jewelry", label: "طلا و جواهر" },
    { industry: "watch" as const, href: "/accounting/watch", label: "ساعت" },
    { industry: "automotive" as const, href: ACCOUNTING_WORKSPACE_HREFS.automotive, label: "خودرو و نمایشگاه اتومبیل" },
  ])("$industry: keeps products and specialist sub-routes in purchasing and shows $href under operations only", ({ industry, href, label }) => {
    const navItems = realNavFor(industry);
    const rawHrefs = navItems.map((item) => item.href);
    // Sanity check: the real navigation builder includes /accounting/products and
    // specialist sub-routes before accountingWorkspaceGroups filters the root link.
    expect(rawHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.products);
    expect(rawHrefs).toContain(href);
    const expectedSubroutes = PRODUCT_SUBROUTE_HREFS.filter((subHref) => rawHrefs.includes(subHref));
    expect(expectedSubroutes.length).toBeGreaterThan(0);

    const groups = accountingWorkspaceGroups({
      permissions: of("owner"),
      navItems,
      industry,
    });

    const allHrefs = groups.flatMap((group) => group.entries.map((entry) => entry.href));
    expect(new Set(allHrefs).size, "one href, one row — no duplicate sidebar links").toBe(allHrefs.length);

    const purchasing = groups.find((group) => group.key === "purchasing");
    expect(purchasing).toBeDefined();
    const purchasingHrefs = purchasing!.entries.map((entry) => entry.href);
    expect(purchasingHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.products);
    expect(purchasingHrefs).not.toContain(href);
    for (const subHref of expectedSubroutes) {
      expect(purchasingHrefs, `valid specialist sub-route ${subHref} must stay in purchasing`).toContain(subHref);
    }

    const operations = groups.find((group) => group.key === "operations");
    expect(operations).toBeDefined();
    expect(operations!.entries.map((entry) => entry.href)).toContain(href);
    expect(operations!.entries.map((entry) => entry.label)).toContain(label);
  });

  it("watch: preserves /accounting/products/prices in purchasing when the shell grants it", () => {
    const navItems = [
      ...realNavFor("watch"),
      { label: "لیست قیمت", href: accountingProductsHref("prices") },
    ];
    const groups = accountingWorkspaceGroups({
      permissions: of("owner"),
      navItems,
      industry: "watch",
    });

    const allHrefs = groups.flatMap((group) => group.entries.map((entry) => entry.href));
    expect(new Set(allHrefs).size).toBe(allHrefs.length);

    const purchasingHrefs = groups.find((group) => group.key === "purchasing")?.entries.map((entry) => entry.href) ?? [];
    expect(purchasingHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.products);
    expect(purchasingHrefs).not.toContain("/accounting/watch");
    expect(purchasingHrefs).toContain(accountingProductsHref("prices"));
    expect(groups.find((group) => group.key === "operations")?.entries.map((entry) => entry.href)).toContain(
      "/accounting/watch",
    );
  });

  it.each(["accessories", "cosmetics", "fashion_apparel"] as const)(
    "%s: keeps the shared Products entries under purchasing with unique hrefs",
    (industry) => {
      const navItems = realNavFor(industry);
      const groups = accountingWorkspaceGroups({
        permissions: of("owner"),
        navItems,
        industry,
      });

      const allHrefs = groups.flatMap((group) => group.entries.map((entry) => entry.href));
      expect(new Set(allHrefs).size).toBe(allHrefs.length);

      const purchasing = groups.find((group) => group.key === "purchasing");
      expect(purchasing).toBeDefined();
      const purchasingHrefs = purchasing!.entries.map((entry) => entry.href);
      expect(purchasingHrefs).toContain(ACCOUNTING_WORKSPACE_HREFS.products);
      expect(purchasingHrefs).toContain(accountingProductsHref("new"));
    },
  );
});
