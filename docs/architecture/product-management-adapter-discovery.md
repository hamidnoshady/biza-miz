# Product Management adapter discovery (ESH-167)

Status: **partial implementation**, not the epic's acceptance. This is a map
of existing entry points and known gaps, not a claim that all operations are
available from the shared workspace. No duplicate product data models or sync
contracts were introduced.

## Catalogue entry and domain boundaries

Retail eligibility comes from `RETAIL_CATALOGUE_INDUSTRIES` in
`src/lib/industries.ts`. `catalogueAdapterFor` maps every member to its native
catalogue entry. A new retail industry requires an explicit adapter at type-check
time. `/accounting/products` reads jewelry pieces and watch models/physical
units from their native branch APIs and embeds the existing automotive stock
manager. Automotive creation embeds the native acquisition flow; jewelry pieces
and watch models use their native creation APIs. Jewelry's price page reads the
native gold-rate board; watch reports use the native warranty/repair report, and
jewelry reports read native weight reconciliation and consignor balances. These are partial adapters, not a complete set of
operations. Variant APIs remain restricted to the five variant workspace trades;
broadening this guard without replacing those implementations would be unsafe.

| Industry | Existing catalogue / stock entry | Native supporting operations | Shared workspace status |
| --- | --- | --- | --- |
| Jewelry | `/accounting/jewelry`; `/api/jewelry/items` | Gold rates `/api/jewelry/prices`; consignment, reports and weighted-item services | Native weighted list, piece creation, read-only gold-rate board and read-only reconciliation/consignor reports; read-only native attributes; editable pricing and attributes still need shared-page work; existing piece barcodes print with native purity and net weight. |
| Watch | `/accounting/watch`; `/api/watch/items`, `/api/watch/units` | Serialized unit, warranty, repair, reservation and return APIs | Native model/serial list with structured facts, model creation and native warranty/repair reports; read-only model attributes; serial intake, pricing, editable attributes and richer detail still need shared-page work; existing model barcodes print with the native reference (not unit serials). |
| Accessories | `/accounting/products`; `/api/accessories/items` | `trade-goods-service`, variant report API | Existing variant workspace; needs epic UX and safety review. |
| Cosmetics | `/accounting/products`; `/api/cosmetics/items` | Batch/expiry inventory and `/accounting/cosmetics` specialist operations | Existing variant workspace; batch/FEFO and label experience need review. |
| Wholesale | `/accounting/products`; `/api/wholesale/items` | Trade-goods and price-list services | Existing variant workspace; conversion and bulk pricing need review. |
| Tools & Fittings | `/accounting/products`; `/api/tools-fittings/items` | Trade-goods and variant report API | Existing variant workspace; technical attributes need review. |
| Haberdashery | `/accounting/products`; `/api/haberdashery/items` | Trade-goods and variant report API | Existing variant workspace; attributes and label experience need review. |
| Automotive | `/accounting/automotive`; `/api/automotive/vehicles` | `automotive-service`, stock, reservations, sales and trade-ins | Native stock board and acquisition at shared list/new URLs; branch-scoped asking-price editor with history and read-only native stock/sales summary at shared prices/reports URLs. read-only native vehicle attributes; other price fields, editable attributes and guided-form improvements still needed; labels use the printing catalogue. |

The specialists' operation pages remain reachable at their existing URLs.
Food Service and service/project industries do not have this catalogue entry.

## Page/API audit and follow-up

* Variant implementations of the shared pages retain the five-trade
  `requireProductWorkspace` guard and native API mapping; implemented specialist
  entries use separate native gates and APIs. `requireProductWorkspaceForApi`
  guards shared product APIs; specialist APIs retain their own guards. Do not
  widen these guards until the specialist implementations and permission
  mapping exist.
* The barcode-templates page now presents the existing capability-filtered
  printing catalogue for all eight retail trades, with industry samples and
  paper information. Native catalogue read permissions control access;
  `settings.manage` gates saved designs and template/rule writes, and
  `printing.execute` gates sample printing. Readers without settings access
  see built-in previews only. Printer test jobs still use the existing generic
  sample rather than the trade-specific preview data; the page explains this,
  and unsaved designs cannot be test-printed from this product view. Native
  jewelry-piece and watch-model label data now come from their branch's
  actual item/barcode and attributes; the shared page can print those existing
  codes with `printing.execute`. Jewelry labels include exact net weight and
  purity; watch model labels include the reference, never an arbitrary physical
  unit serial. Neither presents a variant-stock price as a specialist sale price.
  Preview examples use those fields but printer test jobs still use generic
  samples. For jewelry and watch, `inventory.adjust` separately permits assignment
  of a
  supplied, check-digit-valid EAN-13 or UPC code to an existing native item;
  the write checks the active branch and locks the item, and never mints a
  replacement code after an uncertain response. Legacy codes without bar
  rendering are not offered as scannable prints. Automated code generation,
  vehicle-specific labels and actual hardware/preview parity still need
  verification before epic acceptance. Existing branch weight-encoding patterns are
  offered separately, only to previously supported variant trades with both
  read permissions and only when patterns already exist; failed loading is
  reported, not treated as empty. Their mutation permissions and branch
  isolation remain in force. There is no weight-capability assumption or
  deletion of existing data. A canonical capability for **new** weight-scale
  setup is still needed; this increment does not claim it exists.
* Optional capabilities such as barcode, repairs and batch/expiry must come from
  `industry-profile.ts`; barcode capability alone does not mean weight encoding
  is supported. No new capability assumptions are made in this increment.
* Watch model and jewelry piece creation now commit the native item and its
  required attributes in one tenant transaction, so validation/database failures
  cannot leave an orphan item. Real PostgreSQL regression tests exercise commit
  and rollback. The existing item event remains best-effort as before.
* The jewelry/watch creation forms require native inventory view and adjust,
  save one device-local draft per user and resolved branch, and send the branch
  they were opened for as a precondition. A lost or unclassified response locks
  the draft until the operator checks the original branch before retrying. This
  is not server-side idempotency: concurrent tabs/devices and an operator
  overriding that warning can still duplicate a creation. Watch serial intake is
  separate and is not part of this model form; other native operations remain
  in the specialist managers. Jewelry reports require inventory view and
  reports view; weight counts are branch-scoped, while consignor balances are
  business-wide. The projection makes no count or payout mutations.
* The shared list is still missing richer specialist detail, stock movement and
  channel information; the native acquisition form does not yet meet the epic's
  draft/review requirements. The jewelry gold-rate board is read-only. The
  existing gold-rate upsert replaces the day's row (and clears buy-back rate if
  omitted), so safe editing, history and conflict handling need dedicated work
  before treating it as an audited shared price editor.
* Shared specialist attributes show native watch model specifications, jewelry
  purity/weight/stone details, and vehicle specifications in the active branch,
  using the same specialist read gates and APIs. These views are read-only: they
  are not a variant option registry, and safe attribute editing, history and
  conflict handling remain outstanding. Watch catalogue reads now include the
  extended case/bracelet fields already stored by the native model service.
  For vehicles with only a Gregorian model/production year, this view does not
  invent a Shamsi year from an imprecise year-only value.
* Automotive shared pricing changes only the native vehicle's asking price,
  requires `vehicles.view` for reading and `vehicles.price_edit` for writing,
  and leaves floor, wholesale, promotional and cost fields untouched. Existing
  audited history is reused and cost redaction remains native. A forward-only
  revision column enables a post-lock compare-and-swap, including price changes
  back to the same value; legacy native callers may omit the precondition. The
  shared editor also binds its preview to the active branch and requires a fresh
  read after uncertain responses. Migration 0298 must be applied before deploying
  the updated service. The report uses the branch-scoped automotive overview and
  requires both vehicle and report view; financial figures remain cost-gated.
  It is a summary, not the epic's full report/export or price-management suite.
* Variant pricing and attributes currently use the shared variant-oriented services;
  jewelry gold pricing and automotive vehicle permissions must remain native.
  Catalogue row controls now use the actual stock, metadata and integration
  permissions; metadata writes additionally require `inventory.adjust` along
  with the existing `menu.edit`. The new-product nav entry requires
  `inventory.adjust`. Remaining screens, audit/history, conflict handling and
  stable attribute options still require the full epic review.
* Import must continue through the universal reconciliation work (ESH-99 and
  ESH-166); Woo/CMS mappings and acknowledgement semantics must remain unchanged.
  No new publication or offline capability is implied here.
* The route tests cover eligibility, permission checks and native entry selection, but do not
  replace database, integration, full responsive/RTL, accessibility, or visual
  screenshot QA across the eight industries. Those remain required before
  marking the epic done.

## Product source reconciliation (ESH-257, #1753)

The unit of identity is a local catalogue ID, not a SKU, display name, store
listing or stock balance. Resolve the authorized active branch first, then
apply the trade's catalogue rules. For variant trades (including fashion),
untracked simple goods and family/variant rows are supported; cosmetics also
supports batch rows. Zero stock and an unpublished draft do not exclude a
supported row. An inactive flag does not make a row active again, and a
non-sellable flag is not a stock balance or permission to sell. Inventory's
non-family, active stock list can include tracking types the trade catalogue
doesn't support. Do not use that stock API as a catalogue or use its totals
as the Products totals. Watch serial models, jewelry weight pieces, vehicles,
food menus and service templates keep their own read rules.

| Source | Identity and inclusion | Pending or not eligible |
| --- | --- | --- |
| Manual / Inventory | Same branch `items.id` where the native catalogue supports the record. `item_stock` holds quantity and cost; it does not define or create product identity. | Stock-only/internal and unsupported tracking must not be converted to sellable goods to make totals match. A reliable stock-only classification for existing variant rows is not established by this fix. |
| WooCommerce | `integration_mappings` resolves `(business, connection, product object ID)` to a local ID; a variation's remote parent ID is a separate sync fact. `upsertProductFromWoo` can materialize a simple item, parent or child. The variant Products source filter matches every scoped provider, while the existing badge keeps the oldest in-scope mapping. Per-store detail remains behind the integration-view grant. | Remote-only, unresolved identities and SKU collisions stay in Woo/reconciliation. A generic Woo row with `tracking='none'` is not a watch model or jewelry weight piece. A separate reviewed specialist reconciliation path is required; don't infer serials, weight or purity. |
| Reviewed CSV / workbook | `/api/data/catalogue` resolves the active branch and parses CSV or workbook into `stageCatalogue` / `applyCatalogue`. Approved compatible goods get a canonical ID and a verified `source_identities` entry where there is a stable external key. New catalogue rows are drafts. Watch file models are serial-tracked; no quantity invents physical units. A verified file identity from a file run scoped to the item's branch appears as the `file` source provider and matches the «فایل / اکسل» filter; it does not expose the file name, source key or row key in the board badge. The board is still not a file audit report. | Preview does not create rows. Conflicts, invalid rows and unsupported values stay in the run with reasons. General data-transfer jobs use a separate reconciliation profile; do not assume equivalent eligibility or persisted identity for every legacy CSV. |
| Eshobe CMS | `website_product_map` can reference an existing local item or menu item under a connection. The canonical local row is listed under the same native rules regardless of its website link; when the link is branch-scoped it also appears as the `website` source provider and matches the «وب‌سایت (CMS)» filter. That is an outbound/local link, not an inbound CMS import. | `createCmsProduct` / `upsertWebsiteProduct` write website content; `website/sync-service.ts` projects local rows outward. No inbound CMS-only-to-Accounting application was verified. Remote-only CMS rows stay outside the local set; a reviewed inbound import/link or explicit remote-only reconciliation flow is separate work under #1667, not claimed by this fix. |

Filter and count the authorized local set, not the source rows. One row may
show several providers; the representative badge prefers an in-scope store
mapping, then verified file provenance, then a website link, while the source
filter can match any of them. Branchless legacy store/website connections
follow the existing same-business mapping rule; branch-pinned connections and
file runs must match the item's branch. Do not resolve identity by display name
or automatically merge a shared SKU. Keep shop-specific remote IDs and content
out of other branches' results.
