# Tavily-Proxy

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
  <img src="https://img.shields.io/badge/Cloudflare%20KV-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare KV" />
  <img src="https://img.shields.io/badge/Hono-E36002?logo=hono&logoColor=white" alt="Hono" />
  <img src="https://img.shields.io/badge/MCP%20SDK-000000" alt="MCP SDK" />
</p>

Cloudflare Worker drop-in proxy for official [Tavily](https://tavily.com) **MCP** and **REST** APIs, with a multi-key pool (health-aware load balancing).

Repository: [github.com/zouyq/tavily-proxy](https://github.com/zouyq/tavily-proxy)

## Auth: API_TOKEN ≠ ADMIN_KEY

| Secret | Used by | Purpose |
|--------|---------|---------|
| `API_TOKEN` | MCP / REST clients | Drop-in replacement for Tavily `tavilyApiKey` / Bearer |
| `ADMIN_KEY` | `/admin` management API (`/api/keys*`) | Add/delete pool keys, sync usage |

Client `API_TOKEN` **cannot** open or call the admin API. Keep them as two different secrets.

Legacy: if `API_TOKEN` is unset, `AUTH_KEY` is still accepted as the client token. `ADMIN_KEY` is always required for admin.

```bash
npx wrangler secret put API_TOKEN
npx wrangler secret put ADMIN_KEY
```

## Drop-in compatibility

| Official | This proxy |
|----------|------------|
| `https://mcp.tavily.com/mcp/?tavilyApiKey=<tvly-...>` | `https://your-worker.workers.dev/mcp/?tavilyApiKey=<API_TOKEN>` |
| `https://api.tavily.com` + `Authorization: Bearer tvly-...` | `https://your-worker.workers.dev` + `Authorization: Bearer <API_TOKEN>` |

Upstream Tavily calls always use real `tvly-...` keys from the KV pool.

### Implemented (aligned with public Tavily API)

| Surface | Paths / tools |
|---------|----------------|
| MCP | `tavily_search`, `tavily_extract`, `tavily_crawl`, `tavily_map`, `tavily_research` |
| REST | `POST /search`, `/extract`, `/crawl`, `/map`, `/research`, `GET /research/:requestId`, `GET /usage` (pool aggregate) |

### Not implemented (official extras)

| Capability | Notes |
|------------|--------|
| Research SSE streaming (`stream: true`) | MCP research uses polling; REST does not proxy SSE streams |
| Official `/usage` per-key semantics for clients | Client `GET /usage` returns **aggregated pool** stats; per-key live usage is in the admin UI via Tavily `GET /usage` |
| Enterprise key APIs | generate / deactivate / key-info / org-usage |
| Keyless / x402 / OAuth remote MCP login | Out of scope for this Worker |
| Request attribution headers | `X-Project-ID` / `X-Session-Id` / `X-Human-Id` not forwarded yet |

## Features

- Separate **API_TOKEN** and **ADMIN_KEY**
- Official-compatible MCP tool names + REST paths
- Key pool with 432 / 429 / 401-403 health routing
- **Load balancing strategies** (admin-configurable): `least_requests` (default), `round_robin`, `most_remaining`, `lru`
- **Credit sync**: default once per day; Cron Trigger + soft Sync; **serial + staggered** `/usage` calls (never concurrent across the pool)
- Admin console: per-key credits, request picks, strategy / sync-interval picker
- Minimal `GET /` response (`ok`) — no endpoint disclosure

## Usage

### MCP client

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

### REST client

```bash
curl -X POST 'https://your-worker.workers.dev/search' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer YOUR_API_TOKEN' \
  -d '{"query":"latest AI news","max_results":5}'
```

### Admin panel

1. Redeploy after setting secrets (`wrangler deploy`) so the Worker actually sees them.
2. Open `https://your-worker.workers.dev/admin` — public page only shows a password box.
3. Sign in with **ADMIN_KEY** (not `API_TOKEN`). If `ADMIN_KEY` is unset, legacy `AUTH_KEY` is accepted for admin only.
4. Add real `tvly-...` keys. Credits refresh via daily Cron (paid plan) or **Sync usage** / per-key **Usage**.

If sign-in fails with “Invalid credentials”:
- Confirm the secret name is exactly `ADMIN_KEY` (or you are typing the legacy `AUTH_KEY` value when `ADMIN_KEY` is empty).
- Confirm you redeployed after creating the secret.
- Confirm you are hitting the same Worker/environment where the secret was set (production vs preview).

Admin API examples:

```bash
# List keys (soft background sync if stale; never concurrent /usage fan-out)
curl 'https://your-worker.workers.dev/api/keys' \
  -H 'x-admin-key: YOUR_ADMIN_KEY'

# Soft sync all (skips fresh keys; serial + staggered)
curl -X POST 'https://your-worker.workers.dev/api/keys/sync' \
  -H 'Content-Type: application/json' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -d '{}'

# Force sync all (still serial + staggered; bypasses age check only)
curl -X POST 'https://your-worker.workers.dev/api/keys/sync' \
  -H 'Content-Type: application/json' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -d '{"force":true}'

# Force sync one key
curl -X POST 'https://your-worker.workers.dev/api/keys/sync' \
  -H 'Content-Type: application/json' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -d '{"apiKey":"tvly-xxx","force":true}'
```

## Setup (Cloudflare)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zouyq/tavily-proxy)

1. Create and bind a KV namespace.
2. Set secrets: `API_TOKEN`, `ADMIN_KEY` (different values).
3. Redeploy.
4. Open `/admin` with `ADMIN_KEY`, add pool keys.
5. Point clients at the Worker with `API_TOKEN`.

Local:

```bash
# .dev.vars
API_TOKEN=dev-api-token
ADMIN_KEY=dev-admin-key

npm install
npm run dev
```

> **Research:** `tavily_research` polls upstream and may run for minutes — prefer paid Workers / longer timeouts. Or use REST `POST /research` + `GET /research/:id`.

## Key pool behavior

1. Select a healthy key using the configured strategy (default **least_requests** for even spread)
2. `432` → exhausted until next UTC month  
3. `429` → cooldown (`Retry-After`, default 60s)  
4. `401/403` → exhausted, try next  
5. Credits are display fields synced from Tavily `/usage` (admin / lazy sync / cron), **throttled** so `/usage` is not called too often

| Strategy | Behavior |
|----------|----------|
| `least_requests` | Fewest proxy picks first (most even) |
| `round_robin` | Rotate in stable key order |
| `most_remaining` | Prefer higher remaining credits |
| `lru` | Least recently used |

### Credit sync (throttled + staggered)

Default interval **1 day** (min 15m). Tavily `GET /usage` is **never** called in parallel for the pool:

1. Exclusive lock — only one sync-all at a time  
2. One key at a time (oldest credit display first)  
3. ~3–5s randomized gap between real `/usage` calls  
4. Soft sync skips keys still within the interval  

| Source | Behavior |
|--------|----------|
| Cron Trigger (`0 0 * * *`) | Daily soft sync at 00:00 UTC (paid Workers) |
| Open admin / `GET /api/keys` | Soft sync if any key is stale |
| **Sync usage** | Soft: only stale keys |
| **Force sync** / per-key **Usage** | Bypass age check (still serial + staggered for all-keys) |

Configure interval in `/admin` → Credit sync interval, or:

```bash
curl -X PUT 'https://your-worker.workers.dev/api/settings' \
  -H 'Content-Type: application/json' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -d '{"strategy":"least_requests","usageSyncIntervalSecs":86400}'
```

### Cron Triggers (Workers scheduled tasks)

Cloudflare **Cron Triggers** invoke the Worker `scheduled` handler on a schedule (not via HTTP).

1. Declare the schedule in `wrangler.toml`:

```toml
[triggers]
crons = ["0 0 * * *"]   # minute hour day month weekday (UTC)
```

2. Export a `scheduled` handler (this repo already does — it soft-syncs credits):

```ts
export default {
  fetch: app.fetch,
  scheduled, // → syncAllUsage(env.KV, { force: false })
};
```

3. Deploy so the trigger is registered:

```bash
npx wrangler deploy
```

4. In the dashboard: Worker → **Triggers** → **Cron Triggers** (view / edit / manual “Trigger”).

Notes:

- Cron requires a **paid** Workers plan (Free does not run schedules).
- `wrangler dev` does not fire cron on a wall clock; use dashboard **Trigger** or deploy to test.
- Expression is UTC. Examples: `0 * * * *` hourly, `0 0 * * *` daily midnight, `0 0 * * 1` Mondays.

## Endpoints (reference)

| Auth | Method | Path | Description |
|------|--------|------|-------------|
| public | `GET` | `/` | Returns plain `ok` |
| public | `GET` | `/admin` | Admin HTML shell |
| `ADMIN_KEY` | `*` | `/api/keys*` | Pool management + usage sync |
| `API_TOKEN` | `POST` | `/mcp` | MCP Streamable HTTP |
| `API_TOKEN` | `POST` | `/search` `/extract` `/crawl` `/map` `/research` | REST proxy |
| `API_TOKEN` | `GET` | `/research/:requestId` | Research status |
| `API_TOKEN` | `GET` | `/usage` | Aggregated pool usage |
