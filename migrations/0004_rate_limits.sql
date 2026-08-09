-- Per-client rate limiting (proxy-side, protecting the key pool).
-- One row per (token_hash, minute window). Insert-then-count via upsert.
-- Kept tiny: a row per active token per minute.

CREATE TABLE IF NOT EXISTS rate_limits (
  token_hash TEXT NOT NULL,          -- SHA-256 hex of the client API token
  window_start INTEGER NOT NULL,     -- floor(now_secs / 60) * 60
  request_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (token_hash, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);