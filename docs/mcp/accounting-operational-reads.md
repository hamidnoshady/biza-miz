# Accounting operational catalogue and stock reads (ESH-249 / #1674)

Seven tenant MCP read tools share the canonical Accounting read services with
the UI-facing APIs:

| Tool | Purpose |
| :--- | :--- |
| `list_products` | Paginated/searchable branch catalogue: retail products and variants, watch models, jewellery pieces, or menu items |
| `get_product` | One catalogue record with adapter detail (variant attributes/children, watch model attributes and physical serial units, jewellery weights, menu item) |
| `get_catalogue_summary` | Adapter-specific catalogue counts |
| `list_stock_levels` | Branch stock on the trade's real stock model, with definitions and totals |
| `get_stock_item` | Stock for one product/inventory id |
| `get_stock_summary` | Branch stock totals with the same definitions as `list_stock_levels` |
| `list_stock_movements` | F&B `stock_movements`; explicitly unsupported for adapters with no movement ledger |

## Adapters and exact metric meanings

Every answer carries `adapter`, `definitions`, `unsupportedMetrics` (and `unsupportedFilters` on stock lists), so a caller can tell "zero" apart from "not answerable on this model".

| Adapter (industry) | Catalogue record | Stock quantity | Stock value |
| :--- | :--- | :--- | :--- |
| `retail-variants` (accessories, cosmetics, wholesale, tools_fittings, haberdashery, fashion_apparel) | One `items` row: `family` (`variant_parent`), `variant` (`variant_child`) or `simple` | `item_stock.quantity` for active sellable rows; families have no stock row | `item_stock.total_value_rial`, else quantity x unit cost; totals sum exact Decimal strings |
| `watch` (watch) | One watch model (`items.tracking = 'serial'`) | Count of physical `item_serials` rows with status `in_stock`; `reserved`, `sold`, `in_repair` are reported separately; `item_stock` is never used | Sum of recorded `unit_cost` of the in-stock serial units; missing cost is flagged (`hasMissingCost`) |
| `jewelry` (jewelry) | One physical weighted piece (`tracking = 'weight'`) | 1 piece when `status = 'in_stock'`, else 0; grams are `grossWeight`/`netWeight`, never piece count | `netWeight x unitCostPerGram + stoneCost` for in-stock pieces; unset cost is flagged |
| `food-service` (food_service) | One `menu_items` row with its category | `v_inventory_valuation.stock_qty` (signed sum of `stock_movements`) per item; one `totalUnits` number is unsupported because units mix kg/g/litre/unit | `v_inventory_valuation.valuation`; `list_stock_movements` reads `stock_movements` newest first |
| `automotive` | Explicitly unsupported (`adapter_not_covered`) | Explicitly unsupported | Explicitly unsupported |
| `unsupported` (service trades, AEC) | Explicitly unsupported (`no_sellable_catalogue`) | Explicitly unsupported | Explicitly unsupported |

Retail stock numbers come from `listRetailStockLevels` in
`src/lib/retail-stock-levels-service.ts`, extracted verbatim from
`GET /api/stock/stock-levels`; the route and the MCP tools call the same
function. Watch reads compose `listItems`, `listWatchAttributes` and
`listSerialUnits`, the same services behind `/api/watch/items` and
`/api/watch/units`. Jewellery reads compose `listWeightItems` (behind
`/api/jewelry/items`).

## Authorization and scope

- Every tool is branch-pinned (`branchPolicy: "pinned"`): the branch is the
  connection's authorized branch (or branch consent), checked live against the
  authorizer's branch access; an explicit `locationId` outside consent is
  refused.
- All tools require `inventory.view` (also the UI API permission) and the
  `pos.read` MCP scope/grant.
- Module gating: offered for trades whose industry profile enables `stock` or
  `inventory`; other trades do not see them.
- Accounting app availability (`isAppAvailable(businessId, "accounting")`, the
  same axis the API guard uses) is checked at discovery (`tools/list`) and at
  execution; disabled Accounting hides and refuses the tools.
- Queries run inside the tenant scope and carry the business/location boundary
  explicitly where the adapter allows it.

## Setup compatibility

`get_setup_state` keeps every existing key and value. Its counts remain setup
readiness records (`menu_items` / `inventory_items`) and it now also returns
`operationalReads` pointing callers at these catalogue and stock tools.

## Uncovered on purpose

- Automotive catalogue and stock (own manager/tables).
- Stock movements for retail, watch and jewellery (no append-only movement
  ledger in those models).
- Model-level reorder points/average unit cost for watches; live gold-rate
  market value for jewellery; category/valuation filters on F&B inventory.
