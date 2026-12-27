import { describe, expect, it } from "vitest";
import type { Role } from "@/lib/auth-edge";
import type { NavItem } from "@/app/dashboard/dashboard-sidebar";
import { ENABLED_INDUSTRIES } from "./industries";
import { hasModule, type ModuleKey } from "./industry-profile";
import { ALL_PERMISSIONS, type Permission } from "./permissions";
import { ACCOUNTING_WORKSPACE_HREFS } from "./app-routes";
import { accessibleNavItemsFor } from "./tenant-navigation";

/**
 * Issue #1128 P0 — "RTL sidebar" as a contract rather than a screenshot.
 *
 * The rail is built by one pure function (`navItemsFor` → `accessibleNavItemsFor`)
 * from the industry's module set, the member's role, their permissions and the
 * business's feature flags, and every label in it is Persian. Rendering the
 * shell in a test would assert markup; asserting *this* function catches the
 * failure that actually matters — an entry for an area the trade does not have,
 * which is both a wrong sidebar and, until `auth.ts` refuses the route, a door.
 *
 * The agency case is the reason the file exists, and the sweep at the end is
 * the reason it stays useful: the same assertion runs for all twelve industries,
 * so the next trade added to `industry-profile.ts` inherits it.
 */

const OWNER: Role = "owner";
const EVERY_PERMISSION = new Set<Permission>(ALL_PERMISSIONS);

/** Every flag the rail reads, on: the sweep is about modules, not flags. */
const ALL_FEATURES: Record<string, boolean> = {
  reservations: true,
  delivery: true,
  inventory: true,
  ledger: true,
  reporting: true,
};

/**
 * What an agency actually runs: the two commercial flags on, the three features
 * its profile disables off (`industry-profile.ts` → `defaultDisabledFeatures`).
 */
const AGENCY_FEATURES: Record<string, boolean> = {
  reservations: false,
  delivery: false,
  inventory: false,
  ledger: true,
  reporting: true,
};

function navFor(
  industry: (typeof ENABLED_INDUSTRIES)[number],
  features: Record<string, boolean>,
): NavItem[] {
  return accessibleNavItemsFor(industry, { settingsTabs: [] }, OWNER, EVERY_PERMISSION, features);
}

/** Groups («محصولات») carry their entries in `children`; the rail shows both. */
function flatten(items: NavItem[]): NavItem[] {
  return items.flatMap((item) => [item, ...flatten(item.children ?? [])]);
}

describe("unified product navigation", () => {
  it.each([
    ["food_service", "menu.view", "menu.edit"],
    ["architecture_construction", "orders.view", "orders.create"],
    ["service_saas", "orders.view", "orders.create"],
    ["advertising_agency", "orders.view", "orders.create"],
  ] as const)("%s exposes only permitted list and create links", (industry, read, create) => {
    const links = (...grants: Permission[]) => accessibleNavItemsFor(
      industry, { settingsTabs: [] }, OWNER, new Set(grants), AGENCY_FEATURES,
    ).find(({ label }) => label === "محصولات")?.children?.map(({ href }) => href) ?? [];
    const add = navFor(industry, ALL_FEATURES).find(({ label }) => label === "محصولات")?.children?.find(({ href }) => href === "/accounting/products/new");
    expect(add?.label).toBe(industry === "food_service" ? "افزودن محصول" : "افزودن الگوی خدمت");
    expect(links(create)).toEqual([]);
    expect(links(read)).toEqual([ACCOUNTING_WORKSPACE_HREFS.products]);
    expect(links(read, create)).toEqual(["/accounting/products/new", ACCOUNTING_WORKSPACE_HREFS.products]);
  });

  it.each(ENABLED_INDUSTRIES)("%s exposes a Products group with one canonical list link", (industry) => {
    const products = navFor(industry, ALL_FEATURES).filter(({ label }) => label === "محصولات");
    expect(products).toHaveLength(1);
    expect(products[0].children?.filter(({ href }) => href === ACCOUNTING_WORKSPACE_HREFS.products)).toHaveLength(1);
  });
});

function modulesOf(items: NavItem[]): Set<ModuleKey> {
  return new Set(flatten(items).map((item) => item.module));
}

function labelsOf(items: NavItem[]): string[] {
  return flatten(items).map((item) => item.label);
}

describe("the tenant rail of an advertising agency (#1128)", () => {
  const items = navFor("advertising_agency", AGENCY_FEATURES);
  const modules = modulesOf(items);

  /**
   * Words that belong to a shop or a café, not to an agency (§ non-goals).
   * «سفارش» is deliberately not here: the shared orders queue and its archive
   * are the platform's sale-document readers, and the agency needs them for
   * the same reason every trade does (they are gated by `orders.view`, not by
   * the `orders` module, which the agency still does not have).
   */
  const RETAIL_WORDS = ["منو", "صندوق", "میز", "آشپزخانه", "انبار", "کالا", "رزرو", "پیک"];

  /**
   * The shift-orders report tab, named so its provenance stays explicit: it
   * comes from `REPORTS_TABS` (`reports-nav.ts`), whose entries are gated by a
   * *report capability* and deliberately carry no industry axis. It is not an
   * industry-profile noun and it is not one of the shared orders readers this
   * test now allows.
   */
  const REPORTS_TAB = "سفارش‌های شیفت";

  it("shows an entry only for a module the trade has", () => {
    expect(items.length).toBeGreaterThan(0);
    for (const item of flatten(items)) {
      expect(hasModule("advertising_agency", item.module), `${item.label} (${item.module})`).toBe(
        true,
      );
    }
  });

  it("has no till, no orders board, no menu, no floor and no warehouse", () => {
    // The areas §"Explicit non-goals" rules out, by module: an agency sells
    // work, so none of these exists in its profile and none may appear here.
    // `pos` is deliberately not in this list — see the invoice-screen test.
    for (const module of [
      "orders",
      "menu",
      "tables",
      "waiter",
      "kitchen",
      "reservations",
      "delivery",
      "stock",
      "inventory",
    ] as const) {
      expect(modules.has(module), module).toBe(false);
    }
  });

  it("reaches the invoice screen under the trade's own word and the shared orders readers", () => {
    // Issue #1128 §D made visible, plus the all-trades orders rule: the
    // agency's one selling surface is the invoice screen, labelled with its
    // own noun, and it reads the same orders queue/archive every trade does.
    const selling = flatten(items).filter((item) => item.module === "pos");
    expect(selling.map((item) => [item.label, item.href])).toEqual([
      ["سفارش‌ها", "/accounting/orders"],
      ["تاریخچه سفارش‌ها", ACCOUNTING_WORKSPACE_HREFS.ordersHistory],
      ["صورتحساب و دریافت", ACCOUNTING_WORKSPACE_HREFS.pos],
    ]);
    // The café's own modules stay out: no menu, no floor, no warehouse.
    expect(modules.has("orders")).toBe(false);
  });

  it("names nothing in the vocabulary of a shop or a café", () => {
    // The labels are the RTL surface an owner reads. The agency's own nouns are
    // «صورتحساب» and «خدمات تبلیغاتی» (industry-profile.ts), so a rail entry
    // saying «منو» or «کالا» would be a copy bug even if the module were right.
    const labels = labelsOf(items).join(" ");
    for (const word of RETAIL_WORDS) {
      expect(labels, word).not.toContain(word);
    }
  });

  it("keeps the shift-orders report tab, which is shared and not a profile noun", () => {
    expect(labelsOf(items)).toContain(REPORTS_TAB);
    expect(hasModule("advertising_agency", "reports")).toBe(true);
  });

  it("reaches all four tenant apps", () => {
    // Accounting (ledger), CRM (customers), Growth (loyalty) and Website
    // Management (website) — the four apps `apps.ts` allows, each through its
    // own module. My Workspace is deliberately not here: the shell is not a
    // gated module (industry-profile.ts), so it has no rail entry to assert.
    for (const module of ["ledger", "customers", "loyalty", "website"] as const) {
      expect(modules.has(module), module).toBe(true);
    }
  });

  it("keeps the shared areas every trade has", () => {
    for (const module of ["media", "reports", "settings"] as const) {
      expect(modules.has(module), module).toBe(true);
    }
  });
});

describe("the rail of every enabled industry", () => {
  it("never offers an area the industry's profile does not have", () => {
    for (const industry of ENABLED_INDUSTRIES) {
      for (const item of flatten(navFor(industry, ALL_FEATURES))) {
        expect(
          hasModule(industry, item.module),
          `${industry}: ${item.label} (${item.module})`,
        ).toBe(true);
      }
    }
  });

  it("gives every trade a ledger, customers and settings", () => {
    // The three areas no profile may lack: money, people and configuration.
    for (const industry of ENABLED_INDUSTRIES) {
      const modules = modulesOf(navFor(industry, ALL_FEATURES));
      for (const module of ["ledger", "customers", "settings"] as const) {
        expect(modules.has(module), `${industry}: ${module}`).toBe(true);
      }
    }
  });
});
