-- Issue #1115 P0 — durable measured initial sync job and resumable snapshot
-- chunk transport.
--
-- One row per pairing session / installation describes the single finite
-- initial sync: immutable snapshot manifest (checksum, size, chunk hashes),
-- measured stage progress, received chunks and verification blockers. The same
-- shape runs on the cloud (business_id set) and on the desktop install during
-- first-run pairing (business_id NULL, written under the platform scope before
-- the business row exists).
--
-- Chunk rows carry the bytes only on the desktop install. On the cloud they
-- record which chunks were actually delivered (data NULL), keyed by the same
-- (job_id, chunk_index), so repeated delivery after a crash is idempotent and
-- progress is derived from distinct chunks rather than request attempts.
CREATE TABLE IF NOT EXISTS initial_sync_jobs (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id         uuid REFERENCES businesses(id) ON DELETE CASCADE,
    pairing_session_id  text NOT NULL UNIQUE CHECK (char_length(pairing_session_id) BETWEEN 8 AND 200),
    installation_id     text NOT NULL CHECK (char_length(trim(installation_id)) BETWEEN 8 AND 200),
    snapshot_version    integer NOT NULL CHECK (snapshot_version > 0),
    snapshot_sha256     text NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
    snapshot_bytes      bigint NOT NULL CHECK (snapshot_bytes >= 0),
    chunk_size          integer NOT NULL CHECK (chunk_size > 0),
    chunk_count         integer NOT NULL CHECK (chunk_count >= 0),
    chunk_hashes        jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(chunk_hashes) = 'array'),
    state               text NOT NULL DEFAULT 'downloading' CHECK (state IN (
                            'downloading', 'applying', 'applied', 'blocked',
                            'verified', 'failed', 'cancelled'
                        )),
    stages              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(stages) = 'array'),
    received_chunks     integer NOT NULL DEFAULT 0 CHECK (received_chunks >= 0),
    received_bytes      bigint NOT NULL DEFAULT 0 CHECK (received_bytes >= 0),
    blockers            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(blockers) = 'array'),
    checksum_valid      boolean NOT NULL DEFAULT false,
    cloud_acknowledged  boolean NOT NULL DEFAULT false,
    trace_id            text NOT NULL DEFAULT gen_random_uuid()::text,
    last_error_code     text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    applied_at          timestamptz,
    verified_at         timestamptz
);

CREATE TABLE IF NOT EXISTS initial_sync_job_chunks (
    job_id              uuid NOT NULL REFERENCES initial_sync_jobs(id) ON DELETE CASCADE,
    chunk_index         integer NOT NULL CHECK (chunk_index >= 0),
    sha256              text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    byte_length         integer NOT NULL CHECK (byte_length > 0),
    data                bytea,
    received_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (job_id, chunk_index),
    CONSTRAINT initial_sync_job_chunks_data_length
        CHECK (data IS NULL OR octet_length(data) = byte_length)
);

CREATE INDEX IF NOT EXISTS idx_initial_sync_jobs_business
    ON initial_sync_jobs (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_initial_sync_jobs_pending
    ON initial_sync_jobs (updated_at)
    WHERE state IN ('downloading', 'applying', 'applied', 'blocked');

ALTER TABLE initial_sync_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE initial_sync_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON initial_sync_jobs;
CREATE POLICY tenant_isolation ON initial_sync_jobs FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

ALTER TABLE initial_sync_job_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE initial_sync_job_chunks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON initial_sync_job_chunks;
CREATE POLICY tenant_isolation ON initial_sync_job_chunks FOR ALL
    USING (
        app_rls_bypass() OR EXISTS (
            SELECT 1 FROM initial_sync_jobs j
             WHERE j.id = job_id AND j.business_id = app_current_business()
        )
    )
    WITH CHECK (
        app_rls_bypass() OR EXISTS (
            SELECT 1 FROM initial_sync_jobs j
             WHERE j.id = job_id AND j.business_id = app_current_business()
        )
    );
