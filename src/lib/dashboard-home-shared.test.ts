import { describe, expect, it } from "vitest";
import { isoDateToJalali, jalaliToIsoDate } from "./jalali";
import {
  dashboardDateSeries,
  dashboardPeriodWindow,
  emptyScope,
  isDashboardPeriod,
  isDashboardScope,
} from "./dashboard-home-shared";

describe("dashboardPeriodWindow", () => {
  it("uses the business date itself for «today»", () => {
    expect(dashboardPeriodWindow("2026-12-03", "today")).toEqual({
      from: "2026-12-03",
      to: "2026-12-03",
      label: "امروز",
      days: 1,
    });
  });

  it("uses seven inclusive days for the weekly window", () => {
    expect(dashboardPeriodWindow("2026-12-03", "week")).toEqual({
      from: "2026-11-27",
      to: "2026-12-03",
      label: "۷ روز اخیر",
      days: 7,
    });
  });

  it("starts «this month» on the first day of the current Shamsi month, never a Gregorian one", () => {
    const jalali = isoDateToJalali("2026-12-03");
    expect(jalali).not.toBeNull();
    const expectedFrom = jalaliToIsoDate(jalali!.jy, jalali!.jm, 1);
    const window = dashboardPeriodWindow("2026-12-03", "month");
    expect(window.from).toBe(expectedFrom);
    expect(window.to).toBe("2026-12-03");
    expect(window.days).toBeGreaterThan(1);
  });

  it("does not produce an invalid range from a malformed date", () => {
    const window = dashboardPeriodWindow("not-a-date", "week");
    expect(window.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(window.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(window.days).toBe(7);
  });
});

describe("dashboardDateSeries", () => {
  it("keeps zero days so a chart cannot silently lose them", () => {
    expect(dashboardDateSeries("2026-11-27", "2026-12-03")).toEqual([
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  it("refuses absurd ranges instead of allocating them", () => {
    expect(dashboardDateSeries("2026-01-01", "2026-12-31")).toEqual([]);
  });
});

describe("dashboard vocabulary", () => {
  it("recognizes only the scopes and periods the API accepts", () => {
    expect(isDashboardScope("crm")).toBe(true);
    expect(isDashboardScope("all")).toBe(true);
    expect(isDashboardScope("sales")).toBe(false);
    expect(isDashboardPeriod("week")).toBe(true);
    expect(isDashboardPeriod("year")).toBe(false);
  });

  it("an unavailable scope is honest and carries no invented metric", () => {
    const scope = emptyScope("crm", "permission");
    expect(scope.available).toBe(false);
    expect(scope.reason).toBe("permission");
    expect(scope.metrics).toEqual([]);
    expect(scope.alerts).toEqual([]);
    expect(scope.attention).toBe(0);
  });
});
