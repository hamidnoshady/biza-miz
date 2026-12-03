-- ============================================================================
-- 0340_website_domain_contact.sql — the registrant details the domain wizard
-- needs for a real registration.
--
-- The CMS registrar command requires a complete contact (first/last name,
-- email, phone, address, city, state, postcode, country); `.ir` may also need
-- IRNIC holder/admin/tech/bill handles. These are the owner's answers, so they
-- belong with the wizard state (one row per business), not in a global.
--
-- Empty objects mean "not entered yet"; the order route refuses an incomplete
-- contact before it calls the registrar, so the rows are safe defaults.
-- ============================================================================

ALTER TABLE website_setup
    ADD COLUMN IF NOT EXISTS domain_contact jsonb NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS domain_irnic_handles jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN website_setup.domain_contact IS
    'Registrant contact for the platform registrar (ResellerArea contact fields).';
COMMENT ON COLUMN website_setup.domain_irnic_handles IS
    'IRNIC holder/admin/tech/bill handles for .ir registrations.';
