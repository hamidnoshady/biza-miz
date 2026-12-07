"use client";

/**
 * The Bizamiz chart interface.
 *
 * This is the only module application code should import for charts. Vendor
 * imports (EvilCharts, Recharts, motion) stay inside `components/charts`; the
 * official EvilCharts registry sources live under `components/charts/evil`.
 *
 * Every chart here:
 *   - renders a localized, RTL tooltip and legend;
 *   - exposes a collapsed accessible data table with the same values;
 *   - uses the shared semantic chart tokens and Persian number formatting;
 *   - lets Recharts own keyboard navigation (`accessibilityLayer`);
 *   - disables its intro animation when the OS asks for reduced motion.
 */

import { useId, useMemo, type ReactNode } from "react";
import { Line } from "recharts";
import { useReducedMotion } from "motion/react";
import { ChevronDownIcon } from "lucide-react";
import { EvilAreaChart } from "./evil/recharts-area-chart";
import { EvilBarChart } from "./evil/recharts-bar-chart";
import type { ChartConfig } from "./evil/recharts-chart";
import { ChartTooltip } from "./evil/recharts-tooltip";
import { cn } from "@/lib/utils";
import { toPersianDigits } from "@/lib/digits";

export type BizamizChartStatus = "ready" | "loading" | "empty" | "error";

export interface BizamizChartPoint {
  label: string;
  value: number;
  /** Optional prior-period comparison series. */
  previous?: number;
}

export interface BizamizChartSeries {
  key: "value" | "previous";
  label: string;
  /** A CSS colour (usually a semantic chart token). */
  color: string;
  dashed?: boolean;
}

export interface BizamizChartProps {
  data: BizamizChartPoint[];
  /** `area` is the sales line/area view; `bar` is the column view. */
  type?: "area" | "bar";
  status?: BizamizChartStatus;
  title: string;
  subtitle?: string;
  ariaLabel: string;
  height?: number;
  formatValue: (value: number) => string;
  formatAxis?: (value: number) => string;
  series?: BizamizChartSeries[];
  emptyText?: string;
  errorText?: string;
  className?: string;
  /** Show the current + previous series legend above the chart. */
  showLegend?: boolean;
  /** The unit note printed at the end of the legend row. */
  axisNote?: string;
  /** The compact table under the chart is on by default. */
  showTable?: boolean;
  footer?: ReactNode;
}

const DEFAULT_SERIES: BizamizChartSeries[] = [
  { key: "value", label: "این دوره", color: "var(--chart-ink, var(--chart-3))" },
];

const PREVIOUS_SERIES: BizamizChartSeries = {
  key: "previous",
  label: "دوره قبل",
  color: "var(--chart-soft, var(--chart-1))",
  dashed: true,
};

function configFor(series: BizamizChartSeries[]) {
  return series.reduce<ChartConfig>((config, item) => {
    config[item.key] = {
      label: item.label,
      colors: { light: [item.color], dark: [item.color] },
    };
    return config;
  }, {});
}

/** A compact Persian axis label: 1.2M, 850k, or the exact number when small. */
export function formatCompactNumber(value: number): string {
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000_000) return `${toPersianDigits((value / 1_000_000_000).toFixed(1))}B`;
  if (absolute >= 1_000_000) return `${toPersianDigits((value / 1_000_000).toFixed(1))}M`;
  if (absolute >= 1_000) return `${toPersianDigits(Math.round(value / 1_000).toLocaleString("en-US"))}k`;
  return toPersianDigits(Math.round(value).toLocaleString("en-US"));
}

function TooltipCard({
  active,
  payload,
  label,
  formatValue,
  series,
}: {
  active?: boolean;
  payload?: readonly { dataKey?: string | number; value?: number | string }[];
  label?: string | number;
  formatValue: (value: number) => string;
  series: BizamizChartSeries[];
}) {
  if (!active || !payload?.length) return <span className="p-4" />;
  return (
    <div
      dir="rtl"
      className="grid min-w-40 gap-1.5 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-none"
    >
      <span className="text-muted-foreground">{label}</span>
      {series.map((item) => {
        const entry = payload.find((candidate) => candidate.dataKey === item.key);
        if (entry == null) return null;
        return (
          <span key={item.key} className="flex items-center justify-between gap-5">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <i
                aria-hidden="true"
                className={cn("inline-block size-2 rounded-full", item.dashed && "border border-dashed bg-transparent")}
                style={{ backgroundColor: item.dashed ? undefined : item.color, borderColor: item.dashed ? item.color : undefined }}
              />
              {item.label}
            </span>
            <strong className="font-mono tabular-nums text-foreground">{formatValue(Number(entry.value ?? 0))}</strong>
          </span>
        );
      })}
    </div>
  );
}

function Legend({ series, axisNote }: { series: BizamizChartSeries[]; axisNote?: string }) {
  if (series.length < 2 && !axisNote) return null;
  return (
    <div dir="rtl" className="flex flex-wrap items-center gap-4 text-[10.5px] text-muted-foreground">
      {series.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-1.5">
          {item.dashed ? (
            <i aria-hidden="true" className="h-0 w-4 border-t-2 border-dashed" style={{ borderColor: item.color }} />
          ) : (
            <i aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
          )}
          {item.label}
        </span>
      ))}
      {axisNote ? <span className="ms-auto text-[10px]">{axisNote}</span> : null}
    </div>
  );
}

function DataTable({
  data,
  series,
  formatValue,
}: {
  data: BizamizChartPoint[];
  series: BizamizChartSeries[];
  formatValue: (value: number) => string;
}) {
  if (!data.length) return null;
  return (
    <details className="group mt-2 text-[10.5px] text-muted-foreground">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 font-semibold text-foreground marker:hidden">
        <ChevronDownIcon className="size-3 transition-transform group-open:rotate-180" aria-hidden="true" />
        جدول داده‌های این نمودار
      </summary>
      <div className="mt-1 overflow-x-auto">
        <table className="w-full border-collapse text-start">
          <thead>
            <tr>
              <th scope="col" className="border-b border-border px-2 py-1 text-start font-semibold">زمان</th>
              {series.map((item) => (
                <th key={item.key} scope="col" className="border-b border-border px-2 py-1 text-end font-semibold">
                  {item.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((point, index) => (
              <tr key={`${point.label}-${index}`}>
                <th scope="row" className="border-b border-border/70 px-2 py-1 text-start font-normal">{point.label}</th>
                {series.map((item) => (
                  <td key={item.key} className="border-b border-border/70 px-2 py-1 text-end font-mono tabular-nums">
                    {item.key === "previous"
                      ? point.previous == null ? "—" : formatValue(point.previous)
                      : formatValue(point.value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function LoadingChart({ height }: { height: number }) {
  // A skeleton, not a spinner: reserve the same box the chart will fill.
  return (
    <div dir="rtl" role="status" aria-label="بارگذاری نمودار" aria-busy="true" className="w-full">
      <div className="flex items-end gap-2 rounded-xl border border-border bg-muted/30 px-4 py-3" style={{ height }}>
        {[38, 52, 44, 66, 58, 74, 48, 62, 70, 56, 80, 64].map((value, index) => (
          <span
            key={index}
            aria-hidden="true"
            className="flex-1 animate-pulse rounded-t bg-muted"
            style={{ height: `${value}%` }}
          />
        ))}
      </div>
    </div>
  );
}

function EmptyState({ title, text, error }: { title: string; text: string; error?: boolean }) {
  return (
    <div className={cn("flex h-full min-h-48 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border px-6 text-center", error && "border-destructive/40") }>
      <strong className="text-sm font-semibold text-foreground">{title}</strong>
      <p className="max-w-sm text-xs leading-6 text-muted-foreground">{text}</p>
    </div>
  );
}

export function BizamizChart({
  data,
  type = "area",
  status = "ready",
  title,
  subtitle,
  ariaLabel,
  height = 285,
  formatValue,
  formatAxis = formatCompactNumber,
  series,
  emptyText = "در این بازه داده‌ای ثبت نشده است.",
  errorText = "خواندن داده‌های این نمودار ممکن نشد.",
  className,
  showLegend = true,
  showTable = true,
  axisNote,
  footer,
}: BizamizChartProps) {
  const chartId = useId().replace(/:/g, "");
  const reducedMotion = useReducedMotion();
  const hasPrevious = useMemo(() => data.some((point) => point.previous != null), [data]);
  const resolvedSeries = useMemo(() => {
    const base = series ?? DEFAULT_SERIES;
    return hasPrevious ? [...base.filter((item) => item.key !== "previous"), PREVIOUS_SERIES] : base.filter((item) => item.key !== "previous");
  }, [series, hasPrevious]);
  const config = useMemo(() => configFor(resolvedSeries), [resolvedSeries]);

  if (status === "loading") return <LoadingChart height={height} />;
  if (status === "error") return <EmptyState title="دریافت داده ناموفق بود" text={errorText} error />;
  if (status === "empty" || data.length === 0) return <EmptyState title="داده‌ای برای نمایش نیست" text={emptyText} />;

  const animationType = reducedMotion ? "none" : "left-to-right";
  const chartProps = {
    accessibilityLayer: true,
    margin: { top: 12, right: 4, bottom: 2, left: 4 },
  };
  const axisTick = { fill: "var(--chart-axis, var(--muted-foreground))", fontSize: 11 };
  const tooltip = (
    <ChartTooltip
      cursor={{ stroke: "var(--chart-grid, var(--border))", strokeDasharray: "3 4" }}
      content={
        <TooltipCard
          formatValue={formatValue}
          series={resolvedSeries}
        />
      }
    />
  );

  return (
    <div dir="rtl" className={cn("min-w-0", className)}>
      {showLegend ? <Legend series={resolvedSeries} axisNote={axisNote} /> : null}
      <div
        className="relative w-full"
        style={{ height }}
        role="group"
        aria-label={ariaLabel}
        data-chart-title={title}
        data-chart-id={chartId}
      >
        {type === "bar" ? (
          <EvilBarChart
            data={data as unknown as Record<string, unknown>[]}
            config={config as ChartConfig}
            animationType={animationType}
            chartProps={chartProps}
            className="evil-sales-chart aspect-auto! h-full"
          >
            <EvilBarChart.Grid stroke="var(--chart-grid, var(--border))" strokeDasharray="4 5" vertical={false} />
            <EvilBarChart.XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} />
            <EvilBarChart.YAxis orientation="right" width={48} tickCount={5} tick={axisTick} tickFormatter={formatAxis} tickLine={false} axisLine={false} />
            {tooltip}
            <EvilBarChart.Bar dataKey="value" radius={5} />
            {hasPrevious ? (
              <Line
                type="monotone"
                dataKey="previous"
                stroke="var(--chart-soft, var(--chart-1))"
                strokeWidth={1.8}
                strokeDasharray="5 5"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ) : null}
          </EvilBarChart>
        ) : (
          <EvilAreaChart
            data={data as unknown as Record<string, unknown>[]}
            config={config}
            curveType="monotone"
            animationType={animationType}
            chartProps={chartProps}
            className="evil-sales-chart aspect-auto! h-full"
          >
            <EvilAreaChart.Grid stroke="var(--chart-grid, var(--border))" strokeDasharray="4 5" vertical={false} />
            <EvilAreaChart.XAxis dataKey="label" tick={axisTick} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} padding={{ left: 10, right: 10 }} />
            <EvilAreaChart.YAxis orientation="right" width={48} tickCount={5} tick={axisTick} tickFormatter={formatAxis} tickLine={false} axisLine={false} />
            {tooltip}
            <EvilAreaChart.Area dataKey="value" variant="gradient" strokeVariant="solid" strokeWidth={2.4}>
              <EvilAreaChart.ActiveDot variant="border" />
            </EvilAreaChart.Area>
            {hasPrevious ? (
              <Line
                type="monotone"
                dataKey="previous"
                stroke="var(--chart-soft, var(--chart-1))"
                strokeWidth={1.8}
                strokeDasharray="5 5"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ) : null}
          </EvilAreaChart>
        )}
      </div>
      {subtitle ? <p className="mt-1 text-[10px] text-muted-foreground">{subtitle}</p> : null}
      {footer}
      {showTable ? <DataTable data={data} series={resolvedSeries} formatValue={formatValue} /> : null}
    </div>
  );
}

/** The V16 sales chart: current + dashed prior period in one shared surface. */
export function BizamizSalesChart(props: Omit<BizamizChartProps, "series">) {
  return (
    <BizamizChart
      {...props}
      series={[
        { key: "value", label: "این دوره", color: "var(--chart-ink, var(--chart-3))" },
        PREVIOUS_SERIES,
      ]}
    />
  );
}
