/**
 * The shared full-bleed V20 workspace shell wraps the 9 industry-guarded
 * accounting routes (`requireIndustryForPage`). Both the server shell
 * (`WorkspaceShell`) and the client chrome switch (`WorkspaceChromeSwitch`)
 * use this single predicate so SSR and client navigations agree.
 */

export interface SpecialV20RouteMeta {
  readonly path: string;
  readonly label: string;
  readonly searchPlaceholder: string;
}

export const SPECIAL_V20_ROUTES: readonly SpecialV20RouteMeta[] = [
  {
    path: "/accounting/jewelry",
    label: "طلا و جواهر",
    searchPlaceholder: "جستجو در کالاهای طلا، نرخ و منو...",
  },
  {
    path: "/accounting/watch",
    label: "ساعت",
    searchPlaceholder: "جستجو در سریال، تیکت تعمیر و منو...",
  },
  {
    path: "/accounting/automotive",
    label: "نمایشگاه خودرو",
    searchPlaceholder: "جستجو در خودروها، شاسی، رزرو و منو...",
  },
  {
    path: "/accounting/cosmetics",
    label: "آرایشی و بهداشتی",
    searchPlaceholder: "جستجو در بچ، انقضا، برند و منو...",
  },
  {
    path: "/accounting/tailoring",
    label: "خیاطی و دوخت",
    searchPlaceholder: "جستجو در سفارش خیاطی، مشتری و منو...",
  },
  {
    path: "/accounting/size-packs",
    label: "بسته‌های سایزی",
    searchPlaceholder: "جستجو در بسته‌های سایزی، بارکد و منو...",
  },
  {
    path: "/accounting/consignment",
    label: "کالای امانی",
    searchPlaceholder: "جستجو در قرارداد امانی، امانت‌گذار و منو...",
  },
  {
    path: "/accounting/production-orders",
    label: "تولید پوشاک",
    searchPlaceholder: "جستجو در سفارش تولید، فرمول ساخت و منو...",
  },
  {
    path: "/accounting/client-costs",
    label: "هزینه‌های کارفرما",
    searchPlaceholder: "جستجو در هزینه‌های کارفرما، پروژه و منو...",
  },
] as const;

const ROUTE_META_BY_PATH = new Map<string, SpecialV20RouteMeta>(
  SPECIAL_V20_ROUTES.map((route) => [route.path, route]),
);

function normalizePathname(pathname: string | null | undefined): string {
  if (!pathname) return "";
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

export function isSpecialV20Pathname(pathname: string | null | undefined): boolean {
  return ROUTE_META_BY_PATH.has(normalizePathname(pathname));
}

export function specialV20RouteMeta(pathname: string | null | undefined): SpecialV20RouteMeta | null {
  return ROUTE_META_BY_PATH.get(normalizePathname(pathname)) ?? null;
}
