import { beforeEach, describe, expect, it, vi } from "vitest";
import { readTorobClickAnalytics, readTorobPriceReports } from "./analytics-service";
import { readTorobShop, readTorobShopToken } from "./shop-service";

vi.mock("./shop-service", () => ({
  readTorobShop: vi.fn(), readTorobShopToken: vi.fn(),
  TorobShopError: class extends Error { constructor(public code: string) { super(code); } },
}));
const shop = {
  id: "shop-1", businessId: "tenant-a", domain: "merchant.example", authMode: "partner",
  authorizationState: "authorized", enabled: true,
};
const fetchImpl = vi.fn<typeof fetch>();
const scope = { businessId: shop.businessId, shopId: shop.id };
const env = { TOROB_PARTNER_TOKEN: "synthetic-partner", TOROB_SHOP_API_BASE_URL: "https://provider.test/v1/" };
const input = (query: string, now = "2026-10-02T08:00:00Z") => ({
  ...scope, fetchImpl, env, query: new URLSearchParams(query), now: new Date(now),
});
const zero = { count: 0, results: [] };
const click = {
  product_id: "sku", product_url: null, clicked_at: "2026-10-01T10:00:00+03:30", new_session: true,
  ip: "192.0.2.1", click_type: "normal", click_price: 40, product_price: 100, buybox_click_price: 5,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readTorobShop).mockResolvedValue(shop as never);
});

describe("merchant and credential isolation", () => {
  it.each([null, { ...shop, businessId: "tenant-b" }, { ...shop, id: "other" }])("hides a missing or foreign shop (%j)", async (row) => {
    vi.mocked(readTorobShop).mockResolvedValue(row as never);
    await expect(readTorobPriceReports(input(""))).rejects.toMatchObject({ code: "shop_not_found" });
    expect(readTorobShop).toHaveBeenCalledWith(scope);
    expect(readTorobShopToken).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [{ enabled: false }, "channel_disabled"], [{ authorizationState: "revoked" }, "not_authorized"],
    [{ authMode: "manual_token" }, "not_configured"], [{ authMode: "unrecognized" }, "not_configured"],
  ])("fails closed before any request: %j", async (patch, error) => {
    vi.mocked(readTorobShop).mockResolvedValue({ ...shop, ...patch } as never);
    vi.mocked(readTorobShopToken).mockResolvedValue(null);
    expect(await readTorobClickAnalytics(input("date=2026-10-01"))).toMatchObject({ state: "unavailable", error, data: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("uses only the tenant's manual token, never the configured partner fallback", async () => {
    vi.mocked(readTorobShop).mockResolvedValue({ ...shop, authMode: "manual_token" } as never);
    vi.mocked(readTorobShopToken).mockResolvedValue({ token: "own", providerShopId: null });
    fetchImpl.mockResolvedValueOnce(Response.json({ ...zero, unanswered_count: 0 }));
    const result = await readTorobPriceReports(input("active_reports=inactive&page=2&page_size=500"));
    expect(readTorobShopToken).toHaveBeenCalledWith(scope);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://provider.test/v1/price-reports/?domain=merchant.example&page=2&page_size=500&active_reports=inactive",
      expect.objectContaining({ method: "GET", headers: { authorization: "Bearer own" }, cache: "no-store", redirect: "error" }),
    );
    expect(result).toMatchObject({ state: "available", data: { count: 0, unansweredCount: 0 } });
  });
});

describe("Tehran dates and the rolling Torob delay", () => {
  it.each([
    ["2026-10-01T20:29:59Z", "2026-10-01", "stale"],
    ["2026-10-01T20:30:00Z", "2026-10-01", "stale"],
    ["2026-10-01T20:30:00Z", "2026-10-02", "unknown"],
    ["2026-10-02T02:29:59Z", "2026-10-01", "stale"],
    ["2026-10-02T02:30:00Z", "2026-10-01", "available"],
    ["2026-10-02T02:30:00Z", "2026-10-02", "unknown"],
    ["2026-10-02T02:30:01Z", "2026-10-02", "stale"],
  ])("%s / %s → %s", async (now, date, state) => {
    fetchImpl.mockResolvedValueOnce(Response.json(zero));
    const result = await readTorobClickAnalytics(input(`date=${date}`, now));
    expect(result).toMatchObject({ state, date, delayHours: 6, checkedAt: new Date(now).toISOString() });
    if (state === "unknown") {
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(result.data).toBeNull();
    } else {
      expect(result.data).toMatchObject({ count: 0, pageTotals: { clicks: 0, clickCostRial: 0 } });
    }
  });

  it("keeps filtered page costs and new sessions distinct from the whole day's count", async () => {
    fetchImpl.mockResolvedValueOnce(Response.json({ count: 8, results: [click, { ...click, new_session: false, click_price: 0, buybox_click_price: 0 }] }));
    const result = await readTorobClickAnalytics(input("date=2026-10-01&page=2&page_size=2&click_type=normal&is_guaranteed=false"));
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://provider.test/v1/clicks/?domain=merchant.example&page=2&page_size=2&date=2026-10-01&click_type=normal&is_guaranteed=false",
      expect.objectContaining({ method: "GET", headers: { authorization: "Bearer synthetic-partner" } }),
    );
    expect(readTorobShopToken).not.toHaveBeenCalled();
    expect(result.data).toMatchObject({ count: 8, hasNext: true, pageTotals: {
      clicks: 2, newSessions: 1, clickCostRial: 400, buyboxCostRial: 50, topProducts: [{ productId: "sku", clicks: 2 }],
    } });
    expect(JSON.stringify(result)).not.toMatch(/192\.0\.2\.1|synthetic-partner|product_url/);
  });

  it.each(["active_reports=all", "report_ids=1", "status=received", "page_size=0", "page=9007199254740992"])(
    "refuses undocumented report parameters or unsafe bounds: %s", async (query) => {
      await expect(readTorobPriceReports(input(query))).rejects.toMatchObject({ code: "invalid_request" });
      expect(readTorobShop).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it.each(["", "date=0000-01-01", "date=2026-02-29", "date=2026-10-03", "date=2026-1-2", "date=2026-10-01&click_type=rank",
    "date=2026-10-01&is_guaranteed=1", "date=2026-10-01&page=1&page=2", "date=2026-10-01&page_size=501",
    "date=2026-10-01&page=0", "date=2026-10-01&page=1.5", "date=2026-10-01&domain=foreign", "date=2026-10-01&cursor=1"])("rejects %s before touching credentials", async (query) => {
    await expect(readTorobClickAnalytics(input(query))).rejects.toMatchObject({ code: "invalid_request" });
    expect(readTorobShop).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("safe read failures", () => {
  it.each([403, 401, 503])("never includes upstream HTTP %i details", async (status) => {
    fetchImpl.mockResolvedValueOnce(Response.json({ detail: "synthetic-partner private" }, { status }));
    const result = await readTorobPriceReports(input(""));
    expect(result).toMatchObject({ state: "unavailable", data: null });
    expect(JSON.stringify(result)).not.toMatch(/synthetic-partner|private|merchant\.example/);
  });

  it("does not report missing totals or bad rows as zero clicks", async () => {
    for (const body of [{ results: [] }, { count: 1, results: [{}] }, { count: 1, results: [] }]) {
      fetchImpl.mockResolvedValueOnce(Response.json(body));
      expect(await readTorobClickAnalytics(input("date=2026-10-01"))).toMatchObject({
        state: "unavailable", error: "invalid_response", data: null,
      });
    }
  });
});
