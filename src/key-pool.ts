/**
 * Key pool management for Tavily API keys stored in Cloudflare KV.
 *
 * KV schema: key = Tavily API key (e.g. "tvly-xxx"),
 * value = JSON string of KeyState (see below).
 *
 * Selection strategies (configurable via admin):
 * - lru: least recently used
 * - round_robin: rotate evenly in stable key order
 * - least_requests: fewest proxy picks (most even request spread)
 * - most_remaining: prefer keys with more remaining credits
 */

export type KeyStatus = "active" | "exhausted";
export type LoadBalanceStrategy = "lru" | "round_robin" | "least_requests" | "most_remaining";

export const LOAD_BALANCE_STRATEGIES: LoadBalanceStrategy[] = [
  "lru",
  "round_robin",
  "least_requests",
  "most_remaining",
];

/** KV names with these prefixes / exact names are proxy metadata, not pool keys. */
const INTERNAL_KEY_PREFIXES = ["research-owner:"];
const CONFIG_KV_KEY = "__pool_config";

export function isInternalKvKey(name: string): boolean {
  if (name === CONFIG_KV_KEY) return true;
  return INTERNAL_KEY_PREFIXES.some((prefix) => name.startsWith(prefix));
}

/** Default /usage refresh interval (1 day). */
export const DEFAULT_USAGE_SYNC_INTERVAL_SECS = 24 * 60 * 60;
/** Floor so Tavily /usage is never polled more often than this unless force. */
export const MIN_USAGE_SYNC_INTERVAL_SECS = 15 * 60;
export const MAX_USAGE_SYNC_INTERVAL_SECS = 24 * 60 * 60;
/** Debounce concurrent sync-all starts (lazy admin refresh storms). */
const SYNC_START_DEBOUNCE_SECS = 60;
/**
 * Pause between real Tavily /usage calls so the pool never fans out in parallel.
 * Base gap + random jitter (ms).
 */
const USAGE_SYNC_GAP_MS = 3000;
const USAGE_SYNC_GAP_JITTER_MS = 2000;
/** Max time a sync-all may hold the exclusive lock. */
const SYNC_LOCK_SECS = 15 * 60;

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
  /** Cursor for round_robin. */
  rrIndex: number;
  /**
   * Minimum seconds between Tavily /usage fetches per key.
   * Cron + lazy admin refresh + soft Sync respect this; force bypasses it.
   */
  usageSyncIntervalSecs: number;
  /** Unix seconds when a sync-all last started (debounce). */
  lastSyncStartedAt: number;
  /** Exclusive sync lock expiry (unix seconds). 0 = unlocked. */
  syncLockUntil: number;
}

export type SyncUsageOptions = {
  /** Bypass freshness / debounce and hit Tavily /usage. */
  force?: boolean;
  /** Override pool interval for this call. */
  minAgeSecs?: number;
};

export type SyncAllResult = {
  synced: number;
  skipped: number;
};

export interface KeyState {
  status: KeyStatus;
  /** Unix seconds of the last time this key was picked. */
  lastUsedAt: number;
  /** Unix seconds when status changed to exhausted. */
  statusChangedAt: number;
  /** Unix seconds until which the key is cooled down (429 Retry-After). */
  cooldownUntil: number;
  /** Unix seconds when the key was added to the pool. */
  addedAt: number;
  /** Short management note. */
  note: string;
  /** Proxy-local pick counter for even distribution. */
  requestCount: number;
  creditLimit: number;
  creditUsage: number;
  creditRemaining: number;
  searchUsage: number;
  extractUsage: number;
  crawlUsage: number;
  mapUsage: number;
  researchUsage: number;
  planName: string;
  creditSyncedAt: number;
  lastSyncError: string;
}

export interface KeyInfo extends KeyState {
  apiKey: string;
  mask: string;
}

const USAGE_BASE = "https://api.tavily.com/usage";

function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

function monthStartUtcSecs(now: number): number {
  const d = new Date(now * 1000);
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return Math.floor(d.getTime() / 1000);
}

export function defaultState(): KeyState {
  return {
    status: "active",
    lastUsedAt: 0,
    statusChangedAt: 0,
    cooldownUntil: 0,
    addedAt: 0,
    note: "",
    requestCount: 0,
    creditLimit: 0,
    creditUsage: 0,
    creditRemaining: 0,
    searchUsage: 0,
    extractUsage: 0,
    crawlUsage: 0,
    mapUsage: 0,
    researchUsage: 0,
    planName: "",
    creditSyncedAt: 0,
    lastSyncError: "",
  };
}

export function clampUsageSyncIntervalSecs(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_USAGE_SYNC_INTERVAL_SECS;
  return Math.min(
    MAX_USAGE_SYNC_INTERVAL_SECS,
    Math.max(MIN_USAGE_SYNC_INTERVAL_SECS, Math.floor(n))
  );
}

export function defaultPoolConfig(): PoolConfig {
  return {
    strategy: "least_requests",
    rrIndex: 0,
    usageSyncIntervalSecs: DEFAULT_USAGE_SYNC_INTERVAL_SECS,
    lastSyncStartedAt: 0,
    syncLockUntil: 0,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function usageSyncGapMs(): number {
  return USAGE_SYNC_GAP_MS + Math.floor(Math.random() * (USAGE_SYNC_GAP_JITTER_MS + 1));
}

export function maskKey(apiKey: string): string {
  if (apiKey.length <= 12) return `${apiKey.slice(0, 4)}...`;
  return `${apiKey.slice(0, 7)}...${apiKey.slice(-4)}`;
}

function parseState(value: string | null): KeyState {
  if (!value) return defaultState();
  try {
    const raw = JSON.parse(value) as Partial<KeyState>;
    const base = defaultState();
    return {
      ...base,
      ...raw,
      status: raw.status === "exhausted" ? "exhausted" : "active",
      requestCount: Number.isFinite(raw.requestCount) ? Math.max(0, Number(raw.requestCount)) : 0,
    };
  } catch {
    const legacy = Number(value);
    return { ...defaultState(), creditRemaining: Number.isFinite(legacy) ? Math.max(0, legacy) : 0 };
  }
}

function serializeState(state: KeyState): string {
  return JSON.stringify(state);
}

function parsePoolConfig(value: string | null): PoolConfig {
  const base = defaultPoolConfig();
  if (!value) return base;
  try {
    const raw = JSON.parse(value) as Partial<PoolConfig>;
    const strategy = LOAD_BALANCE_STRATEGIES.includes(raw.strategy as LoadBalanceStrategy)
      ? (raw.strategy as LoadBalanceStrategy)
      : base.strategy;
    const rrIndex = Number.isFinite(raw.rrIndex) ? Math.max(0, Math.floor(Number(raw.rrIndex))) : 0;
    const usageSyncIntervalSecs =
      raw.usageSyncIntervalSecs !== undefined
        ? clampUsageSyncIntervalSecs(raw.usageSyncIntervalSecs)
        : base.usageSyncIntervalSecs;
    const lastSyncStartedAt = Number.isFinite(raw.lastSyncStartedAt)
      ? Math.max(0, Math.floor(Number(raw.lastSyncStartedAt)))
      : 0;
    const syncLockUntil = Number.isFinite(raw.syncLockUntil)
      ? Math.max(0, Math.floor(Number(raw.syncLockUntil)))
      : 0;
    return { strategy, rrIndex, usageSyncIntervalSecs, lastSyncStartedAt, syncLockUntil };
  } catch {
    return base;
  }
}

export async function getPoolConfig(kv: KVNamespace): Promise<PoolConfig> {
  return parsePoolConfig(await kv.get(CONFIG_KV_KEY));
}

export async function setPoolConfig(
  kv: KVNamespace,
  patch: Partial<PoolConfig>
): Promise<PoolConfig> {
  const current = await getPoolConfig(kv);
  const next: PoolConfig = {
    strategy: LOAD_BALANCE_STRATEGIES.includes(patch.strategy as LoadBalanceStrategy)
      ? (patch.strategy as LoadBalanceStrategy)
      : current.strategy,
    rrIndex:
      patch.rrIndex !== undefined && Number.isFinite(patch.rrIndex)
        ? Math.max(0, Math.floor(Number(patch.rrIndex)))
        : current.rrIndex,
    usageSyncIntervalSecs:
      patch.usageSyncIntervalSecs !== undefined
        ? clampUsageSyncIntervalSecs(patch.usageSyncIntervalSecs)
        : current.usageSyncIntervalSecs,
    lastSyncStartedAt:
      patch.lastSyncStartedAt !== undefined && Number.isFinite(patch.lastSyncStartedAt)
        ? Math.max(0, Math.floor(Number(patch.lastSyncStartedAt)))
        : current.lastSyncStartedAt,
    syncLockUntil:
      patch.syncLockUntil !== undefined && Number.isFinite(patch.syncLockUntil)
        ? Math.max(0, Math.floor(Number(patch.syncLockUntil)))
        : current.syncLockUntil,
  };
  await kv.put(CONFIG_KV_KEY, JSON.stringify(next));
  return next;
}

function isUsageFresh(state: KeyState, minAgeSecs: number, now: number): boolean {
  return state.creditSyncedAt > 0 && now - state.creditSyncedAt < minAgeSecs;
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

export async function queryUsage(apiKey: string): Promise<UsageSnapshot> {
  const res = await fetch(USAGE_BASE, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Tavily API error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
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
      current_plan?: string;
      plan_limit: number;
      plan_usage: number;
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

function applyUsageToState(state: KeyState, snap: UsageSnapshot, now: number): void {
  state.creditLimit = snap.limit;
  state.creditUsage = snap.usage;
  state.creditRemaining = snap.remaining;
  state.searchUsage = snap.searchUsage;
  state.extractUsage = snap.extractUsage;
  state.crawlUsage = snap.crawlUsage;
  state.mapUsage = snap.mapUsage;
  state.researchUsage = snap.researchUsage;
  state.planName = snap.planName;
  state.creditSyncedAt = now;
  state.lastSyncError = "";
}

export async function resetMonthly(kv: KVNamespace): Promise<void> {
  const now = nowSecs();
  const monthStart = monthStartUtcSecs(now);

  const list = await kv.list();
  for (const item of list.keys) {
    if (isInternalKvKey(item.name)) continue;
    const state = parseState(await kv.get(item.name));
    if (state.status === "exhausted" && state.statusChangedAt > 0 && state.statusChangedAt < monthStart) {
      state.status = "active";
      state.statusChangedAt = now;
      await kv.put(item.name, serializeState(state));
    }
  }
}

type Candidate = { name: string; state: KeyState };

async function listHealthyCandidates(kv: KVNamespace, now: number): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  const list = await kv.list();
  for (const item of list.keys) {
    if (isInternalKvKey(item.name)) continue;
    const state = parseState(await kv.get(item.name));
    if (state.status !== "active") continue;
    if (state.cooldownUntil > now) continue;
    candidates.push({ name: item.name, state });
  }
  return candidates;
}

function selectCandidate(
  candidates: Candidate[],
  strategy: LoadBalanceStrategy,
  rrIndex: number
): { chosen: Candidate; nextRrIndex: number } {
  const sorted = [...candidates].sort((a, b) => a.name.localeCompare(b.name));

  if (strategy === "round_robin") {
    const idx = sorted.length === 0 ? 0 : rrIndex % sorted.length;
    return { chosen: sorted[idx], nextRrIndex: rrIndex + 1 };
  }

  let chosen = sorted[0];
  for (const c of sorted.slice(1)) {
    if (strategy === "least_requests") {
      if (
        c.state.requestCount < chosen.state.requestCount ||
        (c.state.requestCount === chosen.state.requestCount && c.state.lastUsedAt < chosen.state.lastUsedAt)
      ) {
        chosen = c;
      }
    } else if (strategy === "most_remaining") {
      if (
        c.state.creditRemaining > chosen.state.creditRemaining ||
        (c.state.creditRemaining === chosen.state.creditRemaining &&
          c.state.requestCount < chosen.state.requestCount)
      ) {
        chosen = c;
      }
    } else {
      // lru
      if (c.state.lastUsedAt < chosen.state.lastUsedAt) {
        chosen = c;
      }
    }
  }
  return { chosen, nextRrIndex: rrIndex };
}

/**
 * Pick a healthy key using the configured load-balance strategy.
 */
export async function pickBestKey(kv: KVNamespace): Promise<string | null> {
  await resetMonthly(kv);

  const now = nowSecs();
  const candidates = await listHealthyCandidates(kv, now);
  if (candidates.length === 0) return null;

  const config = await getPoolConfig(kv);
  const { chosen, nextRrIndex } = selectCandidate(candidates, config.strategy, config.rrIndex);

  chosen.state.lastUsedAt = now;
  chosen.state.requestCount = (chosen.state.requestCount || 0) + 1;
  await kv.put(chosen.name, serializeState(chosen.state));

  if (config.strategy === "round_robin" && nextRrIndex !== config.rrIndex) {
    await kv.put(CONFIG_KV_KEY, JSON.stringify({ ...config, rrIndex: nextRrIndex }));
  }

  return chosen.name;
}

export async function markExhausted(kv: KVNamespace, apiKey: string): Promise<void> {
  const state = parseState(await kv.get(apiKey));
  state.status = "exhausted";
  state.statusChangedAt = nowSecs();
  await kv.put(apiKey, serializeState(state));
}

export async function setCooldown(kv: KVNamespace, apiKey: string, cooldownUntil: number): Promise<void> {
  const state = parseState(await kv.get(apiKey));
  state.cooldownUntil = Math.max(state.cooldownUntil, cooldownUntil);
  await kv.put(apiKey, serializeState(state));
}

export async function addKey(kv: KVNamespace, apiKey: string, note = ""): Promise<KeyInfo> {
  if (isInternalKvKey(apiKey)) {
    throw new Error("Invalid API key name: reserved prefix");
  }
  const snap = await queryUsage(apiKey);
  const now = nowSecs();
  const existing = parseState(await kv.get(apiKey));
  const state = defaultState();
  state.status = "active";
  state.lastUsedAt = now;
  state.statusChangedAt = now;
  state.addedAt = existing.addedAt || now;
  state.requestCount = existing.requestCount || 0;
  state.note = note.trim().slice(0, 200);
  applyUsageToState(state, snap, now);
  await kv.put(apiKey, serializeState(state));
  return { apiKey, mask: maskKey(apiKey), ...state };
}

export async function deleteKey(kv: KVNamespace, apiKey: string): Promise<void> {
  await kv.delete(apiKey);
}

export async function listKeys(kv: KVNamespace): Promise<KeyInfo[]> {
  const keys: KeyInfo[] = [];
  let cursor: string | undefined;

  do {
    const result = await kv.list({ cursor });
    for (const item of result.keys) {
      if (isInternalKvKey(item.name)) continue;
      const state = parseState(await kv.get(item.name));
      keys.push({ apiKey: item.name, mask: maskKey(item.name), ...state });
    }
    cursor = result.list_complete ? undefined : result.cursor;
  } while (cursor);

  keys.sort((a, b) => a.mask.localeCompare(b.mask));
  return keys;
}

export async function syncKeyUsage(
  kv: KVNamespace,
  apiKey: string,
  opts: SyncUsageOptions = {}
): Promise<KeyInfo & { skipped: boolean }> {
  if (isInternalKvKey(apiKey)) {
    throw new Error("Cannot sync internal key");
  }
  const state = parseState(await kv.get(apiKey));
  const now = nowSecs();
  const config = await getPoolConfig(kv);
  const minAge = opts.minAgeSecs ?? config.usageSyncIntervalSecs;

  if (!opts.force && isUsageFresh(state, minAge, now)) {
    return { apiKey, mask: maskKey(apiKey), ...state, skipped: true };
  }

  try {
    const snap = await queryUsage(apiKey);
    applyUsageToState(state, snap, now);
    if (snap.remaining <= 0 && snap.limit > 0) {
      state.status = "exhausted";
      state.statusChangedAt = now;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    state.lastSyncError = message.slice(0, 300);
    if (/Tavily API error 432/.test(message)) {
      state.status = "exhausted";
      state.statusChangedAt = now;
    }
  }
  await kv.put(apiKey, serializeState(state));
  return { apiKey, mask: maskKey(apiKey), ...state, skipped: false };
}

/**
 * Sync credits from Tavily /usage.
 * Soft mode (default) skips keys still within the configured interval.
 *
 * Always sequential: one key at a time, with a randomized gap after each real
 * /usage call so the pool never concurrent-hammers Tavily.
 */
export async function syncAllUsage(
  kv: KVNamespace,
  opts: SyncUsageOptions = {}
): Promise<SyncAllResult> {
  const keys = await listKeys(kv);
  if (keys.length === 0) return { synced: 0, skipped: 0 };

  const config = await getPoolConfig(kv);
  const now = nowSecs();

  // Another sync-all still holding the lock → bail (no parallel fan-out).
  if (config.syncLockUntil > now) {
    return { synced: 0, skipped: keys.length };
  }

  if (!opts.force) {
    if (config.lastSyncStartedAt > 0 && now - config.lastSyncStartedAt < SYNC_START_DEBOUNCE_SECS) {
      return { synced: 0, skipped: keys.length };
    }
  }

  await setPoolConfig(kv, {
    lastSyncStartedAt: now,
    syncLockUntil: now + SYNC_LOCK_SECS,
  });

  // Oldest credit display first so soft sync prefers the stalest keys.
  const ordered = keys.slice().sort((a, b) => {
    const da = a.creditSyncedAt || 0;
    const db = b.creditSyncedAt || 0;
    if (da !== db) return da - db;
    return a.apiKey.localeCompare(b.apiKey);
  });

  let synced = 0;
  let skipped = 0;
  let needGap = false;

  try {
    for (const key of ordered) {
      if (needGap) {
        await sleep(usageSyncGapMs());
      }
      const result = await syncKeyUsage(kv, key.apiKey, opts);
      if (result.skipped) {
        skipped += 1;
        // Skipped keys did not hit Tavily — no gap before the next attempt.
      } else {
        synced += 1;
        needGap = true;
      }
    }
  } finally {
    await setPoolConfig(kv, { syncLockUntil: 0 });
  }

  return { synced, skipped };
}

/** True if any key's credit display is older than the configured interval. */
export async function hasStaleUsage(kv: KVNamespace): Promise<boolean> {
  const [keys, config] = await Promise.all([listKeys(kv), getPoolConfig(kv)]);
  const now = nowSecs();
  return keys.some((k) => !isUsageFresh(k, config.usageSyncIntervalSecs, now));
}

/** Reset proxy request counters (does not call Tavily). */
export async function resetRequestCounts(kv: KVNamespace): Promise<number> {
  const keys = await listKeys(kv);
  for (const key of keys) {
    const state = parseState(await kv.get(key.apiKey));
    state.requestCount = 0;
    await kv.put(key.apiKey, serializeState(state));
  }
  const config = await getPoolConfig(kv);
  await setPoolConfig(kv, { ...config, rrIndex: 0 });
  return keys.length;
}
