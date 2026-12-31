/** #1754: explicit, read-only Shop API requests. No snapshot or attribution writes. */
import { isoDateInTimeZone, isValidIsoDate } from "../jalali";
import { readTorobShop, readTorobShopToken, TorobShopError } from "./shop-service";
import { torobPartnerToken } from "./shop-generator";
import {
  readTorobAnalyticsPage,
  TorobShopApiError,
  type TorobAnalyticsQuery,
  type TorobShopApiOptions,
} from "./shop-api-client";

interface AnalyticsInput {
  businessId: string;
  shopId: string;
  query: URLSearchParams;
  now?: Date;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

const CLICK_DELAY_HOURS = 6;

function invalid(): never {
  throw new TorobShopApiError("invalid_request");
}

function positiveInt(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) invalid();
  return Number(value);
}

/** No client-selected domain, tenant, cursor, outgoing URL or answer parameters. */
function parseQuery(kind: TorobAnalyticsQuery["kind"], query: URLSearchParams, now: Date): TorobAnalyticsQuery {
  const allowed = new Set(["page", "page_size", ...(kind === "clicks"
    ? ["date", "click_type", "is_guaranteed"] : ["active_reports"])]);
  const seen = new Set<string>();
  for (const key of query.keys()) {
    if (!allowed.has(key) || seen.has(key)) invalid();
    seen.add(key);
  }
  const page = positiveInt(query.get("page"), 1);
  const pageSize = positiveInt(query.get("page_size"), 50);
  if (pageSize > 500) invalid();
  if (kind === "price-reports") {
    const activeReports = query.get("active_reports") ?? "active";
    if (activeReports !== "active" && activeReports !== "inactive") invalid();
    return { kind, page, pageSize, activeReports };
  }

  const date = query.get("date");
  const today = isoDateInTimeZone(now);
  if (!isValidIsoDate(date) || date !== date.trim() || !today || date > today) invalid();
  const clickType = query.get("click_type");
  if (clickType !== null && clickType !== "normal" && clickType !== "adv_click_bid" && clickType !== "torobpay") invalid();
  const guaranteed = query.get("is_guaranteed");
  if (guaranteed !== null && guaranteed !== "true" && guaranteed !== "false") invalid();
  return {
    kind, page, pageSize, date,
    ...(clickType !== null ? { clickType } : {}),
    ...(guaranteed !== null ? { isGuaranteed: guaranteed === "true" } : {}),
  };
}

/** Summary is for this page only. Torob's count, not the row count, spans pages. */
function summarizePage(clicks: Extract<Awaited<ReturnType<typeof readTorobAnalyticsPage>>, { kind: "clicks" }>["results"]) {
  const products = new Map<string, number>();
  let newSessions = 0;
  let clickCostRial = 0;
  let buyboxCostRial = 0;
  for (const click of clicks) {
    products.set(click.productId, (products.get(click.productId) ?? 0) + 1);
    if (click.newSession) newSessions++;
    clickCostRial += click.clickPriceRial;
    buyboxCostRial += click.buyboxClickPriceRial;
  }
  if (!Number.isSafeInteger(clickCostRial) || !Number.isSafeInteger(buyboxCostRial)) {
    throw new TorobShopApiError("invalid_response");
  }
  const topProducts = Array.from(products, ([productId, clicks]) => ({ productId, clicks }))
    .sort((a, b) => b.clicks - a.clicks).slice(0, 10);
  return { clicks: clicks.length, newSessions, clickCostRial, buyboxCostRial, topProducts };
}

async function readAnalytics(input: AnalyticsInput, kind: TorobAnalyticsQuery["kind"]) {
  const now = input.now ?? new Date();
  const query = parseQuery(kind, input.query, now);
  const scope = { businessId: input.businessId, shopId: input.shopId };
  const shop = await readTorobShop(scope);
  if (!shop || shop.businessId !== scope.businessId || shop.id !== scope.shopId) throw new TorobShopError("shop_not_found");
  const checkedAt = now.toISOString();
  const unavailable = (error: TorobShopApiError["code"]) => ({ state: "unavailable" as const, checkedAt, error, data: null });
  if (shop.authorizationState !== "authorized") return unavailable("not_authorized");
  if (!shop.enabled) return unavailable("channel_disabled");

  const env = input.env ?? process.env;
  // In particular, never upgrade an unreadable manual token to the platform token.
  const token = shop.authMode === "manual_token" ? (await readTorobShopToken(scope))?.token.trim()
    : shop.authMode === "partner" ? torobPartnerToken(env) : null;
  if (!token) return unavailable("not_configured");
  const options: TorobShopApiOptions = { token, domain: shop.domain, env, fetchImpl: input.fetchImpl };

  // 00:00–06:00 Tehran: today's zero would only mean no time is observable yet.
  // This also catches yesterday's still-incomplete tail just after local midnight.
  const cutoff = now.getTime() - CLICK_DELAY_HOURS * 3_600_000;
  const delay = { delayHours: CLICK_DELAY_HOURS, excludedSince: new Date(cutoff).toISOString() };
  if (query.kind === "clicks" && query.date > isoDateInTimeZone(new Date(cutoff - 1))!) {
    return { state: "unknown" as const, checkedAt, date: query.date, ...delay, data: null };
  }
  try {
    const data = await readTorobAnalyticsPage(options, query);
    if (data.kind === "clicks" && query.kind === "clicks") {
      const stale = query.date === isoDateInTimeZone(new Date(cutoff));
      return {
        state: stale ? "stale" as const : "available" as const,
        checkedAt, date: query.date, ...delay,
        data: { ...data, pageTotals: summarizePage(data.results) },
      };
    }
    return { state: "available" as const, checkedAt, data };
  } catch (error) {
    // No raw provider body, network exception, token, or URL crosses the boundary.
    return unavailable(error instanceof TorobShopApiError ? error.code : "provider_error");
  }
}

export function readTorobClickAnalytics(input: AnalyticsInput) {
  return readAnalytics(input, "clicks");
}

export function readTorobPriceReports(input: AnalyticsInput) {
  return readAnalytics(input, "price-reports");
}
