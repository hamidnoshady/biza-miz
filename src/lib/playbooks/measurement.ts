/**
 * Truthful measurement contracts (issue #1590 §12).
 *
 * Each playbook's KPIs are tied to real source events. This module is the pure
 * arithmetic/reporting half: it never invents a number, never treats `unknown`
 * as zero, and keeps four revenue meanings apart:
 *
 *   pipeline_influenced  — a deal/opportunity exists, nothing was collected
 *   attributed           — a settled source event inside the attribution window
 *   incremental_uplift   — requires a defensible baseline/control, never assumed
 *   confirmed_accounting — the ledger's posted, settled, net-of-returns revenue
 *
 * Uplift/ROI requires a baseline or control; without one the result is `null`
 * with a stated reason, not a fabricated claim. Money is integer Rial.
 */
import type { KpiDefinition } from "./types";

export type RevenueClass = NonNullable<KpiDefinition["revenueClass"]>;

export interface SourceFact {
  /** Which playbook KPI this fact feeds. */
  kpiKey: string;
  /** Actual event timestamp (ISO), used for the attribution window. */
  occurredAt: string;
  /** Integer Rial when the fact is money; `null` otherwise. */
  amountRial?: number | null;
  /** True only when the source event is settled/confirmed (order completed, payment received). */
  settled?: boolean;
  /** Returns/refunds/cancellations already netted out. */
  reversed?: boolean;
}

export interface MeasurementWindow {
  from: string; // ISO
  to: string; // ISO
}

export interface KpiResult {
  kpiKey: string;
  labelFa: string;
  source: KpiDefinition["source"];
  value: number | null;
  unit: "count" | "rial" | "percent" | "hours" | "unknown";
  revenueClass: RevenueClass;
  /** Denominator used, for honest replication. */
  denominator: number | null;
  /** Why a value is null, in Persian; empty when present. */
  unavailableReasonFa: string;
  /** Attribution window applied, in days. */
  attributionWindowDays: number | null;
  /** Whether uplift/ROI is claimable (baseline/control supplied). */
  upliftClaimable: boolean;
}

export interface MeasurementInputs {
  window: MeasurementWindow;
  facts: readonly SourceFact[];
  /** True only when the business supplied a defensible pre-run baseline. */
  hasBaseline: boolean;
  /** True only when a control/holdout exists. */
  hasControl: boolean;
}

function within(iso: string, w: MeasurementWindow): boolean {
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= Date.parse(w.from) && t <= Date.parse(w.to);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Count KPI (e.g. contacts completed): numerator/denominator, null when the
 * denominator is zero. Never 0/0 = 0.
 */
export function rateResult(
  kpi: KpiDefinition,
  numerator: number,
  denominator: number,
  unit: KpiResult["unit"] = "percent",
): KpiResult {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return {
      kpiKey: kpi.key,
      labelFa: kpi.labelFa,
      source: kpi.source,
      value: null,
      unit: "unknown",
      revenueClass: kpi.revenueClass ?? "none",
      denominator: denominator > 0 ? denominator : null,
      unavailableReasonFa: "مخرج صفر یا نامشخص است؛ درصد قابل محاسبه نیست.",
      attributionWindowDays: kpi.attributionWindowDays ?? null,
      upliftClaimable: false,
    };
  }
  const raw = (numerator / denominator) * 100;
  return {
    kpiKey: kpi.key,
    labelFa: kpi.labelFa,
    source: kpi.source,
    value: round2(raw),
    unit,
    revenueClass: kpi.revenueClass ?? "none",
    denominator,
    unavailableReasonFa: "",
    attributionWindowDays: kpi.attributionWindowDays ?? null,
    upliftClaimable: false,
  };
}

/**
 * Revenue KPI over **settled** source facts only, inside the window, net of
 * reversals. Unsettled facts are excluded (they are pipeline, not revenue).
 */
export function settledRevenueResult(
  kpi: KpiDefinition,
  inputs: MeasurementInputs,
): KpiResult {
  const facts = inputs.facts.filter(
    (f) => f.kpiKey === kpi.key && within(f.occurredAt, inputs.window) && f.settled === true && f.reversed !== true,
  );
  const total = facts.reduce((sum, f) => sum + (Number.isInteger(f.amountRial) ? (f.amountRial as number) : 0), 0);
  const isUplift = kpi.revenueClass === "incremental_uplift";
  const upliftOk = !isUplift || (inputs.hasBaseline && inputs.hasControl);
  return {
    kpiKey: kpi.key,
    labelFa: kpi.labelFa,
    source: kpi.source,
    value: total,
    unit: "rial",
    revenueClass: kpi.revenueClass ?? "attributed",
    denominator: facts.length,
    unavailableReasonFa: isUplift && !upliftOk
      ? "برای ادعای افزایش/ROI، دوره پایه و گروه کنترل لازم است."
      : "",
    attributionWindowDays: kpi.attributionWindowDays ?? null,
    upliftClaimable: isUplift && upliftOk,
  };
}

/** Pipeline-influenced value: an open opportunity's expected value, never revenue. */
export function pipelineInfluencedResult(kpi: KpiDefinition, expectedValueRial: number | null): KpiResult {
  return {
    kpiKey: kpi.key,
    labelFa: kpi.labelFa,
    source: kpi.source,
    value: expectedValueRial === null ? null : expectedValueRial,
    unit: "rial",
    revenueClass: "pipeline_influenced",
    denominator: null,
    unavailableReasonFa: expectedValueRial === null ? "ارزش مورد انتظار نامشخص است." : "ارزش خط لوله است، نه فروش قطعی.",
    attributionWindowDays: kpi.attributionWindowDays ?? null,
    upliftClaimable: false,
  };
}

/**
 * Build the result row for a KPI from provided facts. Callers supply the
 * numerator/denominator or settled facts; this never reads the DB and never
 * asserts a causal claim.
 */
export function measureKpi(kpi: KpiDefinition, inputs: MeasurementInputs, opts: { numerator?: number; denominator?: number } = {}): KpiResult {
  if (kpi.revenueClass === "pipeline_influenced") {
    return pipelineInfluencedResult(kpi, null);
  }
  if (kpi.revenueClass === "attributed" || kpi.revenueClass === "confirmed_accounting" || kpi.revenueClass === "incremental_uplift") {
    return settledRevenueResult(kpi, inputs);
  }
  if (opts.numerator !== undefined || opts.denominator !== undefined) {
    return rateResult(kpi, opts.numerator ?? 0, opts.denominator ?? 0);
  }
  return {
    kpiKey: kpi.key,
    labelFa: kpi.labelFa,
    source: kpi.source,
    value: null,
    unit: "unknown",
    revenueClass: kpi.revenueClass ?? "none",
    denominator: null,
    unavailableReasonFa: "داده منبع برای این شاخص موجود نیست.",
    attributionWindowDays: kpi.attributionWindowDays ?? null,
    upliftClaimable: false,
  };
}

/** Sum already-classified results without mixing classes. */
export function summarizeByRevenueClass(results: readonly KpiResult[]): Record<RevenueClass, { count: number; rial: number; unknown: number }> {
  const out: Record<RevenueClass, { count: number; rial: number; unknown: number }> = {
    pipeline_influenced: { count: 0, rial: 0, unknown: 0 },
    attributed: { count: 0, rial: 0, unknown: 0 },
    incremental_uplift: { count: 0, rial: 0, unknown: 0 },
    confirmed_accounting: { count: 0, rial: 0, unknown: 0 },
    none: { count: 0, rial: 0, unknown: 0 },
  };
  for (const r of results) {
    const bucket = out[r.revenueClass];
    bucket.count += 1;
    if (r.value === null) bucket.unknown += 1;
    else if (r.unit === "rial") bucket.rial += r.value;
  }
  return out;
}
