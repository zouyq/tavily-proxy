# Tavily-Proxy

[English](README.md) | **中文**

基于 Cloudflare Workers + D1 的 [Tavily](https://tavily.com) **MCP / REST** 代理，支持多 Key 池、本地扣额度与失败隔离。

仓库：[github.com/zouyq/tavily-proxy](https://github.com/zouyq/tavily-proxy)

## 功能

- 官方兼容工具名与 REST 路径（`tavily_search` 等）
- **API_TOKEN**（客户端）与 **ADMIN_KEY**（管理后台）分离
- Key 池存 **D1**：负载均衡、成功扣费、网络失败废弃、额度耗尽隔离
- 每小时 Cron：探测废弃 / 临近重置的耗尽 Key；UTC 0 点软同步额度
- `GET /` 仅返回 `ok`

## 鉴权

| Secret | 用途 |
|--------|------|
| `API_TOKEN` | MCP / REST 客户端（可当作官方 `tavilyApiKey`） |
| `ADMIN_KEY` | `/admin` 与 `/api/*` 管理接口 |

二者必须不同。未设置 `API_TOKEN` 时可用旧名 `AUTH_KEY` 作为客户端令牌。

```bash
npx wrangler secret put API_TOKEN
npx wrangler secret put ADMIN_KEY
```

## 快速使用

**MCP**

`/mcp` 端点走官方 **Streamable HTTP** 传输（MCP 2025-03-26）。`POST` 承载 JSON-RPC，并且始终返回单条 JSON（处理函数返回前响应已结束，不留 SSE）。`GET` **不会**打开独立 SSE 流——规范允许服务器直接返回 **405 Method Not Allowed**。本代理在鉴权和 D1 之前立刻返回 405，客户端会停止重试，而不是挂住一条空流。`DELETE` 关闭会话（这里无状态：直接 `200`）。无需 `Mcp-Session-Id` 握手。任何支持远程 Streamable HTTP 的 MCP 客户端均可直接接入：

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

**SearXNG JSON**（兼容 [omp](https://github.com/oh-my-openai/omp) 等支持 SearXNG `format=json` 协议的客户端）。所有 SearXNG 协议端点都在 **`/searxng` 前缀**下，与 Tavily REST 路径互不冲突——后续其他协议适配器也各自使用自己的前缀。

```bash
curl -H 'Authorization: Bearer YOUR_API_TOKEN' \
  'https://your-worker.workers.dev/searxng/search?format=json&q=latest+AI+news&time_range=week'
```

- `GET|POST /searxng/search?format=json|csv|rss&q=...` —— 把 SearXNG 请求翻译成 Tavily `search` 调用（走同一个 Key 池与额度记账），再按官方格式渲染（JSON / CSV / RSS 2.0）。POST 支持 `application/x-www-form-urlencoded`；JSON POST 走无前缀的 `/search`，仍是 Tavily 路径。
- `GET /searxng/config` —— 引擎表（`tavily`）+ `categories`/`plugins`，供引擎发现。
- `GET /searxng/autocompleter?q=` —— 官方 `[query, [suggestions]]` 结构（建议恒空，Tavily 无建议 API）。
- `GET /searxng/opensearch.xml` —— OpenSearch 描述（浏览器搜索栏集成）。
- **鉴权与 REST 一致：每个 `/searxng/*` 端点都要求 `API_KEY`（Bearer / `x-api-key` / `?tavilyApiKey=`）。** 唯一公开端点是 `/healthz`（存活探针）。
- **参数映射**：`limit` → `max_results`（钳制 1..20）；`time_range` → `time_range`（day/week/month/year 或 d/w/m/y）；`categories` 的 `news`/`finance` → `topic`；`language` → `country`（常见标签：en、zh、zh-TW、de、fr、ja、ko 等）；`safesearch` 1/2 → `safe_search`；`q` 内带引号短语 → `exact_match`。恒开上游参数：`include_favicon`/`include_images`/`include_answer`（填充 `favicon`、`thumbnail`/`img_src`、`answers`）。
- **分页（`pageno`）**：Tavily 没有 `offset`，故采用模拟分页 — 请求 `pageno × limit` 条结果（上限 20）再切出目标页（`pageno` ≥ 3 时通常为空页，符合上游单次结果硬上限）。
- **结果映射**：Tavily `results[].url/title/content/score/published_date/favicon/images` → SearXNG `results[]` 字段（`published_date`/`publishedDate` 输出 ISO 8601、`favicon`、`thumbnail`/`img_src`）；Tavily `answer` → SearXNG `answers[0]`。

**omp 用法**——endpoint 指向 `/searxng` 前缀：

```bash
omp config set searxng.endpoint https://your-worker.workers.dev/searxng
omp config set searxng.token YOUR_API_TOKEN
omp config set providers.webSearchOrder '["searxng"]'
```

**浏览器客户端（CORS）**：所有响应都带 `Access-Control-Allow-Origin: *`（另有 `Allow-Methods`/`Allow-Headers`，含 `Authorization`、`x-api-key`；`Expose-Headers` 含 `Mcp-Session-Id`），`OPTIONS` 预检在鉴权前直接回 `204` — 基于浏览器的 MCP/REST 客户端无需代理即可直连。

**代理层限流**：`RATE_LIMIT_PER_MIN`（默认 `120`，`0` 关闭）限制每个 `API_TOKEN` 每分钟请求数。计数在 isolate 内存里，不写 D1——以前每个请求写一行会打满免费版每日写入额度。因此限额是按 isolate 计算的（流量分散到多个 isolate 时不是全局一个桶）。管理后台的设置仍然覆盖环境变量，大约缓存一分钟，并在放行的请求、`PUT /api/settings` 和每小时 Cron 时刷新。超限返回 `429` 并带 `Retry-After`。`401`、`405`、`429` 不会访问 D1。旧的 `rate_limits` 表（迁移 `0004`）保留，方便回滚；新代码不再写入。

同一个客户端如果连续把上游打失败（Key 池为空、超时、轮换放弃），几次之后会直接 `429`（带 `Retry-After`），不再选 Key、也不再请求 Tavily。所有上游 `fetch` 都用 `AbortController` 超时。Key 轮换最多 3 把或 15 秒。Research 在请求内最多轮询 12 秒，然后返回 `request_id`，用 `GET /research/:id` 继续查。每小时 Cron 会抢锁（迁移 `0006`，可选——没有这一列时，同一 isolate 内的标志仍能防止重叠），并在时间预算用尽时停下，不会自己重叠，也不会把所有 Key 扫成死循环。


**管理后台**：打开 `/admin`，用 `ADMIN_KEY` 登录，添加上游 `tvly-...` Key。控制台支持 **中文 / EN**，统计分析默认折叠，点击后展开。

## 多上游 API Key 怎么配

客户端始终只用 **一个** 代理令牌（`API_TOKEN`）。真正的 Tavily 上游 Key 存在 **D1 Key 池**里，不要写进 Wrangler secret。

**管理后台（推荐）**

1. 打开 `/admin`，用 `ADMIN_KEY` 登录
2. 在 **添加 Key** 里粘贴多个 Key：
   - 每行一个，或
   - 逗号 / 分号分隔，或
   - JSON 数组：`["tvly-aaa","tvly-bbb"]`
3. 可选填写统一备注 → **添加**
4. 在 **负载均衡** 里选策略并保存

**管理 API**

```bash
# 单个
curl -X POST 'https://your-worker.workers.dev/api/keys' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"apiKey":"tvly-...","note":"账号1"}'

# 批量
curl -X POST 'https://your-worker.workers.dev/api/keys' \
  -H 'x-admin-key: YOUR_ADMIN_KEY' \
  -H 'Content-Type: application/json' \
  -d '{"apiKeys":["tvly-a","tvly-b","tvly-c"],"note":"批量"}'
```

`keys` 可作为 `apiKeys` 的别名。重复 Key 会跳过。池会在健康 Key 间负载均衡（默认 `most_remaining`）。

## 部署

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zouyq/tavily-proxy)

1. 创建 D1，写入 `wrangler.toml` 的 `database_id`，绑定名 `DB`
2. `npx wrangler d1 migrations apply tavily-proxy-db --remote`
3. 设置 `API_TOKEN` / `ADMIN_KEY` 后 `npx wrangler deploy`
4. 打开 `/admin` 添加上游 Key

本地：

```bash
# .dev.vars（勿提交）
API_TOKEN=...
ADMIN_KEY=...

npm install
npx wrangler d1 migrations apply tavily-proxy-db --local
npm run dev
```

## 池与策略（摘要）

- 健康 Key：`active`、未冷却、有剩余额度；优先无连续网络失败的 Key
- 成功：优先按响应消耗字段扣费，否则用后台默认成本；扣尽 → `exhausted`（下月 UTC 1 日重置）
- 额度耗尽 / `432` → 本月标记 `exhausted`（不再选用，避免同月反复重试）。定时任务仅在 `quota_reset_at` 之后才可能自动恢复；月中启用只能走管理后台「启用」（会先同步 `/usage`，仍为 0 则拒绝）
- `429` → 冷却；`401/403/5xx/网络` → 累计失败 → `deprecated`
- 策略：`most_remaining`（默认）/ `least_requests` / `round_robin` / `lru`
- Cron：`0 * * * *`（单条；非到期任务内部跳过）

## 出站 IP / 上游风控

Workers 用 `fetch()` 访问 Tavily 时，流量走 **Cloudflare 共享出口 IP**，不是你可配置的固定 IP。不同机房、不同时间出口 IP **可能变化**。标准 Workers **没有**「固定出口 IP / 指定出口 IP」这类开关。

本代理已做的缓解：

- 多 Key + 负载均衡（避免打爆单个账号）
- `/usage` 串行错开刷新
- `429` 冷却、异常 Key 废弃

若上游对 Cloudflare 共享 IP 风控较严，可考虑：

- 自建 **固定 IP 的中转（VPS/代理）**，Worker 只请求该中转
- 企业方案联系 Tavily 做白名单 / 提额
- 在管理后台降低调用频率、控制同步节奏

## 接口

| 鉴权 | 路径 |
|------|------|
| 公开 | `GET /`、`GET /admin` |
| `ADMIN_KEY` | `/api/keys*`、`/api/settings` |
| `API_TOKEN` | `POST /mcp`、`POST /search\|extract\|crawl\|map\|research`、`GET /search`（SearXNG JSON）、`GET /config`、`GET /research/:id`、`GET /usage` |
