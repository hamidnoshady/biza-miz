/**
 * Issue #894 Wave 4b — the Shop API client, against a scripted Torob.
 *
 * The rules worth a test are the ones where a mistake is invisible in production:
 * a request without a credential, a pagination link followed to another host, a
 * `429` treated as an outage, a `page_size` above the provider's ceiling, a status
 * list quietly rewritten into a status Torob never sent. Every case below scripts
 * the response and asserts on the request that produced it.
 */
import { describe, expect, it, vi } from "vitest";
import {
  TOROB_ACTIVATE_BATCH_LIMIT,
  TOROB_SHOP_API_PAGE_SIZE,
  TorobShopApiError,
  createShopApiThrottle,
  cursorFromLink,
  listTorobProducts,
  readTorobAnalyticsPage,
  readTorobShopInfo,
  setTorobPagesActive,
  torobShopApiBaseUrl,
} from "./shop-api-client";

const BASE = "https://torob.test/shop-api/v1/";
const env = { TOROB_SHOP_API_BASE_URL: BASE } as Record<string, string | undefined>;

function json(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

/** A fetch that answers the queued responses in order and records its calls. */
function scripted(...responses: (Response | (() => Response))[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return typeof next === "function" ? next() : next;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const shopBody = {
  domain: "shop.alpha.example",
  name: "فروشگاه نمونه",
  shop_status: "active",
  product_summary: {
    calculated_at: "2026-10-07T13:00:00Z",
    total: 900,
    available: 600,
    not_available: 100,
    not_accessible: 100,
    not_active: 50,
    deleted: 50,
    not_accessible_errors: [
      { error_title: "404:download_http_status_error", count: 70 },
      { error_title: "500:timeout", count: 30 },
    ],
  },
};

const product = (id: string, statuses: string[] = []) => ({
  product_id: id,
  page_url: `https://shop.alpha.example/product/${id}`,
  statuses,
  price: 1_250_000,
  availability: statuses.includes("page_not_available") ? false : true,
  error_title: "",
  updated_at: "2026-10-07T08:15:30.120000+00:00",
});

describe("the base URL", () => {
  it("defaults to Torob's documented endpoint", () => {
    expect(torobShopApiBaseUrl({})).toBe("https://api.torob.com/shop-api/v1/");
  });

  it("accepts an override, with or without its trailing slash", () => {
    expect(torobShopApiBaseUrl({ TOROB_SHOP_API_BASE_URL: "https://x.test/shop-api/v1" })).toBe(
      "https://x.test/shop-api/v1/",
    );
  });
});

describe("#1754 numbered analytics pages", () => {
  const query = { kind: "price-reports", activeReports: "active", page: 1, pageSize: 1 } as const;
  const report = {
    report_id: 17, product_id: "sku", product_name: "fixture", report_type: "price_change_after_order",
    status: "received", is_open: true, report_count: 2, first_reported_at: "2026-09-10T09:00:00Z",
    reported_at: "2026-09-11T09:00:00Z", price_at_report_time: 120, current_price: 130,
    product_url: "https://example.test/?private", user_descriptions: ["private text"],
  };
  const page = { count: 2, unanswered_count: 1, results: [report], next: "https://evil.test/?token=private" };
  const options = { token: "synthetic", domain: "A.Example", env };

  it("retries a rate limit through the same gate, without following links or exposing descriptions", async () => {
    const { fetchImpl, calls } = scripted(json({}, { status: 429, headers: { "retry-after": "0.001" } }), json(page));
    const throttle = { take: vi.fn(async () => {}) };
    const result = await readTorobAnalyticsPage({ ...options, fetchImpl, throttle }, query);
    expect(throttle.take).toHaveBeenCalledTimes(2);
    expect(calls.map((entry) => entry.init.method)).toEqual(["GET", "GET"]);
    expect(calls.every(({ url }) => url === `${BASE}price-reports/?domain=a.example&page=1&page_size=1&active_reports=active`)).toBe(true);
    expect(result).toMatchObject({ count: 2, unansweredCount: 1, hasNext: true, results: [{
      reportId: 17, productId: "sku", isOpen: true, reportCount: 2, status: "received",
      priceAtReportTimeRial: 1200, currentPriceRial: 1300,
    }] });
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("shares slots across both reads for one shop without blocking another shop", async () => {
    vi.useFakeTimers();
    try {
      const { fetchImpl, calls } = scripted(json(page), json(page), json({ count: 0, results: [] }));
      const local = { ...options, domain: "shared.test", fetchImpl };
      const requests = Promise.all([
        readTorobAnalyticsPage(local, query),
        readTorobAnalyticsPage(local, { kind: "clicks", page: 1, pageSize: 1, date: "2026-10-01" }),
        readTorobAnalyticsPage({ ...local, domain: "other.test" }, query),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(2);
      expect(calls[1].url).toContain("other.test");
      await vi.advanceTimersByTimeAsync(200);
      await requests;
      expect(calls[2].url).toContain("clicks/?domain=shared.test");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry early when the requested backoff exceeds the endpoint budget", async () => {
    const { fetchImpl, calls } = scripted(json({}, { status: 429, headers: { "retry-after": "60" } }));
    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query)).rejects.toMatchObject({ code: "rate_limited" });
    expect(calls).toHaveLength(1);
  });

  it("does not return credentials or upstream errors on exhaustion, refusal or network failure", async () => {
    for (const [status, code] of [[429, "rate_limited"], [401, "unauthorized"], [403, "forbidden"]] as const) {
      const { fetchImpl } = scripted(json({ detail: "synthetic private" }, { status }));
      await expect(readTorobAnalyticsPage({ ...options, fetchImpl, maxRetries: 0 }, query))
        .rejects.toMatchObject({ code, detail: undefined });
    }
    const { fetchImpl } = scripted(() => { throw new Error("synthetic private"); });
    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query))
      .rejects.toMatchObject({ code: "provider_error", detail: undefined });
  });

  const bodyLimit = 4 * 1024 * 1024;

  it.each([undefined, "1"])("caps streamed bytes and cancels with Content-Length %s", async (length) => {
    const encoder = new TextEncoder();
    const cancel = vi.fn();
    const chunks = [encoder.encode(" ".repeat(bodyLimit / 2)), encoder.encode(" ".repeat(bodyLimit / 2 + 1)), encoder.encode(JSON.stringify(page))];
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    });
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    const { fetchImpl } = scripted(new Response(body, { headers: length ? { "content-length": length } : {} }));

    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query))
      .rejects.toMatchObject({ code: "invalid_response", detail: undefined });
    expect(pull).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it("cancels an oversized declared body without reading it", async () => {
    const pull = vi.fn();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    const { fetchImpl } = scripted(new Response(body, { headers: { "content-length": String(bodyLimit + 1) } }));

    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query))
      .rejects.toMatchObject({ code: "invalid_response", detail: undefined });
    expect(pull).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("accepts exactly the byte cap and decodes a split UTF-8 character", async () => {
    const name = "ک".repeat(512);
    const bytes = new TextEncoder().encode(JSON.stringify({ ...page, results: [{ ...report, product_name: name }] }));
    const split = bytes.indexOf(0xda) + 1; // First byte of ک (U+06A9).
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.enqueue(new Uint8Array(bodyLimit - bytes.byteLength).fill(0x20));
      controller.close();
    } });
    const { fetchImpl } = scripted(new Response(body));

    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query))
      .resolves.toMatchObject({ results: [{ productName: name }] });
  });

  it.each([
    { product_id: "x".repeat(257) },
    { product_name: "x".repeat(513) },
    { report_type: "x".repeat(129) },
    { reported_at: `2026-09-11T09:00:00.${"0".repeat(23)}Z` },
  ])("rejects any report field above its limit without exposing its value", async (fields) => {
    const { fetchImpl } = scripted(json({ ...page, results: [{ ...report, ...fields }] }));
    await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query))
      .rejects.toMatchObject({ code: "invalid_response", detail: undefined });
  });

  it.each([{ ...page, unanswered_count: undefined }, { ...page, results: [{ ...report, status: "unknown" }] },
    { ...page, results: [{ ...report, current_price: -1 }] }, { ...page, results: [report, report] }])(
    "rejects malformed or oversized reports rather than inventing answers", async (body) => {
      const { fetchImpl } = scripted(json(body));
      await expect(readTorobAnalyticsPage({ ...options, fetchImpl }, query)).rejects.toMatchObject({ code: "invalid_response" });
    },
  );
});

describe("GET /shop/", () => {
  it("authenticates with the bearer token and names the shop by domain", async () => {
    const { fetchImpl, calls } = scripted(json(shopBody));
    const info = await readTorobShopInfo({ token: "secret-token", domain: "Shop.Alpha.Example", env, fetchImpl });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}shop/?domain=shop.alpha.example`);
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer secret-token");
    // Never in the URL: a token in a query string ends up in every access log.
    expect(calls[0].url).not.toContain("secret-token");

    expect(info.shopStatus).toBe("active");
    expect(info.summary).toMatchObject({ total: 900, available: 600, notAvailable: 100, notAccessible: 100 });
    expect(info.summary.calculatedAt).toBe("2026-10-07T13:00:00.000Z");
    // Largest first, as the panel lists them.
    expect(info.summary.notAccessibleErrors.map((entry) => entry.count)).toEqual([70, 30]);
  });

  it("refuses before the network when there is no credential", async () => {
    const { fetchImpl, calls } = scripted();
    await expect(readTorobShopInfo({ token: "  ", domain: "a.example", env, fetchImpl })).rejects.toMatchObject({
      code: "not_configured",
    });
    expect(calls).toHaveLength(0);
  });

  it("refuses before the network when there is no domain", async () => {
    const { fetchImpl, calls } = scripted();
    await expect(readTorobShopInfo({ token: "t", domain: "", env, fetchImpl })).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [400, "invalid_request"],
    [500, "provider_error"],
    [503, "provider_error"],
  ])("maps HTTP %i to %s", async (status, code) => {
    const { fetchImpl } = scripted(json({ detail: "no" }, { status }));
    await expect(readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl })).rejects.toMatchObject({
      code,
    });
  });

  it("refuses a shop_status outside the documented four", async () => {
    const { fetchImpl } = scripted(json({ ...shopBody, shop_status: "on_fire" }));
    await expect(readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl })).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("refuses a body without a product summary instead of inventing zeros", async () => {
    const { fetchImpl } = scripted(json({ domain: "a.example", shop_status: "active" }));
    await expect(readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl })).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("retries a 429 and honours the provider's Retry-After", async () => {
    const { fetchImpl, calls } = scripted(
      json({}, { status: 429, headers: { "retry-after": "1" } }),
      json(shopBody),
    );
    const info = await readTorobShopInfo({
      token: "t",
      domain: "a.example",
      env,
      fetchImpl,
      maxRetryDelayMs: 5,
    });
    expect(calls).toHaveLength(2);
    expect(info.shopStatus).toBe("active");
  });

  it("gives up as rate_limited once the retries are spent", async () => {
    const throttle = { take: vi.fn(async () => {}) };
    const { fetchImpl, calls } = scripted(
      json({}, { status: 429 }),
      json({}, { status: 429 }),
      json({}, { status: 429 }),
    );
    await expect(
      readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl, maxRetries: 2, throttle }),
    ).rejects.toMatchObject({ code: "rate_limited" });
    // One attempt plus the two retries — and every attempt went through the gate.
    expect(calls).toHaveLength(3);
    expect(throttle.take).toHaveBeenCalledTimes(3);
  });

  it("maps a timeout to its own code rather than a generic failure", async () => {
    const fetchImpl = vi.fn(async () => {
      const error = new Error("aborted");
      error.name = "TimeoutError";
      throw error;
    }) as unknown as typeof fetch;
    await expect(readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl })).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("reports an unreadable body as invalid_response, not as success", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch;
    const error = await readTorobShopInfo({ token: "t", domain: "a.example", env, fetchImpl }).catch((e) => e);
    expect(error).toBeInstanceOf(TorobShopApiError);
    expect(error.code).toBe("invalid_response");
  });
});

describe("POST /products/", () => {
  it("paginates by cursor and sends the same body to every page", async () => {
    const { fetchImpl, calls } = scripted(
      json({
        previous: null,
        next: `${BASE}products/?cursor=cD0xMjM0NQ%3D%3D&domain=a.example&page_size=100`,
        results: [product("p1"), product("p2")],
      }),
      json({ previous: null, next: null, results: [product("p3")] }),
    );

    const scan = await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl, status: "page_not_available" });

    expect(scan.products.map((row) => row.pageUnique)).toEqual(["p1", "p2", "p3"]);
    expect(scan.pages).toBe(2);
    expect(scan.truncated).toBe(false);
    expect(calls[0].url).toBe(`${BASE}products/?domain=a.example&page_size=${TOROB_SHOP_API_PAGE_SIZE}`);
    expect(calls[1].url).toContain("cursor=cD0xMjM0NQ%3D%3D");
    // The same filter body on both pages, as the document requires.
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ status: "page_not_available" });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ status: "page_not_available" });
    expect(calls[0].init.method).toBe("POST");
  });

  it("never follows a `next` link to another host — only its cursor", async () => {
    const { fetchImpl, calls } = scripted(
      json({ next: "https://evil.example/steal?cursor=abc123", results: [product("p1")] }),
      json({ next: null, results: [] }),
    );
    await listTorobProducts({ token: "secret", domain: "a.example", env, fetchImpl });
    expect(calls[1].url.startsWith(BASE)).toBe(true);
    expect(calls[1].url).toContain("cursor=abc123");
    expect(calls.some((call) => call.url.includes("evil.example"))).toBe(false);
  });

  it("stops at the page bound and says the scan was truncated", async () => {
    const { fetchImpl, calls } = scripted(
      json({ next: `${BASE}products/?cursor=a`, results: [product("p1")] }),
      json({ next: `${BASE}products/?cursor=b`, results: [product("p2")] }),
      json({ next: `${BASE}products/?cursor=c`, results: [product("p3")] }),
    );
    const scan = await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl, maxPages: 2 });
    expect(calls).toHaveLength(2);
    expect(scan.truncated).toBe(true);
    expect(scan.products).toHaveLength(2);
  });

  it("clamps page_size to the provider's 500 ceiling", async () => {
    const { fetchImpl, calls } = scripted(json({ next: null, results: [] }));
    await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl, pageSize: 5_000 });
    expect(calls[0].url).toContain("page_size=500");
  });

  it("keeps Torob's own status order and takes the main status from the first", async () => {
    const { fetchImpl } = scripted(
      json({
        next: null,
        results: [product("p1", ["page_not_active", "price_not_valid"])],
      }),
    );
    const scan = await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl });
    expect(scan.products[0].statuses).toEqual(["page_not_active", "price_not_valid"]);
    expect(scan.products[0].mainStatus).toBe("page_not_active");
    expect(scan.products[0].availability).toBe(true);
  });

  it("counts a status this build does not know instead of folding it into a neighbour", async () => {
    const { fetchImpl } = scripted(
      json({ next: null, results: [product("p1", ["page_price_outlier", "page_not_available"])] }),
    );
    const scan = await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl });
    expect(scan.unknownStatuses).toBe(1);
    expect(scan.products[0].statuses).toEqual(["page_not_available"]);
    expect(scan.products[0].mainStatus).toBe("page_not_available");
  });

  it("refuses a product without an id", async () => {
    const { fetchImpl } = scripted(json({ next: null, results: [{ statuses: [] }] }));
    await expect(
      listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("refuses a page with no results array", async () => {
    const { fetchImpl } = scripted(json({ next: null }));
    await expect(
      listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("sends product_ids only when it was asked for a bounded lookup", async () => {
    const { fetchImpl, calls } = scripted(json({ next: null, results: [] }));
    await listTorobProducts({ token: "t", domain: "a.example", env, fetchImpl, productIds: ["p1", "p2"] });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ product_ids: ["p1", "p2"] });
  });
});

describe("POST /products/activate|deactivate/", () => {
  it("sends the ids to the endpoint its direction names, and never follows anything", async () => {
    const { fetchImpl, calls } = scripted(json({ results: [{ product_id: "p1", found: true }] }));
    const result = await setTorobPagesActive({
      token: "t",
      domain: "Shop.Alpha.Example",
      pageUniques: ["p1"],
      active: true,
      env,
      fetchImpl,
    });

    expect(result).toEqual({ found: ["p1"], missing: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0].init.method).toBe("POST");
    // The domain goes in the query, folded to lower case, so two spellings of one
    // host cannot address two shops.
    expect(calls[0].url).toBe(`${BASE}products/activate/?domain=shop.alpha.example`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ product_ids: ["p1"] });

    const off = scripted(json({ results: [] }));
    await setTorobPagesActive({
      token: "t",
      domain: "a.example",
      pageUniques: ["p1"],
      active: false,
      env,
      fetchImpl: off.fetchImpl,
    });
    expect(off.calls[0].url).toBe(`${BASE}products/deactivate/?domain=a.example`);
  });

  it("treats anything but found === true as a page Torob did not act on", async () => {
    // Torob answers per id. A missing flag, a `false`, and an id we did not send
    // must not be counted as success — the merchant is told which ones were not.
    const { fetchImpl } = scripted(
      json({
        results: [
          { product_id: "p1", found: true },
          { product_id: "p2", found: false },
          { product_id: "p3" },
        ],
      }),
    );
    const result = await setTorobPagesActive({
      token: "t",
      domain: "a.example",
      pageUniques: ["p1", "p2", "p3"],
      active: false,
      env,
      fetchImpl,
    });
    expect(result.found).toEqual(["p1"]);
    expect(result.missing).toEqual(["p2", "p3"]);
  });

  it("dedupes ids and refuses an empty list without a request", async () => {
    const { fetchImpl, calls } = scripted(json({ results: [] }));
    await setTorobPagesActive({
      token: "t",
      domain: "a.example",
      pageUniques: [" p1 ", "p1", ""],
      active: true,
      env,
      fetchImpl,
    });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ product_ids: ["p1"] });

    const none = scripted();
    await expect(
      setTorobPagesActive({ token: "t", domain: "a.example", pageUniques: [], active: true, env, fetchImpl: none.fetchImpl }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(none.calls).toHaveLength(0);
  });

  it("refuses a batch above the provider's ceiling and reports a body without results", async () => {
    const tooMany = Array.from({ length: TOROB_ACTIVATE_BATCH_LIMIT + 1 }, (_, index) => `p${index}`);
    const none = scripted();
    await expect(
      setTorobPagesActive({ token: "t", domain: "a.example", pageUniques: tooMany, active: true, env, fetchImpl: none.fetchImpl }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(none.calls).toHaveLength(0);

    await expect(
      setTorobPagesActive({ token: "t", domain: "a.example", pageUniques: ["p1"], active: true, env, fetchImpl: scripted(json({})).fetchImpl }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });
});

describe("cursorFromLink", () => {
  it("takes the cursor out of an absolute link", () => {
    expect(cursorFromLink(`${BASE}products/?cursor=abc&domain=a.example`)).toBe("abc");
  });

  it("answers null for anything that is not a usable link", () => {
    expect(cursorFromLink(null)).toBeNull();
    expect(cursorFromLink("not a url")).toBeNull();
    expect(cursorFromLink(`${BASE}products/?domain=a.example`)).toBeNull();
  });
});

describe("the per-shop rate gate", () => {
  it("spaces calls evenly instead of firing a burst", async () => {
    let clock = 0;
    const slept: number[] = [];
    const throttle = createShopApiThrottle({
      perSecond: 5,
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
    });

    await throttle.take();
    await throttle.take();
    await throttle.take();

    // The first call waits for nothing; the next two are a fifth of a second apart.
    expect(slept).toEqual([200, 200]);
  });

  it("does not wait when real time already passed the slot", async () => {
    let clock = 0;
    const slept: number[] = [];
    const throttle = createShopApiThrottle({
      perSecond: 1,
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
    });
    await throttle.take();
    clock += 5_000; // a slow provider, not a fast client
    await throttle.take();
    expect(slept).toEqual([]);
  });
});
