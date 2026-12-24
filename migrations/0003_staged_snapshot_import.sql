-- Preserve the total active/visible source count separately
-- because the new pipeline stores only ECE candidates in jobs.
ALTER TABLE source_state
ADD COLUMN active_visible INTEGER NOT NULL DEFAULT 0;

-- Backfill existing local databases.
UPDATE source_state
SET active_visible = (
    SELECT COUNT(*)
    FROM jobs
    WHERE jobs.source = source_state.source_key
      AND jobs.active = 1
      AND jobs.is_visible = 1
);

-- Metadata for an incoming snapshot.
CREATE TABLE IF NOT EXISTS import_runs (
    run_id TEXT PRIMARY KEY,
    source_key TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    ruleset_version TEXT NOT NULL,
    etag TEXT,
    items_seen INTEGER NOT NULL,
    active_visible INTEGER NOT NULL,
    candidate_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

-- Incoming records remain here until a complete snapshot
-- has been successfully received and finalized.
CREATE TABLE IF NOT EXISTS job_import_staging (
    run_id TEXT NOT NULL,
    source TEXT NOT NULL,
    external_id TEXT NOT NULL,
    company_name TEXT NOT NULL,
    title TEXT NOT NULL,
    locations_json TEXT NOT NULL DEFAULT '[]',
    terms_json TEXT NOT NULL DEFAULT '[]',
    url TEXT NOT NULL DEFAULT '',
    date_posted INTEGER,
    date_updated INTEGER,
    active INTEGER NOT NULL DEFAULT 1,
    is_visible INTEGER NOT NULL DEFAULT 1,
    ece_score INTEGER NOT NULL DEFAULT 0,
    ece_tags_json TEXT NOT NULL DEFAULT '[]',

    PRIMARY KEY (run_id, source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_job_import_staging_run
ON job_import_staging(run_id);