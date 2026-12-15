# Accounting operational catalogue and stock reads (ESH-249 / #1674)

Seven tenant MCP read tools share the canonical Accounting read services with
the UI-facing APIs:

| Tool | Purpose |
| :--- | :--- |
| `list_products` | Paginated/searchable branch catalogue: retail products and variants, watch models, jewellery pieces, vehicle models, or menu items |
| `get_product` | One catalogue record with adapter detail (variant attributes/children, watch model attributes and physical serial units, jewellery weights, vehicle model with its physical cars, menu item) |
| `get_catalogue_summary` | Adapter-specific catalogue counts |
| `list_stock_levels` | Branch stock on the trade's real stock model, with definitions and totals |
| `get_stock_item` | Stock for one product/model/inventory id |
| `get_stock_summary` | Branch stock totals with the same definitions as `list_stock_levels` |
| `list_stock_movements` | F&B `stock_movements`; for retail-variants, watch, jewellery and automotive: movement history derived from immutable source documents and events, newest first |

## Adapters and exact metric meanings

Every answer carries `adapter`, `definitions`, `unsupportedMetrics` (and
`unsupportedFilters` on stock/catalogue lists where a requested filter does not
exist on the model), so a caller can tell "zero" apart from "not answerable on
this model". `list_products`/`list_stock_levels` rows for automotive also carry
`costRedacted`.

| Adapter (industry) | Catalogue record | Stock quantity | Stock value |
| :--- | :--- | :--- | :--- |
| `retail-variants` (accessories, cosmetics, wholesale, tools_fittings, haberdashery, fashion_apparel) | One `items` row: `family` (`variant_parent`), `variant` (`variant_child`) or `simple` | `item_stock.quantity` for active sellable rows; families have no stock row | `item_stock.total_value_rial`, else quantity x unit cost; totals sum exact Decimal strings |
| `watch` (watch) | One watch model (`items.tracking = 'serial'`) | Count of physical `item_serials` rows with status `in_stock`; `reserved`, `sold`, `in_repair` are reported separately; `item_stock` is never used | Sum of recorded `unit_cost` of the in-stock serial units; missing cost is flagged (`hasMissingCost`) |
| `jewelry` (jewelry) | One physical weighted piece (`tracking = 'weight'`) | 1 piece when `status = 'in_stock'`, else 0; grams are `grossWeight`/`netWeight`, never piece count | `netWeight x unitCostPerGram + stoneCost` for in-stock pieces; unset cost is flagged |
| `food-service` (food_service) | One `menu_items` row with its category | `v_inventory_valuation.stock_qty` (signed sum of `stock_movements`) per item; one `totalUnits` number is unsupported because units mix kg/g/litre/unit | `v_inventory_valuation.valuation`; `list_stock_movements` reads `stock_movements` newest first |
| `automotive` (automotive) | One vehicle model/trim catalogue row (`items.tracking = 'serial'`) that has at least one physical car in `automotive_vehicle_attributes` at the branch | Count of physical cars by derived availability: `available`, `reserved`, `sold`, `unavailable` (`available/reserved/sold/unavailable` in `unitCounts` plus `total`). `quantity` is the `available` count; `item_stock` is never used | Sum of effective cost (`purchase_cost_rial` + active capitalized `automotive_vehicle_costs`) of `available` and `reserved` cars only; sold and unavailable cars are excluded; `vehicles.cost_view` required, otherwise omitted with `costRedacted: true`. Totals also report `totalAskingRial` (asking prices of held cars) and are exact Decimal strings |
| `unsupported` (service trades, AEC) | Explicitly unsupported (`no_sellable_catalogue`) | Explicitly unsupported | Explicitly unsupported |

Retail stock numbers come from `listRetailStockLevels` in
`src/lib/retail-stock-levels-service.ts`, extracted verbatim from
`GET /api/stock/stock-levels`; the route and the MCP tools call the same
function. Watch reads compose `listItems`, `listWatchAttributes` and
`listSerialUnits`, the same services behind `/api/watch/items` and
`/api/watch/units`. Jewellery reads compose `listWeightItems` (behind
`/api/jewelry/items`).

### Automotive adapter (#1674 follow-up)

`src/lib/operational-automotive-read-service.ts` composes the same services as
the vehicle API (`listVehicles` behind `GET /api/automotive/vehicles`,
`getVehicle` behind `GET /api/automotive/vehicles/[id]`) and the board's own
availability rule `availabilityForVehicle` from `src/lib/automotive-board.ts`:

- **Record:** `items` is the model/trim catalogue entry, `item_serials` is one
  physical car and `automotive_vehicle_attributes` is its 1:1 record. The
  model list only includes catalogue rows that have at least one physical car
  at the branch; cars are counted by derived availability (`available`:
  draft/acquired/in_stock/returned with no active hold; `reserved`: state
  `reserved` or an active `serial_reservations` hold; `sold`: state `sold`;
  `unavailable`: archived or in transit).
- **Search:** model name/SKU or any physical car's stock number, VIN, chassis
  number or plate.
- **Unsupported by design:** model-level `item_stock` quantity, reorder
  points/low-stock thresholds and model-level average unit cost. There are no
  variant families in the automotive catalogue, so `type: family` and
  `category` are reported in `unsupportedFilters`.
- **Cost redaction:** without `vehicles.cost_view` every car DTO goes through
  `redactVehicleCostSensitive` (the vehicle API's own policy: cost, minimum,
  wholesale/promotional prices, margin and cost rows are removed) and the
  aggregate cost fields (`stockValueRial`, `stockValueRialText`,
  `potentialMarginRial`, `hasMissingCost`, `totalStockValueRial*`,
  `totalPotentialMarginRial`, `modelsWithMissingCost`) are omitted;
  `costRedacted: true` says which shape the caller received.

## Stock movement history (`list_stock_movements`)

The F&B adapter keeps reading its real `stock_movements` ledger. The other four
adapters have no append-only movement ledger (and this change creates none: no
migration, no parallel stock table). Their history is **derived** from existing
immutable documents and event rows, each row names its `sourceType` and
`sourceId`, and every response lists `sources` (what was read) and
`unsupportedMetrics` (movement classes with no recorded source, said out loud).

Shared contract with the F&B tool: newest first (occurrence date, then ISO
timestamp, then id, descending); `itemId` filters to one product / model /
piece id (invalid ids answer `invalid_product_id`); `dateFrom`/`dateTo` are
inclusive ISO dates matched to the occurrence date (UTC calendar date for
timestamped documents, the document's own date for date-only documents);
`limit` defaults to 50 (max 200), `offset` defaults to 0; `page.total` is the
full matching row count. Each row carries `sourceType`, `sourceId`, `itemId`,
`itemName`, `type`, `quantityDelta` (exact signed Decimal text, `+`/`-`/`0`),
`unit` (`item-quantity`, `physical-unit` or `piece`), `occurredAt`,
`occurredOn`, `branchId`, and adapter extras (`serialId`/`serialNumber`,
`reference`, `note`, `createdBy`) where the source records them.

| Adapter | Derived sources | Unsupported / not derived |
| :--- | :--- | :--- |
| `retail-variants` | `item_purchases`+`item_purchase_items` (received, `+`); `item_supplier_returns`+`item_supplier_return_items` (posted `-`, and the reversing row `+`); `item_stock_transfers`+`item_stock_transfer_items` (shipped `-` at source, received `+` at destination, cancelled return `+` at source); `item_stock_counts`+`item_stock_count_lines` (posted variance, and the reversing count row as the opposite variance); `item_opening_stock_documents`+`item_opening_stock_lines` (posted, `+`); `retail_warehouse_documents`+`retail_warehouse_document_lines` (receipt `+`, issue/disposal/internal_use `-`); `orders`+`order_items` retail invoices (`-` at `closed_at`) and `order_amendments` `void` (`+` at `created_at`); `customer_returns`+`customer_return_lines` (`restockable`, `+`); `item_production_order_actions` (material `issue` `-`, `return`/`cancel` returns `+`, finished `receive` `+`) | NRV write-downs and valuation-only repairs change value, not quantity; consigned (امانی) units never move `item_stock`; storefront snapshot quantity overwrites without a local order/document have no source; subcontract production material movements (`subcontract_*` production actions) are not derived |
| `watch` | `item_purchases`+`item_purchase_items` serial receipts (`+1`); `item_supplier_return_items` serial returns (`-1`, reversal `+1`); `domain_events` `watch.sale_revenue` (`-1`, one per sale occurrence); `domain_events` `watch.serial_transfer` (`-1` out / `+1` in per serial); `serial_reservations` (`reserved` 0, then converted/released/expired 0); `serial_returns` (`return_requested` 0, `return_dispositioned` `+1` only for `returned_sellable`/`exchange`); `repair_tickets` with a serial (`in_repair` 0, `repair_closed` 0) | Manual serial registration/opening intake with no purchase document; warranty windows are cover, not a stock movement; multi-unit legacy purchase lines with no `serial_id` cannot be attributed to one unit |
| `jewelry` | `domain_events` `gold.sale_revenue` / `gold.consignment_sale_revenue` (`-1` piece) and `jewelry.gold_buy_back` (`+1` piece) | Weight-piece reservation holds (status only, no recorded document); jewellery returns/re-purchases other than the recorded buy-back; attribute edits/creation without a sale or buy-back |
| `automotive` | `automotive_vehicle_attributes.acquisition_date` (`acquired +1`); `automotive_vehicle_transfers` (`transfer_out -1` at start, `transfer_in +1` at completion, `transfer_cancelled_return +1` at cancel); `automotive_vehicle_sales` (`sold -1` at `sold_on`, `sale_reversed +1` at `reversed_at`); `serial_reservations` joined to vehicles (`reserved` 0 and converted/released/expired 0) | Cost-ledger rows and price-history revisions are value events, not stock quantity movements (costs stay behind `vehicles.cost_view`); state-only changes without a document (e.g. archive/relist) are not movement rows; trade-in links are not a second movement because each side is already the acquired car's acquisition and the sold car's sale |

## Authorization and scope

- Every tool is branch-pinned (`branchPolicy: "pinned"`): the branch is the
  connection's authorized branch (or branch consent), checked live against the
  authorizer's branch access; an explicit `locationId` outside consent is
  refused. Every movement query scopes on the authorized branch in SQL.
- All tools require `inventory.view` (also the UI API permission) and the
  `pos.read` MCP scope/grant.
- **Automotive extra gates:** on an automotive tenant the caller additionally
  needs `vehicles.view` (the vehicle API's own read permission) — the tools are
  hidden from `tools/list` and refused at execution without it. Cost/margin
  fields need `vehicles.cost_view` (redacted exactly as the vehicle API does
  otherwise). The industry gate matches `requireIndustryForApi(session,
  "automotive")`: the automotive adapter only runs for an automotive tenant.
- Module gating: offered for trades whose industry profile enables `stock` or
  `inventory`; other trades do not see them.
- Accounting app availability (`isAppAvailable(businessId, "accounting")`, the
  same axis the API guard uses) is checked at discovery (`tools/list`) and at
  execution; disabled Accounting hides and refuses the tools.
- Queries run inside the tenant scope and carry the business/location boundary
  explicitly in every query; cross-tenant and cross-branch ids answer not-found
  or are absent from lists.
- Trades with no sellable catalogue (service_saas, advertising_agency,
  architecture_construction) answer explicitly `no_sellable_catalogue:<op>`.

## Setup compatibility

`get_setup_state` keeps every existing key and value. Its counts remain setup
readiness records (`menu_items` / `inventory_items`) and it also returns
`operationalReads` pointing callers at these catalogue and stock tools.

## Uncovered on purpose

- Model-level reorder points/average unit cost for watches and vehicles; live
  gold-rate market value for jewellery; category/valuation filters on F&B and
  automotive stock lists.
- Movement classes listed in the table's last column (no recorded source).
