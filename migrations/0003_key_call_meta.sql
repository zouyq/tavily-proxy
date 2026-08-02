-- Last upstream call metadata per pool key (client-facing request context).
-- Note: client_ip is the caller of this proxy, not Cloudflare egress to Tavily.

ALTER TABLE keys ADD COLUMN last_call_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE keys ADD COLUMN last_call_endpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE keys ADD COLUMN last_call_status TEXT NOT NULL DEFAULT '';
ALTER TABLE keys ADD COLUMN last_client_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE keys ADD COLUMN last_colo TEXT NOT NULL DEFAULT '';
ALTER TABLE keys ADD COLUMN last_country TEXT NOT NULL DEFAULT '';
ALTER TABLE keys ADD COLUMN last_user_agent TEXT NOT NULL DEFAULT '';
