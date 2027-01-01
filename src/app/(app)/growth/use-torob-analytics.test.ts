// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";
import { latestTorobClickDate, torobPeriodDates } from "@/lib/torob/workspace";
import { useTorobAnalytics } from "./use-torob-analytics";

vi.mock("@/app/dashboard/ui", async (original) => ({
  ...(await original<typeof import("@/app/dashboard/ui")>()),
  api: vi.fn(),
}));

const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, data, aborted: false }) as never;

afterEach(() => {
  vi.clearAllMocks();
});

function clickResponse(date: string, input: { state?: "available" | "unknown" | "stale"; clicks?: number } = {}) {
  const state = input.state ?? "available";
  if (state === "unknown") {
    return { state, checkedAt: "2027-01-01T10:00:00.000Z", date, delayHours: 6, data: null, error: "not_ready" };
  }
  return {
    state,
    checkedAt: "2027-01-01T10:00:00.000Z",
    date,
    delayHours: 6,
    data: {
      kind: "clicks",
      page: 1,
      pageSize: 500,
      count: input.clicks ?? 2,
      hasNext: false,
      results: [],
      pageTotals: {
        clicks: input.clicks ?? 2,
        newSessions: 1,
        clickCostRial: 2400,
        buyboxCostRial: 0,
        topProducts: [],
      },
    },
  };
}

describe("useTorobAnalytics", () => {
  it("reads a 7-day period as sequential single-day pages and folds partial days without inventing zero", async () => {
    const endDate = latestTorobClickDate();
    const dates = torobPeriodDates(7, endDate);
    vi.mocked(api).mockImplementation(async (url) => {
      const value = String(url);
      if (value.includes("/price-reports")) {
        return ok({ state: "available", checkedAt: "2027-01-01T10:00:00.000Z", data: { kind: "price-reports", page: 1, pageSize: 500, count: 0, hasNext: false, unansweredCount: 0, results: [] } });
      }
      const date = new URL(value, "http://localhost").searchParams.get("date")!;
      if (date === dates[0]) return ok(clickResponse(date, { state: "stale", clicks: 3 }));
      if (date === dates[1]) return ok(clickResponse(date, { state: "unknown" }));
      if (date === dates[2]) return ok({ error: "provider_error" }, 503);
      return ok(clickResponse(date, { clicks: 1 }));
    });
    const { result } = renderHook(() => useTorobAnalytics({ shopId: "shop-1", period: 7, enabled: true }));
    await waitFor(() => expect(result.current.periodLoading).toBe(false), { timeout: 6000 });
    const calls = vi.mocked(api).mock.calls.filter(([url]) => String(url).includes("/clicks"));
    expect(calls).toHaveLength(7);
    expect(calls.map(([url]) => new URL(String(url), "http://localhost").searchParams.get("date"))).toEqual(dates);
    for (const [url] of calls) {
      expect(String(url)).toContain("page=1");
      expect(String(url)).toContain("page_size=500");
      expect(String(url)).toContain("/api/growth/torob/shops/shop-1/clicks");
    }
    expect(result.current.periodSummary?.state).toBe("partial");
    expect(result.current.periodSummary?.availableDays).toBe(4);
    expect(result.current.periodSummary?.staleDays).toBe(1);
    expect(result.current.periodSummary?.unknownDays).toBe(1);
    expect(result.current.periodSummary?.errorDays).toBe(1);
    expect(result.current.periodSummary?.totals).toEqual({
      clicks: 7,
      newSessions: 5,
      clickCostRial: 12000,
      buyboxCostRial: 0,
    });
    expect(result.current.periodRequestError).toBe("provider_error");
    expect(result.current.priceReports?.state).toBe("available");
    const reportCall = vi.mocked(api).mock.calls.find(([url]) => String(url).includes("/price-reports"));
    expect(String(reportCall?.[0])).toContain("active_reports=active");
  });

  it("stops the sequence on 403 and sets denied for both analytics sources", async () => {
    vi.mocked(api).mockImplementation(async (url) => {
      const value = String(url);
      if (value.includes("/price-reports")) return ok({ error: "forbidden" }, 403);
      const date = new URL(value, "http://localhost").searchParams.get("date")!;
      return ok(clickResponse(date), 403);
    });
    const { result } = renderHook(() => useTorobAnalytics({ shopId: "shop-1", period: 30, enabled: true }));
    await waitFor(() => expect(result.current.periodDenied).toBe(true));
    await waitFor(() => expect(result.current.priceReportsDenied).toBe(true));
    const callCount = vi.mocked(api).mock.calls.filter(([url]) => String(url).includes("/clicks")).length;
    expect(callCount).toBe(1);
    expect(result.current.periodSummary).toBeNull();
    expect(result.current.periodLoading).toBe(false);
    expect(result.current.priceReports).toBeNull();
    expect(result.current.priceReportsLoading).toBe(false);
  });

  it("does not burst retries after a 429 and explains the remaining days as unavailable", async () => {
    let clickCallsSeen = 0;
    vi.mocked(api).mockImplementation(async (url) => {
      const value = String(url);
      if (value.includes("/price-reports")) {
        return ok({ state: "available", checkedAt: "2027-01-01T10:00:00.000Z", data: { kind: "price-reports", page: 1, pageSize: 500, count: 0, hasNext: false, unansweredCount: 0, results: [] } });
      }
      clickCallsSeen += 1;
      if (clickCallsSeen === 1) {
        const date = new URL(value, "http://localhost").searchParams.get("date")!;
        return ok({ error: "provider_error" }, 503);
      }
      return ok({ error: "rate_limited" }, 429);
    });
    // First click request fails with 503 (an error day), second gets 429 and stops.
    const { result } = renderHook(() => useTorobAnalytics({ shopId: "shop-1", period: 7, enabled: true }));
    await waitFor(() => expect(result.current.periodLoading).toBe(false), { timeout: 6000 });
    const clickCalls = vi.mocked(api).mock.calls.filter(([url]) => String(url).includes("/clicks"));
    expect(clickCalls).toHaveLength(2);
    expect(result.current.periodRequestError).toBe("rate_limited");
    expect(result.current.periodSummary?.state).toBe("unavailable");
    expect(result.current.periodSummary?.availableDays).toBe(0);
    expect(result.current.periodSummary?.unavailableDays).toBe(6);
    expect(result.current.periodSummary?.errorDays).toBe(1);
  });

  it("makes no requests while disabled", () => {
    renderHook(() => useTorobAnalytics({ shopId: "shop-1", period: 7, enabled: false }));
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});
