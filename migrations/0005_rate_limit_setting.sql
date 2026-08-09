-- Admin-configurable proxy-side rate limit (requests / token / minute).
-- NULL = fall back to env RATE_LIMIT_PER_MIN, then DEFAULT_RATE_LIMIT_PER_MIN.
-- 0 = disabled (explicit off from the admin panel).

ALTER TABLE settings ADD COLUMN rate_limit_per_min INTEGER;