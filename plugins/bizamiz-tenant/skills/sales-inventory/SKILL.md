---
name: sales-inventory
description: "Run POS and order workflows, purchasing, stock counts and transfers, sales reporting and industry operations."
---

# Run POS and order workflows

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Daily sales and order exceptions

Tools to use when available: `list_reports`, `run_report`, `list_orders`, `get_order`, `list_shifts`, `get_branch_comparison`.

Use the business day calendar, branch and status filters. Report paid sales, pending exceptions and refund impact only where each figure is supported.

## Orders and returns

Tools to use when available: `list_orders`, `get_order`, `write_order_create`, `write_order_discount`, `write_order_amend_apply`, `write_order_return_create`.

Find the branch, customer and items, including variants and quantity. Preview price, discount, stock and return effects. Confirm the intended order operation and follow native gates.

## Shift and day close

Tools to use when available: `list_shifts`, `write_shift_start`, `write_shift_end`, `write_shift_close`, `write_business_day_close`.

Check branch, current shift and outstanding orders before previewing close. Handle discrepancies and approval explicitly.

## Stock count and replenishment

Tools to use when available: `find_items`, `get_stock_valuation`, `get_near_expiry_items`, `list_stock_counts`, `write_stock_count`, `write_inventory_count_edit`.

Resolve SKU/variant, branch, unit and current quantity. Preview physical count and discrepancy, then re-read the resulting count.

## Suppliers and purchasing

Tools to use when available: `list_suppliers`, `get_supplier_performance`, `write_purchase_draft`, `write_purchase_update`, `write_purchase_receive`, `write_supplier_return_create`.

Find supplier and exact items. Draft purchase quantities/costs first. Receive against the exact purchase and branch; call out partial or backordered quantities.

## Transfers and warehouse

Tools to use when available: `list_inventory_transfers`, `list_warehouse_documents`, `write_transfer_create`, `write_transfer_ship`, `write_transfer_receive`, `write_warehouse_document_create`.

Confirm source and destination, quantity, and lifecycle state. Treat ship and receive as separate operations.

## Catalog and prices

Tools to use when available: `list_product_attributes`, `list_price_lists`, `list_price_list_entries`, `write_inventory_item_save`, `write_pricelist_entries_save`, `write_barcode_assign`.

Resolve exact item and variant, inspect current price list and barcodes, then preview edits before applying them.

## Industry operations

Tools to use when available: `describe_app`, `get_menu_performance`, `get_reservation_conflicts`, `get_waste_history`, `write_fashion_apparel_stock_update`, `write_production_run`, `write_kitchen_item_status`, `write_delivery_assign`.

Use only capabilities enabled for the business. For fashion, resolve size/color and branch; for hospitality, identify table, kitchen item or delivery; for production validate formula and quantity.
