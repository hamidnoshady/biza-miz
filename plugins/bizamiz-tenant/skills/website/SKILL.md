---
name: website
description: "Manage Bizamiz Website and CMS content, products, media, orders, themes, DNS, and CDN."
---

# Manage Bizamiz Website and CMS content

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Website health

Tools to use when available: `get_website_status`, `get_website_dns`, `get_website_cdn`.

Identify the site, then report connection, DNS and CDN separately. Show the first actionable issue and the site affected.

## Draft or edit content

Tools to use when available: `list_website_posts`, `list_cms_pages`, `write_website_post_draft`, `write_website_post_update`.

Find the existing content by title and locale or gather the target language, title, slug and copy for a draft. Preview material changes. Page and post publishing takes place in Website Management.

## Catalog products

Tools to use when available: `list_website_products`, `write_website_product_create`, `write_website_product_update`, `write_website_product`.

Resolve the site, remote product and variant or SKU. Preview title, SKU, status, price and currency where supported. Use the explicit create/update tool when available. Follow the site price unit and treat stock and price sync as separate operations.

## Media and alt text

Tools to use when available: `list_cms_media`, `write_website_media_update`, `write_website_media_delete`.

Filter to the requested site and asset, preview accessibility changes, and check use before requesting deletion. Use the UI for file uploads when the available tool accepts metadata only.

## Order status

Tools to use when available: `write_website_order_status`.

Ask for the exact site and order identifier when order lookup for that source is unavailable. Verify the intended transition and money/stock implications before proposing the change. UI order lookup and the approval response remain authoritative.

## Site setup and appearance

Tools to use when available: `write_website_setup_save`, `write_website_design_theme_save`, `get_website_status`.

Review the site and proposed setup answers or theme values, patch the requested settings, then re-read status. Send the user to the Website UI for build, deploy and publish.

## Domain and cache

Tools to use when available: `get_website_dns`, `get_website_cdn`, `write_website_domain_set`, `write_website_cdn_purge`.

Diagnose current domain or cache state first. Preview the changed hostname or cache scope, preserve unrelated settings, and verify after execution. Domain purchases and credential setup belong in the UI.

## Remove obsolete content

Tools to use when available: `list_website_posts`, `list_website_products`, `write_website_post_delete`, `write_website_product_delete`.

Resolve the exact site and record, check the live status and dependency implications, preview removal, and preserve the approval requirement.
