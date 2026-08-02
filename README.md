# Tavily-Proxy

**English** | [中文](README.zh-CN.md)

Cloudflare Workers + D1 drop-in proxy for [Tavily](https://tavily.com) **MCP / REST**, with a multi-key pool, local credit deduction, and failure isolation.

Repo: [github.com/zouyq/tavily-proxy](https://github.com/zouyq/tavily-proxy)

## Features

- Official-compatible tool names and REST paths (`tavily_search`, …)
- Separate **API_TOKEN** (clients) and **ADMIN_KEY** (admin)
- Key pool in **D1**: load balancing, success-time debit, network deprecation, quota exhaustion
- Hourly Cron: probe deprecated / near-reset exhausted keys; soft usage sync at 00:00 UTC
- `GET /` returns plain `ok`

## Auth

| Secret | Used for |
|--------|----------|
| `API_TOKEN` | MCP / REST clients (drop-in for official `tavilyApiKey`) |
| `ADMIN_KEY` | `/admin` and `/api/*` |

Use different values. If `API_TOKEN` is unset, legacy `AUTH_KEY` still works as the client token.

```bash
npx wrangler secret put API_TOKEN
npx wrangler secret put ADMIN_KEY
```

## Quick start

**MCP**

```json
{
  "mcpServers": {
    "tavily": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote",
        "https://your-worker.workers.dev/mcp/?tavilyApiKey=YOUR_API_TOKEN"
      ]
    }
  }
}
```

**REST**

```bash
curl -X POST 'https://your-worker.workers.dev/search' \
  -H 'Authorization: Bearer YOUR_API_TOKEN' \
  -H 'Content-Type: application/json' \
  -d '{"query":"latest AI news","max_results":5}'
```

**Admin**: open `/admin`, sign in with `ADMIN_KEY`, add upstream `tvly-...` keys. The console supports **EN / 中文** and collapses Analytics until you expand it.

## Multiple upstream API keys

Clients always use **one** proxy token (`API_TOKEN`). Upstream Tavily keys live in the **D1 key pool** (not in Wrangler secrets).

**Admin UI (recommended)**

1. Open `/admin` → sign in with `ADMIN_KEY`
2. Under **Add keys**, paste many keys:
   - one per line, or
   - comma / semicolon separated, or
   - JSON array: `["tvly-aaa","tvly-bbb"]`
3. Optional shared note → **Add**
4. Pick a load-balancing strategy under **Load balancing** and save

**Admin API**

```bash
# single
curl -X POST 'https://your-worker.workers.dev/api/keys' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"apiKey":"tvly-...","note":"acct-1"}'

# batch
curl -X POST 'https://your-worker.workers.dev/api/keys' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"apiKeys":["tvly-a","tvly-b","tvly-c"],"note":"batch"}'
```

`keys` is accepted as an alias of `apiKeys`. Duplicates are skipped. The pool then balances across healthy keys (`most_remaining` by default).

## Deploy

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zouyq/tavily-proxy)

1. Create D1, set `database_id` in `wrangler.toml`, binding name `DB`
2. `npx wrangler d1 migrations apply tavily-proxy-db --remote`
3. Put secrets, then `npx wrangler deploy`
4. Open `/admin` and add upstream keys

Local:

```bash
# .dev.vars (do not commit)
API_TOKEN=...
ADMIN_KEY=...

npm install
npx wrangler d1 migrations apply tavily-proxy-db --local
npm run dev
```

## Pool & strategies (summary)

- Healthy keys: `active`, not cooling, remaining credits; prefer zero consecutive network failures
- On success: debit from response cost fields when present, else admin defaults; hit zero → `exhausted` (reset next UTC month start)
- Quota / `432` → `exhausted` for the rest of the UTC month (not selected again; no same-month auto-retry). Monthly cron may revive only after `quota_reset_at`; mid-month enable is **admin only** (Enable button syncs `/usage` and refuses if still zero)
- `429` → cooldown; `401/403/5xx/network` → failure counter → `deprecated`
- Strategies: `most_remaining` (default) / `least_requests` / `round_robin` / `lru`
- Cron: single `0 * * * *` (jobs skip when not due)

## Outbound IP / upstream risk control

Workers `fetch()` to Tavily exits via **Cloudflare’s shared egress**, not a fixed IP you control. Traffic may leave from different Cloudflare IPs (by colo / time). There is **no Workers setting** to pin or rotate a dedicated egress IP on the standard plan.

Practical mitigations already in this proxy:

- Multi-key pool + load balancing (avoid hammering one key)
- Staggered `/usage` sync (serial + gaps)
- Cooldown on `429`, deprecate flaky keys

If an upstream blocks Cloudflare shared IPs, options outside Workers:

- Front Tavily with your own **fixed-IP proxy / VPS** and point the Worker at that hop
- Ask Tavily (enterprise) about allowlisting / higher limits
- Lower QPS and key churn in admin settings

## API

| Auth | Paths |
|------|--------|
| Public | `GET /`, `GET /admin` |
| `ADMIN_KEY` | `/api/keys*`, `/api/settings` |
| `API_TOKEN` | `POST /mcp`, `POST /search\|extract\|crawl\|map\|research`, `GET /research/:id`, `GET /usage` |
