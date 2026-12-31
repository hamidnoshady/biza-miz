-- Issue #1115 follow-up — the cloud initial_sync_jobs row is a chunk-delivery
-- receipt that becomes terminal `applied` once the desktop acknowledges its
-- local apply. Keep the pending partial index only for in-flight transport and
-- apply states so historical acknowledged jobs leave it.
DROP INDEX IF EXISTS idx_initial_sync_jobs_pending;
CREATE INDEX IF NOT EXISTS idx_initial_sync_jobs_pending
    ON initial_sync_jobs (updated_at)
    WHERE state IN ('downloading', 'applying');
