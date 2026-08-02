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
| `API_TOKEN` | `POST /mcp`、`POST /search\|extract\|crawl\|map\|research`、`GET /research/:id`、`GET /usage` |
