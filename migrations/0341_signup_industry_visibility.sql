-- ============================================================================
-- 0341_signup_industry_visibility.sql — issue #1578 / ESH-225.
--
-- Per-business-type visibility for PUBLIC business signup.
--
-- The canonical catalogue of business types is `src/lib/industries.ts`; it is a
-- flat, code-defined registry with no hierarchy. This table stores only the
-- explicit decision a Superadmin made about one type. **A missing row means
-- visible**, exactly as every type behaved before this issue — so the migration
-- needs no seed and a newly introduced industry is visible without another
-- migration. That is also why `industry` is not constrained to a CHECK list:
-- the registry is the source of truth and an unknown/retired key in this table
-- is simply ignored by the service.
--
-- Nothing here is tenant data: a type is offered to everybody or to nobody. The
-- table has no `business_id`, is platform-only under FORCE RLS, and is listed in
-- `EXEMPT_TABLES` so it never rides in a per-tenant export.
--
-- Existing businesses and internal (Superadmin/console) provisioning are not
-- affected by this table. Only the public catalogue read and the public
-- provisioning doors consult it.
--
-- Rollback: drop the table. Absence is "all types visible", the pre-issue
-- behaviour.
-- ============================================================================

CREATE TABLE IF NOT EXISTS platform_signup_industry_visibility (
    -- The canonical `Industry` key from src/lib/industries.ts. Deliberately no
    -- foreign key or CHECK list: the registry is code, not a database table,
    -- and adding a trade must not require a migration here.
    industry      text PRIMARY KEY,
    -- The Superadmin's decision. `false` hides the type from public signup; it
    -- never deactivates the trade, changes an existing business, or blocks
    -- internal provisioning.
    visible       boolean NOT NULL DEFAULT true,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    -- Attribution only. An admin delete must not remove the setting, so it is
    -- SET NULL rather than CASCADE (same shape as platform_signup_settings).
    updated_by    uuid REFERENCES platform_admins(id) ON DELETE SET NULL,

    CONSTRAINT platform_signup_industry_visibility_key_shape
        CHECK (length(btrim(industry)) BETWEEN 1 AND 64)
);

COMMENT ON TABLE platform_signup_industry_visibility IS
    'Per-business-type visibility for public signup (#1578). Missing row = visible; internal provisioning and existing tenants are unaffected.';
COMMENT ON COLUMN platform_signup_industry_visibility.industry IS
    'Canonical Industry key from src/lib/industries.ts. Unknown/retired keys are ignored by the service.';
COMMENT ON COLUMN platform_signup_industry_visibility.visible IS
    'False hides the type from the public catalogue and public provisioning. It never deactivates the trade or an existing business.';

ALTER TABLE platform_signup_industry_visibility ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_signup_industry_visibility FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_only ON platform_signup_industry_visibility;
CREATE POLICY platform_only ON platform_signup_industry_visibility FOR ALL
    USING (app_rls_bypass())
    WITH CHECK (app_rls_bypass());
