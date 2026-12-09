-- Overlap lock for the hourly cron, separate from sync_lock_until.
-- A missing column is tolerated: the Worker falls back to an in-isolate flag.
-- Old code never reads this column, so applying the migration is backward compatible.

ALTER TABLE settings ADD COLUMN cron_lock_until INTEGER NOT NULL DEFAULT 0;
