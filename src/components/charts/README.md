# Shared chart layer

Application code imports charts from `bizamiz-chart.tsx` only. Vendor imports
(Recharts, motion) stay inside this directory so a future migration or an
accessibility fix has one place to land.

## EvilCharts vendor copy

The official registry sources were downloaded on 2026-12-06 from:

- <https://evilcharts.com/r/recharts-area-chart.json>
- <https://evilcharts.com/r/recharts-bar-chart.json>
- <https://evilcharts.com/r/recharts-chart.json>
- <https://evilcharts.com/r/recharts-tooltip.json>
- <https://evilcharts.com/r/recharts-legend.json>
- <https://evilcharts.com/r/recharts-dot.json>
- <https://evilcharts.com/r/recharts-brush.json>
- <https://evilcharts.com/r/recharts-background.json>

They live in `src/components/charts/evil/` and are bundled locally; nothing is
fetched from the EvilCharts website or a CDN at runtime.

Runtime dependencies (exact versions in `package.json`):

| Package | Version | License |
| --- | --- | --- |
| `recharts` | 3.11.3 | MIT |
| `motion` | 15.0.1 | MIT |

EvilCharts registry source is MIT-licensed by its authors. Keep this file with
the vendored directory when updating the sources.

## Local modifications to the vendor copy

1. Registry aliases `@/registry/ui/*` and `@/registry/charts/*` were rewritten
   to `@/components/charts/evil/*`, so the copy resolves inside this repo.
2. The loading indicator uses a pulsing skeleton dot instead of
   `animate-spin`, and its visible copy is Persian. This repo's design system
   forbids spinners; the chart root normally renders its own skeleton and this
   path is only a fallback.
3. The tooltip shadow was removed (`shadow-none`); chart tooltips use the
   shared border/popover surface like every other floating surface.
4. Two `eslint-disable-next-line react-hooks/set-state-in-effect` directives
   were removed from the brush: this repo's React Hooks plugin does not define
   that rule, so ESLint reported the directives themselves as errors.
5. `bizamiz-chart.tsx` is ours, not registry code: it maps the typed Bizamiz
   series to the vendor components, adds RTL labels, Persian number formatting,
   the accessible data table, the reduced-motion fallback and the semantic
   `--chart-*` tokens.

Re-downloading the registry files means re-applying (1)–(4). Prefer a real
migration to the upstream component when the registry gains a configurable
spinner/shadow, rather than carrying the patch forever.
