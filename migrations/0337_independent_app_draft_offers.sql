-- Unpublished one-month offers for the independent-app pilot. Do not replace
-- existing versions, close an offer, enrol a tenant or change a plan.
ALTER TABLE business_commercial_policies ADD COLUMN independent_apps boolean NOT NULL DEFAULT false;
ALTER TABLE service_term_offers ADD COLUMN independent_app boolean NOT NULL DEFAULT false;

INSERT INTO service_term_offers
  (service_kind, service_key, term_months, version, price_rial, published, independent_app)
SELECT candidate.kind, candidate.key, 1, 1, candidate.rial, false, true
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

-- No rate is seeded. The pilot meter counts interactive creation only.
INSERT INTO billing_meters (key, name, description, unit, aggregation, source)
VALUES ('crm.deal_created', 'فرصت فروش جدید', 'ثبت یک فرصت فروش جدید در فرم CRM', 'deal', 'sum', 'platform'),
       ('growth.campaign_activated', 'فعال‌سازی کمپین', 'اولین فعال‌سازی یک کمپین در برنامهٔ رشد', 'campaign', 'sum', 'platform')
ON CONFLICT (key) DO NOTHING;
