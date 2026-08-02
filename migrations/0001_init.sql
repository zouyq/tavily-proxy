-- Tavily proxy key pool (D1)

CREATE TABLE IF NOT EXISTS keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  api_key TEXT NOT NULL UNIQUE,
  mask TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- active | exhausted | deprecated
  note TEXT NOT NULL DEFAULT '',
  credit_limit INTEGER NOT NULL DEFAULT 0,
  credit_usage INTEGER NOT NULL DEFAULT 0,
  credit_remaining INTEGER NOT NULL DEFAULT 0,
  search_usage INTEGER NOT NULL DEFAULT 0,
  extract_usage INTEGER NOT NULL DEFAULT 0,
  crawl_usage INTEGER NOT NULL DEFAULT 0,
  map_usage INTEGER NOT NULL DEFAULT 0,
  research_usage INTEGER NOT NULL DEFAULT 0,
  plan_name TEXT NOT NULL DEFAULT '',
  request_count INTEGER NOT NULL DEFAULT 0,
  consecutive_network_failures INTEGER NOT NULL DEFAULT 0,
  cooldown_until INTEGER NOT NULL DEFAULT 0,
  quota_reset_at INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER NOT NULL DEFAULT 0,
  credit_synced_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  last_error_type TEXT NOT NULL DEFAULT 'none', -- network | quota | auth | rate_limit | none
  last_sync_error TEXT NOT NULL DEFAULT '',
  added_at INTEGER NOT NULL DEFAULT 0,
  status_changed_at INTEGER NOT NULL DEFAULT 0,
  deprecated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_keys_status ON keys(status);
CREATE INDEX IF NOT EXISTS idx_keys_pick ON keys(status, cooldown_until, credit_remaining);
CREATE INDEX IF NOT EXISTS idx_keys_quota_reset ON keys(status, quota_reset_at);

CREATE TABLE IF NOT EXISTS settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  strategy TEXT NOT NULL DEFAULT 'least_requests',
  rr_index INTEGER NOT NULL DEFAULT 0,
  usage_sync_interval_secs INTEGER NOT NULL DEFAULT 86400,
  last_sync_started_at INTEGER NOT NULL DEFAULT 0,
  sync_lock_until INTEGER NOT NULL DEFAULT 0,
  max_network_failures INTEGER NOT NULL DEFAULT 5,
  quota_probe_lead_secs INTEGER NOT NULL DEFAULT 3600,
  cost_search INTEGER NOT NULL DEFAULT 1,
  cost_extract INTEGER NOT NULL DEFAULT 1,
  cost_crawl INTEGER NOT NULL DEFAULT 1,
  cost_map INTEGER NOT NULL DEFAULT 1,
  cost_research INTEGER NOT NULL DEFAULT 15
);

INSERT OR IGNORE INTO settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS research_owners (
  request_id TEXT PRIMARY KEY,
  api_key TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_owners_expires ON research_owners(expires_at);
