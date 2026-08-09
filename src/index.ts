import { Hono } from "hono";
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import * as tavilyClient from "./tavily-client.js";
import {
  pickBestKey,
  addKey,
  addKeys,
  deleteKey,
  listKeys,
  getPoolStats,
  markExhausted,
  isQuotaExhaustedError,
  isKeySelectable,
  setCooldown,
  syncAllUsage,
  syncKeyUsage,
  maskKey,
  getPoolConfig,
  setPoolConfig,
  resetRequestCounts,
  hasStaleUsage,
  recordSuccess,
  recordNetworkFailure,
  recordKeyCall,
  reactivateKey,
  probeDeprecatedKeys,
  probeExhaustedKeys,
  rememberResearchOwner,
  lookupResearchOwner,
  LOAD_BALANCE_STRATEGIES,
  USAGE_SYNC_INTERVAL_PRESETS,
  type LoadBalanceStrategy,
  type CostEndpoint,
  type PoolConfig,
  type KeyCallMeta,
} from "./key-pool.js";
import { ADMIN_HTML } from "./admin-ui.js";
import {
  parseSearxngSearch,
  searxngConfigResponse,
  toSearxngResponse,
  toSearxngCsv,
  toSearxngRss,
} from "./searxng.js";

type Env = {
  DB: D1Database;
  /** Client-facing API token for MCP/REST (drop-in for tavilyApiKey / Bearer). */
  API_TOKEN?: string;
  /** Admin-only secret for /admin API routes. Never reuse API_TOKEN here. */
  ADMIN_KEY?: string;
  /** @deprecated Prefer API_TOKEN. Kept as fallback for existing deployments. */
  AUTH_KEY?: string;
  /** Requests per token per minute proxied upstream (0 = unlimited). Default 120. */
  RATE_LIMIT_PER_MIN?: string;
};

/** Fallback cooldown when Retry-After is missing/not parseable. */
const DEFAULT_COOLDOWN_SECS = 60;
/** Cap a single 429 cooldown so a long Retry-After cannot sideline a key forever. */
const MAX_COOLDOWN_SECS = 3600;

/** Proxy-side per-token ceiling (requests / minute). 0 disables. */
const DEFAULT_RATE_LIMIT_PER_MIN = 120;

/** Tavily /search hard cap on max_results (docs: 20). */
const MAX_RESULTS_CAP_UPSTREAM = 20;

/** CORS: open for browser MCP/REST clients; token stays out of cookies. */
const CORS_ALLOW_ORIGIN = "*";
const CORS_ALLOW_METHODS = "GET, POST, DELETE, PUT, OPTIONS";
const CORS_ALLOW_HEADERS = "Authorization, x-api-key, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-Session-Id, X-Human-Id, X-Service-Client";
const CORS_EXPOSE_HEADERS = "Mcp-Session-Id, Retry-After";

function toolToEndpoint(toolName: string): CostEndpoint {
  if (toolName.includes("extract")) return "extract";
  if (toolName.includes("crawl")) return "crawl";
  if (toolName.includes("map")) return "map";
  if (toolName.includes("research")) return "research";
  return "search";
}

/** Client-facing request context (not Worker egress IP to Tavily). */
function extractClientMeta(req: Request): Pick<KeyCallMeta, "clientIp" | "colo" | "country" | "userAgent"> {
  const cf = req.cf as
    | {
        colo?: string;
        country?: string;
      }
    | undefined;
  const forwarded = req.headers.get("x-forwarded-for");
  const clientIp =
    req.headers.get("cf-connecting-ip") ||
    (forwarded ? forwarded.split(",")[0]?.trim() : "") ||
    "";
  return {
    clientIp,
    colo: cf?.colo ? String(cf.colo) : "",
    country: cf?.country ? String(cf.country) : "",
    userAgent: (req.headers.get("user-agent") || "").slice(0, 200),
  };
}

function normalizeKeyList(body: {
  apiKey?: string;
  apiKeys?: string[];
  keys?: string[];
}): string[] {
  const list: string[] = [];
  if (Array.isArray(body.apiKeys)) list.push(...body.apiKeys);
  if (Array.isArray(body.keys)) list.push(...body.keys);
  if (typeof body.apiKey === "string" && body.apiKey.trim()) {
    // Allow multiline / comma-separated single field.
    const parts = body.apiKey
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    list.push(...parts);
  }
  return list;
}

function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

function parseRetryAfter(message: string): number {
  const match = /retry-after:\s*(\d+)/.exec(message);
  if (match) {
    const secs = Number(match[1]);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(MAX_COOLDOWN_SECS, Math.round(secs));
    }
  }
  return DEFAULT_COOLDOWN_SECS;
}

function parseRetryAfterHeader(value: string | null): number {
  if (!value) return DEFAULT_COOLDOWN_SECS;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(MAX_COOLDOWN_SECS, Math.round(secs));
  }
  return DEFAULT_COOLDOWN_SECS;
}

function bearerToken(c: Context<{ Bindings: Env }>): string | null {
  const auth = c.req.header("authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match?.[1]?.trim() || null;
}

/**
 * Client credential for MCP/REST (official-compatible):
 *   Authorization: Bearer <token>
 *   ?tavilyApiKey=<token>
 *   x-api-key: <token>
 */
function extractApiToken(c: Context<{ Bindings: Env }>): string | null {
  const fromBearer = bearerToken(c);
  if (fromBearer) return fromBearer;

  const queryKey = c.req.query("tavilyApiKey");
  if (queryKey?.trim()) return queryKey.trim();

  const headerKey = c.req.header("x-api-key");
  if (headerKey?.trim()) return headerKey.trim();

  return null;
}

/**
 * Admin credential. Prefer dedicated header so a stray Bearer/API token
 * cannot accidentally satisfy (or confuse) admin auth.
 *   x-admin-key: <token>
 *   Authorization: Bearer <token>
 *   x-api-key: <token>
 */
function extractAdminToken(c: Context<{ Bindings: Env }>): string | null {
  const adminHeader = c.req.header("x-admin-key");
  if (adminHeader?.trim()) return adminHeader.trim();

  const fromBearer = bearerToken(c);
  if (fromBearer) return fromBearer;

  const headerKey = c.req.header("x-api-key");
  if (headerKey?.trim()) return headerKey.trim();

  return null;
}

/**
 * Constant-time string comparison via SHA-256 digests (available in Workers
 * without node:crypto). Length of the *digest* is fixed, so timing leaks
 * nothing about the secrets themselves.
 */
async function timingSafeSecretEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ha = new Uint8Array(da);
  const hb = new Uint8Array(db);
  if (ha.length !== hb.length) return false;
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

/** Per-token-per-minute ceiling from env. */
function rateLimitPerMin(env: Env): number {
  const raw = Number(env.RATE_LIMIT_PER_MIN ?? "");
  if (env.RATE_LIMIT_PER_MIN !== undefined && env.RATE_LIMIT_PER_MIN !== null) {
    if (!Number.isFinite(raw) || raw < 0) return DEFAULT_RATE_LIMIT_PER_MIN;
    return Math.floor(raw);
  }
  return DEFAULT_RATE_LIMIT_PER_MIN;
}

/**
 * Effective per-token ceiling: admin setting wins (0 = disabled),
 * otherwise env RATE_LIMIT_PER_MIN, otherwise the global default.
 */
async function effectiveRateLimitPerMin(db: D1Database, env: Env): Promise<number> {
  try {
    const config = await getPoolConfig(db);
    if (config.rateLimitPerMin !== null && config.rateLimitPerMin !== undefined) {
      return config.rateLimitPerMin;
    }
  } catch {
    // settings table read failed; fall through to env/default.
  }
  return rateLimitPerMin(env);
}

/**
 * Proxy-side rate limit: one window per (token, minute) row in D1.
 * Returns an error response when over the limit, null otherwise.
 */
async function enforceRateLimit(
  db: D1Database,
  token: string,
  limitPerMin: number
): Promise<Response | null> {
  if (limitPerMin <= 0) return null; // disabled
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", enc.encode("rl:" + token));
  const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const windowStart = Math.floor(Date.now() / 1000 / 60) * 60;

  try {
    await db
      .prepare(
        `INSERT INTO rate_limits (token_hash, window_start, request_count)
         VALUES (?, ?, 1)
         ON CONFLICT(token_hash, window_start)
         DO UPDATE SET request_count = request_count + 1`
      )
      .bind(tokenHash, windowStart)
      .run();
    const row = await db
      .prepare(
        `SELECT request_count FROM rate_limits WHERE token_hash = ? AND window_start = ?`
      )
      .bind(tokenHash, windowStart)
      .first<{ request_count: number }>();
    if (row && row.request_count > limitPerMin) {
      return rateLimitResponse(row.request_count, limitPerMin);
    }
  } catch (err) {
    // Never take the proxy down because the rate-limit table is missing
    // (e.g. deployment without the migration applied): log and allow.
    console.error("[ratelimit] bypassed:", err instanceof Error ? err.message : String(err));
    return null;
  }
  return null;
}

function rateLimitResponse(count: number, limit: number): Response {
  return new Response(
    JSON.stringify({
      detail: {
        error: `Rate limit exceeded: ${count} requests in this minute (limit ${limit}).`,
      },
    }),
    {
      status: 429,
      headers: { "Content-Type": "application/json", "Retry-After": "60" },
    }
  );
}
function getApiToken(env: Env): string {
  return (env.API_TOKEN || env.AUTH_KEY || "").trim();
}

function getAdminKey(env: Env): string {
  // Prefer ADMIN_KEY; fall back to AUTH_KEY only when ADMIN_KEY is absent
  // so older single-secret deployments can still open the console.
  return (env.ADMIN_KEY || env.AUTH_KEY || "").trim();
}

function isAdminApiPath(path: string): boolean {
  return (
    path === "/api/auth" ||
    path === "/api/settings" ||
    path === "/api/stats" ||
    path === "/api/keys" ||
    path.startsWith("/api/keys/")
  );
}

function unauthorizedAdmin() {
  // Keep public errors generic — do not name secret env vars.
  return { error: "Unauthorized" };
}

const app = new Hono<{ Bindings: Env }>();

/** CORS headers for browser-based MCP/REST clients (no cookies, token in header). */
function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": CORS_ALLOW_ORIGIN,
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
  };
}

/**
 * CORS middleware.
 * - OPTIONS preflight → 204 + headers (before auth: preflights carry no token).
 * - Other methods pass through and get CORS headers attached to the response.
 */
app.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(),
    });
  }
  await next();
  // c.header() appends to the (read-only) response built by the inner chain —
  // the Hono-sanctioned way to add CORS to every response, SSE included.
  for (const [k, v] of Object.entries(corsHeaders())) {
    c.header(k, v);
  }
});

// ---------------------------------------------------------------------------
// Auth middleware
//   Public: GET /, GET /admin (HTML shell only)
//   Admin API (/api/auth, /api/keys*): ADMIN_KEY (fallback AUTH_KEY)
//   MCP + REST: API_TOKEN (fallback AUTH_KEY)
// ---------------------------------------------------------------------------
app.use("*", async (c, next) => {
  const path = c.req.path;
  const isPublicPage =
    c.req.method === "GET" &&
    (path === "/" || path === "/admin" || path === "/healthz");
  if (isPublicPage) {
    return next();
  }

  if (isAdminApiPath(path)) {
    const adminKey = getAdminKey(c.env);
    if (!adminKey) {
      console.error("[auth] admin secret is not configured on this Worker");
      return c.json({ error: "Service unavailable" }, 503);
    }
    const token = extractAdminToken(c);
    // Constant-time compare: never leak secret length/prefix via timing.
    if (!token || !(await timingSafeSecretEqual(token, adminKey))) {
      return c.json(unauthorizedAdmin(), 401);
    }
    // CSRF guard: a mismatched Origin on a state-changing admin call means the
    // request came from another site, not from the admin console itself.
    const origin = c.req.header("origin");
    if (origin && c.req.method !== "GET" && c.req.path !== "/api/auth") {
      let originHost: string | null = null;
      let selfHost: string | null = null;
      try {
        originHost = new URL(origin).host;
        selfHost = new URL(c.req.url).host;
      } catch {
        originHost = null;
      }
      if (originHost && selfHost && originHost !== selfHost) {
        return c.json({ error: "Cross-origin request rejected" }, 403);
      }
    }
    return next();
  }

  const apiToken = getApiToken(c.env);
  const token = extractApiToken(c);
  if (!apiToken || !token || !(await timingSafeSecretEqual(token, apiToken))) {
    return c.json(
      {
        detail: {
          error: "Unauthorized: missing or invalid API key.",
        },
      },
      401
    );
  }

  // Proxy-side rate limit (protects the upstream key pool from a leaky token).
  const limited = await enforceRateLimit(c.env.DB, token, await effectiveRateLimitPerMin(c.env.DB, c.env));
  if (limited) {
    return limited;
  }

  return next();
});

/** Lightweight admin credential check (no DB / upstream calls). */
app.get("/api/auth", (c) => {
  return c.json({ ok: true });
});
app.post("/api/auth", (c) => {
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Helper: call a Tavily tool with automatic key fallback.
// ---------------------------------------------------------------------------
async function withKeyFallback(
  db: D1Database,
  toolName: string,
  fn: (apiKey: string) => Promise<unknown>,
  clientMeta: Pick<KeyCallMeta, "clientIp" | "colo" | "country" | "userAgent"> = {}
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const triedKeys = new Set<string>();
  const endpoint = toolToEndpoint(toolName);

  while (true) {
    const apiKey = await pickBestKey(db);
    if (!apiKey || triedKeys.has(apiKey)) {
      return {
        content: [
          {
            type: "text",
            text: "Error: No available API keys in the pool. Please add keys first.",
          },
        ],
        isError: true,
      };
    }
    triedKeys.add(apiKey);
    console.log(`[MCP] ${toolName} using key: ${maskKey(apiKey)}`);

    try {
      const result = await fn(apiKey);
      await recordSuccess(db, apiKey, endpoint, tavilyClient.extractCreditsUsed(result));
      await recordKeyCall(db, apiKey, {
        endpoint: toolName,
        status: "ok",
        ...clientMeta,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);

      if (isQuotaExhaustedError(message)) {
        console.error(`[MCP] ${toolName} key ${maskKey(apiKey)} quota exhausted — parked until next month`);
        await markExhausted(db, apiKey, message);
        await recordKeyCall(db, apiKey, { endpoint: toolName, status: "quota_exhausted", ...clientMeta });
        continue;
      }

      if (/Tavily API error 429/.test(message)) {
        const cooldown = parseRetryAfter(message);
        console.error(`[MCP] ${toolName} key ${maskKey(apiKey)} rate limited (429), cooling for ${cooldown}s`);
        await setCooldown(db, apiKey, nowSecs() + cooldown);
        await recordKeyCall(db, apiKey, { endpoint: toolName, status: "429", ...clientMeta });
        continue;
      }

      if (/Tavily API error (401|403)/.test(message)) {
        console.error(`[MCP] ${toolName} key ${maskKey(apiKey)} auth error`);
        await recordNetworkFailure(db, apiKey, message, "auth");
        await recordKeyCall(db, apiKey, {
          endpoint: toolName,
          status: /403/.test(message) ? "403" : "401",
          ...clientMeta,
        });
        continue;
      }

      if (/Tavily API error 5\d\d/.test(message) || /fetch failed|network|timeout|Timed out/i.test(message)) {
        console.error(`[MCP] ${toolName} key ${maskKey(apiKey)} network/server error`);
        await recordNetworkFailure(db, apiKey, message, "network");
        await recordKeyCall(db, apiKey, { endpoint: toolName, status: "network_error", ...clientMeta });
        continue;
      }

      // Unexpected errors: count as network failure, then surface to client.
      await recordNetworkFailure(db, apiKey, message, "network");
      await recordKeyCall(db, apiKey, { endpoint: toolName, status: "error", ...clientMeta });
      return {
        content: [{ type: "text", text: `Error calling Tavily ${toolName}: ${message}` }],
        isError: true,
      };
    }
  }
}

type RestProxyResult =
  | { ok: true; status: number; data: unknown; apiKey: string }
  | { ok: false; status: number; data: unknown };

async function restWithKeyFallback(
  db: D1Database,
  endpoint: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
  preferredKey?: string | null,
  clientMeta: Pick<KeyCallMeta, "clientIp" | "colo" | "country" | "userAgent"> = {}
): Promise<RestProxyResult> {
  const triedKeys = new Set<string>();
  const costEndpoint = tavilyClient.endpointFromPath(endpoint);

  while (true) {
    let apiKey: string | null = null;
    if (preferredKey && !triedKeys.has(preferredKey) && (await isKeySelectable(db, preferredKey))) {
      apiKey = preferredKey;
    }
    if (!apiKey) {
      apiKey = await pickBestKey(db);
    }
    if (!apiKey || triedKeys.has(apiKey)) {
      return {
        ok: false,
        status: 503,
        data: {
          detail: {
            error: "No available API keys in the pool. Please add keys first.",
          },
        },
      };
    }
    triedKeys.add(apiKey);
    preferredKey = null;
    console.log(`[REST] ${method} ${endpoint} using key: ${maskKey(apiKey)}`);

    let result: tavilyClient.TavilyHttpResult;
    try {
      result = await tavilyClient.tavilyRequestRaw(endpoint, method, apiKey, body);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[REST] key ${maskKey(apiKey)} network error: ${message}`);
      await recordNetworkFailure(db, apiKey, message, "network");
      await recordKeyCall(db, apiKey, { endpoint, status: "network_error", ...clientMeta });
      continue;
    }

    if (isQuotaExhaustedError(result.status, JSON.stringify(result.data))) {
      console.error(`[REST] key ${maskKey(apiKey)} quota exhausted — parked until next month`);
      await markExhausted(db, apiKey, `upstream ${result.status}`);
      await recordKeyCall(db, apiKey, { endpoint, status: "quota_exhausted", ...clientMeta });
      continue;
    }
    if (result.status === 429) {
      const cooldown = parseRetryAfterHeader(result.retryAfter);
      console.error(`[REST] key ${maskKey(apiKey)} rate limited (429), cooling ${cooldown}s`);
      await setCooldown(db, apiKey, nowSecs() + cooldown);
      await recordKeyCall(db, apiKey, { endpoint, status: "429", ...clientMeta });
      continue;
    }
    if (result.status === 401 || result.status === 403) {
      console.error(`[REST] key ${maskKey(apiKey)} auth error (${result.status})`);
      await recordNetworkFailure(db, apiKey, `upstream ${result.status}`, "auth");
      await recordKeyCall(db, apiKey, { endpoint, status: String(result.status), ...clientMeta });
      continue;
    }
    if (result.status >= 500) {
      console.error(`[REST] key ${maskKey(apiKey)} server error (${result.status})`);
      await recordNetworkFailure(db, apiKey, `upstream ${result.status}`, "network");
      await recordKeyCall(db, apiKey, { endpoint, status: String(result.status), ...clientMeta });
      continue;
    }

    if (result.status >= 200 && result.status < 300) {
      await recordSuccess(db, apiKey, costEndpoint, tavilyClient.extractCreditsUsed(result.data));
    }
    await recordKeyCall(db, apiKey, { endpoint, status: String(result.status), ...clientMeta });

    return { ok: true, status: result.status, data: result.data, apiKey };
  }
}

// ---------------------------------------------------------------------------
// MCP server — tool names match official remote MCP (underscore)
// ---------------------------------------------------------------------------
function createMcpServer(
  db: D1Database,
  clientMeta: Pick<KeyCallMeta, "clientIp" | "colo" | "country" | "userAgent"> = {}
) {
  const server = new McpServer({
    name: "tavily-mcp",
    version: "1.0.0",
  });

  server.tool(
    "tavily_search",
    "Search the web for current information on any topic. Use for news, facts, or data beyond your knowledge cutoff. Returns snippets and source URLs.",
    {
      query: z.string().describe("Search query"),
      search_depth: z
        .enum(["advanced", "basic", "fast", "ultra-fast"])
        .optional()
        .default("basic")
        .describe(
          "The depth of the search. 'basic' for generic results, 'advanced' for more thorough search, 'fast' for optimized low latency with high relevance, 'ultra-fast' for prioritizing latency above all else"
        ),
      topic: z
        .enum(["general", "news", "finance"])
        .optional()
        .default("general")
        .describe("The category of the search. This will determine which of our agents will be used for the search"),
      max_results: z
        .number()
        .int()
        .min(0)
        .max(20)
        .optional()
        .default(5)
        .describe("The maximum number of search results to return"),
      time_range: z
        .enum(["day", "week", "month", "year", "d", "w", "m", "y"])
        .optional()
        .describe("The time range back from the current date to include in the search results"),
      start_date: z
        .string()
        .optional()
        .describe("Will return all results after the specified start date. Required to be written in the format YYYY-MM-DD."),
      end_date: z
        .string()
        .optional()
        .describe("Will return all results before the specified end date. Required to be written in the format YYYY-MM-DD"),
      include_answer: z
        .union([z.boolean(), z.enum(["basic", "advanced"])])
        .optional()
        .describe("Include an LLM-generated answer. 'basic'/true for quick answer, 'advanced' for detailed."),
      include_raw_content: z
        .union([z.boolean(), z.enum(["markdown", "text"])])
        .optional()
        .default(false)
        .describe("Include the cleaned and parsed HTML content of each search result"),
      include_images: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include a list of query-related images in the response"),
      include_image_descriptions: z
        .boolean()
        .optional()
        .default(false)
        .describe("Include a list of query-related images and their descriptions in the response"),
      include_domains: z
        .array(z.string())
        .optional()
        .describe(
          "A list of domains to specifically include in the search results, if the user asks to search on specific sites set this to the domain of the site"
        ),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("List of domains to specifically exclude, if the user asks to exclude a domain set this to the domain of the site"),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(3)
        .optional()
        .describe("Max relevant chunks per source (1-3). Only for 'advanced' search_depth."),
      country: z
        .string()
        .optional()
        .describe(
          "Boost search results from a specific country. Must be a full country name (e.g., 'United States', 'Japan', 'Germany'). Available only if topic is general."
        ),
      include_favicon: z
        .boolean()
        .optional()
        .default(false)
        .describe("Whether to include the favicon URL for each result"),
      exact_match: z
        .boolean()
        .optional()
        .describe("Only return results containing the exact phrase(s) in quotes in your query"),
    },
    async (params) => {
      // Official tavily-mcp behavior: country only applies to general topic.
      // Force it so a country+news combo cannot 400 upstream.
      const safe = params.country ? { ...params, topic: "general" } : params;
      return withKeyFallback(db, "tavily_search", (apiKey) => tavilyClient.search(apiKey, safe), clientMeta);
    }
  );

  server.tool(
    "tavily_extract",
    "Extract content from URLs. Returns raw page content in markdown or text format.",
    {
      urls: z
        .union([z.string(), z.array(z.string())])
        .describe("A single URL or list of URLs to extract content from"),
      query: z.string().optional().describe("Query to rerank content chunks by relevance"),
      extract_depth: z
        .enum(["basic", "advanced"])
        .optional()
        .default("basic")
        .describe("Use 'advanced' for LinkedIn, protected sites, or tables/embedded content"),
      include_images: z.boolean().optional().default(false).describe("Include images from pages"),
      format: z
        .enum(["markdown", "text"])
        .optional()
        .default("markdown")
        .describe("Output format"),
      include_favicon: z.boolean().optional().default(false).describe("Include favicon URLs"),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("Max relevant chunks per source (1-5). Only when 'query' is provided."),
    },
    async (params) =>
      withKeyFallback(db, "tavily_extract", (apiKey) => tavilyClient.extract(apiKey, params), clientMeta)
  );

  server.tool(
    "tavily_crawl",
    "Crawl a website starting from a URL. Extracts content from pages with configurable depth and breadth.",
    {
      url: z.string().describe("The root URL to begin the crawl"),
      instructions: z
        .string()
        .optional()
        .describe("Natural language instructions for the crawler. Instructions specify which types of pages the crawler should return."),
      max_depth: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(1)
        .describe("Max depth of the crawl. Defines how far from the base URL the crawler can explore."),
      max_breadth: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(20)
        .describe("Max number of links to follow per level of the tree (i.e., per page)"),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(50)
        .describe("Total number of links the crawler will process before stopping"),
      select_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to select only URLs with specific path patterns (e.g., /docs/.*, /api/v1.*)"),
      select_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to restrict crawling to specific domains or subdomains (e.g., ^docs\\.example\\.com$)"),
      exclude_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to exclude URLs with specific path patterns."),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to exclude specific domains or subdomains."),
      allow_external: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to return external links in the final response"),
      include_images: z.boolean().optional().default(false).describe("Whether to include images in crawl results."),
      extract_depth: z
        .enum(["basic", "advanced"])
        .optional()
        .default("basic")
        .describe(
          "Advanced extraction retrieves more data, including tables and embedded content, with higher success but may increase latency"
        ),
      format: z
        .enum(["markdown", "text"])
        .optional()
        .default("markdown")
        .describe("The format of the extracted web page content. markdown returns content in markdown format. text returns plain text and may increase latency."),
      include_favicon: z
        .boolean()
        .optional()
        .default(false)
        .describe("Whether to include the favicon URL for each result"),
      chunks_per_source: z
        .number()
        .int()
        .min(1)
        .max(5)
        .optional()
        .describe("Max relevant chunks per source (1-5). Only when 'instructions' provided."),
    },
    async (params) =>
      withKeyFallback(db, "tavily_crawl", (apiKey) => tavilyClient.crawl(apiKey, params), clientMeta)
  );

  server.tool(
    "tavily_map",
    "Map a website's structure. Returns a list of URLs found starting from the base URL.",
    {
      url: z.string().describe("The root URL to begin the mapping"),
      instructions: z.string().optional().describe("Natural language instructions for the crawler"),
      max_depth: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(1)
        .describe("Max depth of the mapping. Defines how far from the base URL the crawler can explore"),
      max_breadth: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(20)
        .describe("Max number of links to follow per level of the tree (i.e., per page)"),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .default(50)
        .describe("Total number of links the crawler will process before stopping"),
      select_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to select only URLs with specific path patterns (e.g., /docs/.*, /api/v1.*)"),
      select_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to restrict crawling to specific domains or subdomains (e.g., ^docs\\.example\\.com$)"),
      exclude_paths: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to exclude URLs with specific path patterns."),
      exclude_domains: z
        .array(z.string())
        .optional()
        .describe("Regex patterns to exclude specific domains or subdomains."),
      allow_external: z
        .boolean()
        .optional()
        .default(true)
        .describe("Whether to return external links in the final response"),
    },
    async (params) =>
      withKeyFallback(db, "tavily_map", (apiKey) => tavilyClient.map(apiKey, params), clientMeta)
  );

  server.tool(
    "tavily_research",
    "Perform comprehensive research on a given topic or question. Use this tool when you need to gather information from multiple sources to answer a question or complete a task. Returns a detailed response based on the research findings. Rate limit: 20 requests per minute.",
    {
      input: z.string().describe("A comprehensive description of the research task"),
      model: z
        .enum(["mini", "pro", "auto"])
        .optional()
        .default("auto")
        .describe(
          "Defines the degree of depth of the research. 'mini' is good for narrow tasks with few subtopics. 'pro' is good for broad tasks with many subtopics. 'auto' automatically selects the best model."
        ),
    },
    async (params) =>
      withKeyFallback(
        db,
        "tavily_research",
        async (apiKey) => {
          const result = await tavilyClient.researchAndWait(apiKey, params);
          const maybeId = (result as { request_id?: string }).request_id;
          if (maybeId) {
            await rememberResearchOwner(db, maybeId, apiKey);
          }
          return result;
        },
        clientMeta
      )
  );

  return server;
}

// ---------------------------------------------------------------------------
// MCP endpoint — POST /mcp  (also /mcp/ for drop-in URL swap)
// ---------------------------------------------------------------------------
// MCP endpoint — Streamable HTTP over POST/GET/DELETE on /mcp (and /mcp/).
// POST  = JSON-RPC request/response (single JSON or SSE stream, per Accept).
// GET   = optional standalone SSE stream for server-initiated notifications.
// DELETE = close the session (stateless here: returns 200, nothing to tear down).
// The SDK transport handles all three; unsupported methods get a 405.
// ---------------------------------------------------------------------------
async function handleMcp(c: Context<{ Bindings: Env }>) {
  const server = createMcpServer(c.env.DB, extractClientMeta(c.req.raw));
  // Web-standard transport: handles POST (JSON-RPC), GET (standalone SSE stream
  // for server notifications) and DELETE (session close) natively on Workers.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless: no session ids, per-request transports
  });

  try {
    await server.connect(transport);
    return await transport.handleRequest(c.req.raw);
  } catch (error) {
    console.error("MCP error:", error);
    return c.json({ error: "Internal MCP server error" }, 500);
  }
}

app.all("/mcp", handleMcp);
app.all("/mcp/", handleMcp);

// ---------------------------------------------------------------------------
// REST API proxy — drop-in for https://api.tavily.com/{search,extract,...}
// Auth: Bearer AUTH_KEY (or ?tavilyApiKey= / x-api-key). Upstream uses key pool.
// ---------------------------------------------------------------------------
async function handleRestPost(c: Context<{ Bindings: Env }>, endpoint: string) {
  let body: Record<string, unknown> = {};
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  const clientMeta = extractClientMeta(c.req.raw);
  const result = await restWithKeyFallback(c.env.DB, endpoint, "POST", body, null, clientMeta);
  if (!result.ok) {
    return c.json(result.data, result.status as 503);
  }

  if (endpoint === "/research") {
    const requestId = (result.data as { request_id?: string } | null)?.request_id;
    if (requestId) {
      await rememberResearchOwner(c.env.DB, requestId, result.apiKey);
    }
  }

  return c.json(result.data, result.status as 200);
}

app.post("/search", (c) => handleRestPost(c, "/search"));
// Tavily's REST /search is POST-only; GET on it is not an endpoint. The
// explicit 405 (instead of Hono's bare 404) tells clients the route exists
// and points SearXNG-protocol callers at the /searxng prefix.
app.get("/search", (c) =>
  c.json(
    {
      error:
        "Method not allowed. Tavily /search is POST-only; for the SearXNG protocol use /searxng/search.",
    },
    405
  )
);
app.post("/extract", (c) => handleRestPost(c, "/extract"));
app.post("/crawl", (c) => handleRestPost(c, "/crawl"));
app.post("/map", (c) => handleRestPost(c, "/map"));
app.post("/research", (c) => handleRestPost(c, "/research"));

app.get("/research/:requestId", async (c) => {
  const requestId = c.req.param("requestId");
  const owner = await lookupResearchOwner(c.env.DB, requestId);
  const result = await restWithKeyFallback(
    c.env.DB,
    `/research/${encodeURIComponent(requestId)}`,
    "GET",
    undefined,
    owner,
    extractClientMeta(c.req.raw)
  );
  if (!result.ok) {
    return c.json(result.data, result.status as 503);
  }
  return c.json(result.data, result.status as 200);
});

app.get("/usage", async (c) => {
  // Aggregated pool view shaped like Tavily /usage (not a single upstream key).
  const keys = await listKeys(c.env.DB);
  const limit = keys.reduce((sum, k) => sum + (k.creditLimit || 0), 0);
  const usage = keys.reduce((sum, k) => sum + (k.creditUsage || Math.max(0, (k.creditLimit || 0) - (k.creditRemaining || 0))), 0);
  return c.json({
    key: {
      usage,
      limit,
      search_usage: keys.reduce((s, k) => s + (k.searchUsage || 0), 0),
      extract_usage: keys.reduce((s, k) => s + (k.extractUsage || 0), 0),
      crawl_usage: keys.reduce((s, k) => s + (k.crawlUsage || 0), 0),
      map_usage: keys.reduce((s, k) => s + (k.mapUsage || 0), 0),
      research_usage: keys.reduce((s, k) => s + (k.researchUsage || 0), 0),
    },
    account: {
      plan_limit: limit,
      plan_usage: usage,
    },
  });
});

// ---------------------------------------------------------------------------
// SearXNG JSON API — lets omp's web_search hit this proxy via SearXNG protocol.
// Auth is the same API_TOKEN as the REST proxy (Bearer / x-api-key / tavilyApiKey).
// Upstream calls reuse the key pool with the same quota bookkeeping.
// ---------------------------------------------------------------------------
async function handleSearxngSearch(c: Context<{ Bindings: Env }>) {
  // Merge query string + (optional) form-urlencoded body, as SearXNG clients
  // may POST q/format/categories via application/x-www-form-urlencoded.
  const combined = new URLSearchParams();
  try {
    const url = new URL(c.req.url);
    for (const [k, v] of url.searchParams) combined.set(k, v);
  } catch {
    return c.json({ error: "Bad request" }, 400);
  }

  const contentType = c.req.header("content-type") ?? "";
  if (c.req.method === "POST" && contentType.includes("x-www-form-urlencoded")) {
    try {
      const form = await c.req.parseBody();
      for (const [k, v] of Object.entries(form)) {
        if (typeof v === "string") combined.set(k, v);
      }
    } catch {
      // Ignore unparsable body; query params still apply.
    }
  }

  const params = parseSearxngSearch(combined);
  if (!params) {
    return c.json({ error: "Missing 'q' or 'format=json' parameter" }, 400);
  }

  // SearXNG pageno -> Tavily has no `offset`, so emulate paging by fetching
  // up to (pageno x limit) results (capped at Tavily's 20) and slicing.
  // When the cap is hit, later pages legitimately come back empty.
  const requestCount = params.maxResults * params.pageno;
  const fetchCount = Math.min(requestCount, MAX_RESULTS_CAP_UPSTREAM);
  const skipStart = (params.pageno - 1) * params.maxResults;

  const body: Record<string, unknown> = {
    query: params.query,
    max_results: fetchCount,
    // Activate upstream fields the SearXNG shape already maps (favicon/thumbnail/answers).
    include_favicon: true,
    include_images: true,
    include_answer: "basic",
  };
  if (params.topic) body.topic = params.topic;
  if (params.timeRange) body.time_range = params.timeRange;
  if (params.country && params.topic !== "news") body.country = params.country;
  if (params.safeSearch) body.safe_search = true;
  if (params.exactMatch) body.exact_match = true;

  const result = await restWithKeyFallback(
    c.env.DB,
    "/search",
    "POST",
    body,
    null,
    extractClientMeta(c.req.raw)
  );
  if (!result.ok) {
    return c.json(result.data, result.status as 503);
  }

  const tavily = result.data as Record<string, unknown>;
  const allResults = Array.isArray(tavily.results)
    ? (tavily.results as Array<Record<string, unknown>>)
    : [];
  // Slice to the requested page (no-op for pageno=1 beyond the cap).
  const rawResults =
    allResults.length <= skipStart
      ? []
      : allResults.slice(skipStart, skipStart + params.maxResults);
  if (params.format === "csv") {
    return c.text(toSearxngCsv(rawResults), 200, {
      "Content-Type": "text/csv; charset=utf-8",
    });
  }
  if (params.format === "rss") {
    const base = new URL(c.req.url).origin;
    const query = String(tavily.query ?? params.query);
    return c.text(toSearxngRss(query, rawResults, base), 200, {
      "Content-Type": "application/rss+xml; charset=utf-8",
    });
  }
  return c.json(toSearxngResponse(result.data, params.topic, rawResults), 200);
}

// ---------------------------------------------------------------------------
// SearXNG protocol endpoints live under /searxng/*, so the Tavily REST paths
// never collide: /search stays the Tavily API. omp and other SearXNG clients
// set `searxng.endpoint` to the host + "/searxng" and the adapter appends
// /search?format=json (or /config) — everything here needs API_TOKEN.
// ---------------------------------------------------------------------------
app.get("/searxng/search", handleSearxngSearch);
app.post("/searxng/search", async (c) => {
  // SearXNG clients POST form-urlencoded parameters; JSON POSTs to /search
  // stay Tavily, so there is no ambiguity.
  const contentType = c.req.header("content-type") ?? "";
  if (contentType.includes("x-www-form-urlencoded")) {
    return handleSearxngSearch(c);
  }
  return c.json({ error: "Request /searxng/search expects GET or form-urlencoded POST" }, 400);
});

/**
 * /searxng/healthz — same policy as the root /healthz but namespaced under the
 * SearXNG prefix so a SearXNG adapter pointed at /searxng can probe liveness
 * without leaving the prefix (still token-protected like the rest of /searxng/*).
 */
app.get("/searxng/healthz", (c) => {
  return c.json({ status: "ok" });
});

app.get("/searxng/config", (c) => {
  return c.json(searxngConfigResponse());
});

/**
 * Autocompleter (official SearXNG endpoint). Tavily has no suggest API,
 * so we always return an empty suggestions list — clients degrade to plain
 * search instead of getting a broken payload.
 * Official shape: [query, [suggestions]].
 */
app.get("/searxng/autocompleter", (c) => {
  const q = c.req.query("q") ?? "";
  return c.json([q, []]);
});

/** OpenSearch description (bridges browser search-bar integration). */
app.get("/searxng/opensearch.xml", (c) => {
  const base = new URL(c.req.url).origin;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>tavily-proxy</ShortName>
  <Description>SearXNG-compatible search proxied through Tavily.</Description>
  <Url type="text/html" template="${base}/searxng/search?q={searchTerms}" />
  <Url type="application/x-suggestions+json" template="${base}/searxng/autocompleter?q={searchTerms}" />
</OpenSearchDescription>`;
  return c.text(xml, 200, { "Content-Type": "application/opensearchdescription+xml" });
});

/** Liveness probe (public;不是 SearXNG 协议端点, 无 token)。 */
app.get("/healthz", (c) => c.text("OK", 200));

// ---------------------------------------------------------------------------
// HTTP API: Key Management
// ---------------------------------------------------------------------------
app.post("/api/keys", async (c) => {
  try {
    const body = (await c.req.json()) as {
      apiKey?: string;
      apiKeys?: string[];
      keys?: string[];
      note?: string;
    };
    const list = normalizeKeyList(body);
    if (list.length === 0) {
      return c.json({ error: "Missing apiKey / apiKeys / keys" }, 400);
    }

    if (list.length === 1) {
      const info = await addKey(c.env.DB, list[0], body.note);
      return c.json({
        success: true,
        added: 1,
        skipped: 0,
        key: info,
        keys: await listKeys(c.env.DB),
      });
    }

    const result = await addKeys(c.env.DB, list, body.note || "");
    return c.json({
      success: true,
      added: result.added.length,
      skipped: result.skipped.length,
      results: result,
      keys: await listKeys(c.env.DB),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.delete("/api/keys", async (c) => {
  try {
    const body = await c.req.json<{ apiKey: string }>();
    if (!body.apiKey) {
      return c.json({ error: "Missing 'apiKey' in request body" }, 400);
    }
    await deleteKey(c.env.DB, body.apiKey);
    return c.json({ success: true, deleted: body.apiKey });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.post("/api/keys/sync", async (c) => {
  try {
    let body: { apiKey?: string; force?: boolean } = {};
    try {
      body = (await c.req.json()) as { apiKey?: string; force?: boolean };
    } catch {
      body = {};
    }
    const force = body.force === true;

    if (body.apiKey) {
      const key = await syncKeyUsage(c.env.DB, body.apiKey, { force });
      return c.json({
        success: true,
        synced: key.skipped ? 0 : 1,
        skipped: key.skipped ? 1 : 0,
        key,
        keys: await listKeys(c.env.DB),
        settings: await getPoolConfig(c.env.DB),
      });
    }

    const result = await syncAllUsage(c.env.DB, { force });
    const keys = await listKeys(c.env.DB);
    return c.json({
      success: true,
      synced: result.synced,
      skipped: result.skipped,
      keys,
      settings: await getPoolConfig(c.env.DB),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.get("/api/keys", async (c) => {
  try {
    // refresh=1 only schedules a soft sync (respects interval). Use POST /api/keys/sync?force for hard refresh.
    const refresh = c.req.query("refresh") === "1" || c.req.query("refresh") === "true";
    if (refresh || (await hasStaleUsage(c.env.DB))) {
      c.executionCtx.waitUntil(syncAllUsage(c.env.DB, { force: false }));
    }
    const [keys, settings] = await Promise.all([listKeys(c.env.DB), getPoolConfig(c.env.DB)]);
    return c.json({ keys, settings, usageSyncIntervalPresets: USAGE_SYNC_INTERVAL_PRESETS });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.get("/api/settings", async (c) => {
  try {
    const settings = await getPoolConfig(c.env.DB);
    return c.json({
      settings,
      strategies: LOAD_BALANCE_STRATEGIES,
      usageSyncIntervalPresets: USAGE_SYNC_INTERVAL_PRESETS,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.get("/api/stats", async (c) => {
  try {
    const stats = await getPoolStats(c.env.DB);
    return c.json({ stats });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.put("/api/settings", async (c) => {
  try {
    const body = (await c.req.json()) as Partial<PoolConfig> & { resetCounters?: boolean };
    if (body.strategy && !LOAD_BALANCE_STRATEGIES.includes(body.strategy as LoadBalanceStrategy)) {
      return c.json({ error: "Invalid strategy" }, 400);
    }
    await setPoolConfig(c.env.DB, {
      strategy: body.strategy as LoadBalanceStrategy | undefined,
      usageSyncIntervalSecs: body.usageSyncIntervalSecs,
      maxNetworkFailures: body.maxNetworkFailures,
      quotaProbeLeadSecs: body.quotaProbeLeadSecs,
      costSearch: body.costSearch,
      costExtract: body.costExtract,
      costCrawl: body.costCrawl,
      costMap: body.costMap,
      costResearch: body.costResearch,
      rateLimitPerMin: body.rateLimitPerMin,
    });
    if (body.resetCounters) {
      await resetRequestCounts(c.env.DB);
    }
    return c.json({
      success: true,
      settings: await getPoolConfig(c.env.DB),
      keys: await listKeys(c.env.DB),
      usageSyncIntervalPresets: USAGE_SYNC_INTERVAL_PRESETS,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.post("/api/keys/reactivate", async (c) => {
  try {
    const body = (await c.req.json()) as { apiKey?: string };
    if (!body.apiKey) return c.json({ error: "Missing apiKey" }, 400);
    const key = await reactivateKey(c.env.DB, body.apiKey);
    return c.json({ success: true, key, keys: await listKeys(c.env.DB) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return c.json({ error: message }, 500);
  }
});

app.get("/admin", (c) => {
  return c.html(ADMIN_HTML);
});

/** Intentionally minimal — do not advertise routes or auth details. */
app.get("/", (c) => {
  return c.text("ok", 200);
});

async function scheduled(controller: ScheduledController, env: Env): Promise<void> {
  // Single hourly cron runs every due job:
  //   - deprecated probe  : every hour (revive check)
  //   - exhausted probe   : every hour (keys within quotaProbeLeadSecs of reset)
  //   - usage sync        : every hour; syncAllUsage internally skips keys whose
  //                         credit_synced_at is newer than usageSyncIntervalSecs,
  //                         so the admin-settable interval IS the real cadence.
  try {
    const deprecated = await probeDeprecatedKeys(env.DB);
    console.log(
      `[scheduled] deprecated probe: probed=${deprecated.probed} revived=${deprecated.revived} skipped=${deprecated.skipped}`
    );

    // Exhausted probe itself skips keys not near quota_reset_at.
    const exhausted = await probeExhaustedKeys(env.DB);
    console.log(
      `[scheduled] exhausted probe: probed=${exhausted.probed} revived=${exhausted.revived} skipped=${exhausted.skipped}`
    );

    const result = await syncAllUsage(env.DB, { force: false });
    console.log(
      `[scheduled] usage sync: synced=${result.synced} skipped=${result.skipped}`
    );
  } catch (err) {
    console.error("[scheduled] failed:", err);
  }
}

export default {
  fetch: app.fetch,
  scheduled,
};
