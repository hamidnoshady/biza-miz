# Bizamiz inventory redesign review

## 1. Executive Summary

The V19 standalone preview is ready for Hamid's approval. It covers the shared inventory workspace with hospitality, retail and hospitality periodic-costing variations. Claude Code built the HTML using the installed frontend-design skill and the local Bizamiz redesign workflow. HQ verified and refined the HTML and prepared this implementation handoff.

- Route reviewed in both staging demos: https://staging.bizamiz.ir/accounting/inventory
- Source baseline: GitHub `hamidnoshady/biza-miz` main at `cc26c256d7d9a391dd3d3716796ee151e364d23e`, matching the local checkout.
- The HTML contains fictional data and no live requests. Operations that need real providers or accounting postings appear as in-context summaries or sample interactions.
- GitHub baseline [test passed](https://github.com/hamidnoshady/biza-miz/actions/runs/48944634015). [Shippables](https://github.com/hamidnoshady/biza-miz/actions/runs/48944634078) and [desktop installer](https://github.com/hamidnoshady/biza-miz/actions/runs/48944634011) failed in desktop jobs. These runs precede the preview. HQ ran eight focused local test files with 50 passing tests.
- Scope stops at the HTML review. Implement only after Hamid explicitly approves the preview.

## 2. Current Code Situation

[The canonical route](https://github.com/hamidnoshady/biza-miz/blob/cc26c256d7d9a391dd3d3716796ee151e364d23e/src/app/%28app%29/accounting/inventory/page.tsx) obtains a session, looks up the active member and the business industry, requires inventory viewing, then checks the inventory or stock module. Food service also requires the inventory feature. The page renders `PageShell`, `PageHeader`, contextual learning and `InventoryManager`.

- **Hospitality demo.** Verified read-only access to all 13 sections covering warehouse list, on-hand, count, new receipt/issue, history, items, production, consumption recipes, suppliers, purchases, waste, transfer and barcode/labels. This model uses `inventory_items` and the food-service inventory ledger. It links to the existing accounting reports.
- **Cosmetics retail demo.** Verified read-only access to all 10 sections covering warehouse creation, warehouse list, new receipt/issue, history, on-hand, count, opening stock, purchase, returns and reports. The stock document form exposed batch and Shamsi expiry fields. This model uses `items`, `item_stock` and item batches.
- **Code-derived.** Hospitality periodic costing uses `visibleInventoryTabs` in `src/app/dashboard/inventory/inventory-nav.ts` to gate operations and expose period closing. The periodic demo and roles other than the two demo owners were not observed live. The HTML represents a read-only role so the proposed failure/permission design can be reviewed.
- **Editing boundary.** Staging inspection opened views and forms. It did not submit stock documents or other business mutations. No demo records are included in the files.

## 3. Current Architecture

The route lives in Biza-Miz. This repository owns the page, capabilities, both stock domains, PostgreSQL records and accounting posting logic. No second application repository is needed for this page. The shared shell owns global navigation, current branch and command search. Inventory owns local workflow navigation.

| Workflow | Trace |
| --- | --- |
| Warehouse stock read | UI manager or stock-level panel → `GET /api/inventory/stock-levels` or `GET /api/stock/stock-levels` → authenticated tenant scope, inventory view permission, branch ID validation and branch authorization → model-specific stock and valuation query → UI states and stock rows. |
| Stock receipt or issue | Warehouse document form → respective `POST /api/{inventory,stock}/warehouse-documents` → tenant scope, inventory adjustment permission, validated branch and line data → model-specific service posts stock movements and applies its accounting rules → result, error or history refresh. The supplier on the hospitality warehouse receipt is informational. Purchases own the supplier invoice flow. |
| Document registry | UI filters → corresponding warehouse-documents GET → inventory view permission → authorized location set (or an explicitly authorized location) → filtered stock records → document register, details and separately authorized reversal or print. |
| Counting and purchasing | Hospitality `/api/inventory/stock-counts` and `/api/inventory/purchases` and retail `/api/stock/counts` and `/api/stock/purchases` have independent route and service contracts. Keep their signed quantities, cost, posting, batch and reversal rules with their owners. Camera count and invoice extraction have their own permissions and availability. |

`src/lib/inventory-workspace.ts` chooses the adapter. `src/app/dashboard/inventory/inventory-manager.tsx` selects `FoodServiceInventoryManager` or `RetailInventoryManager`. The two managers keep the corresponding operations and end points. Hospitality services include `src/lib/inventory-service.ts` and exact-cost helpers. Inventory and exact-cost migrations live under `migrations/`. Retail behavior also has targeted batch and inventory-count integration coverage under `integration/`.

## 4. What Is Already Good

- One public route and model selection at the server entry point.
- Distinct stock and accounting adapters preserve industry-specific records and posting safeguards.
- Explicit branch authorization occurs in checked stock and warehouse-document routes. Role props are useful to guide presentation.
- Shared design primitives, Shamsi date controls and linked accounting reports are available for the implementation.
- Existing stock-level, purchase, retail batch, returns and warehouse document tests give concrete regression cases.

## 5. Problems and Gaps

- Thirteen small hospitality destinations and ten retail destinations compete for attention. The current grouped sections should give way to a compact command header and a short set of high-frequency tabs.
- Staging has a six-column warehouse list plus incidental inline form details. Several operations use an always-visible form. Keep lists easy to scan and move entry/detail to the left drawer or the existing dedicated page.
- Current UI includes technical storage names in hospitality reporting help and English acronyms in item entry. Use Persian copy and a common human-readable status/error dictionary.
- Confirm client-scope behavior for branch changes and in-flight requests during implementation. Measure loading/failure states on both adapters before changing common state. The browser audit did not establish race conditions or unauthorized access.
- The standalone preview prototypes stock, document, count and detail interactions. Provider-dependent flows and some specialty operations are illustrated rather than posted or exercised end to end.

## 6. Dead / Legacy / Duplicate Areas

- No legacy route or file was confirmed safe to remove during the visual review.
- Both domains have similar warehousing, filtering and register presentation. The useful consolidation target is shared UI and reusable presentation rules. Keep each domain's contract and posting policy.
- Check legacy inventory links through the canonical route map, tours, shortcuts, dynamic imports, desktop/offline entry points and integrations before proposing removals. Check reference and visual baseline files separately. Protect deep links and compatibility redirects.

## 7. Recommended Target Architecture

Keep the canonical route and single mounted shell. Build one inventory presentation layer with common filters, operation navigation, tables/cards, drawers, local status/error mapping and state rendering. Use a typed capability model derived from existing server-side decisions to select the panel set and its allowed actions. Keep tenant configuration, exact-cost rules, operational validation, reports and posting in their current owning services. Avoid fetching data for inapplicable or hidden tabs. Revalidate affected reads after a successful mutation. Cancel stale branch/filter responses or otherwise prevent them from painting stale data. Make mutation failures observable with existing error and request context, without tenant records in diagnostics.

## 8. Recommended UX/UI

- Use the V19 shared shell, Persian RTL, embedded Vazirmatn reference, light/dark tokens, a two-row command header and a compact dark overview band. Fit branch selection and the primary action at narrow widths.
- Default to stock and warehouse visibility. Group the remainder under documents, counts, items and operations/purchasing. Use a closing destination only in the applicable hospitality mode. Add a task-oriented tab label and an active state visible to keyboard users.
- Sort and filter in context. Present at most five main desktop columns and corresponding two-column card fields at 769px and below. Retain the selected branch and local search where the user still needs them.
- Use the left-edge drawer with initial focus, focus containment, Escape, returning focus, inert closed state and a sticky footer. Preserve dedicated form routes where they already own the workflow. Use viewport-clamped Saturday-first Shamsi dates and left-to-right isolation for signed amounts.
- Give loading, empty, retry and permission cases distinct responses. Use truthful microcopy for reversals, fiscal close, batch expiry, informational supplier and stock-changing versus report-only actions. Support reduced motion and keyboard/mobile targets. Preserve the canonical assistant and account controls from the global shell.

## 9. Recommended Functions

Provide inventory read/search, warehouse selection, low/out-of-stock filters, recently changed status and safe record details. Preserve warehouse creation, document receipt and issue, filters/history/print/reversal, counted stock and discrepancies, and branch-scoped stock. Compose retail batch expiry, opening stock, returns and stock reporting. Compose hospitality recipe and modifier consumption, purchases/invoice scanning, production, waste, transfer, suppliers, barcodes and period closing. Keep barcode scan errors explicit and show reversible corrections where the service permits them. Preserve purchase payable and tax semantics. Review desktop scans and any branch-to-branch state transitions before changing handler behavior.

## 10. Security and Permissions

Keep page membership and module/feature gates, explicit route permissions, server-side tenant scope and branch-level authorization. Treat preview role switches as display examples only. Reuse effective permission keys and validated allowed branches. Preserve independent create, adjust, purchase, status transition, reversal, report, export and media permissions where they differ. Verify idempotency and accounting consistency for retries and reversals. Use test fixtures with at least two tenants and two authorized/unauthorized branches. Record permissions by handler, not by whether the client presents a control.

## 11. Data / API Changes

The redesign can begin by mapping existing responses to presentation models. Continue to accept canonical identifiers and API date formats. Render Shamsi on screen and use the selected business currency display against existing stored money conventions. Preserve ledger shape, quantities, units, batch metadata, floor and negative-stock rules, and current response/error contracts. If a backed-data gap remains for an approved KPI or filter, confirm the query owner, cardinality, permissions, caching and existing consumers before introducing a shared contract. An aggregate may only summarize branches the current user can access. Plan migration and rollback only for an approved, necessary storage change.

## 12. Testing Requirements

- **Preview.** Browser checked three viewports (1440×900, 768×1024, 375×812), two themes, and hospitality perpetual, hospitality periodic and retail modes. Each combination stayed within the viewport. Tested multi-character stock search with focus, branch scoping, keyboard stock sorting, reader control, state selectors, and the mobile Shamsi drawer and Escape focus return. The standalone font loaded without external resource requests.
- **Current tests.** 50 passed in eight focused files: `src/lib/inventory-workspace.test.ts`, food-service/retail stock-level and purchase route tests, food-service warehouse-documents negative-stock gate, retail returns and retail batches. No new platform tests, full build or Staging implementation gate ran in this phase.
- **Implementation gate.** Exercise both domains and costing modes, viewer/adjuster permissions, tenant/branch isolation, stale reads, duplicate submissions and reversals. Check batch expiry and Shamsi conversions, breakpoint/card behavior, drawer keyboard/focus, dark contrast and real empty/error/retry conditions. Run the existing design and visual checks without re-recording baselines absent authorization. Run repository lint, typecheck, unit, DB integration, build and applicable CI on the exact final head.

## 13. Full AI Coding-Agent Prompt

> Implement the approved design for `https://staging.bizamiz.ir/accounting/inventory` in `hamidnoshady/biza-miz` only after Hamid explicitly approves `docs/design/bizamiz-inventory-v19.html`. Use the approval and this document as scope. If it is absent, stop before platform edits and keep the preview available for review.
>
> Start with the latest authorized remote GitHub branch and verify the exact head, active ownership, related issues/PRs, current CI results and local test baseline. Read `AGENTS.md`, `CLAUDE.md`, `docs/design/dashboard-redesign-workflow.md`, `docs/design-system.md` and the installed frontend-design skill. Inspect both live staging demo models read-only. Recheck every assumption against source and existing tests before edits. Trace UI → request → parsing/validation → tenant/member/module/feature and branch permissions → service → persistence/accounting → response → UI. Check every affected entry, including navigation, deep links, guided tours, desktop/offline behavior, reporting, scans, and dynamic or external consumers. Preserve any correctly working code or in-progress PR work.
>
> Implement the approved two-row header, overview, compact domain-sensitive tabs, warehouse and item browsers, search/filter/sort, mobile cards and responsive left drawers using shared components. Keep Persian labels, status semantics, Shamsi pickers, selected business money format, loading/error/empty states, keyboard navigation, focus restoration, reduced motion and accessible touch targets. Map hospitality perpetual and periodic menus and relevant retail capabilities to the same route. Bring all applicable live actions and states through the approved design, using real API data. Preserve supplier, purchase, opening stock, retail batch and returns, counts, production, recipe, waste, transfer, barcode and costing policy owned by their current modules. Keep global shell, assistant and nav shared.
>
> Fix confirmed in-scope bugs at the root and complete the approved functionality. Reuse existing backend endpoints and domain services. Share the UI/view models and centralize duplicated presentation/configuration where proven equivalent. Preserve separate inventory and retail records, posting guards and reversal semantics. Verify role, tenant and branch authorization in server handlers and service boundaries. Preserve validation, idempotency and retry/concurrency behavior. If a contract must change, update all consumers and tests together and document compatibility. Create a versioned migration and rollback plan only if data changes require one, with tenant policies covering new tenant tables. Find and safely remove only confirmed obsolete UI, routes, APIs and styles after verifying static and indirect users. No placeholder production handlers, mock rates, invented metrics or TODO implementations.
>
> Add focused regression, unit, integration, permissions and tenant/branch-isolation tests for changed behavior. Cover both inventory APIs, read-only versus write audience, guards for unauthorized locations, warehouse transfers, negative stock, posting/reversal/retry, Shamsi date and amount formatting, and interaction parity. Do the complete approved job. Run formatting checks, lint, `npx tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:design`, appropriate visual/regression checks, `npm run build` and applicable CI. Record the exact tested head and individual results without disabling tests, weakening assertions or updating a visual baseline without specific approval. Treat existing desktop CI failures separately from the changed inventory behavior.
>
> Check the staged version at the recorded commit through the repository's existing staging workflow after the approved scope permits it. Verify the actual URL for demo hospitality, retail and applicable capability variants. Do not write to real customer stock during acceptance. Production promotion requires separate authorization under the redesign workflow.
>
> Report these headings with links, exact commands and evidence where available: **Implemented**. **Bugs fixed**. **Architecture changes**. **UX/UI changes**. **Security changes**. **Dead/legacy code removed**. **Tests added/updated**. **Exact verification/CI results**. **Genuine remaining issues**. Distinguish preview acceptance, code verification and deployed verification.

