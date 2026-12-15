-- GitHub #1586 — one persisted draft row per business/step for the first-run
-- wizard's shared form journey (manual entry, inline AI answers, upload
-- extraction). It stores only pre-submit form values and field provenance —
-- never a domain write, never progress. Revision is the optimistic-concurrency
-- clock: a stale AI or second-tab patch is refused rather than overwriting a
-- newer manual edit.
--
-- `updated_by` is intentionally text (the actor user id), not an attribution
-- FK: a draft is transient form state, not member history.
CREATE TABLE IF NOT EXISTS setup_form_drafts (
    business_id  uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    step         text NOT NULL CHECK (step ~ '^[a-z][a-z0-9_]{0,63}$'),
    revision     integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    values       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(values) = 'object'),
    field_meta   jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(field_meta) = 'object'),
    updated_by   text NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, step)
);

ALTER TABLE setup_form_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE setup_form_drafts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON setup_form_drafts;
CREATE POLICY tenant_isolation ON setup_form_drafts FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
