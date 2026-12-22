/**
 * The complete Accounting workspace menu — what «حسابداری» actually contains.
 *
 * The problem this file exists to fix: Accounting *was* the whole ledger and
 * nothing else. Opening it dropped you straight into «فضای کار حسابداری» —
 * تراز آزمایشی، دفتر روزنامه، اسناد، اشخاص، دریافت و پرداخت — while everything
 * a business does that the ledger then records (فروش و فاکتور، خرید و انبار،
 * محصولات، گزارش‌ها، عملیات صنف) lived in a *second* main menu at
 * `/dashboard/*`. Two competing "main" navigations for one product, and the
 * one called «حسابداری» was the narrower of the two.
 *
 * So Accounting is the primary workspace, and the ledger is one ordinary
 * link inside it — «فضای کار حسابداری», no disclosure and no chevron — whose
 * landing page (`/accounting/ledger`, the `ledger` section) lists every
 * permitted ledger tool under the accountant's own divisions. Concretely:
 *
 *  - the **work areas** (sales, purchases, inventory, products, reports, the
 *    trade's own operational screens) are the business nav entries that
 *    already exist. They are *picked out of* the list the shell already built
 *    — `navItems`, with every module / role / feature / permission filter
 *    already applied — and never re-declared here. A business whose trade has
 *    no انبار has no انبار row, because the entry was never in the list.
 *  - the **ledger tools** are `LEDGER_WORKSPACE_SECTION_KEYS`: they keep their
 *    routes, gates and labels, and `LEDGER_WORKSPACE_SUBGROUPS` arranges them on
 *    the workspace page the way an accountant divides the work — دفتر، دریافتنی
 *    و پرداختنی، وجوه و هزینه، سرمایه و مالکیت، دوره و مالیات.
 *
 * Framework-free (no React, no JSX, no icons) like `accounting-nav.ts` beside
 * it, so the same composition is testable and can be read by the server nav
 * builder as well as by the client sidebar.
 */

import type { AccountingSectionKey } from "./accounting-routes";
import { ACCOUNTING_HOME, accountingSectionHref, isAccountingSectionPathname } from "./accounting-routes";
import { accountingSectionsFor, type AccountingSectionDef } from "./accounting-nav";
import { ACCOUNTING_WORKSPACE_HREFS, accountingProductsHref } from "@/lib/app-routes";
import { partyDirectoryHref } from "@/lib/party-directory";
import { catalogueAdapterFor } from "@/lib/product-workspace";
import { INDUSTRY_LABELS, isIndustry } from "@/lib/industries";
import type { Industry } from "@/lib/industries";

/** A nav entry as the composer needs it — the business nav's shape, narrowed. */
export interface WorkspaceNavEntry {
  label: string;
  href: string;
  /** Set when this entry came from a business page rather than an accounting section. */
  external?: boolean;
  /** The Accounting section this entry is, when it is one. Decides the glyph and the active rule. */
  section?: AccountingSectionKey;
  /**
   * The nav icon key, for an entry drawn from the business nav. A section entry
   * needs none: its glyph is its href's entry in the shared nav icon map.
   */
  iconKey?: string;
}

/**
 * A named block of the menu: a heading over its rows. The Accounting
 * operations group places the ledger workspace and bank-account register under
 * one heading, using the same shared row and heading styling as every group.
 */
export interface WorkspaceNavGroup {
  /** The group's own id, stable across renders. */
  key: string;
  /** The optional shared-sidebar heading above this group's links. */
  label?: string;
  /** One line under the heading, for the groups whose contents are not obvious. */
  description?: string;
  /** Every entry of the group, flat and in menu order — what a picker, a test or a bottom-nav reads. */
  entries: WorkspaceNavEntry[];
}

/** The business nav entries this menu is willing to adopt, by href, in menu order. */
interface WorkspaceSlot {
  /** The business nav href to look for. */
  href: string;
  /** Override the business nav's own label when Accounting calls it something else. */
  label?: string;
}

/**
 * Which business pages belong in which Accounting group.
 *
 * Matched on href rather than on label or module: the label is the trade's
 * word for the page («فروش و فاکتور» in a jewellery shop, «صندوق (فروش)» in a
 * café) and must stay the trade's word, while the href is the stable identity
 * of the page. A page not in this table is simply not adopted, which is how
 * «مرکز آموزش» and «پشتیبانی» stay out of a work menu without being filtered
 * by a rule that could accidentally catch something else.
 */
const WORKSPACE_GROUP_SLOTS: readonly { key: string; label: string; description?: string; slots: readonly WorkspaceSlot[] }[] = [
  {
    key: "sales",
    label: "فروش و درآمد",
    description: "فاکتورها، صندوق و مشتریان",
    slots: [
      { href: "/accounting/orders" },
      { href: ACCOUNTING_WORKSPACE_HREFS.ordersHistory },
      { href: ACCOUNTING_WORKSPACE_HREFS.pos },
      // After «صندوق (فروش)» (issue #844): the menu is what the till sells.
      { href: ACCOUNTING_WORKSPACE_HREFS.menu },
    ],
  },
  {
    key: "purchasing",
    label: "خرید و انبار",
    description: "تأمین، موجودی و کالا",
    slots: [
      { href: ACCOUNTING_WORKSPACE_HREFS.inventory },
      { href: accountingProductsHref() },
      { href: accountingProductsHref("new") },
      { href: accountingProductsHref("prices") },
      { href: accountingProductsHref("attributes") },
      { href: accountingProductsHref("barcode-templates") },
      { href: accountingProductsHref("reports") },
    ],
  },
  {
    key: "operations",
    label: "عملیات",
    description: "بخش‌های عملیاتی این صنف",
    slots: [
      { href: ACCOUNTING_WORKSPACE_HREFS.floor },
      { href: "/accounting/waiter" },
      { href: ACCOUNTING_WORKSPACE_HREFS.kitchen },
      { href: ACCOUNTING_WORKSPACE_HREFS.reservations },
      { href: ACCOUNTING_WORKSPACE_HREFS.delivery },
      { href: "/accounting/jewelry" },
      { href: "/accounting/watch" },
      // Issue #839 — a dealership's vehicles are its operations.
      { href: ACCOUNTING_WORKSPACE_HREFS.automotive },
      { href: ACCOUNTING_WORKSPACE_HREFS.cosmetics },
    ],
  },
  {
    // Issue #1128 §D. Its own group rather than a slot in «عملیات»: a
    // dealership's vehicles are what it sells, whereas an agency's operations
    // are its projects and campaigns, which live in the CRM and Workspace.
    // What is left is money spent on a client's behalf and then recharged —
    // neither a sale nor a purchase of the agency's own. The group is empty,
    // and therefore absent, for every trade but this one.
    key: "agency",
    label: "امور آژانس",
    description: "هزینه‌های کارفرما و بازدریافت آن‌ها",
    slots: [{ href: ACCOUNTING_WORKSPACE_HREFS.clientCosts }],
  },
];

/** The reports group's business entries — kept apart because it sits after the ledger. */
const REPORTS_SLOTS: readonly WorkspaceSlot[] = [
  { href: ACCOUNTING_WORKSPACE_HREFS.reports, label: "گزارش‌های کسب‌وکار" },
];

/**
 * The ledger's own tools, divided the way the accountant works.
 *
 * This is the one membership list: the «فضای کار حسابداری» page draws these
 * divisions, the ledger tool set is derived from them below, and the menu's
 * active matching reads that derived set. A tool therefore cannot be listed
 * in one place and missing from another. Each tool sits in exactly one
 * division — asserted in `accounting-workspace.test.ts`.
 *
 * Their routes, labels, icons and permissions are owned by
 * `ACCOUNTING_SECTIONS` and `accounting-routes.ts`; this file only arranges
 * them. The sidebar links to the workspace page instead of listing them.
 */
export const LEDGER_WORKSPACE_SUBGROUPS: readonly {
  key: string;
  label: string;
  keys: readonly AccountingSectionKey[];
}[] = [
  {
    key: "ledger-books",
    label: "دفتر و اسناد",
    keys: ["trial-balance", "entries", "vouchers", "manual", "recurring-vouchers", "multicurrency", "chart-of-accounts", "dimensions"],
  },
  {
    key: "ledger-receivables",
    label: "دریافتنی و پرداختنی",
    keys: ["receivables", "payables", "installments", "cheques"],
  },
  {
    key: "ledger-funds",
    label: "وجوه و هزینه",
    keys: ["receipts", "financial-accounts", "transfers", "expenses", "reconciliation", "fixed-assets", "intangible-assets"],
  },
  { key: "ledger-ownership", label: "سرمایه و مالکیت", keys: ["shareholders"] },
  { key: "ledger-periods", label: "دوره، مالیات و حقوق", keys: ["fiscal-periods", "opening-balances", "vat", "tax-invoices", "payroll"] },
];

/** Every ledger tool, in division order — derived, never a second list. */
export const LEDGER_WORKSPACE_SECTION_KEYS: readonly AccountingSectionKey[] =
  LEDGER_WORKSPACE_SUBGROUPS.flatMap((subGroup) => subGroup.keys);

export const LEDGER_WORKSPACE_GROUP_KEY = "ledger";
/**
 * Compose the Accounting app's complete menu.
 *
 * `navItems` is the business nav the shell already built and already filtered;
 * the composer only *arranges* it. A slot whose page this member cannot reach
 * is absent from that list, so it is absent here — no second gate, and no way
 * for the two to disagree.
 *
 * `industry` is used to hide the shared Products workspace for specialist trades
 * (jewelry, watch, automotive) that have their own dedicated workspaces under
 * «عملیات». Without this, flattenNav produces both the specialist parent and its
 * shared-URL children, and the hardcoded purchasing slots match both.
 */
export function accountingWorkspaceGroups({
  permissions,
  navItems,
  industry,
}: {
  /** The member's effective permissions — the same set the routes enforce. */
  permissions: ReadonlySet<string>;
  /** The business nav, flattened (parents and children alike), already gated. */
  navItems: readonly { label: string; href: string; iconKey?: string }[];
  /** The business's industry — used to suppress duplicate Products links for specialist trades. */
  industry?: Industry | null;
}): WorkspaceNavGroup[] {
  const allowed = accountingSectionsFor(permissions);
  const byKey = new Map<AccountingSectionKey, AccountingSectionDef>(
    allowed.map((section) => [section.key, section]),
  );
  const businessByHref = new Map(navItems.map((item) => [item.href, item]));

  const sectionEntry = (key: AccountingSectionKey, label?: string): WorkspaceNavEntry[] => {
    const section = byKey.get(key);
    if (!section) return [];
    return [{ label: label ?? section.label, href: accountingSectionHref(key), section: key }];
  };

  const businessEntries = (slots: readonly WorkspaceSlot[]): WorkspaceNavEntry[] =>
    slots.flatMap((slot) => {
      const item = businessByHref.get(slot.href);
      if (!item) return [];
      return [
        {
          label: slot.label ?? item.label,
          href: item.href,
          external: true,
          iconKey: item.iconKey ?? item.href,
        },
      ];
    });

  const groups: WorkspaceNavGroup[] = [];

  // 1. The main dashboard / workspace home: «میز کار» with «داشبورد حسابداری».
  // (A member without the ledger door gets «نمای کلی» instead — see the end.)
  const homeEntries = sectionEntry("dashboard", "داشبورد حسابداری");
  if (homeEntries.length > 0) {
    groups.push({
      key: "home",
      label: "میز کار",
      entries: homeEntries,
    });
  }

  // 2. The business work areas, in the order a day runs: sell, buy, operate.
  const adapter = industry ? catalogueAdapterFor(industry) : null;
  const isSpecialistTrade = adapter?.kind === "specialist";
  const specialistHref = adapter?.kind === "specialist" ? adapter.href : null;
  // Use type guard to narrow industry for INDUSTRY_LABELS lookup
  const specialistLabel = isSpecialistTrade && industry && isIndustry(industry)
    ? INDUSTRY_LABELS[industry]
    : null;

  for (const group of WORKSPACE_GROUP_SLOTS) {
    let slots = group.slots;
    // For specialist trades (jewelry, watch, automotive), replace the shared Products
    // workspace slots in the "purchasing" group with their own dedicated workspace link.
    // This shows their specialist page (طلا و جواهر / ساعت / خودرو و نمایشگاه اتومبیل)
    // in the same menu position where the shared Products link was.
    if (isSpecialistTrade && group.key === "purchasing" && specialistHref && specialistLabel) {
      const productsHrefs = new Set([
        accountingProductsHref(),
        accountingProductsHref("new"),
        accountingProductsHref("prices"),
        accountingProductsHref("attributes"),
        accountingProductsHref("barcode-templates"),
        accountingProductsHref("reports"),
      ]);
      // Filter out shared Products slots, then add the specialist's dedicated workspace
      slots = slots
        .filter((slot) => !productsHrefs.has(slot.href))
        .concat([{ href: specialistHref, label: specialistLabel }]);
    }
    const entries = businessEntries(slots);
    if (entries.length === 0) continue;
    groups.push({ key: group.key, label: group.label, description: group.description, entries });
  }

  // 3. The one people directory, with its useful views as deep links.
  const directory = sectionEntry("directory", "اشخاص");
  if (directory.length > 0) {
    groups.push({
      key: "people",
      label: "اشخاص",
      description: "مشتریان، تأمین‌کنندگان و کارکنان — یک فهرست",
      entries: [
        ...directory,
        { label: "مشتریان", href: partyDirectoryHref("customers"), section: "directory" },
        { label: "تأمین‌کنندگان", href: partyDirectoryHref("suppliers"), section: "directory" },
      ],
    });
  }

  // 4. Group the bookkeeping workspace and bank accounts beneath the same
  // «عملیات حسابداری» heading used by the other sidebar sections. These stay
  // ordinary links (no disclosure); both inherit the ledger.view section gate.
  const ledgerOperations = [
    ...sectionEntry("ledger"),
    ...sectionEntry("financial-accounts", "حساب بانکی").map((entry) => ({
      ...entry,
      href: `${entry.href}?kind=bank`,
    })),
  ];
  if (ledgerOperations.length > 0) {
    groups.push({
      key: LEDGER_WORKSPACE_GROUP_KEY,
      label: "عملیات حسابداری",
      entries: ledgerOperations,
    });
  }

  // 5. Reports — the ledger's own, then the business's.
  const reports = [
    ...sectionEntry("financial-reports", "گزارش‌های مالی"),
    ...businessEntries(REPORTS_SLOTS),
    ...sectionEntry("growth"),
  ];
  if (reports.length > 0) {
    groups.push({ key: "reports", label: "گزارش و تحلیل", entries: reports });
  }

  // 6. App settings, last. Shared business settings, technical connections,
  // billing and Website Management deliberately stay out of Accounting's menu:
  // they are reached through the platform user menu or an explicit contextual
  // link, not represented as Accounting sub-workspaces.
  const settings = sectionEntry("settings");
  if (settings.length > 0) {
    groups.push({ key: "settings", label: "تنظیمات", entries: settings });
  }

  // The app's home is not a ledger page for everyone (issue #1124): a member
  // without `ledger.view` who has anything else to open here still lands on
  // `/accounting/overview`, which renders an operational page of shortcuts
  // for them. Their menu must therefore start at that page, not at the till.
  if (homeEntries.length === 0 && groups.length > 0) {
    groups.unshift({
      key: "home",
      label: "میز کار",
      entries: [{ label: "نمای کلی", href: ACCOUNTING_HOME, section: "dashboard" }],
    });
  }

  return groups;
}

/** One heading of the workspace page, with the permitted tools under it. */
interface LedgerWorkspaceToolGroup {
  key: string;
  label: string;
  entries: WorkspaceNavEntry[];
}

/**
 * What the «فضای کار حسابداری» page lists: the ledger's tools, arranged by
 * `LEDGER_WORKSPACE_SUBGROUPS` and filtered through the *same* permission
 * helper the menu and the page gates use (`accountingSectionsFor`). The page
 * and the sidebar therefore can never disagree about who sees payroll — and
 * this function is the testable half of that promise.
 *
 * A sub-group the member's permissions empty is dropped rather than shown as
 * an empty heading.
 */
export function ledgerWorkspaceToolGroups(
  permissions: ReadonlySet<string>,
): LedgerWorkspaceToolGroup[] {
  const allowed = accountingSectionsFor(permissions);
  return LEDGER_WORKSPACE_SUBGROUPS.flatMap((subGroup) => {
    const entries = subGroup.keys.flatMap((key) => {
      const section = allowed.find((candidate) => candidate.key === key);
      return section ? [{ label: section.label, href: accountingSectionHref(key), section: key }] : [];
    });
    return entries.length > 0 ? [{ key: subGroup.key, label: subGroup.label, entries }] : [];
  });
}

/**
 * Whether this pathname is the ledger workspace or one of the tools it owns —
 * the «you are here» of the one menu row that stands for all of them.
 *
 * Deliberately *not* every Accounting page: the workspace row must light on
 * `/accounting/ledger` and the tool routes (`LEDGER_WORKSPACE_SECTION_KEYS`)
 * and stay dark on unrelated areas — sales, inventory, the directory, reports
 * and the overview (`داشبورد حسابداری`) each have their own row.
 */
export function isLedgerWorkspacePathname(pathname: string): boolean {
  return (
    isAccountingSectionPathname(pathname, "ledger") ||
    LEDGER_WORKSPACE_SECTION_KEYS.some((key) => isAccountingSectionPathname(pathname, key))
  );
}

/**
 * Is this entry the page we are on? — the ONE rule, for every menu that draws
 * these groups.
 *
 * Accounting's contextual sidebar draws `accountingWorkspaceGroups()` through
 * this one rule. Earlier copies had already drifted: separate product
 * destinations could light their parent and a filtered people directory could
 * lose its selected view. Keeping the answer beside the menu composition makes
 * those states consistent wherever the group is rendered.
 *
 * Three kinds of entry, three rules:
 *  - the ledger workspace row matches its landing page *and* the tool routes
 *    it owns (`isLedgerWorkspacePathname`) — and nothing else;
 *  - an accounting *section* matches by section key, plus the `?view=` filter
 *    so a deep link («مشتریان») is only current while that view is showing and
 *    the parent («اشخاص») owns the default list;
 *  - a bare href matches its path prefix, except for the roots that would
 *    otherwise swallow everything beneath them.
 */
export function workspaceEntryIsActive(
  entry: WorkspaceNavEntry,
  pathname: string,
  search: string,
): boolean {
  if (entry.section === "ledger") {
    // The bank-account register has its own sidebar row now, even though it
    // remains reachable from the ledger workspace's tool list.
    return isLedgerWorkspacePathname(pathname) && !isAccountingSectionPathname(pathname, "financial-accounts");
  }
  if (entry.section) {
    if (!isAccountingSectionPathname(pathname, entry.section)) return false;
    const view = new URLSearchParams(entry.href.split("?")[1] ?? "").get("view");
    const current = new URLSearchParams(search).get("view");
    // `?view=all` names the default list — the same screen as the bare
    // directory, which is why `partyDirectoryHref` omits it. A hand-edited or
    // externally built URL must therefore keep the parent row lit (issue #1554).
    if (!view) return !current || current === "all";
    return current === view;
  }

  const [base] = entry.href.split("?");

  // The products hub has sub-pages (prices, attributes, …) that are
  // their own destinations, so the hub row is exact.
  if (base === ACCOUNTING_WORKSPACE_HREFS.products) {
    return pathname === ACCOUNTING_WORKSPACE_HREFS.products;
  }
  if (base === "/dashboard") return pathname === "/dashboard";
  // The archive lives under the queue's URL prefix but is its own row: without
  // this, «سفارش‌ها» stayed lit on `/accounting/orders/history` beside it.
  if (base === ACCOUNTING_WORKSPACE_HREFS.ordersHistory) return pathname === base;
  if (base === ACCOUNTING_WORKSPACE_HREFS.orders) {
    return pathname === base || (pathname.startsWith(`${base}/`) && pathname !== ACCOUNTING_WORKSPACE_HREFS.ordersHistory);
  }
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * The shortcuts the Accounting overview offers a member who does not hold the
 * ledger door (issue #1124): the same work-area groups the sidebar draws,
 * minus the home row that points at this very page. They are arranged from the
 * already-filtered business nav, so the overview can never list a screen the
 * member's role, trade or feature set would refuse.
 */
export function accountingOverviewShortcuts(args: {
  permissions: ReadonlySet<string>;
  navItems: readonly { label: string; href: string; iconKey?: string }[];
  industry?: Industry | null;
}): WorkspaceNavGroup[] {
  return accountingWorkspaceGroups(args).filter((group) => group.key !== "home");
}
