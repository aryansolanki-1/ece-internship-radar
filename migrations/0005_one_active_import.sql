-- A source can have only one unfinished snapshot import.
-- Completed imports do not prevent future imports.

CREATE UNIQUE INDEX IF NOT EXISTS idx_import_runs_one_staging_per_source
ON import_runs(source_key)
WHERE status = 'staging';