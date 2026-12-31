-- Supporting documents for F&B and retail warehouse vouchers (#1073).
--
-- Attachments point at canonical Media Library assets; the composite foreign
-- keys keep both sides inside the same tenant even when a caller supplies a
-- valid UUID belonging to another business. Both warehouse document tables
-- live in the same migration so a rolled-out app never has the feature on
-- only one of the two stock models.
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouse_documents_business_id_id
    ON warehouse_documents (business_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_warehouse_documents_business_id_id
    ON retail_warehouse_documents (business_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_media_assets_business_id_id
    ON media_assets (business_id, id);

CREATE TABLE warehouse_document_attachments (
    business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    document_id    uuid NOT NULL,
    media_asset_id uuid NOT NULL,
    created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, document_id, media_asset_id),
    FOREIGN KEY (business_id, document_id)
        REFERENCES warehouse_documents (business_id, id) ON DELETE CASCADE,
    FOREIGN KEY (business_id, media_asset_id)
        REFERENCES media_assets (business_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_warehouse_document_attachments_document
    ON warehouse_document_attachments (business_id, document_id, created_at);

ALTER TABLE warehouse_document_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouse_document_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON warehouse_document_attachments FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

CREATE TABLE retail_warehouse_document_attachments (
    business_id    uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    document_id    uuid NOT NULL,
    media_asset_id uuid NOT NULL,
    created_by     uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (business_id, document_id, media_asset_id),
    FOREIGN KEY (business_id, document_id)
        REFERENCES retail_warehouse_documents (business_id, id) ON DELETE CASCADE,
    FOREIGN KEY (business_id, media_asset_id)
        REFERENCES media_assets (business_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_retail_warehouse_document_attachments_document
    ON retail_warehouse_document_attachments (business_id, document_id, created_at);

ALTER TABLE retail_warehouse_document_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE retail_warehouse_document_attachments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON retail_warehouse_document_attachments FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
