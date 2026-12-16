# Inventory V20 — implementation record

Design contract: [`bizamiz-inventory-v20.html`](bizamiz-inventory-v20.html) (approved 2026-12-12),
peer set `bizamiz-{orders,orders-history,accounting,products,pos}-v19.html`.
Workflow: [`dashboard-redesign-workflow.md`](dashboard-redesign-workflow.md) step 4.
Branch: `feat/inventory-v20-redesign`. Local commits only; nothing was pushed, merged or deployed.

## What is implemented per phase

### Phase 1 — shell, warehouses, stock, counts

- **Shell** (`food-service-inventory-manager.tsx`, `v20/inventory-v20-ui.tsx`,
  `v20/inventory-v20.module.css`): two-row command header (title + real last-refresh pill,
  «ثبت رسید / حواله», «به‌روزرسانی», help; then business-date chip, warehouse scope, and
  costing / unit / industry pills), the dark 40px-grid inventory KPI strip with the status
  composition meters and last-document / last-count / open-purchase lines, and one grouped
  section rail with real group counts. There is no tab strip and no page-local chat: the
  assistant remains the shell's global dock.
- **Warehouses**: V20 panel, search + status chips, table and cards, and the create form moved
  into the shared 500px left-edge drawer (`V18SlideOver`).
- **Stock**: V20 panel with search, status chips carrying live counts, table/cards, and the
  command header's warehouse scope. The low/out KPI tiles drive the stock filter.
- **Counts**: register table/cards; «شمارش جدید» opens the count drawer (scanner, session tally,
  note, visual counter); a row opens the count detail drawer with amend/reverse. The count
  service rules (set-not-delta, separate shortage/surplus, reversal-only correction) are
  unchanged.
- **سند انبار (cardex)**: the approved register's movement ledger, read from the new
  `stock-movements` endpoint; newest 200 rows, type chips, search, entry/exit/balance and
  the period totals.

### Phase 2 — documents, items, suppliers, purchases

- **Receipt/issue form**: one `DocumentForm` shared by the full-width `documents-new` screen and
  the header's drawer. Two-column fields, the line editor with its live Rial total, the
  idempotency key/confirm/negative-stock flow unchanged. The invented «راهنمای سند» panel does
  not exist.
- **Document register**: V20 panel, kind chips + search + date/amount/creator/posting/sort
  filters, table/cards, export CSV/Excel and print, and the detail drawer with lines, linked GL
  entry, reversal history, print and reversal.
- **Items**: V20 catalogue panel; create/edit moved into the item drawer, with activation,
  deletion and the media-library photo field preserved. Barcode/label opens the barcodes section.
- **Suppliers**: V20 branch-alias list; «دفتر اشخاص» is the link to the one party directory, and
  the drawer links a party to this branch (the alias write path) or edits this branch's note and
  active flag. No second party form.
- **Purchases**: history in a V20 panel with its filters, rollup and CSV; the purchase draft form
  (with the invoice OCR panel and supplier-invoice fields) moved into the drawer. Per-row
  transition, settlement and return controls are unchanged.

### Phase 3 — operations

- **Production**: formula panel and production-orders panel; «ثبت تولید» opens the run drawer.
  Reversal stays on each run row.
- **Recipes**: menu-item recipe and modifier-effect panels (real endpoints).
- **Waste**: V20 register with the period total; «ثبت ضایعات» in a drawer, keeping the offline
  queue path and the exact-decimal validation.
- **Transfers**: V20 register with ship/receive/cancel; the two-step transfer form is in a
  drawer.
- **Barcodes**: preparation and per-item barcode panels, plus a label preview (name, unit, code,
  price) and the existing per-code print path.

### Phase 4 — periodic and retail

- **Periodic**: «بستن دوره» list and drawer; the period-end form posts the same
  `periodic-closings` API.
- **Retail**: the retail workspace now wears the same V20 shell and exactly 10 destinations —
  stock, warehouses, receipt/issue, documents, items, counts, opening stock, purchases,
  returns, reports. The follow-up parity pass moved every one of its panels off the pre-V20
  `SectionCard` look onto the shared V20 panel, toolbar, search and counted-chip primitives:
  the stock board carries the approved five sortable columns with a warehouse stat strip, the
  document register merges its eight columns into the approved five (the rest in the cell
  sub-line or the detail drawer) and opens its detail in the shared 500px left-edge drawer, purchase entry opens in the shared left-edge drawer from the
  register's own action, the reports summary strip uses the approved stat cards, and opening
  stock and counts wear the same panel. A new read-only `RetailItemsSection` reads
  `/api/stock/items` (products are created in the Products app); the retail count, purchase,
  return, opening-stock and reports panels keep their existing `/api/stock/*` implementations.

Visibility rule: `visibleInventoryTabs` yields **14** perpetual (all tabs except
«بستن دوره»), **8** periodic (14 − the seven perpetual-only instruments, plus «بستن دوره»),
and the retail manager lists **10**.

### Follow-up V20 parity pass — 2026-12-16

- **Cardex money crash**: `stock_movements.unit_cost` is `numeric(24,9)` (migration 0012), so
  the cardex read's raw `::text` carried a fractional tail that `formatMoneyText` rejects.
  `GET /api/inventory/stock-movements` now rounds `unit_cost`/`value_rial` in SQL and
  normalizes both as integer Rial text in the response; `InventoryLedgerSection` guards the
  same columns through `integerRialText` (falls back to `—`, never throws during render).
  Unit tests cover the helper and the route response.
- **Retail catalogue prices**: `/api/stock/items` returns camelCase `unitCost`/`unitPrice`;
  `RetailItemsSection` was reading snake_case and showed `—`. The screen now reads the
  camelCase contract and has a component test proving both amounts render.
- **Pre-V20 UI retired**: deleted `inventory-workspace.module.css`; the retail count detail
  uses `V18SlideOver` and its warehouse picker is `SearchableSelect`; the return editor and
  return detail use `V18SlideOver` (no Radix/Dialog); `InvoiceOcrPanel`, `VisionCountPanel`
  and the reports loading states use V20 `InventoryPanel`; `VisionCountDialog` moved from
  Radix `Dialog`/`TabBar` to `V18SlideOver` + `InventoryChip` with camera/tagging/AI flows
  unchanged; the remaining native selects (`InventoryCommandHeader`, retail documents
  valuation, stock levels valuation, reports valuation/sort) are `SearchableSelect`.
  `inventory-responsive.test.ts` was updated after deleting the old stylesheet, and
  `v20-source-guard.test.ts` now scans both `inventory/` and `stock/` for native `<select>`,
  Radix `Dialog`/`TabBar`, and non-approved CSS imports.
- **V20 rail filter and alignment gaps**: the section rail now filters sections by label
  with a clear button (matching the approved preview); periodic costing shows the read-only
  documents register and hides barcode labels (matching the HTML applicability matrix and
  the in-app periodic notice); both document registers show the approved «وضعیت ثبت» badge
  (`posted` on the list payload, derived from the existing source-linked journal-entry
  check); the F&B document search placeholder no longer contains the stray Korean glyph;
  and the retail reports copy no longer leaks `exact`/`cutoff`/`missingCostCount` terms.

## Endpoints

One read-only endpoint was added for the V20 «سند انبار» (cardex) section, which had no
source: `GET /api/inventory/stock-movements` (`requirePermission(inventory.view)`,
permitted-branch check, `locationId`/`type`/`q` filters, 200 newest rows, running balance
from the database's window function over `stock_movements`). The parity pass changed only
its response normalization: `unit_cost` and `value_rial` are rounded integer Rial text
(`round` in SQL plus `integerRialText`). No posting, costing or schema change. It has a
pure unit test (`src/lib/stock-movements.test.ts`) and a route test
(`src/app/api/inventory/stock-movements/route.test.ts`).

The parity pass also added the derived read-only `posted` boolean to the existing
`GET /api/inventory/warehouse-documents` and `GET /api/stock/warehouse-documents` list
payloads (the same `EXISTS` over `domain_events` the posting-state filter already used), so
the registers show «وضعیت ثبت» per row. No new endpoint and no write-path change.

The screens read, unchanged:
`/api/inventory` (+ `warehouses`, `stock-levels`, `low-stock`, `items`, `stock-counts`,
`warehouse-documents` and its `creators`/`[id]`/`[id]/print`/`[id]/reverse`, `purchases`,
`suppliers`, `waste` and `waste/analytics`, `transfers` and its actions, `barcodes` and bulk,
`production/formulas|runs`, `recipes`, `modifier-recipes`, `opening-stock`, `periodic-closings`,
`supplier-returns`), `/api/stock/*` (warehouses, items, stock-levels, counts,
warehouse-documents, purchases, returns, reports), `/api/business-day`, `/api/locations/active`,
`/api/parties`.

## Gaps and departures

- **Retail purchase detail** still expands inline under its row; the return editor/detail and
  count detail are now in the shared left-edge `V18SlideOver`. The retail count entry form
  remains an inline panel beside its history (existing `/api/stock/counts` flow). Moving those
  wholesale is a separate change.
- **Opening-stock preview** keeps its inline review panel and existing `/api/inventory/opening-stock`
  flow; no create-form API exists to back the preview's drawer.
- The `V18SlideOver` gained a 500px `sm` width, an optional description line and a Tab focus
  loop (shared with the V19 order drawers). This is the only shared-primitive change.
- The inventory section switcher is the workspace's own rail beside the content (the platform's
  established SectionNav arrangement); the global dashboard sidebar remains the app-level menu.
- The retail catalogue lists products read-only; creating/editing remains in the Products app
  by design.

## What each business variation shows

| Setup | Rail sections | What the screens show |
| --- | --- | --- |
| Hospitality · perpetual | **14** (all except «بستن دوره») | Warehouses, stock, counts, receipt/issue, document register, cardex, items, production, recipes, suppliers, purchases, waste, transfers, barcodes |
| Hospitality · periodic | **8** (the perpetual-only instruments and cardex hidden; «بستن دوره» replaces them) | Warehouses, stock, document register (read-only), items, recipes, suppliers, purchases, period close |
| Retail | **10** (its own list) | Stock, warehouses, receipt/issue, documents, items, counts, opening stock, purchases, returns, reports |

The counts are asserted by `inventory-nav.test.ts` (14/8) and `retail-nav.test.ts` (10).

## Checks actually run

### Parity pass — 2026-12-16

- **`node --max-old-space-size=6144 node_modules/typescript/lib/tsc.js --noEmit`** — exit 0
  on the final tree after the parity changes.
- **Targeted vitest** — inventory, stock, cardex route, warehouse-register and
  retail-document suites: **20 files / 200 tests passed** after the final follow-up; the new
  `v20-source-guard.test.ts` also passes (4 guard tests across both folders).
- **`npm run test:design`** — **47 passed** (design lint both realms, primitive lint, loading
  coverage, reference-screenshots) after the final follow-up.
- **`npm test`** — full suite on the parity branch before the final follow-up commit:
  `1774 passed | 8 files failed | 1 skipped` (`21374 passed`, 10 tests failed, 16 skipped)
  on this 1-CPU machine. The failures shown in the tail were the known environment-specific
  ones outside inventory/stock (`desktop-profile-registry` POSIX mode bits,
  `desktop-runtime-posture` timeout, `desktop-update-engine`/`desktop-update-policy-electron`
  Windows temp-file EPERM, `cheques-section` timeout). No inventory or stock test failed.
- **`npm run build`** — exit 0 on the final tree (full run after the follow-up changes).
- **`npm run test:db`** — **not run** (no Postgres configured/reachable in this checkout).

### Original implementation run (kept for history)

- **`node …/tsc.js --noEmit`** — exit 0 on the final tree (after `npm install`, which this checkout
  needed for `recharts`/`motion`).
- **`npm test`** — `1738 passed | 8 files failed | 1 skipped` (`21010 passed`, 9 tests
  failed) on this 1-CPU machine. Two of those were ours and are fixed: `loading-coverage`
  (the item drawer's seed effect made a fetch-on-mount component without a skeleton — the
  effect is gone, the drawer is keyed) and the MCP coverage matrix (the new read endpoint
  changed the route count; regenerated with `npx tsx scripts/write-mcp-coverage-matrix.mts`,
  now 1376 routes, 0 unclassified). The remaining failures are environment-specific and in
  files this change does not touch: `ai-approval-policy` (Windows path separators),
  `desktop-installer-staging` and `desktop-profile-registry` (POSIX mode bits; Windows
  reports `0o666/0o444`), plus four tests that time out at vitest's 15 s on this machine
  (`route-smoke`'s sign-out middleware, `cheques-section`, `queue-scope`'s first case,
  `client-bundle-boundary`). Every inventory, retail-navigation, cardex route and design
  test passes.
- **`npm run test:design`** — **47 passed** (design lint both realms, primitive lint, loading
  coverage, reference-screenshots).
- **`npm run build`** — exit 0 on the final tree. One clean attempt (`rm -rf .next`) crashed
  its page-data worker on this 1-CPU host (`code 4294967295`); the incremental retry compiled
  in 7.5 min, collected page data, generated 964 static pages and finished. Nothing in the
  failure pointed at a source error.
- **`npm run test:db`** — **not run**. Do not read this as a green database check.
- **Browser checks** (production build, real API, seeded hospitality business, then its
  costing switched to periodic and its industry to a retail trade, and reverted):
  - 1440×900, 768×1024, 375×812 in light and dark for each of the three setups.
  - `h1` = «انبار», rail sections 14 / 8 / 10, **0px horizontal overflow at every viewport and
    theme**.
  - Drawer: «افزودن انبار» opens the left-edge 500px drawer, focus moves inside it, and Escape
    closes it (checked on desktop and phone).
  - The only console/network entries were the shell's `/api/billing/wallet` 404 (platform
    billing is not configured in this local fixture) and aborted `_rsc`/health prefetches when
    a navigation superseded them; no inventory request failed.
  - Full-page screenshots were taken for each combination (kept under `D:/tmp-v20-shots`, not
    committed).

## Files changed

- Shell and primitives: `src/app/dashboard/inventory/food-service-inventory-manager.tsx`,
  `retail-inventory-manager.tsx`, `inventory-manager.tsx`,
  `v20/inventory-v20.module.css`, `v20/inventory-v20-ui.tsx`, `v20/inventory-hero.ts`
  (+ its test), `inventory-nav.ts`, `retail-nav.ts` (+ its test),
  `src/app/dashboard/v18/v18-ui.tsx` (slide-over `sm` width, description, Tab loop),
  `src/app/dashboard/v18/tokens.css` (that width/description), the page
  `src/app/(app)/accounting/inventory/page.tsx`.
- Screens: `warehouses-section.tsx`, `stock-section.tsx`, `stock-counts-section.tsx`,
  `documents-section.tsx`, `document-form-section.tsx`, `items-section.tsx`,
  `suppliers-section.tsx`, `purchases-section.tsx`, `production-section.tsx`,
  `recipes-section.tsx`, `waste-section.tsx`, `transfers-section.tsx`,
  `barcodes-section.tsx`, `periodic-closings-section.tsx`,
  `inventory-ledger-section.tsx`, `retail-items-section.tsx`, and the retail
  `src/app/dashboard/stock/warehouses-section.tsx` / `stock-levels-section.tsx` touch-ups.
- Cardex: `src/app/api/inventory/stock-movements/route.ts` (+ route test),
  `src/lib/stock-movements.ts` (+ test).
- Test gate updated for the approved drawer: `src/app/dashboard/stock/warehouse-documents-responsive.test.ts`.
- This evidence file. No migration, no schema change, no posting/costing change.

### Parity pass files (2026-12-16)

- `src/lib/stock-movements.ts` (+ test), `src/app/api/inventory/stock-movements/route.ts`
  (+ test), `src/app/dashboard/inventory/inventory-ledger-section.tsx`.
- `src/app/dashboard/inventory/retail-items-section.tsx` (+ new component test).
- Deleted `src/app/dashboard/inventory/inventory-workspace.module.css`;
  `src/app/dashboard/stock/stock-count-section.tsx`, `returns-section.tsx` (+ test),
  `src/app/dashboard/inventory/invoice-ocr-panel.tsx`, `vision-count-panel.tsx`,
  `vision-count-dialog.tsx`, `src/app/dashboard/stock/reports-section.tsx`,
  `src/app/dashboard/inventory/inventory-responsive.test.ts`,
  `src/app/dashboard/stock/retail-parity.test.ts`.
- `src/app/dashboard/inventory/inventory-nav.ts` (+ test),
  `food-service-inventory-manager.tsx`, `documents-section.tsx`,
  `src/app/dashboard/stock/documents-section.tsx`, `stock-levels-section.tsx`,
  `src/lib/warehouse-document-register.ts`, `src/lib/warehouse-document-service.ts`,
  `src/lib/retail-warehouse-document-service.ts`.
- `src/app/dashboard/inventory/v20/inventory-v20-ui.tsx` (+ test),
  `v20/inventory-v20.module.css`, and new `v20-source-guard.test.ts`.
- `docs/design/bizamiz-inventory-v20-implementation.md` and
  `docs/design/bizamiz-inventory-v20-parity-summary.md`.

## Security review note

The background security review of the Phase 1 commit did not complete (the review API answered
HTTP 404); details are in `C:\Users\hamid\.claude\security\log.txt`. The push review will run if
this branch is pushed from Claude Code.
