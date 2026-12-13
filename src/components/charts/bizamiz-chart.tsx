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
import { Cell, LabelList, Line, Pie, PieChart as RechartsPieChart } from "recharts";
import { useReducedMotion } from "motion/react";
import { ChevronDownIcon } from "lucide-react";
import { EvilAreaChart } from "./evil/recharts-area-chart";
import { EvilBarChart } from "./evil/recharts-bar-chart";
import { ChartContainer, type ChartConfig } from "./evil/recharts-chart";
import { ChartTooltip } from "./evil/recharts-tooltip";
import { cn } from "@/lib/utils";
import { toPersianDigits } from "@/lib/digits";

export { BizamizNumberCard } from "./bizamiz-number-card";
export type { BizamizNumberCardProps } from "./bizamiz-number-card";

/**
 * The validated categorical palette from globals.css. Fixed hue order, never
 * cycled: two wedges of a donut keep their identity across refreshes.
 */
const CATEGORICAL_PALETTE = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
  "var(--color-chart-5)",
  "var(--color-chart-6)",
  "var(--color-chart-7)",
  "var(--color-chart-8)",
];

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
  /**
   * `area` is the sales line/area view; `bar` is the column view;
   * `horizontal-bar` is the row view for long RTL entity labels.
   */
  type?: "area" | "bar" | "horizontal-bar";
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
  /**
   * Fill the parent box instead of reserving `height`. Widget tiles use this
   * so a resized tile keeps the chart inside its own frame.
   */
  fill?: boolean;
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

/**
 * A category tick for the horizontal bar. Long RTL entity names (branch,
 * staff, product) get a clipped label with the full text in a native title,
 * so the row keeps one label column instead of wrapping into the plot.
 */
function HorizontalBarTick({
  x = 0,
  y = 0,
  payload,
}: {
  x?: number;
  y?: number;
  payload?: { value?: unknown };
}) {
  const label = String(payload?.value ?? "");
  const clipped = label.length > 16 ? `${label.slice(0, 15)}…` : label;
  return (
    <text
      x={x}
      y={y}
      dx={4}
      dy={3}
      textAnchor="end"
      fill="var(--chart-axis, var(--muted-foreground))"
      fontSize={10}
    >
      <title>{label}</title>
      {clipped}
    </text>
  );
}

/**
 * The value column of a horizontal row. The reversed RTL axis puts the bar's
 * base on the right, so the label sits just past the bar's tip: to the left of
 * it for a positive value, to the right for a negative one.
 */
function HorizontalBarValue({
  x = 0,
  y = 0,
  width = 0,
  height = 0,
  value,
  formatValue,
}: {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  value?: number | string;
  formatValue: (value: number) => string;
}) {
  const negative = Number(value) < 0;
  // The reversed RTL axis reports the base as `x` and a signed `width`, so the
  // bar's tip is always `x + width`. Persian is RTL: a label anchored at its
  // logical start grows leftward, which is the value column for a positive bar.
  const tip = x + width;
  return (
    <text
      x={negative ? tip + 6 : tip - 6}
      y={y + height / 2}
      dy={3}
      textAnchor={negative ? "end" : "start"}
      fill="var(--chart-axis, var(--muted-foreground))"
      fontSize={10}
    >
      {formatValue(Number(value ?? 0))}
    </text>
  );
}

function DonutTooltip({
  active,
  payload,
  formatValue,
  total,
}: {
  active?: boolean;
  payload?: readonly { value?: number | string; payload?: BizamizChartPoint }[];
  formatValue: (value: number) => string;
  total: number;
}) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return <span className="p-4" />;
  const value = Number(payload?.[0]?.value ?? point.value);
  const percent = total > 0 ? (value / total) * 100 : 0;
  return (
    <div
      dir="rtl"
      className="grid min-w-40 gap-1.5 rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-none"
    >
      <span className="text-muted-foreground">{point.label}</span>
      <span className="flex items-center justify-between gap-5">
        <strong className="font-mono tabular-nums text-foreground">{formatValue(value)}</strong>
        <span className="tabular-nums text-muted-foreground">{toPersianDigits(Math.round(percent))}٪</span>
      </span>
    </div>
  );
}

export interface BizamizDonutChartProps {
  data: BizamizChartPoint[];
  status?: BizamizChartStatus;
  title: string;
  subtitle?: string;
  ariaLabel: string;
  height?: number;
  formatValue: (value: number) => string;
  emptyText?: string;
  errorText?: string;
  className?: string;
  showTable?: boolean;
  /** Fill the parent box instead of reserving `height`. */
  fill?: boolean;
}

/**
 * The donut view.
 *
 * It is a separate surface, not `type: "donut"` on `BizamizChart`: a part of a
 * whole has no current/previous series, and its legend carries a value and a
 * Persian percentage per slice. The semantics of the old `PieChart` stay:
 * the legend is always visible, a series with a negative value is not a part
 * of a whole and falls back to the horizontal bar view, and a zero total is an
 * empty state rather than an empty ring.
 */
export function BizamizDonutChart({
  data,
  status = "ready",
  title,
  subtitle,
  ariaLabel,
  height = 220,
  formatValue,
  emptyText = "در این بازه داده‌ای ثبت نشده است.",
  errorText = "خواندن داده‌های این نمودار ممکن نشد.",
  className,
  showTable = true,
  fill = false,
}: BizamizDonutChartProps) {
  const reducedMotion = useReducedMotion();
  const total = useMemo(() => data.reduce((sum, point) => sum + point.value, 0), [data]);

  if (status === "loading") return <LoadingChart height={height} fill={fill} />;
  if (status === "error") return <EmptyState title="دریافت داده ناموفق بود" text={errorText} error fill={fill} />;
  if (status === "empty" || data.length === 0) return <EmptyState title="داده‌ای برای نمایش نیست" text={emptyText} fill={fill} />;
  if (data.some((point) => point.value < 0)) {
    return (
      <BizamizChart
        data={data}
        type="horizontal-bar"
        status="ready"
        title={title}
        subtitle={subtitle}
        ariaLabel={ariaLabel}
        height={height}
        formatValue={formatValue}
        emptyText={emptyText}
        errorText={errorText}
        className={className}
        showLegend={false}
        showTable={showTable}
        fill={fill}
      />
    );
  }
  if (total === 0) return <EmptyState title="داده‌ای برای نمایش نیست" text={emptyText} fill={fill} />;

  const valueSeries: BizamizChartSeries[] = [{ key: "value", label: title, color: CATEGORICAL_PALETTE[0] }];
  const slices = data.map((point, index) => ({
    ...point,
    color: CATEGORICAL_PALETTE[index % CATEGORICAL_PALETTE.length],
    percent: total > 0 ? (point.value / total) * 100 : 0,
  }));

  return (
    <div dir="rtl" className={cn("min-w-0", fill && "flex h-full min-h-0 flex-col", className)}>
      <div className={cn("flex items-center gap-4", fill && "min-h-0 flex-1")} style={fill ? undefined : { maxHeight: height }}>
        <div
          className="relative shrink-0"
          style={fill ? { height: "100%", maxHeight: 160, aspectRatio: "1 / 1" } : { width: 160, height: 160 }}
        >
          <ChartContainer config={{}} className="aspect-square! h-full w-full">
            <RechartsPieChart accessibilityLayer>
              <Pie
                data={data}
                dataKey="value"
                nameKey="label"
                innerRadius="55%"
                outerRadius="88%"
                stroke="var(--card)"
                strokeWidth={2}
                isAnimationActive={!reducedMotion}
                animationDuration={500}
              >
                {slices.map((slice, index) => (
                  <Cell key={`${slice.label}-${index}`} fill={slice.color} />
                ))}
              </Pie>
              <ChartTooltip content={<DonutTooltip formatValue={formatValue} total={total} />} />
            </RechartsPieChart>
          </ChartContainer>
        </div>
        <ul className="min-h-0 min-w-0 flex-1 space-y-1 self-stretch overflow-y-auto pe-1 text-xs">
          {slices.map((slice, index) => (
            <li key={`${slice.label}-${index}`} className="flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ background: slice.color }} />
              <span className="truncate text-muted-foreground" title={slice.label}>{slice.label}</span>
              <span className="ms-auto shrink-0 tabular-nums text-foreground">{formatValue(slice.value)}</span>
              <span className="w-9 shrink-0 text-end tabular-nums text-muted-foreground">
                {toPersianDigits(Math.round(slice.percent))}٪
              </span>
            </li>
          ))}
        </ul>
      </div>
      {subtitle ? <p className="mt-1 text-[10px] text-muted-foreground">{subtitle}</p> : null}
      {showTable ? <DataTable data={data} series={valueSeries} formatValue={formatValue} labelHeader="مؤلفه" /> : null}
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
  labelHeader = "زمان",
}: {
  data: BizamizChartPoint[];
  series: BizamizChartSeries[];
  formatValue: (value: number) => string;
  labelHeader?: string;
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
              <th scope="col" className="border-b border-border px-2 py-1 text-start font-semibold">{labelHeader}</th>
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

function LoadingChart({ height, fill = false }: { height: number; fill?: boolean }) {
  // A skeleton, not a spinner: reserve the same box the chart will fill.
  return (
    <div dir="rtl" role="status" aria-label="بارگذاری نمودار" aria-busy="true" className={cn("w-full", fill && "h-full")}>
      <div className="flex items-end gap-2 rounded-xl border border-border bg-muted/30 px-4 py-3" style={fill ? { height: "100%" } : { height }}>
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

function EmptyState({ title, text, error, fill = false }: { title: string; text: string; error?: boolean; fill?: boolean }) {
  return (
    <div className={cn("flex h-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border px-6 text-center", fill ? "min-h-0" : "min-h-48", error && "border-destructive/40") }>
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
  fill = false,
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

  if (status === "loading") return <LoadingChart height={height} fill={fill} />;
  if (status === "error") return <EmptyState title="دریافت داده ناموفق بود" text={errorText} error fill={fill} />;
  if (status === "empty" || data.length === 0) return <EmptyState title="داده‌ای برای نمایش نیست" text={emptyText} fill={fill} />;

  const animationType = reducedMotion ? "none" : "left-to-right";  const chartProps = {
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
    <div dir="rtl" className={cn("min-w-0", fill && "flex h-full min-h-0 flex-col", className)}>
      {showLegend || axisNote ? <Legend series={showLegend ? resolvedSeries : []} axisNote={axisNote} /> : null}
      <div
        className={cn("relative w-full", fill && "min-h-0 flex-1")}
        style={fill ? undefined : { height }}
        role="group"
        aria-label={ariaLabel}
        data-chart-title={title}
        data-chart-id={chartId}
      >
        {type === "horizontal-bar" ? (
          // Horizontal rows read better than columns for long RTL entity
          // labels: a label column, a growing bar and a value column, with the
          // same tooltip, keyboard layer and data table as every other surface.
          <div className="h-full overflow-y-auto" style={fill ? undefined : { height }}>
            <div
              className="relative w-full"
              style={
                fill
                  ? { height: "100%", minHeight: Math.max(data.length * 26, 104) }
                  : { height: Math.max(height, data.length * 26) }
              }
            >
              <EvilBarChart
                data={data as unknown as Record<string, unknown>[]}
                config={config as ChartConfig}
                layout="horizontal"
                animationType={animationType}
                chartProps={{ ...chartProps, margin: { top: 6, right: 4, bottom: 6, left: 130 } }}
                className="evil-sales-chart aspect-auto! h-full"
              >
                <EvilBarChart.XAxis type="number" hide reversed />
                <EvilBarChart.YAxis
                  dataKey="label"
                  orientation="right"
                  width={104}
                  interval={0}
                  tick={<HorizontalBarTick />}
                  tickLine={false}
                  axisLine={false}
                />
                <EvilBarChart.Grid
                  stroke="var(--chart-grid, var(--border))"
                  strokeDasharray="4 5"
                  vertical
                  horizontal={false}
                />
                {tooltip}
                <EvilBarChart.Bar
                  dataKey="value"
                  radius={5}
                  barProps={{
                    maxBarSize: 32,
                    children: (
                      <LabelList
                        dataKey="value"
                        content={<HorizontalBarValue formatValue={formatValue} />}
                      />
                    ),
                  }}
                />
              </EvilBarChart>
            </div>
          </div>
        ) : type === "bar" ? (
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
