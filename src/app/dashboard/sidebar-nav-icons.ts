/**
 * One glyph per navigation href.
 *
 * Split out of `dashboard-sidebar.tsx` for the same reason
 * `sidebar-nav-styles.ts` was: an app's own nav component has to draw the
 * business pages it adopts (the Accounting workspace lists فاکتورها، انبار،
 * محصولات beside its ledger sections), and importing the shell that imports
 * the app would close a cycle. Two icon maps over one set of pages is how the
 * same page ends up with two faces.
 *
 * Keyed by href, because that is the stable identity of a page — the label is
 * the trade's word for it and changes per industry.
 */
import {
  ArmchairIcon,
  BarChart3Icon,
  BookOpenIcon,
  CalculatorIcon,
  CalendarDaysIcon,
  ChefHatIcon,
  CircleIcon,
  ClipboardListIcon,
  ContactIcon,
  GemIcon,
  GlobeIcon,
  HandshakeIcon,
  HistoryIcon,
  ImageIcon,
  LayoutDashboardIcon,
  LifeBuoyIcon,
  PackageIcon,
  PlugIcon,
  ScissorsIcon,
  SettingsIcon,
  ShoppingCartIcon,
  SparklesIcon,
  TrendingUpIcon,
  TruckIcon,
  UsersIcon,
  WalletIcon,
  WatchIcon,
  CarIcon,
  FactoryIcon,
  type LucideIcon,
} from "lucide-react";
import {
  ACCOUNTING_SECTION_KEYS,
  accountingSectionHref,
} from "@/app/(app)/accounting/accounting-routes";
import { ACCOUNTING_SECTION_ICONS } from "@/app/(app)/accounting/accounting-icons";

import { CRM_NAV_ITEMS } from "@/app/(app)/crm/crm-nav";
import { crmSectionHref } from "@/app/(app)/crm/crm-routes";
import { GROWTH_NAV_ITEMS } from "@/app/(app)/growth/growth-nav";
import { growthSectionHref } from "@/app/(app)/growth/growth-routes";

/**
 * Every Accounting section, by its canonical href, wears the glyph its section
 * is drawn with (`ACCOUNTING_SECTION_ICONS`). Derived rather than listed, so a
 * section cannot exist in the menu and be missing its face here — which is how
 * the bottom bar and its pin picker drew «فضای کار حسابداری» and every ledger
 * tool as the generic circle while the sidebar drew them correctly.
 */
const ACCOUNTING_SECTION_NAV_ICONS: Record<string, LucideIcon> = Object.fromEntries(
  ACCOUNTING_SECTION_KEYS.map((key) => [accountingSectionHref(key), ACCOUNTING_SECTION_ICONS[key]]),
);

const BUSINESS_NAV_ICONS: Record<string, LucideIcon> = {
  "/dashboard": LayoutDashboardIcon,
  "/accounting/orders": ClipboardListIcon,
  "/accounting/orders/history": HistoryIcon,
  // Business work areas now sit under the primary Accounting workspace. The
  // retired dashboard URLs are redirect-only and intentionally have no icon
  // entries, so a new menu item cannot accidentally reintroduce one.
  "/accounting/pos": ShoppingCartIcon,
  "/accounting/menu": ClipboardListIcon,
  "/crm/directory": UsersIcon,
  "/accounting/floor": ArmchairIcon,
  "/accounting/waiter": ArmchairIcon,
  "/accounting/kitchen": ChefHatIcon,
  "/accounting/reservations": CalendarDaysIcon,
  "/accounting/delivery": TruckIcon,
  "/accounting/inventory": PackageIcon,
  // The products workspace group's icon (nav entries derive theirs from href;
  // the group has none, so it names this key via `iconKey`).
  "/accounting/products": PackageIcon,
  "/accounting/jewelry": GemIcon,
  "/accounting/watch": WatchIcon,
  // Issue #839 — the automotive manager.
  "/accounting/automotive": CarIcon,
  // Issue #1128 §D — the agency's reimbursable-cost register. A wallet, not a
  // receipt: the point of the screen is that this is the client's money the
  // agency is holding, not its own expense.
  "/accounting/client-costs": WalletIcon,
  // The Accounting app's own home (`/accounting`); the old
  // `/dashboard/ledger` address still forwards into it in middleware, so
  // nothing keys on the retired URL any more.
  "/accounting": CalculatorIcon,
  "/settings/connections": PlugIcon,
  // Migration 0149 — the media library.
  "/media": ImageIcon,
  "/accounting/reports": BarChart3Icon,
  "/accounting/cosmetics": SparklesIcon,
  // GH #1567 6A — the fashion trade's alteration / made-to-measure desk.
  "/accounting/tailoring": ScissorsIcon,
  "/accounting/production-orders": FactoryIcon,
  "/accounting/size-packs": PackageIcon,
  "/accounting/consignment": HandshakeIcon,
  "/settings/billing": WalletIcon,
  "/settings": SettingsIcon,
  // Phase 36b — the Growth & Marketing app's home; the trend glyph the
  // workspace rail already uses for «رشد و بازاریابی».
  "/growth": TrendingUpIcon,
  "/growth/overview": TrendingUpIcon,
  // Phase 36 — the CRM app's home. `/crm/directory` keeps the plain
  // people glyph above; this is the app that now owns that record.
  "/crm": ContactIcon,
  "/crm/overview": ContactIcon,
  // «مدیریت وب‌سایت» — one app for both website systems (the Eshobe CMS site
  // builder and the WordPress/WooCommerce manager, each its own section).
  "/websites": GlobeIcon,
  "/websites/overview": GlobeIcon,
  // Migration 0130 — the support desk.
  "/support": LifeBuoyIcon,
  // Migration 0131 — the in-product knowledge base («مرکز آموزش»).
  "/knowledge": BookOpenIcon,
};

/**
 * The other apps' section glyphs, derived from each app's own menu table.
 * The V18 rail draws their sections too, so an entry must not lose the glyph
 * its app already gave it when the shell took over the slot.
 */
const CRM_NAV_ICONS: Record<string, LucideIcon> = Object.fromEntries(
  CRM_NAV_ITEMS.map((item) => [crmSectionHref(item.key), item.icon]),
);
const GROWTH_NAV_ICONS: Record<string, LucideIcon> = Object.fromEntries(
  GROWTH_NAV_ITEMS.map((item) => [growthSectionHref(item.key), item.icon]),
);
/**
 * The one href → glyph map every navigation surface reads. Accounting's own
 * pages come from their section definition; everything else is listed above or
 * derived from the owning app's menu.
 */
export const NAV_ICONS: Record<string, LucideIcon> = {
  ...ACCOUNTING_SECTION_NAV_ICONS,
  ...CRM_NAV_ICONS,
  ...GROWTH_NAV_ICONS,
  ...BUSINESS_NAV_ICONS,
};

/**
 * The glyph for one menu entry. An explicit `iconKey` names another entry's
 * mapping (the products group has no href of its own and borrows one); otherwise
 * the entry's own href, query string dropped, is the key. An unmapped entry gets
 * the generic circle rather than nothing.
 */
export function navIconFor(href: string, iconKey?: string): LucideIcon {
  return NAV_ICONS[iconKey ?? href.split("?")[0]] ?? CircleIcon;
}
