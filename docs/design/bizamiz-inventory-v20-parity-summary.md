# Inventory V20 parity pass — summary (2026-12-16)

Worktree: `inventory-v20-parity`, branch `fix/inventory-v20-parity`. All changes are local
commits only; nothing was pushed, merged or deployed. No migration, schema, posting or
costing change.

## What changed, in priority order

1. **Cardex numeric crash**
   - `GET /api/inventory/stock-movements` now returns integer Rial text for `unit_cost` and
     `value_rial` (SQL `round(...)` plus `integerRialText` normalization). This stops the
     `numeric(24,9)` fractional tail from reaching `formatMoneyText`, which threw during
     render.
   - `InventoryLedgerSection` guards its unit-cost cells with `integerRialText` and falls
     back to `—` for malformed values.
   - Tests: `src/lib/stock-movements.test.ts`, `src/app/api/inventory/stock-movements/route.test.ts`.

2. **Retail catalogue camelCase mapping**
   - `RetailItemsSection` reads the API's camelCase `unitCost` / `unitPrice` fields instead
     of snake_case, so «بهای تمام‌شده» and «قیمت فروش» render real values.
   - Tests: new `src/app/dashboard/inventory/retail-items-section.test.tsx`.

3. **Old pre-V20 UI retired onto V20 primitives / `V18SlideOver`**
   - Deleted `src/app/dashboard/inventory/inventory-workspace.module.css`.
   - Retail stock-count detail modal → `V18SlideOver`; native warehouse `<select>` →
     `SearchableSelect`.
   - Retail return editor and return detail dialog → `V18SlideOver` (no Radix `Dialog`).
   - `InvoiceOcrPanel`, `VisionCountPanel` and retail reports loading/error panels →
     V20 `InventoryPanel`.
   - `VisionCountDialog` → `V18SlideOver` + `InventoryChip` source tabs, preserving camera,
     photo/video sampling, tagging and AI count flows.
   - Retail reports, retail documents valuation, stock-levels valuation and the V20 command
     header warehouse scope use `SearchableSelect` instead of native `<select>`.
   - Updated `inventory-responsive.test.ts` and `retail-parity.test.ts`; added
     `v20-source-guard.test.ts` which scans **both** `src/app/dashboard/inventory` and
     `src/app/dashboard/stock` for native `<select>`, Radix `Dialog`/`TabBar`, and
     non-approved CSS module imports.

4. **Rail filter and verified low-risk HTML alignment gaps**
   - Section rail filter input + clear button matching the approved preview, with a
     component test (`v20/inventory-v20-ui.test.tsx`).
   - Periodic costing visibility aligned to the HTML matrix: read-only documents register
     remains visible, barcode labels are perpetual-only; document register hides new/reverse
     actions when periodic.
   - Both document registers show per-row «وضعیت ثبت» badges using a derived read-only
     `posted` boolean added to the list payloads (same journal-entry `EXISTS` as the filter).
   - Removed the stray Korean glyph from the F&B document search placeholder and cleaned
     English developer leaks from retail reports copy.

## Commits

- `2ab574979` fix(inventory): guard cardex money formatting from numeric(24,9) tails
- `b3011f2eb` fix(inventory): read camelCase unitCost/unitPrice in retail catalogue
- `234675a20` refactor(inventory): retire pre-V20 count/return UI and old workspace CSS
- `dc9029dd2` feat(inventory): add V20 rail filter and align periodic visible sections
- `faae49441` feat(inventory): show document posting state and clean Persian report copy
- `486816788` refactor(inventory): move vision count to V18SlideOver and remove native selects
- Docs commit: `docs(design): record inventory V20 parity pass` (this change)

## Checks

- `tsc --noEmit`: passed (exit 0, final tree).
- Targeted inventory/stock/cardex suites: 20 files / 200 tests passed after final follow-up.
- Source guard `v20-source-guard.test.ts`: 4/4 passed across both folders.
- `npm run test:design`: 47/47 passed.
- Full `npm test` (before the final follow-up commit): 1774 files passed / 8 failed
  (21374 tests passed / 10 failed), failures being the known Windows/timeout environment
  cases outside inventory/stock (`desktop-*`, `cheques-section`, etc.).
- `npm run build`: passed (exit 0).
- `npm run test:db`: not run (no PostgreSQL configured/reachable here).

## Deliberately left alone

- Retail purchase detail inline expansion, retail count entry form layout, opening-stock
  inline review panel (existing `/api/*` flows; no schema/posting changes).
- Visual baseline was not re-recorded.
