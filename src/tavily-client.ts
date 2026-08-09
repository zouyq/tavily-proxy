/**
 * Thin wrapper around the Tavily REST API.
 */

const TAVILY_BASE = "https://api.tavily.com";

export type TavilyHttpResult = {
  status: number;
  data: unknown;
  retryAfter: string | null;
};

function stripClientApiKey(body?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!body) return undefined;
  const { api_key: _apiKey, apiKey: _apiKeyCamel, ...rest } = body;
  return rest;
}

export async function tavilyRequestRaw(
  endpoint: string,
  method: "GET" | "POST",
  apiKey: string,
  body?: Record<string, unknown>
): Promise<TavilyHttpResult> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };

  const payload = stripClientApiKey(body);
  const res = await fetch(`${TAVILY_BASE}${endpoint}`, {
    method,
    headers,
    body: method === "POST" && payload ? JSON.stringify(payload) : undefined,
  });

  const retryAfter = res.headers.get("retry-after");
  const text = await res.text();
  let data: unknown = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: { error: text || res.statusText } };
  }

  return { status: res.status, data, retryAfter };
}

async function tavilyRequest(
  endpoint: string,
  method: "GET" | "POST",
  apiKey: string,
  body?: Record<string, unknown>
): Promise<unknown> {
  const result = await tavilyRequestRaw(endpoint, method, apiKey, body);
  // Treat 2xx (including 201 created / 202 accepted) as success.
  if (result.status < 200 || result.status >= 300) {
    const detail =
      typeof result.data === "string" ? result.data : JSON.stringify(result.data);
    const suffix = result.retryAfter ? ` (retry-after: ${result.retryAfter})` : "";
    throw new Error(`Tavily API error ${result.status}${suffix}: ${detail}`);
  }
  return result.data;
}

export async function search(apiKey: string, params: Record<string, unknown>) {
  return tavilyRequest("/search", "POST", apiKey, params);
}

export async function extract(apiKey: string, params: Record<string, unknown>) {
  return tavilyRequest("/extract", "POST", apiKey, params);
}

export async function crawl(apiKey: string, params: Record<string, unknown>) {
  return tavilyRequest("/crawl", "POST", apiKey, params);
}

export async function map(apiKey: string, params: Record<string, unknown>) {
  return tavilyRequest("/map", "POST", apiKey, params);
}

export async function research(apiKey: string, params: Record<string, unknown>) {
  return tavilyRequest("/research", "POST", apiKey, params);
}

export async function getResearch(apiKey: string, requestId: string) {
  return tavilyRequest(`/research/${encodeURIComponent(requestId)}`, "GET", apiKey);
}

/**
 * Poll a research task until completed/failed or timeout.
 * Mirrors official tavily-mcp polling behavior.
 */
export async function researchAndWait(
  apiKey: string,
  params: Record<string, unknown>
): Promise<unknown> {
  const INITIAL_POLL_INTERVAL = 1000;
  const MAX_POLL_INTERVAL = 10000;
  const POLL_BACKOFF_FACTOR = 1.5;
  const MAX_PRO_MODEL_POLL_DURATION = 900_000;
  const MAX_MINI_MODEL_POLL_DURATION = 300_000;

  const created = (await research(apiKey, {
    input: params.input,
    model: params.model ?? "auto",
  })) as { request_id?: string };

  const requestId = created.request_id;
  if (!requestId) {
    return {
      error:
        "No request_id returned from research endpoint. Documentation: https://docs.tavily.com/documentation/api-reference/endpoint/research",
    };
  }

  const maxPollDuration =
    params.model === "mini" ? MAX_MINI_MODEL_POLL_DURATION : MAX_PRO_MODEL_POLL_DURATION;

  let pollInterval = INITIAL_POLL_INTERVAL;
  const startedAt = Date.now();
  let lastStatus = "in_progress";

  while (Date.now() - startedAt < maxPollDuration) {
    // Poll first, sleep after: a fast task resolves on the very first check
    // instead of idling through an initial wait.
    const result = await tavilyRequestRaw(
      `/research/${encodeURIComponent(requestId)}`,
      "GET",
      apiKey
    );

    if (result.status === 404) {
      return { error: "Research task not found", request_id: requestId };
    }

    if (result.status !== 200 && result.status !== 202) {
      const detail =
        typeof result.data === "string" ? result.data : JSON.stringify(result.data);
      throw new Error(`Tavily API error ${result.status}: ${detail}`);
    }

    const body = result.data as {
      status?: string;
      content?: unknown;
      error?: string;
    };
    if (body.status === "completed") {
      return { content: body.content ?? "", ...body };
    }
    if (body.status === "failed" || body.status === "canceled") {
      return {
        error:
          body.error ??
          `Research task ${body.status}. Documentation: https://docs.tavily.com/documentation/api-reference/endpoint/research`,
        request_id: requestId,
      };
    }

    // Backoff toward the cap, but never sleep past the remaining budget.
    pollInterval = Math.min(pollInterval * POLL_BACKOFF_FACTOR, MAX_POLL_INTERVAL);
    const remaining = maxPollDuration - (Date.now() - startedAt);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(pollInterval, Math.max(0, remaining)))
    );
  }

  return {
    error:
      "Research task timed out. Documentation: https://docs.tavily.com/documentation/api-reference/endpoint/research",
    request_id: requestId,
    status: "in_progress",
    // Caller can keep polling GET /research/{id} with the same credentials.
    poll_endpoint: `https://api.tavily.com/research/${encodeURIComponent(requestId)}`,
  };
}

/**
 * Query the Tavily /usage endpoint. Returns remaining credits for a key.
 * Throws `Tavily API error <status>: <body>` on non-2xx responses.
 */
export async function usage(apiKey: string): Promise<{ limit: number; remaining: number }> {
  const res = await fetch(`${TAVILY_BASE}/usage`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Tavily API error ${res.status}: ${text}`);
  }

  const data = (await res.json()) as {
    key: { usage: number; limit: number | null };
    account: { plan_limit: number; plan_usage: number };
  };

  const limit = data.key.limit ?? data.account.plan_limit ?? 0;
  const used = data.key.usage;
  return { limit, remaining: Math.max(0, limit - used) };
}

/**
 * Best-effort parse of credits consumed from a Tavily response body.
 * Returns null when no usable field is present (caller should use defaults).
 */
export function extractCreditsUsed(data: unknown): number | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;

  const candidates: unknown[] = [
    obj.credits_used,
    obj.creditsUsed,
    obj.request_cost,
    obj.requestCost,
    obj.credit_usage,
    obj.creditUsage,
    obj.usage,
    obj.cost,
  ];

  if (obj.usage && typeof obj.usage === "object") {
    const nested = obj.usage as Record<string, unknown>;
    candidates.push(nested.credits, nested.credits_used, nested.total, nested.cost);
  }

  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      return Math.floor(value);
    }
    if (typeof value === "string" && value.trim() !== "") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
  }
  return null;
}

export function endpointFromPath(path: string): "search" | "extract" | "crawl" | "map" | "research" {
  if (path.startsWith("/extract")) return "extract";
  if (path.startsWith("/crawl")) return "crawl";
  if (path.startsWith("/map")) return "map";
  if (path.startsWith("/research")) return "research";
  return "search";
}
