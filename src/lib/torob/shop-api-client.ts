/**
 * Issue #894 Wave 4b — the **Shop API** client: the direction where we ask Torob.
 *
 * Every earlier client in this feature is called by Torob or by the merchant's
 * browser. This one is ours: `https://api.torob.com/shop-api/v1/`, transcribed
 * from `torob/Torob-Sync` → `shop_api.md`, and it exists for one reason — the
 * product API tells Torob what we have, and nothing tells us what Torob *did* with
 * it. `GET /shop/`, `POST /products/`, `GET /clicks/` and `GET /price-reports/`
 * are that answer.
 *
 * Three of the document's rules are load-bearing rather than decorative, and each
 * is a bug this file would otherwise have:
 *
 *   1. **5 requests per second, per shop.** The platform refreshes a shop with at
 *      least two calls and potentially one per 100 products; a burst is a 429 that
 *      looks like an outage. `createShopApiThrottle` spaces the calls, and a 429
 *      that still happens is retried with the provider's own `Retry-After` before
 *      it is reported.
 *   2. **Products use a cursor inside the `next` link.** Analytics uses page
 *      numbers instead (Torob-Sync/shop_api.md §§3.6–3.7). The
 *      link is an absolute URL Torob chooses. Following it verbatim would send our
 *      bearer token to whatever host the response names; instead this client takes
 *      **only the `cursor` parameter** out of the link and rebuilds the request
 *      against its own configured base. A provider mistake — or a hostile answer —
 *      therefore cannot redirect the credential.
 *   3. **`product_summary` is not live.** The counts are recomputed at least every
 *      two days; the document says so twice. This client returns `calculatedAt`
 *      with the numbers so no caller can present them as current, and the screen
 *      renders that date beside them.
 *
 * The client never decides *which* shop to read, never picks a credential, and
 * never writes anything: those belong to `status-service.ts`.
 */
import {
  TOROB_PRODUCT_STATUSES,
  TOROB_SHOP_STATUSES,
  type TorobObservationError,
  type TorobProductStatus,
  type TorobProductSummary,
  type TorobShopStatus,
} from "./observed-state";

/** Torob's documented base URL. Overridable so tests never reach the network. */
export const TOROB_SHOP_API_URL = "https://api.torob.com/shop-api/v1/";

/** The document's limit, per shop, across every Shop API endpoint. */
export const TOROB_SHOP_API_RATE_LIMIT = 5;

/** `page_size` default is 100; 500 is the provider's ceiling. */
export const TOROB_SHOP_API_PAGE_SIZE = 100;

/**
 * How many pages one refresh reads.
 *
 * Twenty pages is 2 000 products — more than a Bizamiz shop has today — and a
 * bound is what keeps a refresh from being an unbounded loop against a provider
 * that always answers `next`. When the bound is hit the scan reports
 * `truncated: true`, and the caller may not treat the absence of a product as
 * evidence about it.
 */
export const TOROB_SHOP_API_MAX_PAGES = 20;

/** A failure to read Torob, in the closed vocabulary the schema stores. */
export class TorobShopApiError extends Error {
  constructor(
    public readonly code: TorobObservationError,
    /** The provider's own words, for the log — never rendered to a merchant. */
    public readonly detail?: string,
  ) {
    super(code);
    this.name = "TorobShopApiError";
  }
}

export function torobShopApiBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const configured = env.TOROB_SHOP_API_BASE_URL?.trim();
  if (!configured) return TOROB_SHOP_API_URL;
  return configured.endsWith("/") ? configured : `${configured}/`;
}

/**
 * A per-shop request gate.
 *
 * `perSecond` calls, evenly spaced — not a token bucket that allows five calls in
 * one millisecond and then nothing for a second. Torob's limit is about a steady
 * stream, and even spacing is what a crawler-facing provider actually wants.
 */
export interface ShopApiThrottle {
  take(): Promise<void>;
}

export function createShopApiThrottle(options: {
  perSecond?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
} = {}): ShopApiThrottle {
  const perSecond = Math.max(1, options.perSecond ?? TOROB_SHOP_API_RATE_LIMIT);
  const interval = Math.ceil(1000 / perSecond);
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let nextAt = 0;

  return {
    async take() {
      const at = Math.max(now(), nextAt);
      nextAt = at + interval;
      const wait = at - now();
      if (wait > 0) await sleep(wait);
    },
  };
}

/** The no-op gate, for a caller that already spaces its calls (and for tests). */
export const NO_THROTTLE: ShopApiThrottle = { take: async () => {} };

export interface TorobShopApiOptions {
  /** A shop token, or the platform's generator token. Never logged. */
  token: string;
  /**
   * The shop's own domain. Sent on every request: a generator *must* send it, and
   * a shop token may — the document says it must then be the shop's own domain,
   * which is all this platform ever has.
   */
  domain: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  throttle?: ShopApiThrottle;
  /** 429 retries before giving up. */
  maxRetries?: number;
  timeoutMs?: number;
  /** For tests: how long a `Retry-After` wait is capped to. */
  maxRetryDelayMs?: number;
}

/** `GET /shop/`, as a merchant-facing shape. */
export interface TorobShopInfo {
  domain: string;
  name: string;
  shopStatus: TorobShopStatus;
  summary: TorobProductSummary;
}

/** One page of a shop, as Torob sees it. */
export interface TorobShopProduct {
  pageUnique: string;
  statuses: TorobProductStatus[];
  mainStatus: TorobProductStatus | null;
  priceToman: number | null;
  availability: boolean | null;
  errorTitle: string | null;
  torobUpdatedAt: string | null;
  pageUrl: string | null;
}

export interface TorobProductScan {
  products: TorobShopProduct[];
  pages: number;
  /** The scan stopped at `maxPages` while Torob still had a `next` page. */
  truncated: boolean;
  /**
   * Statuses Torob reported that this build does not know. Counted rather than
   * dropped silently: "Torob said something we do not understand" is information,
   * and folding it into a nearby status would be an invented fact.
   */
  unknownStatuses: number;
}

const KNOWN_STATUSES = new Set<string>(TOROB_PRODUCT_STATUSES);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Why this response is not acceptable, mapped from its status. */
function toFailure(status: number, body: unknown): TorobShopApiError {
  const row = asRecord(body);
  const detail = typeof row.detail === "string" ? row.detail : typeof row.error === "string" ? row.error : "";
  if (status === 400) return new TorobShopApiError("invalid_request", detail || "HTTP 400");
  if (status === 401) return new TorobShopApiError("unauthorized", detail);
  if (status === 403) return new TorobShopApiError("forbidden", detail);
  if (status === 404) return new TorobShopApiError("not_found", detail);
  if (status === 429) return new TorobShopApiError("rate_limited", "HTTP 429");
  return new TorobShopApiError("provider_error", `HTTP ${status}`);
}

interface CallOptions {
  method: "GET" | "POST";
  /** Path relative to the base, already carrying its query string. */
  path: string;
  body?: unknown;
  /** Analytics responses can contain personal or credential-bearing provider text. */
  analyticsRead?: boolean;
}

// One process-local gate per shop, shared by Shop API endpoints and retries.
// A small queue absorbs bursts without making a request wait indefinitely.
const shopNextRequest = new Map<string, number>();
const SHOP_REQUEST_INTERVAL = Math.ceil(1_000 / TOROB_SHOP_API_RATE_LIMIT);
function sharedShopThrottle(domain: string): ShopApiThrottle {
  return {
    async take() {
      const now = performance.now();
      if (shopNextRequest.size >= 1_024 && !shopNextRequest.has(domain)) {
        for (const [shop, nextAt] of shopNextRequest) {
          if (nextAt <= now) shopNextRequest.delete(shop);
        }
        if (shopNextRequest.size >= 1_024) throw new TorobShopApiError("rate_limited");
      }
      const at = Math.max(now, shopNextRequest.get(domain) ?? now);
      if (at - now > 2_000) throw new TorobShopApiError("rate_limited");
      shopNextRequest.set(domain, at + SHOP_REQUEST_INTERVAL);
      if (at > now) await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(at - now)));
    },
  };
}

// Bound each 500-row analytics page, including ignored fields and decoded
// bytes from compressed responses. Content-Length is only an early hint.
const MAX_ANALYTICS_BODY_BYTES = 4 * 1024 * 1024;

async function readAnalyticsText(response: Response): Promise<string> {
  if (Number(response.headers.get("content-length")) > MAX_ANALYTICS_BODY_BYTES) {
    void response.body?.cancel().catch(() => {});
    throw new TorobShopApiError("invalid_response");
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_ANALYTICS_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        throw new TorobShopApiError("invalid_response");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function call(options: TorobShopApiOptions, call_: CallOptions): Promise<unknown> {
  const token = options.token.trim();
  const domain = options.domain.trim().toLowerCase();
  // Refused before the network: a request with no credential would come back 401
  // and read like Torob's fault, and a request with no domain is one Torob cannot
  // route for a generator at all.
  if (!token) throw new TorobShopApiError("not_configured", "no token");
  if (!domain) throw new TorobShopApiError("invalid_request", "no domain");

  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const throttle = options.throttle ?? sharedShopThrottle(domain);
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const maxRetryDelayMs = Math.max(0, options.maxRetryDelayMs ?? 5_000);
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const url = `${torobShopApiBaseUrl(env)}${call_.path}`;

  for (let attempt = 0; ; attempt += 1) {
    await throttle.take();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: call_.method,
        redirect: "error",
        cache: "no-store",
        headers: {
          authorization: `Bearer ${token}`,
          ...(call_.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(call_.body === undefined ? {} : { body: JSON.stringify(call_.body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
      });
    } catch (error) {
      const timedOut = (error as { name?: string }).name === "TimeoutError";
      throw new TorobShopApiError(timedOut ? "timeout" : "provider_error", call_.analyticsRead ? undefined : String(error));
    }

    if (response.status === 429 && attempt < maxRetries) {
      // The document's own remedy: back off and retry, since the limit is per
      // second and a retry a moment later is usually fine. A `Retry-After` in
      // seconds is honoured up to a cap, so a provider asking for an hour cannot
      // park a request handler for an hour.
      const header = Number(response.headers.get("retry-after") ?? "");
      void response.body?.cancel().catch(() => {});
      // Do not retry an analytics request earlier than the provider permits.
      if (call_.analyticsRead && header * 1_000 > maxRetryDelayMs) throw new TorobShopApiError("rate_limited");
      const delay = Number.isFinite(header) && header > 0 ? Math.min(header * 1000, maxRetryDelayMs) : 250 * (attempt + 1);
      await sleep(delay);
      continue;
    }

    // The new read surfaces never need provider error bodies, even for logs.
    if (!response.ok && call_.analyticsRead) {
      void response.body?.cancel().catch(() => {});
      const { code } = toFailure(response.status, null);
      throw new TorobShopApiError(code);
    }
    let text: string;
    try {
      text = call_.analyticsRead ? await readAnalyticsText(response) : await response.text();
    } catch (error) {
      if (error instanceof TorobShopApiError) throw error;
      const timedOut = (error as { name?: string }).name === "TimeoutError";
      throw new TorobShopApiError(timedOut ? "timeout" : "provider_error");
    }
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) throw toFailure(response.status, parsed);
    if (parsed === null) throw new TorobShopApiError("invalid_response", "empty body");
    return parsed;
  }
}

/** A summary in this platform's shape, refusing anything the document does not describe. */
function toSummary(value: unknown): TorobProductSummary {
  const row = asRecord(value);
  const errors = Array.isArray(row.not_accessible_errors) ? row.not_accessible_errors : [];
  return {
    calculatedAt: isoOrNull(row.calculated_at),
    total: numberOrZero(row.total),
    available: numberOrZero(row.available),
    notAvailable: numberOrZero(row.not_available),
    notAccessible: numberOrZero(row.not_accessible),
    notActive: numberOrZero(row.not_active),
    deleted: numberOrZero(row.deleted),
    notAccessibleErrors: errors
      .map((entry) => asRecord(entry))
      .filter((entry) => typeof entry.error_title === "string")
      .map((entry) => ({ errorTitle: String(entry.error_title), count: numberOrZero(entry.count) }))
      .sort((a, b) => b.count - a.count),
  };
}

/**
 * `GET /shop/` — the shop's status on Torob and its product summary.
 *
 * The right way to check a credential: it is the cheapest call, and its answer
 * says whether the token works at all.
 */
export async function readTorobShopInfo(options: TorobShopApiOptions): Promise<TorobShopInfo> {
  const domain = options.domain.trim().toLowerCase();
  const body = asRecord(
    await call(options, { method: "GET", path: `shop/?domain=${encodeURIComponent(domain)}` }),
  );

  const status = String(body.shop_status ?? "");
  if (!(TOROB_SHOP_STATUSES as readonly string[]).includes(status)) {
    throw new TorobShopApiError("invalid_response", `unknown shop_status ${status || "(missing)"}`);
  }
  if (!body.product_summary || typeof body.product_summary !== "object") {
    throw new TorobShopApiError("invalid_response", "missing product_summary");
  }

  return {
    domain: typeof body.domain === "string" && body.domain ? body.domain : domain,
    name: typeof body.name === "string" ? body.name : "",
    shopStatus: status as TorobShopStatus,
    summary: toSummary(body.product_summary),
  };
}

/** The `cursor` out of a `next`/`previous` link, or null. Never the link itself. */
export function cursorFromLink(link: unknown): string | null {
  if (typeof link !== "string" || !link) return null;
  try {
    const url = new URL(link);
    return url.searchParams.get("cursor");
  } catch {
    return null;
  }
}

function toProduct(value: unknown): { product: TorobShopProduct; unknownStatuses: number } {
  const row = asRecord(value);
  const pageUnique = typeof row.product_id === "string" ? row.product_id : "";
  if (!pageUnique) throw new TorobShopApiError("invalid_response", "product without product_id");
  if (!Array.isArray(row.statuses)) throw new TorobShopApiError("invalid_response", "product without statuses");

  const raw = row.statuses.filter((entry): entry is string => typeof entry === "string");
  const statuses = raw.filter((entry) => KNOWN_STATUSES.has(entry)) as TorobProductStatus[];
  const price = typeof row.price === "number" && Number.isFinite(row.price) && row.price >= 0 ? row.price : null;

  return {
    product: {
      pageUnique,
      statuses,
      mainStatus: statuses[0] ?? null,
      priceToman: price,
      availability: typeof row.availability === "boolean" ? row.availability : null,
      errorTitle: typeof row.error_title === "string" && row.error_title ? row.error_title : null,
      torobUpdatedAt: isoOrNull(row.updated_at),
      pageUrl: typeof row.page_url === "string" && row.page_url ? row.page_url : null,
    },
    unknownStatuses: raw.length - statuses.length,
  };
}

/**
 * `POST /products/` — the shop's pages as Torob sees them, cursor by cursor.
 *
 * The same body goes to every page, as the document instructs. `maxPages` bounds
 * the loop; when it is reached with pages remaining the scan is `truncated`, and a
 * caller must not read a missing product as "Torob does not have it".
 */
export async function listTorobProducts(
  options: TorobShopApiOptions & {
    status?: TorobProductStatus | "no_problem";
    updatedSince?: string;
    productIds?: readonly string[];
    pageSize?: number;
    maxPages?: number;
  },
): Promise<TorobProductScan> {
  const domain = options.domain.trim().toLowerCase();
  const pageSize = Math.min(
    Math.max(1, options.pageSize ?? TOROB_SHOP_API_PAGE_SIZE),
    500,
  );
  const maxPages = Math.max(1, options.maxPages ?? TOROB_SHOP_API_MAX_PAGES);
  const filter = {
    ...(options.productIds && options.productIds.length > 0 ? { product_ids: [...options.productIds] } : {}),
    ...(options.status ? { status: options.status } : {}),
    ...(options.updatedSince ? { updated_since: options.updatedSince } : {}),
  };

  const products: TorobShopProduct[] = [];
  let unknownStatuses = 0;
  let pages = 0;
  let cursor: string | null = null;
  let truncated = false;

  for (;;) {
    if (pages >= maxPages) {
      truncated = true;
      break;
    }
    const query = new URLSearchParams({ domain, page_size: String(pageSize) });
    if (cursor) query.set("cursor", cursor);
    const body = asRecord(
      await call(options, { method: "POST", path: `products/?${query.toString()}`, body: filter }),
    );
    const results = Array.isArray(body.results) ? body.results : null;
    if (!results) throw new TorobShopApiError("invalid_response", "missing results");

    for (const entry of results) {
      const parsed = toProduct(entry);
      products.push(parsed.product);
      unknownStatuses += parsed.unknownStatuses;
    }
    pages += 1;

    // The link is never followed — only its cursor is taken (see the file header).
    cursor = cursorFromLink(body.next);
    if (!cursor) break;
  }

  return { products, pages, truncated, unknownStatuses };
}

/**
 * `POST /products/activate/` and `POST /products/deactivate/` — a page's life on
 * Torob, switched from here.
 *
 * The document's rules, and why each is enforced rather than trusted:
 *
 *   - **At most 5 000 ids per request.** A caller sends a bounded list, and an empty
 *     list is refused before the network — Torob answers 400 to it, and a 400 read
 *     as "the shop is broken" is a bad support ticket.
 *   - **The answer is per id.** `{product_id, found}` for each; a page Torob has
 *     never seen comes back `found: false`, and that is reported rather than
 *     swallowed: the merchant asked about a page that is not on Torob, which is
 *     information, not a failure.
 *   - **Deactivation is not deletion.** A deactivated page stops showing but stays
 *     known, so re-activating it works and the shop keeps its history.
 *
 * Only pages Torob already knows can be switched, so a caller passes `page_unique`
 * values — the same identity the feed publishes.
 */
export const TOROB_ACTIVATE_BATCH_LIMIT = 5_000;

export interface TorobPageToggleResult {
  /** Ids Torob acted on. */
  found: string[];
  /** Ids Torob does not know — usually a page that was never crawled. */
  missing: string[];
}

export async function setTorobPagesActive(
  options: TorobShopApiOptions & { pageUniques: readonly string[]; active: boolean },
): Promise<TorobPageToggleResult> {
  const pageUniques = [...new Set(options.pageUniques.map((id) => id.trim()).filter(Boolean))];
  if (pageUniques.length === 0) {
    throw new TorobShopApiError("invalid_request", "no page ids");
  }
  if (pageUniques.length > TOROB_ACTIVATE_BATCH_LIMIT) {
    throw new TorobShopApiError("invalid_request", "over 5000 page ids");
  }

  const domain = options.domain.trim().toLowerCase();
  const body = asRecord(
    await call(options, {
      method: "POST",
      path: `products/${options.active ? "activate" : "deactivate"}/?domain=${encodeURIComponent(domain)}`,
      body: { product_ids: pageUniques },
    }),
  );

  const results = Array.isArray(body.results) ? body.results : null;
  if (!results) throw new TorobShopApiError("invalid_response", "missing results");

  const found: string[] = [];
  const missing: string[] = [];
  for (const entry of results) {
    const row = asRecord(entry);
    const id = typeof row.product_id === "string" ? row.product_id : "";
    if (!id) throw new TorobShopApiError("invalid_response", "result without product_id");
    // Anything that is not an explicit `true` is "Torob did not act on it": an
    // absent flag must not be read as success.
    if (row.found === true) found.push(id);
    else missing.push(id);
  }
  return { found, missing };
}

// Torob-Sync/shop_api.md §§3.6–3.7. Read one numbered page, never `next` URLs.
export type TorobClickType = "normal" | "adv_click_bid" | "torobpay";
export type TorobReportFilter = "active" | "inactive";
export type TorobAnalyticsQuery = { page: number; pageSize: number } & (
  | { kind: "clicks"; date: string; clickType?: TorobClickType; isGuaranteed?: boolean }
  | { kind: "price-reports"; activeReports: TorobReportFilter }
);

function nonNegative(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TorobShopApiError("invalid_response");
  }
  return value;
}

// Local response limits, measured in JavaScript string code units.
const MAX_PRODUCT_ID_LENGTH = 256;
const MAX_PRODUCT_NAME_LENGTH = 512;
const MAX_REPORT_TYPE_LENGTH = 128;
const MAX_TIMESTAMP_LENGTH = 40;

function requiredText(value: unknown, maxLength: number): string {
  if (typeof value !== "string" || value.length > maxLength || !value.trim()) {
    throw new TorobShopApiError("invalid_response");
  }
  return value;
}

function timestamp(value: unknown): string {
  const text = requiredText(value, MAX_TIMESTAMP_LENGTH);
  const iso = isoOrNull(text);
  if (!iso || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    throw new TorobShopApiError("invalid_response");
  }
  return iso;
}

function rial(toman: unknown): number {
  return nonNegative(nonNegative(toman) * 10);
}

function clickRow(value: unknown) {
  const row = asRecord(value);
  const type = row.click_type;
  if (typeof row.new_session !== "boolean" || (type !== "normal" && type !== "adv_click_bid" && type !== "torobpay")) {
    throw new TorobShopApiError("invalid_response");
  }
  // Deliberately omit the visitor's IP and raw product URLs (including query strings).
  return {
    productId: requiredText(row.product_id, MAX_PRODUCT_ID_LENGTH),
    clickedAt: timestamp(row.clicked_at),
    newSession: row.new_session,
    clickType: type,
    clickPriceRial: rial(row.click_price),
    productPriceRial: rial(row.product_price),
    buyboxClickPriceRial: rial(row.buybox_click_price),
  };
}

function priceReportRow(value: unknown) {
  const row = asRecord(value);
  const status = row.status;
  if (typeof row.is_open !== "boolean" ||
    (status !== "received" && status !== "claimed_to_be_corrected" &&
      status !== "claimed_to_be_invalid" && status !== "invalidated_by_torob")) {
    throw new TorobShopApiError("invalid_response");
  }
  // Do not expose free-form user_descriptions or pass through undocumented fields.
  return {
    reportId: nonNegative(row.report_id),
    productId: requiredText(row.product_id, MAX_PRODUCT_ID_LENGTH),
    productName: requiredText(row.product_name, MAX_PRODUCT_NAME_LENGTH),
    reportType: requiredText(row.report_type, MAX_REPORT_TYPE_LENGTH),
    status,
    isOpen: row.is_open,
    reportCount: nonNegative(row.report_count),
    firstReportedAt: timestamp(row.first_reported_at),
    reportedAt: timestamp(row.reported_at),
    priceAtReportTimeRial: rial(row.price_at_report_time),
    currentPriceRial: rial(row.current_price),
  };
}

export async function readTorobAnalyticsPage(options: TorobShopApiOptions, query: TorobAnalyticsQuery) {
  const { page, pageSize } = query;
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
    throw new TorobShopApiError("invalid_request");
  }
  const params = new URLSearchParams({
    domain: options.domain.trim().toLowerCase(), page: String(page), page_size: String(pageSize),
  });
  if (query.kind === "clicks") {
    params.set("date", query.date);
    if (query.clickType) params.set("click_type", query.clickType);
    if (query.isGuaranteed !== undefined) params.set("is_guaranteed", String(query.isGuaranteed));
  } else {
    params.set("active_reports", query.activeReports);
  }
  const path = query.kind === "clicks" ? "clicks/" : "price-reports/";
  const body = asRecord(await call(options, { method: "GET", path: `${path}?${params}`, analyticsRead: true }));
  const count = nonNegative(body.count);
  if (!Array.isArray(body.results) || body.results.length > pageSize || body.results.length > count ||
    (page === 1 && count > 0 && body.results.length === 0)) {
    throw new TorobShopApiError("invalid_response");
  }
  const pagination = { page, pageSize, count, hasNext: page < Math.ceil(count / pageSize) };
  if (query.kind === "clicks") {
    return { ...pagination, kind: query.kind, results: body.results.map(clickRow) };
  }
  return {
    ...pagination, kind: query.kind, unansweredCount: nonNegative(body.unanswered_count),
    results: body.results.map(priceReportRow),
  };
}
