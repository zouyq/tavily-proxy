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

The `/mcp` endpoint speaks the official **Streamable HTTP** transport (MCP 2025-03-26). `POST` carries JSON-RPC and always returns a single JSON body (the response stream is closed before the handler returns). `GET` does **not** open a standalone SSE stream — the spec allows a server to answer that with **405 Method Not Allowed**, which this proxy does immediately, before auth or D1, so clients stop retrying instead of holding a hung stream. `DELETE` closes a session (stateless here: `200`, nothing to tear down). No `Mcp-Session-Id` handshake. Any MCP client that supports remote Streamable HTTP works:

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

**SearXNG JSON** (compatible with [omp](https://github.com/oh-my-pi)/other tools that speak the SearXNG `format=json` protocol). All SearXNG protocol endpoints live under the **`/searxng` prefix** so they never collide with the Tavily REST paths — future protocol adapters get their own prefix too.

```bash
curl -s -H 'Authorization: Bearer YOUR_API_TOKEN' \
  'https://your-worker.workers.dev/searxng/search?format=json&q=latest+AI+news&time_range=week'
```

- `GET|POST /searxng/search?format=json|csv|rss&q=...` — translates a SearXNG request into a Tavily `search` call (key pool + quota bookkeeping reused), then renders results in the official SearXNG shapes (JSON / CSV / RSS 2.0). POST accepts `application/x-www-form-urlencoded`; a JSON POST to the un-prefixed `/search` stays Tavily.
- `GET /searxng/config` — engine table (`tavily`) + `categories`/`plugins` for SearXNG engine discovery.
- `GET /searxng/autocompleter?q=` — official `[query, [suggestions]]` shape (empty suggestions: Tavily has no suggest API).
- `GET /searxng/opensearch.xml` — OpenSearch description (browser search-bar integration).
- **Auth is the same `API_TOKEN` (Bearer / `x-api-key` / `?tavilyApiKey=`) and required on every `/searxng/*` endpoint.** `/healthz` is the only public liveness probe.
- **Parameter mapping**: `limit` → `max_results` (clamped 1..20); `time_range` → `time_range` (day/week/month/year or d/w/m/y); `categories` `news`/`finance` → `topic`; `language` → `country` (common tags: en, zh, zh-TW, de, fr, ja, ko, …); `safesearch` 1/2 → `safe_search`; quoted phrases in `q` → `exact_match`. Always-on upstream flags: `include_favicon`/`include_images`/`include_answer` (populates `favicon`, `thumbnail`/`img_src`, `answers`).
- **Pagination (`pageno`)**: Tavily has no `offset`, so paging is emulated — `pageno` × `limit` results are fetched (capped at 20) and the requested page is sliced out (`pageno` ≥ 3 usually yields an empty page, matching upstream's hard result cap).
- **Response mapping**: Tavily `results[].url/title/content/score/published_date/favicon/images` → SearXNG `results[]` fields (`publishedDate`+`published_date` in ISO 8601, `favicon`, `thumbnail`/`img_src`); Tavily `answer` → SearXNG `answers[0]`.

**omp usage** — point the endpoint at the `/searxng` prefix:

```
omp config set searxng.endpoint https://your-worker.workers.dev/searxng
omp config set searxng.token YOUR_API_TOKEN
omp config set providers.webSearchOrder '["searxng"]'
```

**Browser clients (CORS)**: every response carries `Access-Control-Allow-Origin: *` (also `Allow-Methods`/`Allow-Headers` incl. `Authorization`, `x-api-key`; `Expose-Headers` incl. `Mcp-Session-Id`), and `OPTIONS` preflights are answered with `204` before auth — browser-based MCP/REST clients work without a proxy.

**Rate limiting (proxy-side)**: `RATE_LIMIT_PER_MIN` (default `120`, `0` disables) caps requests per `API_TOKEN` per minute. The counter lives in isolate memory, not D1 — a D1 row per request burned the free-plan write quota. The limit is therefore per isolate (traffic spread across isolates is not one global bucket). The admin setting still overrides the env value; it is cached for about a minute and refreshed on an allowed request, on `PUT /api/settings`, and on the hourly cron. Excess gets `429` with `Retry-After`. `401`, `405`, and `429` do not touch D1. The old `rate_limits` table (migration `0004`) is left in place so a rollback still works; new code does not write it.

A client that keeps failing upstream (empty pool, timeouts, key rotation giving up) is short-circuited after a few failures: further calls get `429` with `Retry-After` before any key-pool or Tavily work. Upstream fetches time out via `AbortController`. Key rotation stops after 3 keys or 15s. Inline research polling stops after 12s and returns `request_id` for `GET /research/:id`. The hourly cron takes a lock (migration `0006`, optional — without the column an in-isolate flag still blocks same-isolate overlap) and stops at a time budget so it cannot overlap itself or loop every key.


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
| `API_TOKEN` | `POST /mcp`, `POST /search\|extract\|crawl\|map\|research`, `GET /search` (SearXNG JSON), `GET /config`, `GET /research/:id`, `GET /usage` |
