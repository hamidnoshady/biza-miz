import type { ShopPublication, ShopProductRow } from "@/lib/torob/publication";
import type { TorobFeedSkipReason } from "@/lib/torob/feed";
import type { TorobV3Response } from "@/lib/torob/contract";
import type { TorobPriceReportRow } from "@/lib/torob/workspace";
import { formatPersianNumber } from "@/lib/torob/workspace";

export type PublicationResponse = ShopPublication & {
  capabilities: { feed: boolean; sent: boolean; listing: boolean };
};

export type FeedPreview = {
  status: "built" | "blocked";
  builtAt: string;
  blocked: { reason: string; message: string } | null;
  summary: {
    total: number;
    pageCount: number;
    inStock: number;
    outOfStock: number;
    skippedTotal?: number;
    skippedByReason?: { reason: TorobFeedSkipReason; count: number; copy: string }[];
  } | null;
  page: TorobV3Response | null;
  skipped: { productId: string; variantId?: string | null; name: string; url?: string | null; reason: TorobFeedSkipReason }[];
};

export type TorobWorkspaceTab = "overview" | "products" | "clicks" | "capabilities" | "insights";

export const TOROB_WORKSPACE_TABS: readonly { key: TorobWorkspaceTab; label: string }[] = [
  { key: "overview", label: "نمای کلی" },
  { key: "products", label: "محصولات ترب" },
  { key: "clicks", label: "آمار کلیک‌ها" },
  { key: "capabilities", label: "بررسی و امکانات" },
  { key: "insights", label: "بینش‌ها" },
];

export function isTorobWorkspaceTab(value: string | null): value is TorobWorkspaceTab {
  return value === "overview" || value === "products" || value === "clicks" ||
    value === "capabilities" || value === "insights";
}

export function formatToman(toman: number | null): string {
  if (toman === null) return "قیمت ثبت نشده";
  return `${formatPersianNumber(toman)} تومان`;
}

export function priceReportsByProduct(rows: readonly TorobPriceReportRow[]): Map<string, TorobPriceReportRow[]> {
  const map = new Map<string, TorobPriceReportRow[]>();
  for (const row of rows) {
    const list = map.get(row.productId);
    if (list) list.push(row);
    else map.set(row.productId, [row]);
  }
  return map;
}

export function clicksByProduct(rows: readonly { productId: string; newSession: boolean }[]): Map<
  string,
  { clicks: number; newSessionClicks: number }
> {
  const map = new Map<string, { clicks: number; newSessionClicks: number }>();
  for (const row of rows) {
    const current = map.get(row.productId) ?? { clicks: 0, newSessionClicks: 0 };
    current.clicks += 1;
    if (row.newSession) current.newSessionClicks += 1;
    map.set(row.productId, current);
  }
  return map;
}

export function productTitle(product: Pick<ShopProductRow, "name"> | null, productId: string): string {
  return product?.name || productId;
}
