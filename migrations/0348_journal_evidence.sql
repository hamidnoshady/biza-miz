-- #1320: one accounting association, never a copy of the object or a Workspace grant.
-- 0243 already supplies the composite key on media_assets.
CREATE UNIQUE INDEX uq_journal_entries_business_evidence ON journal_entries (business_id, id);
CREATE UNIQUE INDEX uq_journal_drafts_business_evidence ON journal_entry_drafts (business_id, id);
CREATE UNIQUE INDEX uq_journal_rejections_business_evidence ON journal_entry_draft_rejections (business_id, id);

CREATE TABLE journal_evidence (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    draft_id uuid,
    journal_entry_id uuid,
    rejection_id uuid,
    media_asset_id uuid NOT NULL,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
    -- Like the original draft id, actor identity must survive member removal.
    attached_by uuid NOT NULL,
    attached_at timestamptz NOT NULL DEFAULT now(),
    supplemental_reason text CHECK (char_length(btrim(supplemental_reason)) BETWEEN 1 AND 500),
    CHECK (num_nonnulls(draft_id, journal_entry_id, rejection_id) = 1),
    CHECK (supplemental_reason IS NULL OR journal_entry_id IS NOT NULL),
    FOREIGN KEY (business_id, draft_id) REFERENCES journal_entry_drafts (business_id, id),
    FOREIGN KEY (business_id, journal_entry_id) REFERENCES journal_entries (business_id, id),
    FOREIGN KEY (business_id, rejection_id) REFERENCES journal_entry_draft_rejections (business_id, id),
    FOREIGN KEY (business_id, media_asset_id) REFERENCES media_assets (business_id, id) ON DELETE RESTRICT,
    UNIQUE (business_id, draft_id, media_asset_id),
    UNIQUE (business_id, journal_entry_id, media_asset_id),
    UNIQUE (business_id, rejection_id, media_asset_id)
);
CREATE INDEX idx_journal_evidence_asset ON journal_evidence (media_asset_id);
ALTER TABLE journal_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_evidence FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON journal_evidence FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

-- Only a pending link may be removed or transferred, and only to its own decision.
CREATE FUNCTION guard_journal_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.rejection_id IS NOT NULL OR (NEW.journal_entry_id IS NOT NULL AND NEW.supplemental_reason IS NULL) THEN
            RAISE EXCEPTION 'invalid_evidence_origin';
        END IF;
        IF NEW.journal_entry_id IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM journal_entries WHERE id = NEW.journal_entry_id AND business_id = NEW.business_id
              AND source_type = 'manual' AND source_id IS NULL AND reverses_entry_id IS NULL
        ) THEN
            RAISE EXCEPTION 'invalid_evidence_origin';
        END IF;
        PERFORM 1 FROM media_assets WHERE id = NEW.media_asset_id AND business_id = NEW.business_id
          AND deleted_at IS NULL FOR SHARE;
        IF NOT FOUND THEN RAISE EXCEPTION 'evidence_asset_unavailable'; END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' AND app_factory_reset_active() THEN RETURN OLD; END IF;
    IF OLD.draft_id IS NULL THEN RAISE EXCEPTION 'evidence_immutable'; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.draft_id IS NOT NULL OR
       (NEW.id, NEW.business_id, NEW.media_asset_id, NEW.title, NEW.attached_by, NEW.attached_at, NEW.supplemental_reason)
       IS DISTINCT FROM
       (OLD.id, OLD.business_id, OLD.media_asset_id, OLD.title, OLD.attached_by, OLD.attached_at, OLD.supplemental_reason) OR
       NOT (EXISTS (SELECT 1 FROM journal_entries WHERE id = NEW.journal_entry_id AND business_id = OLD.business_id AND draft_id = OLD.draft_id)
         OR EXISTS (SELECT 1 FROM journal_entry_draft_rejections WHERE id = NEW.rejection_id AND business_id = OLD.business_id AND draft_id = OLD.draft_id)) THEN
        RAISE EXCEPTION 'invalid_evidence_transfer';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER journal_evidence_history BEFORE INSERT OR UPDATE OR DELETE ON journal_evidence
    FOR EACH ROW EXECUTE FUNCTION guard_journal_evidence();

-- Close the race between Media Library's usage check and trash. Hard purge
-- is already prevented by the composite foreign key, including retention jobs.
-- Hash-preserving Media Library storage relocations may still update storage_key.
CREATE FUNCTION protect_journal_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM journal_evidence WHERE business_id = OLD.business_id AND media_asset_id = OLD.id) THEN
        RAISE EXCEPTION 'asset_protected';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER journal_media_guard BEFORE UPDATE OF deleted_at, sha256 ON media_assets
    FOR EACH ROW WHEN ((OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) OR NEW.sha256 IS DISTINCT FROM OLD.sha256)
    EXECUTE FUNCTION protect_journal_media();
