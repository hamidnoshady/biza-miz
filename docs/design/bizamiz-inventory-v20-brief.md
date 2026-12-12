# Inventory V20 - platform implementation brief for Claude Code

Approved design: `docs/design/bizamiz-inventory-v20.html` (copy in repo root docs/design, source of truth for look and behaviour).
Reference peers: `docs/design/bizamiz-orders-v19.html`, `bizamiz-orders-history-v19.html`, `bizamiz-accounting-v19.html`, `bizamiz-products-v19.html`, `bizamiz-pos-v19.html`.
Workflow: `docs/design/dashboard-redesign-workflow.md` (step 4) and `AGENTS.md` scope rules.

Hamid approved the V20 HTML on 2026-12-12. Implement it in the platform. The preview is the visual contract; the platform keeps real data, real permissions and real posting rules.

## Objective

Replace the current inventory workspace UI at `/accounting/inventory` (canonical route, `src/app/(app)/accounting/inventory/page.tsx`, `src/app/dashboard/inventory/*`, retail uses `src/app/dashboard/stock/*` sections where applicable) with the approved V20 design, for every business variation it covers:

- hospitality, perpetual costing: 14 sections
- hospitality, periodic costing: 8 sections
- retail: 10 sections (stock, warehouses, receipt/issue, documents, items, counts, opening stock, purchases, returns, reports)

Section list and visibility rule stay in `src/app/dashboard/inventory/inventory-nav.ts` (`INVENTORY_TABS`, `PERPETUAL_ONLY_TABS`, `visibleInventoryTabs`). Do not invent a second nav. Retail-only screens keep coming from the retail model, not from a second route.

## Hard rules

1. **Compose, never re-derive.** Use `page-chrome.tsx` (`PageShell`, `PageHeader`, `SectionCard`, `cardClass`, `TabBar` where a tab is genuinely a tab, `EmptyState`, `KpiCard`), `data-table.tsx`, `filters.tsx`, `section-nav.tsx`, `ui.tsx` `Button`/`inputClass`/`Field`/`ErrorBox`, `JalaliDatePicker`. Two lints fail copied Tailwind shapes; run `npm run test:design`.
2. **No page-level AI chat.** The chat is the global dock already mounted by the shell (`src/app/dashboard/dashboard-ai-dock.tsx`, used from `src/components/ai/tenant-assistant-frame.tsx`). Never render a second assistant inside inventory, and never copy the preview's `ai-dock` markup. If the real dock differs visually from the preview, that is a shell-level issue to report, not to fork.
3. **Sidebar is the only section switcher.** No tab strip under the hero, on any viewport.
4. **No create button floating under fields.** Create actions live in the panel header beside the export/secondary action and open a left-edge RTL offcanvas drawer, 500px, `x` close, focus trap, Escape, scroll lock, footer buttons.
5. **Real APIs only.** Reuse `/api/inventory/*` and `/api/stock/*` (listed below). Add an endpoint only when a screen genuinely has no source; when you add one it needs: `requirePermission` matching the existing key, branch/tenant scoping, input validation, a unit test, and no change to posting or costing semantics. Never fabricate numbers or keep the preview's fixture layer.
6. **Server-side truth.** Permissions (`inventory.view` plus the write keys already used), branch scope and RLS stay as they are. Never weaken a check to make a screen simpler.
7. **Shamsi only.** Every date rendered or entered goes through `src/lib/jalali.ts` / `JalaliDatePicker`. Money uses `formatMoneyText`/`useMoney` in the business display unit; storage stays integer Rial.
8. **Delete what the redesign supersedes** in the same change, only after checking static references, dynamic imports and tests. Keep shared code that other pages still use.
9. **Do not weaken gates.** No skipped tests, no deleted assertions, no new visual baselines. Do not run `npm run test:visual:update`.
10. **Stay inside inventory.** Do not restyle CRM, Growth, Website, POS, products or accounting pages. If the approved inventory look needs a shared primitive change, make the smallest additive change and report it.

## Backend map (verify before writing UI)

Inventory: `warehouses`, `stock-levels`, `location-items`, `low-stock`, `items`, `stock-counts`, `warehouse-documents` (+ `creators`, `[id]`, `[id]/print`, `[id]/reverse`), `purchases`, `suppliers`, `waste` (+ `analytics`), `transfers` (`ship`/`receive`/`cancel`), `barcodes`, `production/formulas|runs`, `recipes`, `modifier-recipes`, `opening-stock`, `periodic-closings`, `supplier-returns`, `write-downs`, `item-write-downs`, `valuation-reconciliation`.
Retail stock: `src/app/api/stock/*` - `stock-levels`, `items`, `warehouses`, `counts`, `warehouse-documents`, `purchases`, `returns`, `reports`, `reorder`, `batches`, `transfers`.

Expected gaps to check and close only if real: pagination/search on list endpoints the preview shows with search and status chips; a returns list for retail (`stock/returns` exists); a reports endpoint already exists. If a preview element has no source (e.g. a KPI the API cannot compute), show a real empty/unknown state rather than inventing a number, and report it.

## Phases (commit locally after each green phase)

**Phase 1 - shell and core stock.** Two-row header (title + sync pill, actions), section sidebar with counts, `warehouses` (list + inline create drawer), `stock` (search, branch filter, status chips, table + phone cards, record drawer), `counts` list and record view. Remove the tab strip, the loose create button and any page-local chat.

**Phase 2 - documents and catalogue.** `documents-new` receipt/issue form (two-column fields, line table with live total, no `راهنمای سند` panel, full width), `documents` list + detail + print/reverse, `items` list + create/edit drawer, `suppliers`, `purchases` list + form.

**Phase 3 - operations.** `production`, `recipes`, `waste`, `transfers`, `barcodes` (label preview + print path), each with its drawer/panel and real endpoints.

**Phase 4 - periodic and retail.** `periodic-closings` for periodic businesses; retail `opening-stock`, `returns`, `reports`, retail stock/counts/document variants. Verify the visibility rule produces 14/8/10.

**Phase 5 - verification and cleanup.** Full check gate, keyboard/focus/RTL pass, dead-code removal, and a written evidence file `docs/design/bizamiz-inventory-v20-implementation.md` with: files changed, endpoints reused/added, checks actually run with results, what each business variation shows, and anything still open.

## Checks (run and report honestly)

```
npx tsc --noEmit
npm test
npm run test:design
npm run build
```

Targeted vitest for every touched section and any new route/lib. `npm run test:db` only if a Postgres is reachable; otherwise say it was not run. Browser checks at 1440x900, 768x1024, 375x812 in light and dark, for all three business setups, plus loading/empty/error/permission-denied states, drawer focus and Escape, and horizontal overflow.

## Boundaries

- Branch `feat/inventory-v20-redesign` off current `github-main`. Local commits only: no push, no PR, no merge, no image build, no staging or production deploy. Those wait for Hamid's acceptance.
- No schema migration, no costing/posting change, no new tenant-scoped table. If a phase needs one, stop and report.
- Final message: what is implemented per phase, what the checks actually returned, files changed, endpoints added, and unresolved items. Do not claim deployed.
