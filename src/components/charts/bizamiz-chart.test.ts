/**
 * The shared chart layer is the only chart API application code should use.
 *
 * The vendor copy is official EvilCharts source and is bundled locally; the
 * adapter must keep the vendor imports inside this directory, localize the
 * surface (RTL, Persian numbers), provide the accessible table and honour the
 * reduced-motion preference. These are source-level contracts because Recharts
 * needs a real layout engine that jsdom does not provide.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ADAPTER = readFileSync(
  fileURLToPath(new URL("./bizamiz-chart.tsx", import.meta.url)),
  "utf8",
);
const PAGE = readFileSync(
  fileURLToPath(new URL("../../app/dashboard/dashboard-home.tsx", import.meta.url)),
  "utf8",
);

function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("the Bizamiz chart adapter", () => {
  it("starts from the vendored EvilCharts area and bar charts", () => {
    expect(code(ADAPTER)).toContain('from "./evil/recharts-area-chart"');
    expect(code(ADAPTER)).toContain('from "./evil/recharts-bar-chart"');
    expect(code(ADAPTER)).toContain("EvilAreaChart");
    expect(code(ADAPTER)).toContain("EvilBarChart");
  });

  it("has no runtime CDN/website dependency", () => {
    expect(code(ADAPTER)).not.toContain("https://evilcharts.com");
    expect(code(ADAPTER)).not.toContain("cdn.");
    expect(code(ADAPTER)).not.toContain("fetch(");
  });

  it("supports the typed series, status and formatting contract", () => {
    const src = code(ADAPTER);
    expect(src).toContain("BizamizChartStatus");
    expect(src).toContain("previous");
    expect(src).toContain("formatValue");
    expect(src).toContain("formatAxis");
    expect(src).toContain("axisNote");
    expect(src).toContain("formatCompactNumber");
    expect(src).toContain("toPersianDigits");
  });

  it("renders RTL, reduced motion and an accessible data table", () => {
    const src = code(ADAPTER);
    expect(src).toContain('dir="rtl"');
    expect(src).toContain("LoadingChart");
    expect(src).toContain('aria-busy="true"');
    expect(src).toContain("useReducedMotion");
    expect(src).toContain('const animationType = reducedMotion ? "none" : "left-to-right"');
    expect(src).toContain("accessibilityLayer: true");
    expect(src).toContain("DataTable");
    expect(src).toContain("<table");
    expect(src).toContain('scope="col"');
    expect(src).toContain('scope="row"');
    expect(src).toContain("جدول داده‌های این نمودار");
  });

  it("lets the dashboard pass the aligned prior-period series without vendor imports", () => {
    const page = code(PAGE);
    expect(page).toContain('from "@/components/charts/bizamiz-chart"');
    expect(page).toContain("previousPoints");
    expect(page).toContain("status={status}");
    expect(page).not.toContain('from "recharts"');
    expect(page).not.toContain('from "motion/react"');
  });
});
