# Chart migration status — V16

The shared chart layer (`src/components/charts/bizamiz-chart.tsx`, backed by the
vendored EvilCharts sources) is the target for every chart in the product. V16
migrates the dashboard home first because it is the surface the shell redesign
touches; the remaining consumers keep their current behaviour, drill-downs,
date ranges, exports and permissions until their own migration lands.

| Consumer | File | Current chart | Status | Owner | Tracking |
| --- | --- | --- | --- | --- | --- |
| Dashboard home | `src/app/dashboard/dashboard-home.tsx` | Hand-rolled SVG line/bar | **Migrated in V16** — area/bar, prior period, tooltip, table | platform | #1647 |
| Dashboard widgets | `src/app/dashboard/dashboard-grid.tsx` | `charts.tsx` line/bar/pie/number | Pending | platform | #1648 |
| Report preview | `src/app/dashboard/reports/chart-preview.tsx` | `charts.tsx` | Pending | reporting | #1648 |
| Branch overview | `src/app/dashboard/reports/branch-overview-section.tsx` | `charts.tsx` bar/pie | Pending | reporting | #1648 |
| Financial ratios | `src/app/dashboard/reports/financial-ratios-section.tsx` | `charts.tsx` line | Pending | reporting | #1648 |
| Location comparison | `src/app/dashboard/locations/locations-manager.tsx` | `charts.tsx` bar | Pending | platform | #1648 |
| Standard reports | `src/app/dashboard/reports/standard-reports-section.tsx` | `charts.tsx` | Pending | reporting | #1648 |
| Inventory/purchase sparklines | `src/app/dashboard/inventory/food-service-inventory-manager.tsx`, `retail-inventory-manager.tsx` | icons only (no data chart) | Not a chart migration | inventory | — |

## Rules for each follow-up

- Keep the existing API call, period selector, branch scope and permission gate.
- Preserve drill-down links and CSV/export buttons; the chart itself never owns
  a query that the page did not already authorize.
- Move the visual into `BizamizChart` only when the existing consumer can
  provide a typed `label/value` series; pie/number cards need a small extension
  to the shared layer first, not a second chart implementation.
- Add the consumer to the accessible-table/keyboard/reduced-motion tests when
  it migrates.

`src/app/dashboard/charts.tsx` stays until the last consumer above moves or is
deleted; it is intentionally still reachable from those pages.
