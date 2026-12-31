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
 * A correlated select for `items i`. Keep the oldest in-scope mapping for
 * the badge, but don't lose the other providers when filtering the same row.
 * Per-store identities are read separately with integration permissions.
 */
export const ITEM_SOURCE_SQL = `(
  SELECT (jsonb_agg(jsonb_build_object('provider', c.provider, 'remoteId', m.remote_id)
                    ORDER BY m.created_at, m.id) -> 0)
         || jsonb_build_object('providers', array_agg(DISTINCT c.provider ORDER BY c.provider))
    FROM integration_mappings m
    JOIN integration_connections c ON c.id = m.connection_id AND c.business_id = m.business_id
    JOIN locations l ON l.id = i.location_id AND l.business_id = m.business_id
   WHERE m.entity_type IN ('product', 'holoo_goods') AND m.local_id = i.id
     AND (c.location_id IS NULL OR c.location_id = i.location_id)
)`;

const PROVIDER_LABEL: Record<string, string> = {
  woocommerce: "ووکامرس",
  holoo: "هلو",
};

/** «ووکامرس · شناسه ۵۰۱», or null for a row no integration owns. */
export function itemSourceLabel(source: ItemSource | null | undefined): string | null {
  if (!source || !source.remoteId) return null;
  const provider = PROVIDER_LABEL[source.provider] ?? source.provider;
  return `${provider} · شناسه ${toPersianDigits(source.remoteId)}`;
}
