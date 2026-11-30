-- Unpublished one-month offers for the independent-app pilot. Do not replace
-- existing versions, close an offer, enrol a tenant or change a plan.
INSERT INTO service_term_offers
  (service_kind, service_key, term_months, version, price_rial, published)
SELECT candidate.kind, candidate.key, 1, 1, candidate.rial, false
FROM (VALUES
  ('app', 'accounting', 6000000),
  ('app', 'website', 8000000),
  ('workspace', 'suite', 9000000)
) AS candidate(kind, key, rial)
WHERE NOT EXISTS (
  SELECT 1 FROM service_term_offers existing
  WHERE existing.service_kind = candidate.kind AND existing.service_key = candidate.key
    AND existing.term_months = 1
)
ON CONFLICT DO NOTHING;
