---
name: woocommerce
description: "Manage connected WooCommerce stores, WordPress content, sync jobs and failed queue items."
---

# Manage connected WooCommerce stores

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Store diagnostic

Tools to use when available: `get_wp_overview`, `get_wp_queue_summary`, `list_wp_queue`.

Identify the exact store and connection, then separate outgoing and incoming failures and report pending, failed or terminal states. Provide a proposed recovery with affected records.

## Retry one failed job

Tools to use when available: `list_wp_queue`, `write_wp_queue_retry`, `get_wp_queue_summary`.

Resolve store, direction and failed row ID. Use the supported direction and operation fields. Re-read status and distinguish queued from successfully synchronized.

## Recover a store backlog

Tools to use when available: `get_wp_queue_summary`, `list_wp_queue`, `write_wp_queue_retry_all_failed`, `write_wp_queue_flush`.

Inspect failures first, state the scope for the selected connection, and preview bulk retry or waking the drainer. Keep those distinct from deleting jobs or changing their payloads. Recheck the queue afterward.

## Sync only the requested data

Tools to use when available: `get_wp_overview`, `write_integrations_connection_test`, `write_integrations_sync_products`, `write_integrations_sync_orders`, `write_integrations_sync_customers`, `write_integrations_sync_inventory`.

Identify direction, connection and provider capability. Determine the authoritative side for catalog prices, variations and branch stock before changing synced values. Execute only the requested lane and report accepted versus complete.

## WordPress content sync

Tools to use when available: `get_wp_overview`, `write_wp_content_sync`, `write_wp_post_save`, `write_wp_media_create`.

Check companion-plugin support. Resolve the site and existing content identity, draft by default where supported, and verify the queue result. If the companion version lacks the capability, give the relevant WordPress or Bizamiz UI route.

## Catalog or orders mismatch

Tools to use when available: `list_website_products`, `find_items`, `list_orders`, `get_wp_overview`, `list_wp_queue`.

Use matching source IDs, SKUs and variant attributes where available. Identify missing or ambiguous mappings and the relevant stock authority. Suggest an exact sync or repair only after resolving identity. Direct Woo coupon, refund or other unsupported operations need the relevant UI.
