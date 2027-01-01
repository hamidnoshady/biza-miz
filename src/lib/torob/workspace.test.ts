import { describe, expect, it } from "vitest";
import {
  TOROB_CAPABILITY_PHASES,
  TOROB_PRODUCT_EVIDENCE_FILTERS,
  addIsoDays,
  buildTorobInsights,
  filterProductEvidence,
  formatRial,
  isTorobClickPeriod,
  latestTorobClickDate,
  matchesProductEvidence,
  productEvidenceFor,
  summarizeTorobPeriod,
  torobAnalyticsErrorCopy,
  torobPeriodDates,
  torobPeriodDayCopy,
  torobPeriodStateCopy,
  type TorobClickPageData,
  type TorobClickResponse,
  type TorobPriceReportResponse,
  type TorobProductEvidence,
} from "./workspace";

function day(
  date: string,
  state: TorobClickResponse["state"],
  input?: { clicks?: number; sessions?: number; cost?: number; buybox?: number; hasNext?: boolean; rows?: TorobClickPageData["results"] },
): { date: string; state: TorobClickResponse["state"]; response: TorobClickResponse | null; errorCode?: string } {
  if (state === "error" || state === "unavailable" || state === "unknown") {
    return {
      date,
      state,
      response: state === "error"
        ? null
        : {
            state,
            checkedAt: "2027-01-01T00:00:00.000Z",
            date,
            data: null,
            error: "not_ready",
          },
      ...(state === "error" ? { errorCode: "timeout" } : {}),
    };
  }
  const clicks = input?.clicks ?? 0;
  return {
    date,
    state,
    response: {
      state,
      checkedAt: "2027-01-01T00:00:00.000Z",
      date,
      delayHours: 6,
      data: {
        kind: "clicks",
        page: 1,
        pageSize: 500,
        count: clicks,
        hasNext: input?.hasNext ?? false,
        results: input?.rows ?? [],
        pageTotals: {
          clicks,
          newSessions: input?.sessions ?? 0,
          clickCostRial: input?.cost ?? 0,
          buyboxCostRial: input?.buybox ?? 0,
          topProducts: [],
        },
      },
    },
  };
}

function clickRow(productId: string, clickedAt: string, newSession = false): TorobClickPageData["results"][number] {
  return {
    productId,
    clickedAt,
    newSession,
    clickType: "normal",
    clickPriceRial: 1200,
    productPriceRial: 500000,
    buyboxClickPriceRial: 0,
  };
}

describe("torob workspace click period", () => {
  it("ends the readable period on the last Tehran day before the 6-hour cutoff", () => {
    expect(latestTorobClickDate(new Date("2027-01-01T09:00:00.000Z"))).toBe("2027-01-01");
    expect(latestTorobClickDate(new Date("2027-01-01T02:00:00.000Z"))).toBe("2026-12-31");
    expect(latestTorobClickDate(new Date("2027-01-01T02:30:00.000Z"))).toBe("2027-01-01");
    expect(torobPeriodDates(7, "2027-01-01")).toHaveLength(7);
    expect(torobPeriodDates(7, "2027-01-01")[6]).toBe("2026-12-26");
    expect(torobPeriodDates(30, "2027-01-01")).toHaveLength(30);
    expect(addIsoDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(isTorobClickPeriod(7)).toBe(true);
    expect(isTorobClickPeriod(14)).toBe(false);
  });

  it("keeps a loaded zero distinct from a missing or failed day", () => {
    const days = torobPeriodDates(7, "2027-01-01").map((date) => day(date, "available", { clicks: 0 }));
    const summary = summarizeTorobPeriod({ period: 7, endDate: "2027-01-01", days });
    expect(summary.state).toBe("available");
    expect(summary.complete).toBe(true);
    expect(summary.availableDays).toBe(7);
    expect(summary.totals).toEqual({ clicks: 0, newSessions: 0, clickCostRial: 0, buyboxCostRial: 0 });
    expect(torobPeriodStateCopy(summary)).toEqual({ label: "پوشش کامل بازه", tone: "positive" });
  });

  it("marks the current delayed day stale instead of pretending it is complete", () => {
    const days = torobPeriodDates(7, "2027-01-01").map((date) =>
      day(date, date === "2027-01-01" ? "stale" : "available", { clicks: 2, sessions: 1 }),
    );
    const summary = summarizeTorobPeriod({ period: 7, endDate: "2027-01-01", days });
    expect(summary.state).toBe("stale");
    expect(summary.complete).toBe(false);
    expect(summary.staleDays).toBe(1);
    expect(summary.totals?.clicks).toBe(14);
    expect(torobPeriodStateCopy(summary).tone).toBe("warn");
  });

  it("folds only usable days and never counts an unknown or failed day as zero", () => {
    const dates = torobPeriodDates(7, "2027-01-01");
    const days = dates.map((date, index) => {
      if (index === 0) return day(date, "stale", { clicks: 3, sessions: 1, cost: 300, buybox: 30 });
      if (index === 1 || index === 2) return day(date, "available", { clicks: 2, sessions: 1, cost: 200 });
      if (index === 3) return day(date, "unknown");
      if (index === 4) return day(date, "unavailable");
      return day(date, "error");
    });
    const summary = summarizeTorobPeriod({ period: 7, endDate: "2027-01-01", days });
    expect(summary.state).toBe("partial");
    expect(summary.availableDays).toBe(2);
    expect(summary.staleDays).toBe(1);
    expect(summary.unknownDays).toBe(1);
    expect(summary.unavailableDays).toBe(1);
    expect(summary.errorDays).toBe(2);
    expect(summary.totals).toEqual({ clicks: 7, newSessions: 3, clickCostRial: 700, buyboxCostRial: 30 });
    expect(summary.errorCode).toBe("timeout");
    expect(summary.complete).toBe(false);
  });

  it("reports all-unknown, all-unavailable and all-error periods with no totals", () => {
    const dates = torobPeriodDates(7, "2027-01-01");
    const unknown = summarizeTorobPeriod({ period: 7, endDate: "2027-01-01", days: dates.map((date) => day(date, "unknown")) });
    expect(unknown.state).toBe("unknown");
    expect(unknown.totals).toBeNull();
    expect(unknown.complete).toBe(false);
    expect(torobPeriodStateCopy(unknown).tone).toBe("neutral");

    const unavailable = summarizeTorobPeriod({
      period: 7,
      endDate: "2027-01-01",
      days: dates.map((date) => ({ ...day(date, "unavailable"), errorCode: "not_authorized" })),
    });
    expect(unavailable.state).toBe("unavailable");
    expect(unavailable.totals).toBeNull();
    expect(unavailable.errorCode).toBe("not_authorized");

    const errored = summarizeTorobPeriod({
      period: 7,
      endDate: "2027-01-01",
      days: dates.map((date) => day(date, "error")),
    });
    expect(errored.state).toBe("error");
    expect(errored.totals).toBeNull();
    expect(errored.errorDays).toBe(7);
  });

  it("sorts rows newest first, ranks clicks by product and flags truncated days", () => {
    const dates = torobPeriodDates(7, "2027-01-01");
    const days = dates.map((date, index) => {
      if (index === 0) {
        return day(date, "stale", {
          clicks: 1,
          hasNext: true,
          rows: [clickRow("p1", "2027-01-01T08:00:00.000Z", true)],
        });
      }
      if (index === 1) {
        return day(date, "available", {
          clicks: 2,
          rows: [clickRow("p2", "2026-12-31T09:00:00.000Z"), clickRow("p1", "2026-12-31T10:00:00.000Z", true)],
        });
      }
      return day(date, "available", { clicks: 0 });
    });
    const summary = summarizeTorobPeriod({ period: 7, endDate: "2027-01-01", days });
    expect(summary.rows.map((row) => row.clickedAt)).toEqual([
      "2027-01-01T08:00:00.000Z",
      "2026-12-31T10:00:00.000Z",
      "2026-12-31T09:00:00.000Z",
    ]);
    expect(summary.topProducts).toEqual([
      { productId: "p1", clicks: 2 },
      { productId: "p2", clicks: 1 },
    ]);
    expect(summary.truncatedDays).toBe(1);
  });

  it("maps provider errors to merchant copy and day states to tones", () => {
    expect(torobAnalyticsErrorCopy("channel_disabled")).toContain("خاموش");
    expect(torobAnalyticsErrorCopy("unknown_code")).toBe("این گزارش از ترب در دسترس نیست.");
    expect(torobAnalyticsErrorCopy(undefined)).toBe("این گزارش از ترب در دسترس نیست.");
    expect(torobPeriodDayCopy(day("2027-01-01", "available")).tone).toBe("positive");
    expect(torobPeriodDayCopy(day("2027-01-01", "stale")).tone).toBe("warn");
    expect(torobPeriodDayCopy(day("2027-01-01", "unknown")).tone).toBe("neutral");
    expect(torobPeriodDayCopy(day("2027-01-01", "unavailable")).tone).toBe("danger");
    expect(torobPeriodDayCopy(day("2027-01-01", "error")).tone).toBe("danger");
    expect(formatRial(1234567)).toContain("ریال");
  });
});

function evidence(overrides: Partial<TorobProductEvidence> = {}): TorobProductEvidence {
  return {
    productId: "p1",
    clickCount: 0,
    newSessionClicks: 0,
    priceReports: [],
    torobStatusLabel: null,
    state: "none",
    label: "شواهد کافی نیست",
    tone: "neutral",
    offerPosition: "unavailable",
    offerPositionReason: "unavailable",
    ...overrides,
  };
}

describe("torob product evidence", () => {
  it("derives evidence state only from verified fields and never invents an offer position", () => {
    const withStatus = productEvidenceFor(
      { id: "p1", torobStatus: "page_not_available" },
      { clicksByProduct: new Map(), reportsByProduct: new Map(), torobStatusLabel: () => "ناموجود در ترب" },
    );
    expect(withStatus.state).toBe("torob_status");
    expect(withStatus.torobStatusLabel).toBe("ناموجود در ترب");
    expect(withStatus.offerPosition).toBe("unavailable");
    expect(withStatus.offerPositionReason).toContain("حدس");

    const report = {
      reportId: 1,
      productId: "p2",
      productName: "Product",
      reportType: "price",
      status: "received" as const,
      isOpen: true,
      reportCount: 1,
      firstReportedAt: "2027-01-01T00:00:00.000Z",
      reportedAt: "2027-01-01T00:00:00.000Z",
      priceAtReportTimeRial: 1000,
      currentPriceRial: 2000,
    };
    const withReport = productEvidenceFor(
      { id: "p2", torobStatus: null },
      { clicksByProduct: new Map(), reportsByProduct: new Map([["p2", [report]]]) },
    );
    expect(withReport.state).toBe("price_report");
    expect(withReport.priceReports).toHaveLength(1);

    const withClicks = productEvidenceFor(
      { id: "p3", torobStatus: null },
      { clicksByProduct: new Map([["p3", { clicks: 4, newSessionClicks: 2 }]]), reportsByProduct: new Map() },
    );
    expect(withClicks.state).toBe("click_only");
    expect(withClicks.clickCount).toBe(4);
    expect(withClicks.newSessionClicks).toBe(2);
  });

  it("keeps every filter option meaningful and matches without hiding rows", () => {
    const rows = [
      { product: { id: "a" }, ev: evidence({ productId: "a", state: "torob_status" }) },
      { product: { id: "b" }, ev: evidence({ productId: "b", state: "price_report", priceReports: [{ reportId: 1 } as never] }) },
      { product: { id: "c" }, ev: evidence({ productId: "c", state: "click_only", clickCount: 2 }) },
      { product: { id: "d" }, ev: evidence({ productId: "d", state: "none" }) },
    ];
    const byId = new Map(rows.map((row) => [row.product.id, row.ev]));
    expect(TOROB_PRODUCT_EVIDENCE_FILTERS.map((option) => option.key)).toEqual([
      "all",
      "reported",
      "price_report",
      "no_evidence",
    ]);
    expect(filterProductEvidence(rows, "all", (id) => byId.get(id)!).map((row) => row.product.id)).toEqual(["a", "b", "c", "d"]);
    expect(filterProductEvidence(rows, "reported", (id) => byId.get(id)!).map((row) => row.product.id)).toEqual(["a", "c"]);
    expect(filterProductEvidence(rows, "price_report", (id) => byId.get(id)!).map((row) => row.product.id)).toEqual(["b"]);
    expect(filterProductEvidence(rows, "no_evidence", (id) => byId.get(id)!).map((row) => row.product.id)).toEqual(["d"]);
    expect(matchesProductEvidence(byId.get("a")!, "no_evidence")).toBe(false);
  });
});

describe("torob capabilities and insights", () => {
  it("keeps the three approved phases and marks every unverified capability unsupported with no source", () => {
    expect(TOROB_CAPABILITY_PHASES.map((phase) => phase.key)).toEqual(["catalog", "matching", "commerce"]);
    const cards = TOROB_CAPABILITY_PHASES.flatMap((phase) => phase.cards);
    const keys = cards.map((card) => card.key);
    expect(keys).toEqual([
      "authenticity",
      "needs-review",
      "removed",
      "matching-queue",
      "matching-history",
      "matching-reports",
      "matching-rules",
      "torob-filters",
      "matching-guide",
      "orders",
      "special-clicks",
      "search-ads",
      "banner",
      "special-rows",
      "special-offers",
    ]);
    for (const card of cards.filter((item) => item.support === "unsupported")) {
      expect(card.source).toBeNull();
      expect(card.actionFilter).toBeUndefined();
      expect(card.summary).not.toMatch(/\b0\b/);
    }
    expect(cards.find((card) => card.key === "needs-review")?.actionFilter).toBe("reported");
  });

  const availablePeriod = summarizeTorobPeriod({
    period: 7,
    endDate: "2027-01-01",
    days: torobPeriodDates(7, "2027-01-01").map((date, index) =>
      day(date, "available", {
        clicks: index + 1,
        sessions: 1,
        rows: [clickRow("p1", `2026-12-${String(25 + index).padStart(2, "0")}T10:00:00.000Z`)],
      }),
    ),
  });

  const priceReports: TorobPriceReportResponse = {
    state: "available",
    checkedAt: "2027-01-01T10:00:00.000Z",
    data: {
      kind: "price-reports",
      page: 1,
      pageSize: 500,
      count: 2,
      hasNext: false,
      unansweredCount: 1,
      results: [],
    },
  };

  it("builds read-only insights only from verified sources and cites the source and check time", () => {
    const report = buildTorobInsights({
      shopId: "shop 1",
      period: availablePeriod,
      priceReports,
      observation: {
        observedAt: "2027-01-01T09:00:00.000Z",
        shopStatusLabel: "فعال در ترب",
        total: 12,
        withProblem: 3,
      },
    });
    expect(report.state).toBe("available");
    expect(report.facts.map((fact) => fact.key)).toEqual(["clicks-period", "top-product", "price-reports", "observation"]);
    for (const fact of report.facts) {
      expect(fact.source).toBeTruthy();
      expect(fact.href).toContain("/growth/torob/shop%201");
      expect(fact.actionLabel).toBeTruthy();
    }
    const clicks = report.facts.find((fact) => fact.key === "clicks-period")!;
    expect(clicks.checkedAt).toBe("2027-01-01T00:00:00.000Z");
    expect(clicks.stale).toBe(false);
    expect(clicks.href).toContain("tab=clicks");
    expect(report.facts.find((fact) => fact.key === "top-product")!.href).toContain("product=p1");
    expect(report.facts.find((fact) => fact.key === "price-reports")!.href).toContain("evidence=price_report");
    expect(report.unavailable.join(" ")).toContain("جایگاه مشاهده‌شده");
    expect(report.unavailable.join(" ")).toContain("امتیاز فروشگاه");
    expect(report.unavailable.join(" ")).toContain("مدل بیرونی");
    expect(report.hypotheses.length).toBeGreaterThan(0);
    expect(report.note).toContain("فقط‌خواندنی");
  });

  it("marks stale click facts and fails closed when permission is denied", () => {
    const stalePeriod = summarizeTorobPeriod({
      period: 7,
      endDate: "2027-01-01",
      days: torobPeriodDates(7, "2027-01-01").map((date, index) =>
        day(date, index === 0 ? "stale" : "available", { clicks: 1 }),
      ),
    });
    const stale = buildTorobInsights({ shopId: "s", period: stalePeriod, priceReports: null, observation: null });
    expect(stale.facts.find((fact) => fact.key === "clicks-period")?.stale).toBe(true);

    const denied = buildTorobInsights({ shopId: "s", period: availablePeriod, priceReports, observation: null, denied: true });
    expect(denied.state).toBe("unavailable");
    expect(denied.facts).toEqual([]);
    expect(denied.note).toContain("مجوز");
  });

  it("returns an explicit empty insight when no source answered", () => {
    const emptyPeriod = summarizeTorobPeriod({
      period: 7,
      endDate: "2027-01-01",
      days: torobPeriodDates(7, "2027-01-01").map((date) => day(date, "unknown")),
    });
    const report = buildTorobInsights({
      shopId: "s",
      period: emptyPeriod,
      priceReports: { state: "unavailable", checkedAt: "2027-01-01T00:00:00.000Z", data: null, error: "provider_error" },
      observation: null,
    });
    expect(report.state).toBe("empty");
    expect(report.facts).toEqual([]);
    expect(report.note).toContain("هنوز دادهٔ تأییدشده‌ای");
  });
});
