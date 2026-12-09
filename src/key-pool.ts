/**
 * Key pool management for Tavily API keys stored in Cloudflare D1.
 *
 * Selection strategies (configurable via admin):
 * - most_remaining (default): prefer higher local remaining credits
 * - least_requests: fewest proxy picks (even request spread)
 * - round_robin: rotate evenly in stable key order
 * - lru: least recently used
 *
 * All strategies first prefer keys with zero consecutive network failures
 * when such healthy keys exist (avoids sticky flaky keys before deprecate).
 */

import {
  CRON_LOCK_SECS,
  UPSTREAM_FETCH_TIMEOUT_MS,
  cronLockHeld,
  fetchTextWithTimeout,
  overBudget,
  type DeadlineOpts,
} from "./guard.js";

export type KeyStatus = "active" | "exhausted" | "deprecated";
export type ErrorType = "none" | "network" | "quota" | "auth" | "rate_limit";
export type LoadBalanceStrategy = "lru" | "round_robin" | "least_requests" | "most_remaining";
export type CostEndpoint = "search" | "extract" | "crawl" | "map" | "research";

export const LOAD_BALANCE_STRATEGIES: LoadBalanceStrategy[] = [
  "most_remaining",
  "least_requests",
  "round_robin",
  "lru",
];

/** Default /usage refresh interval (1 day). */
export const DEFAULT_USAGE_SYNC_INTERVAL_SECS = 24 * 60 * 60;
export const MIN_USAGE_SYNC_INTERVAL_SECS = 15 * 60;
export const MAX_USAGE_SYNC_INTERVAL_SECS = 24 * 60 * 60;
const SYNC_START_DEBOUNCE_SECS = 60;
const USAGE_SYNC_GAP_MS = 3000;
const USAGE_SYNC_GAP_JITTER_MS = 2000;
/**
 * How long a crashed sync keeps the lock. The work itself stops at the
 * request/cron deadline (well under a minute), so a 15-minute lock would
 * only block the next hourly run after a kill.
 */
const SYNC_LOCK_SECS = 90;
const RESEARCH_OWNER_TTL_SECS = 60 * 60;

export const USAGE_SYNC_INTERVAL_PRESETS = [
  15 * 60,
  30 * 60,
  60 * 60,
  3 * 60 * 60,
  6 * 60 * 60,
  12 * 60 * 60,
  24 * 60 * 60,
] as const;

export interface PoolConfig {
  strategy: LoadBalanceStrategy;
  rrIndex: number;
  usageSyncIntervalSecs: number;
  lastSyncStartedAt: number;
  syncLockUntil: number;
  maxNetworkFailures: number;
  quotaProbeLeadSecs: number;
  costSearch: number;
  costExtract: number;
  costCrawl: number;
  costMap: number;
  costResearch: number;
  /** Requests per token per minute (0 = disabled; null = fall back to env). */
  rateLimitPerMin: number | null;
}

export type SyncUsageOptions = {
  force?: boolean;
  minAgeSecs?: number;
  /**
   * Admin enable only. Without this, exhausted keys stay exhausted until
   * quota_reset_at (monthly probe), even if /usage briefly reports credits.
   */
  allowReviveExhausted?: boolean;
  /** Caller already holds the cron/sync lock. */
  skipLock?: boolean;
  deadlineMs?: number;
  maxKeys?: number;
  signal?: AbortSignal;
};

export type SyncAllResult = {
  synced: number;
  skipped: number;
  /** True when the deadline or key cap stopped the loop before every key. */
  stoppedEarly?: boolean;
};

export type ProbeResult = {
  probed: number;
  revived: number;
  skipped: number;
  stoppedEarly?: boolean;
};

export type RunBudget = {
  deadlineMs?: number;
  maxKeys?: number;
  signal?: AbortSignal;
};

export interface KeyInfo {
  apiKey: string;
  mask: string;
  status: KeyStatus;
  note: string;
  creditLimit: number;
  creditUsage: number;
  creditRemaining: number;
  searchUsage: number;
  extractUsage: number;
  crawlUsage: number;
  mapUsage: number;
  researchUsage: number;
  planName: string;
  requestCount: number;
  consecutiveNetworkFailures: number;
  cooldownUntil: number;
  quotaResetAt: number;
  lastUsedAt: number;
  creditSyncedAt: number;
  lastError: string;
  lastErrorType: ErrorType;
  lastSyncError: string;
  addedAt: number;
  statusChangedAt: number;
  deprecatedAt: number;
  /** Unix seconds of last upstream attempt (success or failure). */
  lastCallAt: number;
  lastCallEndpoint: string;
  lastCallStatus: string;
  /** Caller IP of this proxy (CF-Connecting-IP), not Worker egress to Tavily. */
  lastClientIp: string;
  lastColo: string;
  lastCountry: string;
  lastUserAgent: string;
}

export type KeyCallMeta = {
  endpoint: string;
  status: string;
  clientIp?: string;
  colo?: string;
  country?: string;
  userAgent?: string;
};

type KeyRow = {
  api_key: string;
  mask: string;
  status: string;
  note: string;
  credit_limit: number;
  credit_usage: number;
  credit_remaining: number;
  search_usage: number;
  extract_usage: number;
  crawl_usage: number;
  map_usage: number;
  research_usage: number;
  plan_name: string;
  request_count: number;
  consecutive_network_failures: number;
  cooldown_until: number;
  quota_reset_at: number;
  last_used_at: number;
  credit_synced_at: number;
  last_error: string;
  last_error_type: string;
  last_sync_error: string;
  added_at: number;
  status_changed_at: number;
  deprecated_at: number;
  last_call_at?: number;
  last_call_endpoint?: string;
  last_call_status?: string;
  last_client_ip?: string;
  last_colo?: string;
  last_country?: string;
  last_user_agent?: string;
};

type SettingsRow = {
  strategy: string;
  rr_index: number;
  usage_sync_interval_secs: number;
  last_sync_started_at: number;
  sync_lock_until: number;
  max_network_failures: number;
  quota_probe_lead_secs: number;
  cost_search: number;
  cost_extract: number;
  cost_crawl: number;
  cost_map: number;
  cost_research: number;
  rate_limit_per_min: number | null;
};

const USAGE_BASE = "https://api.tavily.com/usage";

function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

/** Next UTC month start (Tavily credits reset on the 1st). */
export function nextMonthStartUtcSecs(now = nowSecs()): number {
  const d = new Date(now * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return Math.floor(Date.UTC(y, m + 1, 1, 0, 0, 0) / 1000);
}

export function clampUsageSyncIntervalSecs(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_USAGE_SYNC_INTERVAL_SECS;
  return Math.min(
    MAX_USAGE_SYNC_INTERVAL_SECS,
    Math.max(MIN_USAGE_SYNC_INTERVAL_SECS, Math.floor(n))
  );
}

function clampPositiveInt(value: unknown, fallback: number, min = 0, max = 1_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function defaultPoolConfig(): PoolConfig {
  return {
    strategy: "most_remaining",
    rrIndex: 0,
    usageSyncIntervalSecs: DEFAULT_USAGE_SYNC_INTERVAL_SECS,
    lastSyncStartedAt: 0,
    syncLockUntil: 0,
    maxNetworkFailures: 5,
    quotaProbeLeadSecs: 3600,
    costSearch: 1,
    costExtract: 1,
    costCrawl: 1,
    costMap: 1,
    costResearch: 15,
    rateLimitPerMin: null,
  };
}

export function maskKey(apiKey: string): string {
  if (apiKey.length <= 12) return `${apiKey.slice(0, 4)}...`;
  return `${apiKey.slice(0, 7)}...${apiKey.slice(-4)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Sleep, but not past `deadlineMs`. Returns false when the budget is already spent. */
async function sleepBounded(ms: number, deadlineMs?: number): Promise<boolean> {
  const now = Date.now();
  if (deadlineMs !== undefined && now >= deadlineMs) return false;
  const wait = deadlineMs !== undefined ? Math.min(ms, Math.max(0, deadlineMs - now)) : ms;
  if (wait <= 0) return deadlineMs === undefined;
  await sleep(wait);
  return deadlineMs === undefined || Date.now() < deadlineMs;
}

function budgetHit(budget: RunBudget | undefined, processed: number): boolean {
  if (!budget) return false;
  if (budget.signal?.aborted) return true;
  return overBudget(
    budget.deadlineMs ?? Number.POSITIVE_INFINITY,
    processed,
    budget.maxKeys ?? Number.POSITIVE_INFINITY
  );
}

function callMetaSql(
  meta: KeyCallMeta | undefined,
  now: number
): { sql: string; binds: Array<string | number> } {
  if (!meta) return { sql: "", binds: [] };
  return {
    sql: `,
        last_call_at = ?,
        last_call_endpoint = ?,
        last_call_status = ?,
        last_client_ip = ?,
        last_colo = ?,
        last_country = ?,
        last_user_agent = ?`,
    binds: [
      now,
      (meta.endpoint || "").slice(0, 80),
      (meta.status || "").slice(0, 40),
      (meta.clientIp || "").slice(0, 80),
      (meta.colo || "").slice(0, 16),
      (meta.country || "").slice(0, 8),
      (meta.userAgent || "").slice(0, 200),
    ],
  };
}

function usageSyncGapMs(): number {
  return USAGE_SYNC_GAP_MS + Math.floor(Math.random() * (USAGE_SYNC_GAP_JITTER_MS + 1));
}

function asStatus(raw: string): KeyStatus {
  if (raw === "exhausted" || raw === "deprecated") return raw;
  return "active";
}

function asErrorType(raw: string): ErrorType {
  if (raw === "network" || raw === "quota" || raw === "auth" || raw === "rate_limit") return raw;
  return "none";
}

function asStrategy(raw: string): LoadBalanceStrategy {
  if (LOAD_BALANCE_STRATEGIES.includes(raw as LoadBalanceStrategy)) {
    return raw as LoadBalanceStrategy;
  }
  return "most_remaining";
}

function rowToKey(row: KeyRow): KeyInfo {
  return {
    apiKey: row.api_key,
    mask: row.mask,
    status: asStatus(row.status),
    note: row.note || "",
    creditLimit: row.credit_limit || 0,
    creditUsage: row.credit_usage || 0,
    creditRemaining: row.credit_remaining || 0,
    searchUsage: row.search_usage || 0,
    extractUsage: row.extract_usage || 0,
    crawlUsage: row.crawl_usage || 0,
    mapUsage: row.map_usage || 0,
    researchUsage: row.research_usage || 0,
    planName: row.plan_name || "",
    requestCount: row.request_count || 0,
    consecutiveNetworkFailures: row.consecutive_network_failures || 0,
    cooldownUntil: row.cooldown_until || 0,
    quotaResetAt: row.quota_reset_at || 0,
    lastUsedAt: row.last_used_at || 0,
    creditSyncedAt: row.credit_synced_at || 0,
    lastError: row.last_error || "",
    lastErrorType: asErrorType(row.last_error_type),
    lastSyncError: row.last_sync_error || "",
    addedAt: row.added_at || 0,
    statusChangedAt: row.status_changed_at || 0,
    deprecatedAt: row.deprecated_at || 0,
    lastCallAt: row.last_call_at || 0,
    lastCallEndpoint: row.last_call_endpoint || "",
    lastCallStatus: row.last_call_status || "",
    lastClientIp: row.last_client_ip || "",
    lastColo: row.last_colo || "",
    lastCountry: row.last_country || "",
    lastUserAgent: row.last_user_agent || "",
  };
}

function settingsFromRow(row: SettingsRow | null): PoolConfig {
  const base = defaultPoolConfig();
  if (!row) return base;
    return {
    strategy: asStrategy(row.strategy),
    rrIndex: clampPositiveInt(row.rr_index, 0),
    usageSyncIntervalSecs: clampUsageSyncIntervalSecs(row.usage_sync_interval_secs),
    lastSyncStartedAt: clampPositiveInt(row.last_sync_started_at, 0),
    syncLockUntil: clampPositiveInt(row.sync_lock_until, 0),
    maxNetworkFailures: clampPositiveInt(row.max_network_failures, 5, 1, 100),
    quotaProbeLeadSecs: clampPositiveInt(row.quota_probe_lead_secs, 3600, 0, 7 * 24 * 3600),
    costSearch: clampPositiveInt(row.cost_search, 1, 0, 10000),
    costExtract: clampPositiveInt(row.cost_extract, 1, 0, 10000),
    costCrawl: clampPositiveInt(row.cost_crawl, 1, 0, 10000),
    costMap: clampPositiveInt(row.cost_map, 1, 0, 10000),
    costResearch: clampPositiveInt(row.cost_research, 15, 0, 10000),
    rateLimitPerMin: normalizeRateLimitSetting(row.rate_limit_per_min),
  };
}

/**
 * Admin-stored rate limit: null -> env/global default; 0 -> disabled;
 * positive -> explicit ceiling (capped at 10k req/min to avoid nonsense).
 */
function normalizeRateLimitSetting(raw: number | null): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(10000, Math.max(0, Math.floor(n)));
}

export async function getPoolConfig(db: D1Database): Promise<PoolConfig> {
  const row = await db.prepare("SELECT * FROM settings WHERE id = 1").first<SettingsRow>();
  return settingsFromRow(row);
}

export async function setPoolConfig(
  db: D1Database,
  patch: Partial<PoolConfig>
): Promise<PoolConfig> {
  const current = await getPoolConfig(db);
  const next: PoolConfig = {
    strategy:
      patch.strategy && LOAD_BALANCE_STRATEGIES.includes(patch.strategy)
        ? patch.strategy
        : current.strategy,
    rrIndex: patch.rrIndex !== undefined ? clampPositiveInt(patch.rrIndex, current.rrIndex) : current.rrIndex,
    usageSyncIntervalSecs:
      patch.usageSyncIntervalSecs !== undefined
        ? clampUsageSyncIntervalSecs(patch.usageSyncIntervalSecs)
        : current.usageSyncIntervalSecs,
    lastSyncStartedAt:
      patch.lastSyncStartedAt !== undefined
        ? clampPositiveInt(patch.lastSyncStartedAt, current.lastSyncStartedAt)
        : current.lastSyncStartedAt,
    syncLockUntil:
      patch.syncLockUntil !== undefined
        ? clampPositiveInt(patch.syncLockUntil, current.syncLockUntil)
        : current.syncLockUntil,
    maxNetworkFailures:
      patch.maxNetworkFailures !== undefined
        ? clampPositiveInt(patch.maxNetworkFailures, current.maxNetworkFailures, 1, 100)
        : current.maxNetworkFailures,
    quotaProbeLeadSecs:
      patch.quotaProbeLeadSecs !== undefined
        ? clampPositiveInt(patch.quotaProbeLeadSecs, current.quotaProbeLeadSecs, 0, 7 * 24 * 3600)
        : current.quotaProbeLeadSecs,
    costSearch:
      patch.costSearch !== undefined
        ? clampPositiveInt(patch.costSearch, current.costSearch, 0, 10000)
        : current.costSearch,
    costExtract:
      patch.costExtract !== undefined
        ? clampPositiveInt(patch.costExtract, current.costExtract, 0, 10000)
        : current.costExtract,
    costCrawl:
      patch.costCrawl !== undefined
        ? clampPositiveInt(patch.costCrawl, current.costCrawl, 0, 10000)
        : current.costCrawl,
    costMap:
      patch.costMap !== undefined
        ? clampPositiveInt(patch.costMap, current.costMap, 0, 10000)
        : current.costMap,
    costResearch:
      patch.costResearch !== undefined
        ? clampPositiveInt(patch.costResearch, current.costResearch, 0, 10000)
        : current.costResearch,
    rateLimitPerMin:
      patch.rateLimitPerMin !== undefined
        ? normalizeRateLimitSetting(patch.rateLimitPerMin)
        : current.rateLimitPerMin,
  };

  await db
    .prepare(
      `UPDATE settings SET
        strategy = ?, rr_index = ?, usage_sync_interval_secs = ?,
        last_sync_started_at = ?, sync_lock_until = ?,
        max_network_failures = ?, quota_probe_lead_secs = ?,
        cost_search = ?, cost_extract = ?, cost_crawl = ?, cost_map = ?, cost_research = ?,
        rate_limit_per_min = ?
      WHERE id = 1`
    )
    .bind(
      next.strategy,
      next.rrIndex,
      next.usageSyncIntervalSecs,
      next.lastSyncStartedAt,
      next.syncLockUntil,
      next.maxNetworkFailures,
      next.quotaProbeLeadSecs,
      next.costSearch,
      next.costExtract,
      next.costCrawl,
      next.costMap,
      next.costResearch,
      next.rateLimitPerMin
    )
    .run();

  return next;
}

export function defaultCostForEndpoint(config: PoolConfig, endpoint: CostEndpoint): number {
  switch (endpoint) {
    case "search":
      return config.costSearch;
    case "extract":
      return config.costExtract;
    case "crawl":
      return config.costCrawl;
    case "map":
      return config.costMap;
    case "research":
      return config.costResearch;
  }
}

export type UsageSnapshot = {
  limit: number;
  usage: number;
  remaining: number;
  searchUsage: number;
  extractUsage: number;
  crawlUsage: number;
  mapUsage: number;
  researchUsage: number;
  planName: string;
};

export async function queryUsage(apiKey: string, opts?: DeadlineOpts): Promise<UsageSnapshot> {
  const res = await fetchTextWithTimeout(USAGE_BASE, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: opts?.signal,
    timeoutMs: opts?.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Tavily API error ${res.status}: ${res.text}`);
  }
  const data = JSON.parse(res.text) as {
    key: {
      usage: number;
      limit: number | null;
      search_usage?: number;
      extract_usage?: number;
      crawl_usage?: number;
      map_usage?: number;
      research_usage?: number;
    };
    account: {
      plan_limit: number;
      plan_usage: number;
      current_plan?: string;
    };
  };
  const limit = data.key.limit ?? data.account.plan_limit ?? 0;
  const usage = data.key.usage ?? 0;
  return {
    limit,
    usage,
    remaining: Math.max(0, limit - usage),
    searchUsage: data.key.search_usage ?? 0,
    extractUsage: data.key.extract_usage ?? 0,
    crawlUsage: data.key.crawl_usage ?? 0,
    mapUsage: data.key.map_usage ?? 0,
    researchUsage: data.key.research_usage ?? 0,
    planName: data.account.current_plan ?? "",
  };
}

async function getKeyRow(db: D1Database, apiKey: string): Promise<KeyRow | null> {
  return db.prepare("SELECT * FROM keys WHERE api_key = ?").bind(apiKey).first<KeyRow>();
}

export async function listKeys(db: D1Database): Promise<KeyInfo[]> {
  const result = await db.prepare("SELECT * FROM keys ORDER BY mask ASC").all<KeyRow>();
  return (result.results || []).map(rowToKey);
}

function bumpCount(map: Record<string, number>, key: string, by = 1) {
  const k = key || "unknown";
  map[k] = (map[k] || 0) + by;
}

/** Aggregates for admin charts (external pool view + upstream key distributions). */
export function buildPoolStats(keys: KeyInfo[]) {
  const now = nowSecs();
  const status: Record<string, number> = {
    active: 0,
    cooling: 0,
    exhausted: 0,
    deprecated: 0,
  };
  const byMaskRemaining: Array<{ mask: string; remaining: number; usage: number; picks: number }> = [];
  const endpointUsage = {
    search: 0,
    extract: 0,
    crawl: 0,
    map: 0,
    research: 0,
  };
  const lastEndpoint: Record<string, number> = {};
  const lastStatus: Record<string, number> = {};
  const lastColo: Record<string, number> = {};
  const lastCountry: Record<string, number> = {};
  const failureBuckets: Record<string, number> = { "0": 0, "1-2": 0, "3+": 0 };

  let creditLimit = 0;
  let creditUsage = 0;
  let creditRemaining = 0;
  let requestCount = 0;
  let healthy = 0;

  for (const k of keys) {
    creditLimit += k.creditLimit || 0;
    creditUsage += k.creditUsage || 0;
    creditRemaining += k.creditRemaining || 0;
    requestCount += k.requestCount || 0;
    endpointUsage.search += k.searchUsage || 0;
    endpointUsage.extract += k.extractUsage || 0;
    endpointUsage.crawl += k.crawlUsage || 0;
    endpointUsage.map += k.mapUsage || 0;
    endpointUsage.research += k.researchUsage || 0;

    if (k.status === "deprecated") status.deprecated += 1;
    else if (k.status === "exhausted") status.exhausted += 1;
    else if (k.status === "active" && k.cooldownUntil > now) status.cooling += 1;
    else if (k.status === "active") {
      status.active += 1;
      healthy += 1;
    }

    const fails = k.consecutiveNetworkFailures || 0;
    if (fails <= 0) failureBuckets["0"] += 1;
    else if (fails <= 2) failureBuckets["1-2"] += 1;
    else failureBuckets["3+"] += 1;

    byMaskRemaining.push({
      mask: k.mask,
      remaining: k.creditRemaining || 0,
      usage: k.creditUsage || 0,
      picks: k.requestCount || 0,
    });

    if (k.lastCallEndpoint) bumpCount(lastEndpoint, k.lastCallEndpoint);
    if (k.lastCallStatus) bumpCount(lastStatus, normalizeLastStatus(k.lastCallStatus));
    if (k.lastColo) bumpCount(lastColo, k.lastColo);
    if (k.lastCountry) bumpCount(lastCountry, k.lastCountry);
  }

  byMaskRemaining.sort((a, b) => b.remaining - a.remaining);

  return {
    external: {
      keyCount: keys.length,
      healthy,
      creditLimit,
      creditUsage,
      creditRemaining,
      requestCount,
      endpointUsage,
    },
    upstream: {
      status,
      failureBuckets,
      byKey: byMaskRemaining,
      lastEndpoint,
      lastStatus,
      lastColo,
      lastCountry,
    },
  };
}

/** Collapse noisy HTTP statuses into a few ops-friendly buckets. */
function normalizeLastStatus(raw: string): string {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return "unknown";
  if (s === "ok" || s === "200" || s === "201" || s === "202") return "ok";
  if (s === "429" || s === "rate_limit") return "429";
  if (s === "432" || s === "402" || s === "quota_exhausted" || s === "quota") return "quota";
  if (s === "401" || s === "403" || s === "auth") return "auth";
  if (s === "network_error" || s === "error" || /^5\d\d$/.test(s)) return "error";
  if (/^\d{3}$/.test(s)) return s;
  return s.slice(0, 24);
}

export async function getPoolStats(db: D1Database) {
  return buildPoolStats(await listKeys(db));
}

export async function addKey(db: D1Database, apiKey: string, note = ""): Promise<KeyInfo> {
  const trimmed = apiKey.trim();
  if (!trimmed) throw new Error("apiKey is required");
  const existing = await getKeyRow(db, trimmed);
  if (existing) throw new Error("Key already exists");

  const now = nowSecs();
  let snap: UsageSnapshot | null = null;
  let lastSyncError = "";
  try {
    snap = await queryUsage(trimmed);
  } catch (err) {
    lastSyncError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }

  const limit = snap?.limit ?? 0;
  const usage = snap?.usage ?? 0;
  const remaining = snap?.remaining ?? 0;
  const status: KeyStatus = remaining <= 0 && limit > 0 ? "exhausted" : "active";

  await db
    .prepare(
      `INSERT INTO keys (
        api_key, mask, status, note,
        credit_limit, credit_usage, credit_remaining,
        search_usage, extract_usage, crawl_usage, map_usage, research_usage,
        plan_name, request_count, consecutive_network_failures,
        cooldown_until, quota_reset_at, last_used_at, credit_synced_at,
        last_error, last_error_type, last_sync_error,
        added_at, status_changed_at, deprecated_at,
        last_call_at, last_call_endpoint, last_call_status,
        last_client_ip, last_colo, last_country, last_user_agent
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, 0, ?, '', 'none', ?, ?, ?, 0, 0, '', '', '', '', '', '')`
    )
    .bind(
      trimmed,
      maskKey(trimmed),
      status,
      note.slice(0, 200),
      limit,
      usage,
      remaining,
      snap?.searchUsage ?? 0,
      snap?.extractUsage ?? 0,
      snap?.crawlUsage ?? 0,
      snap?.mapUsage ?? 0,
      snap?.researchUsage ?? 0,
      snap?.planName ?? "",
      status === "exhausted" ? nextMonthStartUtcSecs(now) : 0,
      snap ? now : 0,
      lastSyncError,
      now,
      now
    )
    .run();

  const row = await getKeyRow(db, trimmed);
  if (!row) throw new Error("Failed to add key");
  return rowToKey(row);
}

export type AddKeysResult = {
  added: KeyInfo[];
  skipped: Array<{ apiKey: string; mask: string; reason: string }>;
};

/** Add many keys; continues on per-key errors (duplicate / empty). */
export async function addKeys(
  db: D1Database,
  apiKeys: string[],
  note = ""
): Promise<AddKeysResult> {
  const added: KeyInfo[] = [];
  const skipped: AddKeysResult["skipped"] = [];
  const seen = new Set<string>();

  for (const raw of apiKeys) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) {
      skipped.push({ apiKey: trimmed, mask: maskKey(trimmed), reason: "duplicate in request" });
      continue;
    }
    seen.add(trimmed);
    try {
      added.push(await addKey(db, trimmed, note));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      skipped.push({ apiKey: trimmed, mask: maskKey(trimmed), reason });
    }
  }

  return { added, skipped };
}

/** Record last call context for a pool key (client IP / colo / endpoint / status). */
export async function recordKeyCall(
  db: D1Database,
  apiKey: string,
  meta: KeyCallMeta
): Promise<void> {
  const now = nowSecs();
  await db
    .prepare(
      `UPDATE keys SET
        last_call_at = ?,
        last_call_endpoint = ?,
        last_call_status = ?,
        last_client_ip = ?,
        last_colo = ?,
        last_country = ?,
        last_user_agent = ?
      WHERE api_key = ?`
    )
    .bind(
      now,
      (meta.endpoint || "").slice(0, 80),
      (meta.status || "").slice(0, 40),
      (meta.clientIp || "").slice(0, 80),
      (meta.colo || "").slice(0, 16),
      (meta.country || "").slice(0, 8),
      (meta.userAgent || "").slice(0, 200),
      apiKey
    )
    .run();
}

export async function deleteKey(db: D1Database, apiKey: string): Promise<void> {
  await db.prepare("DELETE FROM keys WHERE api_key = ?").bind(apiKey).run();
}

async function listHealthyCandidates(db: D1Database, now: number): Promise<KeyInfo[]> {
  const result = await db
    .prepare(
      `SELECT * FROM keys
       WHERE status = 'active'
         AND cooldown_until <= ?
         AND (credit_remaining > 0 OR credit_limit = 0)
       ORDER BY mask ASC`
    )
    .bind(now)
    .all<KeyRow>();
  return (result.results || []).map(rowToKey);
}

/** Prefer keys with no recent network/auth failures when any exist. */
function preferReliable(candidates: KeyInfo[]): KeyInfo[] {
  const clean = candidates.filter((c) => (c.consecutiveNetworkFailures || 0) === 0);
  return clean.length > 0 ? clean : candidates;
}

function betterByRemainingThenLoad(a: KeyInfo, b: KeyInfo): boolean {
  if (a.creditRemaining !== b.creditRemaining) return a.creditRemaining > b.creditRemaining;
  if (a.requestCount !== b.requestCount) return a.requestCount < b.requestCount;
  if (a.consecutiveNetworkFailures !== b.consecutiveNetworkFailures) {
    return a.consecutiveNetworkFailures < b.consecutiveNetworkFailures;
  }
  return a.lastUsedAt < b.lastUsedAt;
}

function selectCandidate(
  candidates: KeyInfo[],
  strategy: LoadBalanceStrategy,
  rrIndex: number
): { chosen: KeyInfo; nextRrIndex: number } {
  if (candidates.length === 0) throw new Error("No candidates");

  const pool = preferReliable(candidates);

  if (strategy === "round_robin") {
    // Keep RR on the filtered reliable pool, advancing a cursor mod pool size.
    const idx = rrIndex % pool.length;
    return { chosen: pool[idx], nextRrIndex: (idx + 1) % pool.length };
  }

  let chosen = pool[0];
  for (let i = 1; i < pool.length; i++) {
    const c = pool[i];
    if (strategy === "least_requests") {
      if (
        c.requestCount < chosen.requestCount ||
        (c.requestCount === chosen.requestCount && betterByRemainingThenLoad(c, chosen))
      ) {
        chosen = c;
      }
    } else if (strategy === "most_remaining") {
      if (betterByRemainingThenLoad(c, chosen)) {
        chosen = c;
      }
    } else {
      // lru — still prefer healthier remaining / fewer failures on equal lastUsedAt
      if (
        c.lastUsedAt < chosen.lastUsedAt ||
        (c.lastUsedAt === chosen.lastUsedAt && betterByRemainingThenLoad(c, chosen))
      ) {
        chosen = c;
      }
    }
  }
  return { chosen, nextRrIndex: rrIndex };
}

export async function pickBestKey(db: D1Database): Promise<string | null> {
  const now = nowSecs();
  const candidates = await listHealthyCandidates(db, now);
  if (candidates.length === 0) return null;

  const config = await getPoolConfig(db);
  const { chosen, nextRrIndex } = selectCandidate(candidates, config.strategy, config.rrIndex);

  await db
    .prepare(
      `UPDATE keys SET last_used_at = ?, request_count = request_count + 1 WHERE api_key = ?`
    )
    .bind(now, chosen.apiKey)
    .run();

  if (config.strategy === "round_robin" && nextRrIndex !== config.rrIndex) {
    await setPoolConfig(db, { rrIndex: nextRrIndex });
  }

  return chosen.apiKey;
}

/** True when upstream indicates monthly quota / credits are exhausted. */
export function isQuotaExhaustedError(statusOrMessage: number | string, detail = ""): boolean {
  if (typeof statusOrMessage === "number") {
    if (statusOrMessage === 432) return true;
    // Some gateways map payment/quota issues to 402.
    if (statusOrMessage === 402) return true;
    const text = `${statusOrMessage} ${detail}`;
    return isQuotaExhaustedError(text);
  }
  const text = String(statusOrMessage || "");
  if (/Tavily API error 432\b/.test(text) || /\b432\b/.test(text) && /quota|credit|limit|exceed/i.test(text)) {
    return true;
  }
  if (/Tavily API error 402\b/.test(text)) return true;
  return /quota.?exceed|exceeded?.{0,40}(credit|quota|limit)|insufficient.?credit|no .+ credits? left|out of credits?|credit.?limit|plan.?limit.?reached/i.test(
    text
  );
}

export async function markExhausted(
  db: D1Database,
  apiKey: string,
  message = "",
  meta?: KeyCallMeta
): Promise<void> {
  const now = nowSecs();
  const row = await getKeyRow(db, apiKey);
  // Keep the first monthly reset timestamp if already exhausted this cycle.
  const resetAt =
    row?.status === "exhausted" && row.quota_reset_at > now
      ? row.quota_reset_at
      : nextMonthStartUtcSecs(now);
  const call = callMetaSql(meta, now);
  await db
    .prepare(
      `UPDATE keys SET
        status = 'exhausted',
        status_changed_at = ?,
        quota_reset_at = ?,
        last_error = ?,
        last_error_type = 'quota',
        credit_remaining = 0
        ${call.sql}
      WHERE api_key = ?`
    )
    .bind(now, resetAt, message.slice(0, 300), ...call.binds, apiKey)
    .run();
}

/** Whether a key may be selected for proxy traffic right now. */
export async function isKeySelectable(db: D1Database, apiKey: string): Promise<boolean> {
  const row = await getKeyRow(db, apiKey);
  if (!row) return false;
  const now = nowSecs();
  if (row.status !== "active") return false;
  if ((row.cooldown_until || 0) > now) return false;
  if ((row.credit_limit || 0) > 0 && (row.credit_remaining || 0) <= 0) return false;
  return true;
}

export async function setCooldown(
  db: D1Database,
  apiKey: string,
  cooldownUntil: number,
  meta?: KeyCallMeta
): Promise<void> {
  const call = callMetaSql(meta, nowSecs());
  await db
    .prepare(
      `UPDATE keys SET
        cooldown_until = MAX(cooldown_until, ?),
        last_error_type = 'rate_limit',
        last_error = 'rate limited (429)'
        ${call.sql}
      WHERE api_key = ?`
    )
    .bind(cooldownUntil, ...call.binds, apiKey)
    .run();
}

export async function recordNetworkFailure(
  db: D1Database,
  apiKey: string,
  message: string,
  errorType: "network" | "auth" = "network",
  meta?: KeyCallMeta
): Promise<KeyInfo | null> {
  const config = await getPoolConfig(db);
  const row = await getKeyRow(db, apiKey);
  if (!row) return null;

  const now = nowSecs();
  const failures = (row.consecutive_network_failures || 0) + 1;
  const deprecate = failures >= config.maxNetworkFailures;

  // Exponential backoff: 2s, 4s, 8s, ... capped. This makes a failing key
  // self-cooling even when every key has failures (preferReliable then has
  // no "clean" pool): instead of hammering the same keys on every request,
  // each failure pushes the key out of the candidate window for 2^n seconds.
  const backoffSecs = Math.min(60, Math.pow(2, failures));
  const cooldownUntil = now + backoffSecs;
  const call = callMetaSql(meta, now);

  await db
    .prepare(
      `UPDATE keys SET
        consecutive_network_failures = ?,
        last_error = ?,
        last_error_type = ?,
        cooldown_until = MAX(cooldown_until, ?),
        status = CASE WHEN ? THEN 'deprecated' ELSE status END,
        status_changed_at = CASE WHEN ? THEN ? ELSE status_changed_at END,
        deprecated_at = CASE WHEN ? THEN ? ELSE deprecated_at END
        ${call.sql}
      WHERE api_key = ?`
    )
    .bind(
      failures,
      message.slice(0, 300),
      errorType,
      cooldownUntil,
      deprecate ? 1 : 0,
      deprecate ? 1 : 0,
      now,
      deprecate ? 1 : 0,
      now,
      ...call.binds,
      apiKey
    )
    .run();

  const updated = await getKeyRow(db, apiKey);
  return updated ? rowToKey(updated) : null;
}

export async function recordSuccess(
  db: D1Database,
  apiKey: string,
  endpoint: CostEndpoint,
  creditsUsed: number | null,
  meta?: KeyCallMeta
): Promise<KeyInfo | null> {
  const config = await getPoolConfig(db);
  const cost = Math.max(0, Math.floor(creditsUsed ?? defaultCostForEndpoint(config, endpoint)));
  const row = await getKeyRow(db, apiKey);
  if (!row) return null;

  const now = nowSecs();
  let remaining = Math.max(0, (row.credit_remaining || 0) - cost);
  let usage = (row.credit_usage || 0) + cost;
  // If limit unknown (0), still track usage but don't force exhaust on remaining.
  const limit = row.credit_limit || 0;
  if (limit > 0) {
    remaining = Math.max(0, limit - usage);
  }

  const searchUsage = row.search_usage + (endpoint === "search" ? cost : 0);
  const extractUsage = row.extract_usage + (endpoint === "extract" ? cost : 0);
  const crawlUsage = row.crawl_usage + (endpoint === "crawl" ? cost : 0);
  const mapUsage = row.map_usage + (endpoint === "map" ? cost : 0);
  const researchUsage = row.research_usage + (endpoint === "research" ? cost : 0);

  const exhausted = limit > 0 && remaining <= 0;
  const call = callMetaSql(meta, now);

  await db
    .prepare(
      `UPDATE keys SET
        credit_usage = ?,
        credit_remaining = ?,
        search_usage = ?, extract_usage = ?, crawl_usage = ?, map_usage = ?, research_usage = ?,
        consecutive_network_failures = 0,
        cooldown_until = 0,
        last_error = '',
        last_error_type = 'none',
        status = CASE WHEN ? THEN 'exhausted' ELSE status END,
        status_changed_at = CASE WHEN ? THEN ? ELSE status_changed_at END,
        quota_reset_at = CASE WHEN ? THEN ? ELSE quota_reset_at END
        ${call.sql}
      WHERE api_key = ?`
    )
    .bind(
      usage,
      remaining,
      searchUsage,
      extractUsage,
      crawlUsage,
      mapUsage,
      researchUsage,
      exhausted ? 1 : 0,
      exhausted ? 1 : 0,
      now,
      exhausted ? 1 : 0,
      nextMonthStartUtcSecs(now),
      ...call.binds,
      apiKey
    )
    .run();

  const updated = await getKeyRow(db, apiKey);
  return updated ? rowToKey(updated) : null;
}

/**
 * Admin-only enable. Syncs /usage first; refuses to enable exhausted keys that
 * still have zero remaining credits (avoids same-month retry storms).
 * Automatic monthly revive is handled by probeExhaustedKeys near quota_reset_at.
 */
export async function reactivateKey(db: D1Database, apiKey: string): Promise<KeyInfo> {
  const existing = await getKeyRow(db, apiKey);
  if (!existing) throw new Error("Key not found");

  let syncFailed = false;
  try {
    await syncKeyUsage(db, apiKey, { force: true, allowReviveExhausted: true });
  } catch {
    syncFailed = true;
  }

  const afterSync = await getKeyRow(db, apiKey);
  if (!afterSync) throw new Error("Key not found");

  const limit = afterSync.credit_limit || 0;
  const remaining = afterSync.credit_remaining || 0;
  if (!syncFailed && limit > 0 && remaining <= 0) {
    await markExhausted(
      db,
      apiKey,
      afterSync.last_error || "no remaining credits this month"
    );
    throw new Error(
      "Key still has no remaining credits this month. It stays exhausted until the next UTC month reset (or after credits are added on Tavily)."
    );
  }

  const now = nowSecs();
  // If /usage could not be reached, give admin override a single selectable unit
  // so the key can be tried; another 432 will park it for the month again.
  const ensureSelectable = syncFailed && limit > 0 && remaining <= 0 ? 1 : 0;
  await db
    .prepare(
      `UPDATE keys SET
        status = 'active',
        status_changed_at = ?,
        deprecated_at = 0,
        consecutive_network_failures = 0,
        cooldown_until = 0,
        quota_reset_at = 0,
        credit_remaining = CASE WHEN ? THEN MAX(credit_remaining, 1) ELSE credit_remaining END,
        last_error = '',
        last_error_type = 'none'
      WHERE api_key = ?`
    )
    .bind(now, ensureSelectable, apiKey)
    .run();
  const row = await getKeyRow(db, apiKey);
  if (!row) throw new Error("Key not found");
  return rowToKey(row);
}

function applyUsageFields(snap: UsageSnapshot, now: number) {
  const remaining = snap.remaining;
  const exhausted = snap.limit > 0 && remaining <= 0;
  return {
    credit_limit: snap.limit,
    credit_usage: snap.usage,
    credit_remaining: remaining,
    search_usage: snap.searchUsage,
    extract_usage: snap.extractUsage,
    crawl_usage: snap.crawlUsage,
    map_usage: snap.mapUsage,
    research_usage: snap.researchUsage,
    plan_name: snap.planName,
    credit_synced_at: now,
    status: exhausted ? "exhausted" : "active",
    quota_reset_at: exhausted ? nextMonthStartUtcSecs(now) : 0,
  };
}

export async function syncKeyUsage(
  db: D1Database,
  apiKey: string,
  opts: SyncUsageOptions = {}
): Promise<KeyInfo & { skipped: boolean }> {
  const row = await getKeyRow(db, apiKey);
  if (!row) throw new Error("Key not found");

  const now = nowSecs();
  const config = await getPoolConfig(db);
  const minAge = opts.minAgeSecs ?? config.usageSyncIntervalSecs;

  if (!opts.force && row.credit_synced_at > 0 && now - row.credit_synced_at < minAge) {
    return { ...rowToKey(row), skipped: true };
  }

  try {
    const snap = await queryUsage(apiKey, { signal: opts.signal });
    const fields = applyUsageFields(snap, now);
    // Don't overwrite deprecated unless force revive path sets status explicitly.
    const keepDeprecated = row.status === "deprecated" && !opts.force;

    // Exhausted keys stay parked until monthly reset (probe) or admin enable.
    // Soft/force sync may refresh credit numbers but must not reopen this month.
    const exhaustedLocked =
      row.status === "exhausted" &&
      (row.quota_reset_at || 0) > now &&
      !opts.allowReviveExhausted;

    let nextStatus = fields.status;
    let nextQuotaReset = fields.quota_reset_at;
    let keepStatus = keepDeprecated;
    let keepQuotaReset = keepDeprecated;

    if (exhaustedLocked) {
      nextStatus = "exhausted";
      nextQuotaReset = row.quota_reset_at;
      keepStatus = true;
      keepQuotaReset = true;
    } else if (fields.status === "exhausted") {
      nextStatus = "exhausted";
      nextQuotaReset =
        row.status === "exhausted" && (row.quota_reset_at || 0) > now
          ? row.quota_reset_at
          : fields.quota_reset_at || nextMonthStartUtcSecs(now);
    }

    await db
      .prepare(
        `UPDATE keys SET
          credit_limit = ?, credit_usage = ?, credit_remaining = ?,
          search_usage = ?, extract_usage = ?, crawl_usage = ?, map_usage = ?, research_usage = ?,
          plan_name = ?, credit_synced_at = ?, last_sync_error = '',
          status = CASE WHEN ? THEN status ELSE ? END,
          status_changed_at = CASE WHEN ? THEN status_changed_at ELSE ? END,
          quota_reset_at = CASE WHEN ? THEN quota_reset_at ELSE ? END,
          last_error_type = CASE WHEN ? THEN 'quota' ELSE last_error_type END
        WHERE api_key = ?`
      )
      .bind(
        fields.credit_limit,
        fields.credit_usage,
        fields.credit_remaining,
        fields.search_usage,
        fields.extract_usage,
        fields.crawl_usage,
        fields.map_usage,
        fields.research_usage,
        fields.plan_name,
        fields.credit_synced_at,
        keepStatus ? 1 : 0,
        nextStatus,
        keepStatus ? 1 : 0,
        now,
        keepQuotaReset ? 1 : 0,
        nextQuotaReset,
        nextStatus === "exhausted" ? 1 : 0,
        apiKey
      )
      .run();
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    await db
      .prepare(`UPDATE keys SET last_sync_error = ? WHERE api_key = ?`)
      .bind(message, apiKey)
      .run();
    if (isQuotaExhaustedError(message)) {
      await markExhausted(db, apiKey, message);
    }
  }

  const updated = await getKeyRow(db, apiKey);
  if (!updated) throw new Error("Key not found");
  return { ...rowToKey(updated), skipped: false };
}

async function tryAcquireSyncLock(db: D1Database, now: number): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE settings SET sync_lock_until = ?, last_sync_started_at = ?
       WHERE id = 1 AND sync_lock_until <= ?`
    )
    .bind(now + SYNC_LOCK_SECS, now, now)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

async function releaseSyncLock(db: D1Database): Promise<void> {
  await db.prepare(`UPDATE settings SET sync_lock_until = 0 WHERE id = 1`).run();
}

/**
 * Cross-isolate cron lock. Returns false when another run holds it.
 * If migration 0006 is not applied yet, returns true and the in-isolate
 * flag in scheduled() is the only overlap guard.
 */
export async function tryAcquireCronLock(db: D1Database, now = nowSecs()): Promise<boolean> {
  try {
    const result = await db
      .prepare(
        `UPDATE settings SET cron_lock_until = ?
         WHERE id = 1 AND cron_lock_until <= ?`
      )
      .bind(now + CRON_LOCK_SECS, now)
      .run();
    return (result.meta.changes ?? 0) > 0;
  } catch (err) {
    console.error(
      "[cron] lock column unavailable (apply migration 0006):",
      err instanceof Error ? err.message : String(err)
    );
    return true;
  }
}

export async function releaseCronLock(db: D1Database): Promise<void> {
  try {
    await db.prepare(`UPDATE settings SET cron_lock_until = 0 WHERE id = 1`).run();
  } catch (err) {
    console.error("[cron] lock release failed:", err instanceof Error ? err.message : String(err));
  }
}

export async function syncAllUsage(
  db: D1Database,
  opts: SyncUsageOptions = {}
): Promise<SyncAllResult> {
  const keys = await listKeys(db);
  if (keys.length === 0) return { synced: 0, skipped: 0 };

  const now = nowSecs();
  let release = false;
  if (!opts.skipLock) {
    const config = await getPoolConfig(db);
    if (cronLockHeld(config.syncLockUntil, now)) {
      return { synced: 0, skipped: keys.length };
    }
    if (!opts.force && config.lastSyncStartedAt > 0 && now - config.lastSyncStartedAt < SYNC_START_DEBOUNCE_SECS) {
      return { synced: 0, skipped: keys.length };
    }
    release = await tryAcquireSyncLock(db, now);
    if (!release) return { synced: 0, skipped: keys.length };
  }

  const budget: RunBudget = {
    deadlineMs: opts.deadlineMs,
    maxKeys: opts.maxKeys,
    signal: opts.signal,
  };

  const ordered = keys
    .filter((k) => k.status === "active" || opts.force)
    .slice()
    .sort((a, b) => (a.creditSyncedAt || 0) - (b.creditSyncedAt || 0));

  let synced = 0;
  let skipped = keys.length - ordered.length;
  let needGap = false;
  let processed = 0;
  let stoppedEarly = false;

  try {
    for (const key of ordered) {
      if (budgetHit(budget, processed)) {
        stoppedEarly = true;
        break;
      }
      if (needGap) {
        const stillTime = await sleepBounded(usageSyncGapMs(), budget.deadlineMs);
        if (!stillTime) {
          stoppedEarly = true;
          break;
        }
      }
      processed += 1;
      const result = await syncKeyUsage(db, key.apiKey, opts);
      if (result.skipped) skipped += 1;
      else {
        synced += 1;
        needGap = true;
      }
    }
  } finally {
    if (release) await releaseSyncLock(db);
  }

  return { synced, skipped, stoppedEarly };
}

export async function hasStaleUsage(db: D1Database): Promise<boolean> {
  const [keys, config] = await Promise.all([listKeys(db), getPoolConfig(db)]);
  const now = nowSecs();
  return keys.some(
    (k) =>
      k.status === "active" &&
      (k.creditSyncedAt <= 0 || now - k.creditSyncedAt > config.usageSyncIntervalSecs)
  );
}

export async function resetRequestCounts(db: D1Database): Promise<number> {
  const result = await db.prepare("UPDATE keys SET request_count = 0").run();
  await setPoolConfig(db, { rrIndex: 0 });
  return result.meta.changes ?? 0;
}

/** Hourly: probe deprecated keys; revive if /usage works. Stops at `budget`. */
export async function probeDeprecatedKeys(db: D1Database, budget?: RunBudget): Promise<ProbeResult> {
  const result = await db
    .prepare(`SELECT * FROM keys WHERE status = 'deprecated' ORDER BY deprecated_at ASC`)
    .all<KeyRow>();
  const rows = result.results || [];
  let probed = 0;
  let revived = 0;
  let skipped = 0;
  let needGap = false;
  let stoppedEarly = false;

  for (const row of rows) {
    if (budgetHit(budget, probed)) {
      stoppedEarly = true;
      break;
    }
    if (needGap) {
      const stillTime = await sleepBounded(usageSyncGapMs(), budget?.deadlineMs);
      if (!stillTime) {
        stoppedEarly = true;
        break;
      }
    }
    probed += 1;
    try {
      const snap = await queryUsage(row.api_key, { signal: budget?.signal });
      const now = nowSecs();
      const fields = applyUsageFields(snap, now);
      await db
        .prepare(
          `UPDATE keys SET
            credit_limit = ?, credit_usage = ?, credit_remaining = ?,
            search_usage = ?, extract_usage = ?, crawl_usage = ?, map_usage = ?, research_usage = ?,
            plan_name = ?, credit_synced_at = ?, last_sync_error = '',
            status = ?, status_changed_at = ?, deprecated_at = 0,
            consecutive_network_failures = 0, cooldown_until = 0,
            last_error = '', last_error_type = 'none',
            quota_reset_at = ?
          WHERE api_key = ?`
        )
        .bind(
          fields.credit_limit,
          fields.credit_usage,
          fields.credit_remaining,
          fields.search_usage,
          fields.extract_usage,
          fields.crawl_usage,
          fields.map_usage,
          fields.research_usage,
          fields.plan_name,
          fields.credit_synced_at,
          fields.status,
          now,
          fields.quota_reset_at,
          row.api_key
        )
        .run();
      if (fields.status === "active") revived += 1;
      needGap = true;
    } catch {
      skipped += 1;
      needGap = true;
    }
  }

  return { probed, revived, skipped, stoppedEarly };
}

/** Hourly: probe exhausted keys near quota reset. Stops at `budget`. */
export async function probeExhaustedKeys(db: D1Database, budget?: RunBudget): Promise<ProbeResult> {
  const config = await getPoolConfig(db);
  const now = nowSecs();
  const deadline = now + config.quotaProbeLeadSecs;

  const result = await db
    .prepare(
      `SELECT * FROM keys
       WHERE status = 'exhausted'
         AND (quota_reset_at > 0 AND quota_reset_at <= ?)
       ORDER BY quota_reset_at ASC`
    )
    .bind(deadline)
    .all<KeyRow>();

  const rows = result.results || [];
  let probed = 0;
  let revived = 0;
  let skipped = 0;
  let needGap = false;
  let stoppedEarly = false;

  for (const row of rows) {
    if (budgetHit(budget, probed)) {
      stoppedEarly = true;
      break;
    }
    if (needGap) {
      const stillTime = await sleepBounded(usageSyncGapMs(), budget?.deadlineMs);
      if (!stillTime) {
        stoppedEarly = true;
        break;
      }
    }
    probed += 1;
    try {
      const snap = await queryUsage(row.api_key, { signal: budget?.signal });
      const fields = applyUsageFields(snap, nowSecs());
      const t = nowSecs();
      await db
        .prepare(
          `UPDATE keys SET
            credit_limit = ?, credit_usage = ?, credit_remaining = ?,
            search_usage = ?, extract_usage = ?, crawl_usage = ?, map_usage = ?, research_usage = ?,
            plan_name = ?, credit_synced_at = ?, last_sync_error = '',
            status = ?, status_changed_at = ?,
            quota_reset_at = ?,
            last_error = CASE WHEN ? THEN '' ELSE last_error END,
            last_error_type = CASE WHEN ? THEN 'none' ELSE last_error_type END
          WHERE api_key = ?`
        )
        .bind(
          fields.credit_limit,
          fields.credit_usage,
          fields.credit_remaining,
          fields.search_usage,
          fields.extract_usage,
          fields.crawl_usage,
          fields.map_usage,
          fields.research_usage,
          fields.plan_name,
          fields.credit_synced_at,
          fields.status,
          t,
          fields.quota_reset_at,
          fields.status === "active" ? 1 : 0,
          fields.status === "active" ? 1 : 0,
          row.api_key
        )
        .run();
      if (fields.status === "active") revived += 1;
      else skipped += 1;
      needGap = true;
    } catch {
      skipped += 1;
      needGap = true;
    }
  }

  return { probed, revived, skipped, stoppedEarly };
}

export async function rememberResearchOwner(
  db: D1Database,
  requestId: string,
  apiKey: string
): Promise<void> {
  const expiresAt = nowSecs() + RESEARCH_OWNER_TTL_SECS;
  await db
    .prepare(
      `INSERT INTO research_owners (request_id, api_key, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(request_id) DO UPDATE SET api_key = excluded.api_key, expires_at = excluded.expires_at`
    )
    .bind(requestId, apiKey, expiresAt)
    .run();
}

export async function lookupResearchOwner(
  db: D1Database,
  requestId: string
): Promise<string | null> {
  const now = nowSecs();
  await db.prepare("DELETE FROM research_owners WHERE expires_at <= ?").bind(now).run();
  const row = await db
    .prepare("SELECT api_key FROM research_owners WHERE request_id = ? AND expires_at > ?")
    .bind(requestId, now)
    .first<{ api_key: string }>();
  return row?.api_key ?? null;
}
