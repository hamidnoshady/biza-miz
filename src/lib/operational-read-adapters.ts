import { isRetailCatalogueIndustry, type Industry } from "./industries";

/**
 * ESH-249 / #1674 — the adapter vocabulary shared by the operational catalogue
 * and stock read services and their tenant MCP tools.
 *
 * Each adapter names the exact data model it reads. Nothing here guesses across
 * models: a trade with no covered adapter gets an explicit `unsupported`
 * answer with a code, never an empty list that looks like "no stock".
 */
export type OperationalAdapter =
  | "retail-variants"
  | "watch"
  | "jewelry"
  | "food-service"
  | "automotive"
  | "unsupported";

export function operationalAdapterForIndustry(
  industry: Industry | null | undefined,
): OperationalAdapter {
  if (!industry) return "unsupported";
  if (industry === "food_service") return "food-service";
  if (industry === "watch") return "watch";
  if (industry === "jewelry") return "jewelry";
  if (industry === "automotive") return "automotive";
  if (isRetailCatalogueIndustry(industry)) return "retail-variants";
  return "unsupported";
}

export function unsupportedAdapterAnswer(
  adapter: OperationalAdapter,
  operation: string,
): {
  supported: false;
  adapter: OperationalAdapter;
  code: string;
  message: string;
} {
  const code = adapter === "automotive" ? "adapter_not_covered" : "no_sellable_catalogue";
  const message =
    adapter === "automotive"
      ? "کاتالوگ و موجودی خودرو در این نسخه از ابزارهای عملیاتی پوشش داده نشده است؛ خودروها از مدیر خودرویی و فروش سریالی خودشان خوانده می‌شوند."
      : "این صنف کاتالوگ فروشنی ندارد؛ خواندن کاتالوگ یا موجودی عملیاتی برای آن تعریف نشده است.";
  return { supported: false, adapter, code: `${code}:${operation}`, message };
}

/** Requested pagination, clamped once so every adapter agrees on the bounds. */
export function parsePaging(
  limitValue: unknown,
  offsetValue: unknown,
  defaultLimit = 25,
  maxLimit = 100,
): { limit: number; offset: number } {
  const rawLimit = typeof limitValue === "number" && Number.isFinite(limitValue) ? Math.trunc(limitValue) : defaultLimit;
  const rawOffset = typeof offsetValue === "number" && Number.isFinite(offsetValue) ? Math.trunc(offsetValue) : 0;
  return {
    limit: Math.min(maxLimit, Math.max(1, rawLimit)),
    offset: Math.max(0, rawOffset),
  };
}

export interface Page<T> {
  limit: number;
  offset: number;
  total: number;
  returned: number;
  hasMore: boolean;
  nextOffset: number | null;
  rows: T[];
}

export function paginate<T>(rows: T[], limit: number, offset: number): Page<T> {
  const slice = rows.slice(offset, offset + limit);
  const nextOffset = offset + slice.length < rows.length ? offset + slice.length : null;
  return {
    limit,
    offset,
    total: rows.length,
    returned: slice.length,
    hasMore: nextOffset !== null,
    nextOffset,
    rows: slice,
  };
}

export function readSearchArg(args: Record<string, unknown>): string {
  const value = args.query ?? args.q ?? args.search;
  return typeof value === "string" ? value.trim().slice(0, 120) : "";
}

export type StatusFilter = "active" | "inactive" | "all";

export function readStatusArg(args: Record<string, unknown>): StatusFilter {
  return args.status === "inactive" || args.status === "all" ? args.status : "active";
}
