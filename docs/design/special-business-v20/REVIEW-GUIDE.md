# Bizamiz V20 — Special Business-Type Accounting Pages Review Guide

This review pack contains **9 separate, self-contained V20 HTML previews** (plus an `index.html` hub) covering every industry-guarded accounting page (`requireIndustryForPage`) in `biza-miz`.

All 9 pages use the exact Bizamiz V20 design system (`bizamiz-inventory-v20.html` / Vercel Technical Minimalism, RTL, Shamsi, embedded Vazirmatn font, light/dark toggle, tabular numbers, mobile responsive cards, offcanvas drawers, and bottom-left Preview Controls for role/permission and populated/empty/loading state switching).

## Pages Included

| # | Route | Industry | File | Tabs / Sections | Key Capabilities Covered |
| --- | --- | --- | --- | --- | --- |
| 1 | `/accounting/jewelry` | `jewelry` | `bizamiz-jewelry-v20.html` | 4 tabs (`کالاها`, `نرخ طلا`, `امانت‌گذاران`, `گزارش‌ها`) | Weighted gold items (18/21/24K), net/gross gram & stones, live gold rate board, consignors, weight reconciliation & consignor payouts |
| 2 | `/accounting/watch` | `watch` | `bizamiz-watch-v20.html` | 6 tabs (`دستگاه‌ها`, `تعمیرات`, `مرجوعی‌ها`, `رزروها`, `یادآوری سرویس`, `گزارش‌ها`) | Serialized watches, pre-owned intake & branch transfers, repair tickets/parts/estimates/closing, serial returns, reservations, service reminders, warranty & repair margin reports |
| 3 | `/accounting/automotive` | `automotive` | `bizamiz-automotive-v20.html` | 9 tabs (`نمای کلی`, `موجودی خودرو`, `ثبت و خرید خودرو`, `رزروها`, `فروش خودرو`, `معاوضه`, `مشتریان و سرنخ‌ها`, `هزینهٔ خودرو`, `موجودی همگام‌شده`) | Role-gated cost/margin KPIs & columns, 5-tab vehicle detail drawer, acquisition, holds, sales/reversals, two-sided trade-ins, CRM lead matching, capitalized vs period expenses, offline sync board |
| 4 | `/accounting/cosmetics` | `cosmetics` | `bizamiz-cosmetics-v20.html` | 2 tabs (`بچ‌ها و انقضا`, `برند و ماتریس`) | Near-expiry & expired batch alerts with 1-click write-off, batch intake, brand catalog, N×M variant matrix builder, legal IRC/health profile, tester write-off (5160), barcode & label preview |
| 5 | `/accounting/tailoring` | `fashion_apparel` | `bizamiz-tailoring-v20.html` | 3 permission-gated tabs (`سفارش‌های خیاطی`, `اندازه‌های مشتری`, `نگهداری داده`) | 7-step tailoring workflow (`پذیرش` → `تحویل شده`), order linking, encrypted 18-field body measurements locked behind purpose audit log, version history, JSON export, erasure & retention purge |
| 6 | `/accounting/size-packs` | `fashion_apparel` | `bizamiz-size-packs-v20.html` | 2 tabs (`بسته‌ها`, `فروش و برگشت بسته‌ها`) | Wholesale size×color packs with single barcode, computed buildable availability & shortage alerts, matrix PackBuilder drawer, pack sales & partial/full returns |
| 7 | `/accounting/consignment` | `fashion_apparel` | `bizamiz-consignment-v20.html` | 2 tabs (`قراردادها`, `امانت‌گذاران`) | Consignment contracts (commission % or agreed owner price), receive/return/close flows, payable 2110 & commission 4700 tracking, cash/bank settlements, movement ledger |
| 8 | `/accounting/production-orders` | `fashion_apparel` | `bizamiz-production-orders-v20.html` | 3 tabs (`سفارش‌های تولید`, `فرمول ساخت (BOM)`, `گزارش و تطبیق`) | 5-stage production orders (`برش` → `بسته‌بندی`), material reservation/issue, scrap & rework, subcontracts with approval/disputes, conversion costs, BOM editor, WIP & GL 1310 reconciliation |
| 9 | `/accounting/client-costs` | `advertising_agency` | `bizamiz-client-costs-v20.html` | 4 stacked sections | Revenue presentation policy (net 1270 vs gross 5197), reimbursable cost register with multi-row selection, client recharge invoice guard, vendor payable (2140) settlement & full reversal |

## Revision 2 — aligned with deployed V20 components + responsive fixed

Applied to all 10 files after Hamid's review (2026-12-21):

- **Added missing deployed components** from the live V20 pages (`bizamiz-inventory-v20.html`, `bizamiz-orders-v19.html`, `bizamiz-products-new-v20.html`):
  - Global **AI assistant dock** (`ai-dock` + floating transcript `ai-transcript`) with focus-open, send/reply transcript, collapse, mode switcher and history button.
  - **Command palette search overlay** (Ctrl+K / header search button) with live filtered results.
  - **Notification dropdown** anchored to the bell button with unread badge and mark-read state.
  - **Second command-header row** (`command-row-2`) with business-date filter chip, warehouse scope select and page status pills (`badges-row`).
  - **Drawer detail tabs** (`drawer-tabs` / `data-detail-tab`) on all 9 business pages, placed as a sibling between the drawer header and body (same anatomy as the deployed reference).
- **Responsive fixes across all 10 files:**
  - Hero stats now stay visible and wrap cleanly on 390px phones instead of collapsing to zero height; removed the static-stat hide rule at 430px.
  - Topbar no longer overflows on phones: route chip hides at 640px, search and notifications stay inside the viewport.
  - Filter toolbar / chip strips no longer push past the screen edge on `production-orders`, `tailoring` and `watch`; chips scroll horizontally in one row.
  - Action buttons wrap cleanly instead of becoming stretched empty bars; pills stay compact.
- **Verified** in headless Chromium at 1440×900, 768×1024 and 390×844 for all 10 files: zero page errors, zero horizontal overflow at document, scroll, content and topbar level, no clipped elements, sidebar off-canvas on mobile, all 9 pages' tabs clean on mobile, and interactively tested AI dock, search overlay, notification dropdown and drawer detail tabs.

## How to Review
1. Open `index.html` or any individual `bizamiz-*-v20.html` file in a browser.
2. Use the top-left moon/sun button or bottom-left **کنترل پیش‌نمایش V20** pill to test:
   - **نقش (Role/Permissions)** — verifies permission-gated tabs, columns, and action buttons.
   - **وضعیت (State)** — `دارای داده`, `خالی`, and `بارگذاری` (skeletons).
   - **حالت تاریک / روشن** — Light & Dark themes.
3. Click rows to open offcanvas detail drawers and test create/transition forms.
4. Once approved, Tech Lead will open the implementation brief(s) and route development through Engineering Studio.
