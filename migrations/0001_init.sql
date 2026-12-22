CREATE TABLE IF NOT EXISTS jobs (
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  company_name TEXT NOT NULL,
  title TEXT NOT NULL,
  locations_json TEXT NOT NULL DEFAULT '[]',
  terms_json TEXT NOT NULL DEFAULT '[]',
  url TEXT NOT NULL,
  date_posted INTEGER,
  date_updated INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  is_visible INTEGER NOT NULL DEFAULT 1,
  ece_score INTEGER NOT NULL DEFAULT 0,
  ece_tags_json TEXT NOT NULL DEFAULT '[]',
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_jobs_active_score_date
  ON jobs(active, is_visible, ece_score DESC, date_posted DESC);

CREATE INDEX IF NOT EXISTS idx_jobs_company_title
  ON jobs(company_name, title);

CREATE TABLE IF NOT EXISTS source_state (
  source_key TEXT PRIMARY KEY,
  etag TEXT,
  last_checked_at TEXT,
  last_success_at TEXT,
  items_seen INTEGER NOT NULL DEFAULT 0
);
