export const RETAIL_INVENTORY_PAGE_SIZE = 50;
export const RETAIL_INVENTORY_SEARCH_LIMIT = 200;

export interface RetailInventoryPage {
  page: number;
  pageSize: number;
  pageCount: number;
  totalCount: number;
}

/** null keeps the legacy contract; undefined means an invalid opt-in. */
export function parseRetailInventoryPage(params: URLSearchParams): number | null | undefined {
  const value = params.get("page");
  if (value === null) return null;
  if (!/^[1-9][0-9]*$/.test(value)) return undefined;
  const page = Number(value);
  return Number.isSafeInteger(page) ? page : undefined;
}

export function describeRetailInventoryPage(page: number, totalCount: number): RetailInventoryPage {
  const pageCount = Math.max(1, Math.ceil(totalCount / RETAIL_INVENTORY_PAGE_SIZE));
  return { page: Math.min(page, pageCount), pageSize: RETAIL_INVENTORY_PAGE_SIZE, pageCount, totalCount };
}

export type RetailStockStatus = "all" | "low" | "out" | "ok";
export type RetailStockSort = "name" | "qty" | "status" | "unitCost" | "value";

export const RETAIL_TRACKING_LABELS: Readonly<Record<string, string>> = {
  none: "عادی",
  batch: "بچ‌محور",
  serial: "سریالی",
  weight: "وزنی",
};
