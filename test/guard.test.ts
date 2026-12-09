import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import {
  AttemptBudget,
  FailureBreaker,
  MemoryRateLimiter,
  cronLockHeld,
  fetchTextWithTimeout,
  isMcpEndpoint,
  isToolCall,
  jsonRpcMethod,
  mcpAllowsMethod,
  overBudget,
} from "../src/guard.ts";

test("MCP GET is not an allowed method", () => {
  assert.equal(isMcpEndpoint("/mcp"), true);
  assert.equal(isMcpEndpoint("/mcp/"), true);
  assert.equal(isMcpEndpoint("/search"), false);
  assert.equal(mcpAllowsMethod("POST"), true);
  assert.equal(mcpAllowsMethod("DELETE"), true);
  assert.equal(mcpAllowsMethod("GET"), false);
  assert.equal(mcpAllowsMethod("HEAD"), false);
});

test("tools/call is the only expensive MCP method", () => {
  assert.equal(jsonRpcMethod({ jsonrpc: "2.0", id: 1, method: "initialize" }), "initialize");
  assert.equal(isToolCall({ jsonrpc: "2.0", id: 1, method: "tools/list" }), false);
  assert.equal(isToolCall({ jsonrpc: "2.0", id: 2, method: "tools/call", params: {} }), true);
  assert.equal(
    isToolCall([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 3, method: "tools/call" },
    ]),
    true
  );
});

test("in-memory rate limit does not carry across the minute and can be disabled", () => {
  const limiter = new MemoryRateLimiter();
  const t0 = 1_700_000_000_000;
  assert.equal(limiter.consume("tok", 2, t0).limited, false);
  assert.equal(limiter.consume("tok", 2, t0 + 10).limited, false);
  const blocked = limiter.consume("tok", 2, t0 + 20);
  assert.equal(blocked.limited, true);
  assert.equal(blocked.count, 3);
  assert.ok(blocked.retryAfter >= 1 && blocked.retryAfter <= 60);
  assert.equal(limiter.consume("tok", 2, t0 + 60_000).limited, false);
  assert.equal(limiter.consume("tok", 0, t0).limited, false);
});

test("failure breaker opens after repeated failures and closes on success", () => {
  const breaker = new FailureBreaker();
  const t0 = 1_700_000_000_000;
  assert.equal(breaker.noteFailure("tok", t0), 0);
  assert.equal(breaker.noteFailure("tok", t0 + 1_000), 0);
  const opened = breaker.noteFailure("tok", t0 + 2_000);
  assert.ok(opened >= 30);
  assert.ok(breaker.retryAfter("tok", t0 + 2_500) > 0);
  assert.equal(breaker.retryAfter("tok", t0 + 60_000), 0);
  breaker.noteFailure("other", t0);
  breaker.noteSuccess("other");
  assert.equal(breaker.retryAfter("other", t0), 0);
});

test("key rotation stops at the attempt cap and the time cap", () => {
  const byCount = new AttemptBudget(3, 10_000, 1_000);
  assert.equal(byCount.claim(1_000), true);
  assert.equal(byCount.claim(1_100), true);
  assert.equal(byCount.claim(1_200), true);
  assert.equal(byCount.claim(1_300), false);

  const byTime = new AttemptBudget(5, 1_000, 5_000);
  assert.equal(byTime.claim(5_100), true);
  assert.equal(byTime.claim(6_500), false);
});

test("cron budget and lock helpers", () => {
  assert.equal(overBudget(100, 0, 5, 100), true);
  assert.equal(overBudget(100, 5, 5, 50), true);
  assert.equal(overBudget(100, 1, 5, 50), false);
  assert.equal(cronLockHeld(200, 100), true);
  assert.equal(cronLockHeld(100, 100), false);
  assert.equal(cronLockHeld(0, 100), false);
});

test("upstream fetch aborts when the server never responds", async () => {
  const server = createServer(() => {
    // Intentionally never write a response.
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const started = Date.now();
  await assert.rejects(
    fetchTextWithTimeout(`http://127.0.0.1:${address.port}/hang`, { timeoutMs: 200 }),
    (err: unknown) => err instanceof Error && err.name === "AbortError"
  );
  assert.ok(Date.now() - started < 2_000);
  server.closeAllConnections?.();
  server.close();
  await once(server, "close");
});
