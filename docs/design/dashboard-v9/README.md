# Dashboard V9 — reference vs staging

Captured 2026-12-04 against the supplied
`bizamiz_dashboard_ai_v9(3).html` and the real staging app
(`https://staging.bizamiz.ir/dashboard`, image `sha-5896651`, seeded café
owner). These are audit artifacts, **not** visual-regression baselines; the
repo's committed baselines live under `docs/design/visual/` and were not
touched.

## Shots

| File | Viewport | Notes |
|---|---|---|
| `reference-1440-light.png` | 1440×1000 | supplied HTML, light |
| `staging-1440-light.png` | 1440×1000 | real app, light, real data |
| `reference-1024.png` | 1024×900 | supplied HTML, compact desktop |
| `staging-1024.png` | 1024×900 | real app, compact desktop |
| `staging-1440-dark.png` | 1440×1000 | real app, dark |
| `staging-390.png` | 390×844 | real app, mobile |
| `staging-mobile-drawer.png` | 390×844 | V9 drawer open (245px) |

The reference HTML was loaded from `file://` in the same Chromium build used
for the staging shots. Its Google Fonts import is not available from the
staging host, so the reference renders with the fallback font; the app uses
Vazirmatn. Text widths therefore differ slightly even when the layout does
not.

## What matches

- 222px dark-green rail at ≥1281, 190px at 1001–1280, 64px at 768–1000,
  245px mobile drawer.
- Brand block, section vocabulary, lime active row, tool entries, account
  area.
- 62px desktop top bar with breadcrumbs, RTL search, Jalali date, theme,
  notifications, history and avatar.
- Light/dark canvas, hero, KPI cards, scope tabs, chart/priority panels,
  app cards and steps.
- Floating AI dock placement and 595px/390px widths.

## Deliberate differences

- The rail retains the real business controls the static reference cannot
  show: branch switcher, credit link, shift/lock, notifications. They are
  placed in the rail header/footer/top bar rather than removed.
- The page keeps the two real actions (refresh, customize) instead of the
  reference's demo-only source toggle.
- A setup-wallet/import reminder can appear above the canvas for a business
  that has not finished provisioning. It is a compact one-line warning, not
  demo chrome.
- The section under «نبض کسب‌وکار» prints a one-line scope note because some
  cards are snapshots and some are period-scoped (see
  `docs/architecture/dashboard-v9.md`).
- CRM/Growth/Website/Workspace snapshot cards are not recomputed when the
  period changes; the switch is disabled there and labelled «تصویر لحظه‌ای».
