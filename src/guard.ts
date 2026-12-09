/**
 * Cheap, per-isolate guards.
 *
 * Workers isolates do not share memory, so these limits are per isolate, not
 * global. That is intentional: a correct global counter on D1 wrote one row
 * per request and burned the free-plan daily write quota. Rejected requests
 * (401 / 405 / 429) must not touch D1.
 */

/** Hard cap on a single upstream HTTP call, including reading the body. */
export const UPSTREAM_FETCH_TIMEOUT_MS = 8_000;
/** Wall-clock budget for one client request (rotation + upstream). */
export const REQUEST_BUDGET_MS = 20_000;
/** How many pool keys one request may try. */
export const MAX_KEY_ATTEMPTS = 3;
/** Wall-clock cap for key rotation inside one request. */
export const MAX_ROTATION_MS = 15_000;
/**
 * Research is polled inline. The official client waits many minutes; a Worker
 * request must not. Callers can continue with GET /research/:id.
 */
export const RESEARCH_MAX_WAIT_MS = 12_000;
/** Hourly cron stops itself after this, even if keys remain. */
export const CRON_BUDGET_MS = 25_000;
/** D1 lock TTL if the isolate dies before releasing the cron lock. */
export const CRON_LOCK_SECS = 90;
/** Keys touched per cron phase. The deadline usually hits first. */
export const CRON_MAX_KEYS = 20;
/** Failures inside this window trip the breaker. */
export const FAILURE_THRESHOLD = 3;
export const FAILURE_WINDOW_MS = 60_000;
/** How long a tripped breaker rejects before one more real attempt. */
export const BREAKER_OPEN_MS = 30_000;
/** Admin rate-limit setting cache. Refreshed only on allowed requests. */
export const RATE_CONFIG_TTL_MS = 60_000;
/** Refuse to buffer an unbounded upstream body. */
export const MAX_UPSTREAM_BODY_CHARS = 1_500_000;

export type DeadlineOpts = {
  signal?: AbortSignal;
  timeoutMs?: number;
};

export function isMcpEndpoint(path: string): boolean {
  return path === "/mcp" || path === "/mcp/";
}

/** Streamable HTTP methods this server actually implements. GET SSE is not one of them. */
export function mcpAllowsMethod(method: string): boolean {
  return method === "POST" || method === "DELETE";
}

export function jsonRpcMethod(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  if (Array.isArray(body)) {
    for (const item of body) {
      const method = jsonRpcMethod(item);
      if (method) return method;
    }
    return null;
  }
  const method = (body as { method?: unknown }).method;
  return typeof method === "string" ? method : null;
}

/** tools/call is the only MCP method that fans out to Tavily. */
export function isToolCall(body: unknown): boolean {
  if (Array.isArray(body)) return body.some((item) => isToolCall(item));
  return jsonRpcMethod(body) === "tools/call";
}

export function overBudget(deadlineMs: number, processed: number, maxKeys: number, now = Date.now()): boolean {
  return processed >= maxKeys || now >= deadlineMs;
}

export function cronLockHeld(lockUntilSecs: number, nowSecs: number): boolean {
  return lockUntilSecs > nowSecs;
}

export class AttemptBudget {
  private attempts = 0;
  private readonly started: number;
  private readonly maxAttempts: number;
  private readonly maxMs: number;

  constructor(maxAttempts = MAX_KEY_ATTEMPTS, maxMs = MAX_ROTATION_MS, now: number = Date.now()) {
    this.maxAttempts = maxAttempts;
    this.maxMs = maxMs;
    this.started = now;
  }

  /** Reserve one attempt. False when the attempt cap or the deadline is already hit. */
  claim(now = Date.now()): boolean {
    if (this.attempts >= this.maxAttempts) return false;
    if (now - this.started >= this.maxMs) return false;
    this.attempts += 1;
    return true;
  }

  get used(): number {
    return this.attempts;
  }
}

type RateBucket = { windowStart: number; count: number };

export class MemoryRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxBuckets: number;

  constructor(maxBuckets = 2048) {
    this.maxBuckets = maxBuckets;
  }

  /**
   * Count one request into the current minute. `limitPerMin <= 0` disables
   * the limiter and does not store a bucket.
   */
  consume(
    key: string,
    limitPerMin: number,
    now = Date.now()
  ): { limited: boolean; count: number; retryAfter: number } {
    if (limitPerMin <= 0) return { limited: false, count: 0, retryAfter: 0 };
    const windowStart = Math.floor(now / 60_000) * 60_000;
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.windowStart !== windowStart) {
      bucket = { windowStart, count: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (this.buckets.size > this.maxBuckets) {
      for (const [id, value] of this.buckets) {
        if (value.windowStart !== windowStart) this.buckets.delete(id);
        if (this.buckets.size <= this.maxBuckets) break;
      }
    }
    const retryAfter = Math.max(1, Math.ceil((windowStart + 60_000 - now) / 1000));
    return {
      limited: bucket.count > limitPerMin,
      count: bucket.count,
      retryAfter,
    };
  }
}

type FailState = { stamps: number[]; openUntil: number };

export class FailureBreaker {
  private readonly states = new Map<string, FailState>();

  /** Seconds the caller should wait, or 0 when the breaker is closed. */
  retryAfter(key: string, now = Date.now()): number {
    const state = this.states.get(key);
    if (!state || state.openUntil <= now) return 0;
    return Math.max(1, Math.ceil((state.openUntil - now) / 1000));
  }

  /** Record one failed request. Returns Retry-After seconds once the breaker opens. */
  noteFailure(key: string, now = Date.now()): number {
    const open = this.retryAfter(key, now);
    if (open > 0) return open;
    let state = this.states.get(key);
    if (!state) {
      state = { stamps: [], openUntil: 0 };
      this.states.set(key, state);
    }
    const cutoff = now - FAILURE_WINDOW_MS;
    state.stamps = state.stamps.filter((stamp) => stamp >= cutoff);
    state.stamps.push(now);
    if (state.stamps.length >= FAILURE_THRESHOLD) {
      state.openUntil = now + BREAKER_OPEN_MS;
      state.stamps = [];
      return Math.max(1, Math.ceil(BREAKER_OPEN_MS / 1000));
    }
    return 0;
  }

  noteSuccess(key: string): void {
    this.states.delete(key);
  }
}

/**
 * fetch + read the body under one AbortController. The timer covers both the
 * headers and the body, so a stalled socket cannot pin the request.
 */
export async function fetchTextWithTimeout(
  input: string,
  init: RequestInit & DeadlineOpts = {}
): Promise<{ status: number; headers: Headers; text: string }> {
  const timeoutMs = init.timeoutMs ?? UPSTREAM_FETCH_TIMEOUT_MS;
  const parent = init.signal;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParent = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParent);
  }
  try {
    const rest: RequestInit = { ...init };
    delete (rest as { timeoutMs?: number }).timeoutMs;
    delete rest.signal;
    const res = await fetch(input, { ...rest, signal: controller.signal });
    const text = await res.text();
    if (text.length > MAX_UPSTREAM_BODY_CHARS) {
      throw new Error("upstream response exceeded size limit");
    }
    return { status: res.status, headers: res.headers, text };
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParent);
  }
}

/** Sleep that rejects once `signal` aborts, so a poll loop cannot outlive the request. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  if (name === "AbortError") return true;
  const message = err instanceof Error ? err.message : String(err);
  return /aborted|abort/i.test(message);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Tie a parent signal and a timeout into one controller. Call dispose when the request ends. */
export function linkAbort(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  dispose: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParent = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParent);
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParent);
    },
  };
}
