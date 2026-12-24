-- Track whether a staged snapshot has been finalized.
-- This makes retries safe if the client loses the final response.

ALTER TABLE import_runs
ADD COLUMN status TEXT NOT NULL DEFAULT 'staging';

ALTER TABLE import_runs
ADD COLUMN completed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_import_runs_created_at
ON import_runs(created_at);