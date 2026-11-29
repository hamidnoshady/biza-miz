import { describe, it, expect } from "vitest";
import { measureKpi, rateResult, settledRevenueResult, summarizeByRevenueClass, type MeasurementInputs, type SourceFact } from "./measurement";
import type { KpiDefinition } from "./types";

const window: MeasurementInputs["window"] = { from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" };
const kpi = (over: Partial<KpiDefinition> = {}): KpiDefinition => ({
  key: "revenue", labelFa: "فروش", source: "settled_order", definitionFa: "x", revenueClass: "attributed", attributionWindowDays: 30, ...over,
});

const fact = (over: Partial<SourceFact> = {}): SourceFact => ({ kpiKey: "revenue", occurredAt: "2026-01-10T00:00:00Z", amountRial: 100000, settled: true, ...over });

describe("truthful measurement", () => {
  it("rate: 0/0 is null (unknown), never 0", () => {
    const r = rateResult(kpi({ revenueClass: "none" }), 0, 0);
    expect(r.value).toBeNull();
    expect(r.unavailableReasonFa).not.toBe("");
  });

  it("rate: real percentage with denominator recorded", () => {
    const r = rateResult(kpi({ revenueClass: "none" }), 3, 4);
    expect(r.value).toBe(75);
    expect(r.denominator).toBe(4);
  });

  it("settled revenue: only settled, non-reversed, inside window", () => {
    const inputs: MeasurementInputs = {
      window,
      hasBaseline: false,
      hasControl: false,
      facts: [
        fact({ amountRial: 1000 }),
        fact({ amountRial: 500, settled: false }), // pipeline, excluded
        fact({ amountRial: 300, reversed: true }), // refunded, excluded
        fact({ amountRial: 999, occurredAt: "2026-03-01T00:00:00Z" }), // outside window
      ],
    };
    const r = settledRevenueResult(kpi(), inputs);
    expect(r.value).toBe(1000);
    expect(r.denominator).toBe(1);
    expect(r.revenueClass).toBe("attributed");
  });

  it("incremental uplift without baseline/control is null with a reason", () => {
    const r = settledRevenueResult(kpi({ revenueClass: "incremental_uplift" }), { window, hasBaseline: false, hasControl: false, facts: [fact()] });
    expect(r.upliftClaimable).toBe(false);
    expect(r.unavailableReasonFa).toContain("پایه");
  });

  it("uplift claimable only with baseline AND control", () => {
    const r = settledRevenueResult(kpi({ revenueClass: "incremental_uplift" }), { window, hasBaseline: true, hasControl: true, facts: [fact()] });
    expect(r.upliftClaimable).toBe(true);
  });

  it("no facts → 0 for confirmed revenue is a real zero, not unknown (denominator 0 but sum known)", () => {
    const r = settledRevenueResult(kpi({ revenueClass: "confirmed_accounting" }), { window, hasBaseline: false, hasControl: false, facts: [] });
    expect(r.value).toBe(0);
    expect(r.denominator).toBe(0);
  });

  it("pipeline influenced is never revenue", () => {
    const r = measureKpi(kpi({ revenueClass: "pipeline_influenced" }), { window, hasBaseline: false, hasControl: false, facts: [] });
    expect(r.revenueClass).toBe("pipeline_influenced");
    expect(r.value).toBeNull();
  });

  it("summary keeps classes apart", () => {
    const s = summarizeByRevenueClass([
      settledRevenueResult(kpi({ revenueClass: "attributed" }), { window, hasBaseline: false, hasControl: false, facts: [fact({ amountRial: 100 })] }),
      settledRevenueResult(kpi({ revenueClass: "confirmed_accounting" }), { window, hasBaseline: false, hasControl: false, facts: [fact({ amountRial: 70 })] }),
    ]);
    expect(s.attributed.rial).toBe(100);
    expect(s.confirmed_accounting.rial).toBe(70);
  });
});
