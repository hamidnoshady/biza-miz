/**
 * Dashboard audit F13 — where a catalogue row came from.
 *
 * Two rows with the same name and SKU were indistinguishable on «لیست
 * محصولات». The integration mapping that owns a row is the one fact that tells
 * them apart (a store row says «ووکامرس · شناسه ۵۰۱»; its unmapped twin says
 * nothing). The badge keeps one representative mapping, while the source
 * filter can match every provider linked to the branch item. Database-free on
 * purpose: a client component imports the label.
 */
import { toPersianDigits } from "./digits";

export interface ItemSource {
  provider: string;
  remoteId: string;
  /** Distinct in-scope providers, without exposing extra remote or connection IDs. */
  providers?: string[];
}

/**
 * A correlated select for `items i`. Keep one representative in-scope source
 * for the badge (integration mappings first, then file provenance, then a
 * website link), but don't lose the other providers when filtering the same
 * row. Every branch is scoped to the item's branch and business. Per-store
 * Woo identities are still read separately with integration permissions.
 *
 * File provenance is a verified product `source_identities` row tied to a
 * file run; a website link is an explicit `website_product_map` row on this
 * local item. Neither imports or creates a remote-only product.
 */
export const ITEM_SOURCE_SQL = `(
  SELECT jsonb_build_object(
           'provider', (array_agg(provider ORDER BY priority, created_at, source_row_id))[1],
           'remoteId', (array_agg(remote_id ORDER BY priority, created_at, source_row_id))[1],
           'providers', array_agg(DISTINCT provider ORDER BY provider)
         )
    FROM (
      SELECT 0 AS priority, m.created_at, m.id::text AS source_row_id,
             c.provider, m.remote_id
        FROM integration_mappings m
        JOIN integration_connections c ON c.id = m.connection_id AND c.business_id = m.business_id
        JOIN locations l ON l.id = i.location_id AND l.business_id = m.business_id
       WHERE m.entity_type IN ('product', 'holoo_goods') AND m.local_id = i.id
         AND (c.location_id IS NULL OR c.location_id = i.location_id)
      UNION ALL
      SELECT 1, s.created_at, s.id::text,
             'file', ''
        FROM source_identities s
        JOIN import_reconciliation_runs r
          ON r.id = s.created_by_run_id AND r.business_id = s.business_id
        JOIN locations l ON l.id = i.location_id AND l.business_id = s.business_id
       WHERE s.domain = 'product' AND s.canonical_type = 'items'
         AND s.canonical_id = i.id::text AND s.retired_at IS NULL AND s.verified
         AND r.source_kind = 'file'
         AND (r.location_id IS NULL OR r.location_id = i.location_id)
      UNION ALL
      SELECT 2, wm.created_at, wm.id::text,
             'website', COALESCE(wm.remote_id, '')
        FROM website_product_map wm
        JOIN eshobe_cms_connections wc
          ON wc.id = wm.connection_id AND wc.business_id = wm.business_id
        JOIN locations l ON l.id = i.location_id AND l.business_id = wm.business_id
       WHERE wm.local_kind = 'item' AND wm.local_id = i.id
         AND (wc.sync_location_id IS NULL OR wc.sync_location_id = i.location_id)
    ) provenance
   HAVING count(*) > 0
)`;

const PROVIDER_LABEL: Record<string, string> = {
  woocommerce: "ووکامرس",
  holoo: "هلو",
  file: "فایل / اکسل",
  website: "وب‌سایت",
};

/** «ووکامرس · شناسه ۵۰۱», «فایل / اکسل», «وب‌سایت · شناسه ۵۰۱», or null when no source owns the row. */
export function itemSourceLabel(source: ItemSource | null | undefined): string | null {
  if (!source) return null;
  if (source.provider === "file") return PROVIDER_LABEL.file;
  if (source.provider === "website") {
    return source.remoteId
      ? `${PROVIDER_LABEL.website} · شناسه ${toPersianDigits(source.remoteId)}`
      : PROVIDER_LABEL.website;
  }
  if (!source.remoteId) return null;
  const provider = PROVIDER_LABEL[source.provider] ?? source.provider;
  return `${provider} · شناسه ${toPersianDigits(source.remoteId)}`;
}
