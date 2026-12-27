-- #1734: reusable branch-local service offers. These are catalogue records,
-- not stock items, storefront listings, subscriptions, or accounting entries.
CREATE TABLE IF NOT EXISTS product_service_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
    kind text NOT NULL CHECK (kind IN ('service', 'package', 'retainer')),
    description text CHECK (char_length(description) <= 2000),
    price_rial bigint CHECK (price_rial >= 0),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (location_id, business_id) REFERENCES locations(id, business_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS product_service_templates_branch_name
    ON product_service_templates (business_id, location_id, name, id);

ALTER TABLE product_service_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_service_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON product_service_templates;
CREATE POLICY tenant_isolation ON product_service_templates FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
