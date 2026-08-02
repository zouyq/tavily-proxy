/**
 * Embedded admin panel at GET /admin.
 * Public shell is minimal; management APIs require ADMIN_KEY.
 */

const CSS = `
  :root {
    --bg: #f3f5f7;
    --surface: #ffffff;
    --line: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --accent: #0f766e;
    --accent-2: #115e59;
    --soft: #ecfdf5;
    --ok: #047857;
    --ok-bg: #d1fae5;
    --warn: #b45309;
    --warn-bg: #ffedd5;
    --bad: #b91c1c;
    --bad-bg: #fee2e2;
    --shadow: 0 1px 2px rgba(15,23,42,.04), 0 12px 32px rgba(15,23,42,.06);
    --radius: 16px;
    --font: "IBM Plex Sans", "Segoe UI", sans-serif;
    --mono: "IBM Plex Mono", ui-monospace, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; color: var(--text); font-family: var(--font);
    background:
      radial-gradient(900px 420px at 0% -10%, #d9f3ef 0%, transparent 55%),
      radial-gradient(700px 360px at 100% 0%, #e8eef8 0%, transparent 50%),
      var(--bg);
  }
  .shell { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 28px 0 80px; }
  .top {
    display: flex; justify-content: space-between; align-items: center;
    gap: 12px; margin-bottom: 20px;
  }
  .eyebrow {
    font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase;
    color: var(--accent); margin-bottom: 4px;
  }
  h1 { margin: 0; font-size: 28px; letter-spacing: -.03em; }
  h2 { margin: 0; font-size: 16px; }
  .card {
    background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius);
    box-shadow: var(--shadow); padding: 18px; margin-bottom: 14px;
  }
  .login-card { max-width: 420px; margin: 12vh auto 0; padding: 28px; }
  .login-card h1 { font-size: 24px; margin-bottom: 18px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input[type=text], input[type=password], select {
    flex: 1; min-width: 180px; border: 1px solid var(--line); border-radius: 12px;
    padding: 12px 13px; font: inherit; background: #f8fafc; color: var(--text);
  }
  input:focus, select:focus { outline: 2px solid rgba(15,118,110,.18); border-color: var(--accent); }
  button {
    border: 0; border-radius: 12px; padding: 11px 14px; font: inherit; font-weight: 650;
    cursor: pointer; background: var(--accent); color: #fff;
  }
  button:hover { background: var(--accent-2); }
  button:disabled { opacity: .55; cursor: not-allowed; }
  button.ghost { background: transparent; color: var(--muted); border: 1px solid var(--line); }
  button.soft { background: var(--soft); color: var(--accent); }
  button.danger { background: var(--bad-bg); color: var(--bad); }
  .msg { min-height: 18px; margin-top: 10px; font-size: 13px; }
  .msg.ok { color: var(--ok); } .msg.err { color: var(--bad); }
  .stats {
    display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 12px; margin-bottom: 14px;
  }
  .stat {
    background: var(--surface); border: 1px solid var(--line); border-radius: 14px;
    padding: 14px 16px; box-shadow: var(--shadow);
  }
  .stat .k { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  .stat .v { font-size: 26px; font-weight: 700; margin-top: 6px; letter-spacing: -.03em; }
  .stat .h { color: var(--muted); font-size: 12px; margin-top: 4px; }
  .section-head {
    display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px;
  }
  .strategies { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; }
  .strategy {
    border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; cursor: pointer;
    background: #f8fafc; transition: border-color .15s, background .15s, box-shadow .15s;
  }
  .strategy:hover { border-color: #99f6e4; }
  .strategy.active {
    border-color: var(--accent); background: var(--soft);
    box-shadow: inset 0 0 0 1px rgba(15,118,110,.15);
  }
  .strategy .title { font-weight: 700; margin-bottom: 4px; }
  .strategy .desc { color: var(--muted); font-size: 12px; line-height: 1.45; }
  .sync-block { margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line); }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
  .chip {
    border: 1px solid var(--line); background: #f8fafc; border-radius: 999px;
    padding: 6px 12px; font-size: 13px; font-weight: 600; cursor: pointer;
  }
  .chip.active { border-color: var(--accent); background: var(--soft); color: var(--accent); }
  .keys { display: grid; gap: 10px; }
  .key {
    border: 1px solid var(--line); border-radius: 14px; padding: 14px;
    display: grid; grid-template-columns: 1.2fr 1fr auto; gap: 14px; align-items: center;
    background: linear-gradient(180deg, #fff, #fbfdff);
  }
  .key-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  code {
    font-family: var(--mono); font-size: 12px; background: #eef2f7; padding: 3px 7px; border-radius: 8px;
  }
  .badge {
    display: inline-flex; align-items: center; padding: 3px 8px; border-radius: 999px;
    font-size: 12px; font-weight: 700;
  }
  .badge.active { background: var(--ok-bg); color: var(--ok); }
  .badge.exhausted { background: var(--bad-bg); color: var(--bad); }
  .badge.deprecated { background: #ede9fe; color: #6d28d9; }
  .badge.cooling { background: var(--warn-bg); color: var(--warn); }
  .field-grid {
    display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 10px; margin-top: 12px;
  }
  .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
  .field input {
    width: 100%; border: 1px solid var(--line); border-radius: 10px; padding: 8px 10px;
    font: inherit; background: #fff;
  }
  .meta { color: var(--muted); font-size: 12px; line-height: 1.5; }
  .bar { height: 8px; border-radius: 999px; background: #e2e8f0; overflow: hidden; margin: 8px 0 6px; }
  .bar > i { display: block; height: 100%; background: linear-gradient(90deg, #0f766e, #2dd4bf); }
  .bar.low > i { background: linear-gradient(90deg, #b45309, #f59e0b); }
  .bar.empty > i { width: 100% !important; background: #fca5a5; opacity: .7; }
  .actions { display: flex; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }
  .empty { text-align: center; color: var(--muted); padding: 28px 8px; }
  .toolbar { display: flex; gap: 8px; justify-content: flex-end; margin-top: 12px; flex-wrap: wrap; }
  @media (max-width: 900px) {
    .stats { grid-template-columns: repeat(2, minmax(0,1fr)); }
    .strategies { grid-template-columns: 1fr; }
    .key { grid-template-columns: 1fr; }
    .actions { justify-content: flex-start; }
    .field-grid { grid-template-columns: 1fr 1fr; }
  }
`;

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Console</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;600;700&display=swap" rel="stylesheet" />
<style>${CSS}</style>
</head>
<body>
<div class="shell">
  <div id="loginView">
    <div class="card login-card">
      <h1>Console</h1>
      <form class="row" onsubmit="login(); return false;">
        <input id="authInput" type="password" placeholder="Password" autocomplete="current-password" />
        <button type="submit" id="loginBtn">Sign in</button>
      </form>
      <div class="msg" id="loginMsg"></div>
    </div>
  </div>

  <div id="appView" style="display:none">
    <div class="top">
      <div>
        <div class="eyebrow">Console</div>
        <h1>Key pool</h1>
      </div>
      <button class="ghost" onclick="logout()">Sign out</button>
    </div>

    <div class="stats" id="stats"></div>

    <div class="card">
      <div class="section-head">
        <div>
          <h2>Load balancing</h2>
          <div class="meta" style="margin-top:4px">Choose how healthy keys are selected for each request.</div>
        </div>
        <button class="soft" id="saveSettingsBtn" onclick="saveSettings()">Save settings</button>
      </div>
      <div class="strategies" id="strategies"></div>
      <div class="sync-block">
        <h2 style="font-size:15px;margin:0 0 4px">Credit sync interval</h2>
        <div class="meta">Minimum age before a key is eligible for soft <code>/usage</code> sync. Pool sync is one-by-one with gaps. Success calls deduct local credits (response cost, else defaults below).</div>
        <div class="chips" id="syncIntervalChips"></div>
      </div>
      <div class="sync-block">
        <h2 style="font-size:15px;margin:0 0 4px">Failure &amp; costs</h2>
        <div class="meta">Network/auth failures are counted separately from quota exhaustion. Deprecated keys are probed hourly; exhausted keys are probed near monthly reset (UTC 1st).</div>
        <div class="field-grid">
          <div class="field"><label>Max network failures</label><input id="maxFailures" type="number" min="1" max="100" /></div>
          <div class="field"><label>Quota probe lead (sec)</label><input id="quotaLead" type="number" min="0" /></div>
          <div class="field"><label>Cost search</label><input id="costSearch" type="number" min="0" /></div>
          <div class="field"><label>Cost extract</label><input id="costExtract" type="number" min="0" /></div>
          <div class="field"><label>Cost crawl</label><input id="costCrawl" type="number" min="0" /></div>
          <div class="field"><label>Cost map</label><input id="costMap" type="number" min="0" /></div>
          <div class="field"><label>Cost research</label><input id="costResearch" type="number" min="0" /></div>
        </div>
      </div>
      <div class="toolbar">
        <button class="ghost" onclick="resetCounters()">Reset request counters</button>
      </div>
      <div class="msg" id="settingsMsg"></div>
    </div>

    <div class="card">
      <div class="section-head">
        <h2>Add key</h2>
      </div>
      <form class="row" onsubmit="addKey(); return false;">
        <input id="keyInput" type="text" placeholder="tvly-..." autocomplete="off" spellcheck="false" />
        <input id="noteInput" type="text" placeholder="Note (optional)" autocomplete="off" spellcheck="false" />
        <button type="submit">Add</button>
      </form>
      <div class="msg" id="addMsg"></div>
    </div>

    <div class="card">
      <div class="section-head">
        <h2>Pool</h2>
        <div class="row">
          <button class="ghost" id="refreshBtn" onclick="loadKeys(false)">Refresh</button>
          <button class="soft" id="syncBtn" onclick="syncUsage(false)">Sync usage</button>
          <button class="ghost" id="forceSyncBtn" onclick="syncUsage(true)">Force sync</button>
        </div>
      </div>
      <div class="keys" id="keys"></div>
      <div class="empty" id="empty" style="display:none">No keys yet.</div>
      <div class="msg" id="listMsg"></div>
    </div>
  </div>
</div>

<script>
const ADMIN_STORAGE = "tavilyProxyAdminKey";
const STRATEGY_META = {
  most_remaining: {
    title: "Most remaining",
    desc: "Prefer higher local remaining credits. Best now that success deducts usage."
  },
  least_requests: {
    title: "Least requests",
    desc: "Fewest proxy picks first; ties break on remaining credits."
  },
  round_robin: {
    title: "Round robin",
    desc: "Rotate healthy keys in order (skips flaky keys with open failures)."
  },
  lru: {
    title: "LRU",
    desc: "Least recently used; ties prefer more remaining / fewer failures."
  }
};

var latestKeys = [];
var currentStrategy = "most_remaining";
var selectedStrategy = "most_remaining";
var selectedSyncInterval = 86400;
var syncIntervalPresets = [900, 1800, 3600, 10800, 21600, 43200, 86400];

function formatInterval(secs) {
  if (secs < 3600) return Math.round(secs / 60) + "m";
  if (secs < 86400) return Math.round(secs / 3600) + "h";
  return Math.round(secs / 86400) + "d";
}

function timeAgo(secs) {
  if (!secs) return "-";
  var diff = Math.floor(Date.now() / 1000) - secs;
  if (diff < 60) return diff + "s ago";
  if (diff < 3600) return Math.floor(diff / 60) + "m ago";
  if (diff < 86400) return Math.floor(diff / 3600) + "h ago";
  return Math.floor(diff / 86400) + "d ago";
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function adminSecret() {
  return (localStorage.getItem(ADMIN_STORAGE) || "").trim();
}

function api(path, options) {
  var secret = adminSecret();
  var headers = Object.assign({}, (options && options.headers) || {});
  if (secret) {
    headers["x-admin-key"] = secret;
    headers["Authorization"] = "Bearer " + secret;
  }
  if (options && options.body) headers["Content-Type"] = "application/json";
  return fetch(path, Object.assign({}, options, { headers: headers }));
}

async function handle(res) {
  if (res.status === 401 || res.status === 503) {
    localStorage.removeItem(ADMIN_STORAGE);
    showLogin();
    setMsg("loginMsg", res.status === 503 ? "Unavailable" : "Invalid credentials", true);
    throw new Error("unauthorized");
  }
  var data = await res.json().catch(function () { return {}; });
  if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
  return data;
}

function setMsg(id, text, isErr) {
  var el = document.getElementById(id);
  el.textContent = text || "";
  el.className = "msg " + (isErr ? "err" : "ok");
}

function showLogin() {
  document.getElementById("loginView").style.display = "";
  document.getElementById("appView").style.display = "none";
}

function showApp() {
  document.getElementById("loginView").style.display = "none";
  document.getElementById("appView").style.display = "";
}

function setLoginBusy(busy) {
  var btn = document.getElementById("loginBtn");
  var input = document.getElementById("authInput");
  if (btn) {
    btn.disabled = !!busy;
    btn.textContent = busy ? "..." : "Sign in";
  }
  if (input) input.disabled = !!busy;
}

function login() {
  var value = document.getElementById("authInput").value.trim();
  if (!value) {
    setMsg("loginMsg", "Enter password", true);
    return;
  }
  localStorage.setItem(ADMIN_STORAGE, value);
  setLoginBusy(true);
  setMsg("loginMsg", "");
  api("/api/auth", { method: "POST", body: "{}" })
    .then(handle)
    .then(function () {
      showApp();
      return loadKeys(false);
    })
    .catch(function (e) {
      if (e.message !== "unauthorized") setMsg("loginMsg", e.message || "Sign in failed", true);
    })
    .finally(function () { setLoginBusy(false); });
}

function logout() {
  localStorage.removeItem(ADMIN_STORAGE);
  latestKeys = [];
  showLogin();
  document.getElementById("authInput").value = "";
  setMsg("loginMsg", "", false);
}

function init() {
  renderStrategies();
  if (adminSecret()) {
    setLoginBusy(true);
    api("/api/auth", { method: "GET" })
      .then(handle)
      .then(function () {
        showApp();
        return loadKeys(false);
      })
      .catch(function () {})
      .finally(function () { setLoginBusy(false); });
  }
}

function statusBadge(key) {
  if (key.status === "deprecated") {
    return '<span class="badge deprecated">deprecated</span>';
  }
  if (key.status === "active" && key.cooldownUntil > Math.floor(Date.now() / 1000)) {
    return '<span class="badge cooling">cooling</span>';
  }
  return '<span class="badge ' + key.status + '">' + key.status + "</span>";
}

function formatReset(secs) {
  if (!secs) return "-";
  try {
    return new Date(secs * 1000).toISOString().slice(0, 10) + " UTC";
  } catch (e) {
    return "-";
  }
}

function creditBlock(key) {
  var limit = Number(key.creditLimit) || 0;
  var remaining = Number(key.creditRemaining) || 0;
  var usage = Number(key.creditUsage);
  if (!Number.isFinite(usage)) usage = Math.max(0, limit - remaining);
  var pct = limit > 0 ? Math.max(0, Math.min(100, Math.round((remaining / limit) * 100))) : 100;
  var barClass = "bar";
  if (limit > 0 && remaining <= 0) barClass += " empty";
  else if (pct <= 15) barClass += " low";
  var plan = key.planName ? escapeHtml(key.planName) : "plan";
  return (
    '<div class="meta"><strong>' + remaining + " / " + (limit || "inf") +
    "</strong> · " + plan + "</div>" +
    '<div class="' + barClass + '"><i style="width:' + pct + '%"></i></div>' +
    '<div class="meta">used ' + usage +
    " · S/E/C/M/R " +
    (key.searchUsage || 0) + "/" +
    (key.extractUsage || 0) + "/" +
    (key.crawlUsage || 0) + "/" +
    (key.mapUsage || 0) + "/" +
    (key.researchUsage || 0) +
    "</div>"
  );
}

function renderStats(keys) {
  var total = keys.length;
  var now = Math.floor(Date.now() / 1000);
  var active = keys.filter(function (k) {
    return k.status === "active" && !(k.cooldownUntil > now);
  }).length;
  var remaining = keys.reduce(function (sum, k) { return sum + (Number(k.creditRemaining) || 0); }, 0);
  var requests = keys.reduce(function (sum, k) { return sum + (Number(k.requestCount) || 0); }, 0);
  var deprecated = keys.filter(function (k) { return k.status === "deprecated"; }).length;
  var exhausted = keys.filter(function (k) { return k.status === "exhausted"; }).length;
  document.getElementById("stats").innerHTML =
    '<div class="stat"><div class="k">Keys</div><div class="v">' + total + '</div><div class="h">dep ' + deprecated + ' · exh ' + exhausted + '</div></div>' +
    '<div class="stat"><div class="k">Healthy</div><div class="v">' + active + '</div><div class="h">ready</div></div>' +
    '<div class="stat"><div class="k">Remaining</div><div class="v">' + remaining + '</div><div class="h">credits</div></div>' +
    '<div class="stat"><div class="k">Requests</div><div class="v">' + requests + '</div><div class="h">proxy picks</div></div>';
}

function renderStrategies() {
  var root = document.getElementById("strategies");
  var order = ["most_remaining", "least_requests", "round_robin", "lru"];
  root.innerHTML = "";
  order.forEach(function (id) {
    var meta = STRATEGY_META[id];
    var el = document.createElement("div");
    el.className = "strategy" + (selectedStrategy === id ? " active" : "");
    el.innerHTML =
      '<div class="title">' + meta.title + "</div>" +
      '<div class="desc">' + meta.desc + "</div>";
    el.onclick = function () { selectStrategy(id); };
    root.appendChild(el);
  });
}

function selectStrategy(id) {
  selectedStrategy = id;
  renderStrategies();
}

function renderKeys(keys) {
  latestKeys = keys || [];
  renderStats(latestKeys);
  var root = document.getElementById("keys");
  var empty = document.getElementById("empty");
  root.innerHTML = "";
  if (!latestKeys.length) {
    empty.style.display = "";
    return;
  }
  empty.style.display = "none";

  latestKeys.forEach(function (k) {
    var el = document.createElement("div");
    el.className = "key";
    el.innerHTML =
      "<div>" +
        '<div class="key-top"><code>' + escapeHtml(k.mask) + "</code>" + statusBadge(k) + "</div>" +
        '<div class="meta">' + (k.note ? escapeHtml(k.note) : "No note") +
        " · added " + timeAgo(k.addedAt) + "</div>" +
      "</div>" +
      "<div>" + creditBlock(k) +
        '<div class="meta" style="margin-top:6px">picks ' + (k.requestCount || 0) +
        " · net fails " + (k.consecutiveNetworkFailures || 0) +
        " · err " + escapeHtml(k.lastErrorType || "none") +
        (k.quotaResetAt ? " · reset " + formatReset(k.quotaResetAt) : "") +
        " · last used " + timeAgo(k.lastUsedAt) +
        " · synced " + timeAgo(k.creditSyncedAt) + "</div>" +
      "</div>" +
      '<div class="actions"></div>';

    var actions = el.querySelector(".actions");
    var usageBtn = document.createElement("button");
    usageBtn.className = "ghost";
    usageBtn.textContent = "Usage";
    usageBtn.onclick = function () { syncOne(k.apiKey, usageBtn); };
    actions.appendChild(usageBtn);
    if (k.status === "deprecated" || k.status === "exhausted") {
      var reactBtn = document.createElement("button");
      reactBtn.className = "soft";
      reactBtn.textContent = "Enable";
      reactBtn.onclick = function () { reactivate(k.apiKey, reactBtn); };
      actions.appendChild(reactBtn);
    }
    var delBtn = document.createElement("button");
    delBtn.className = "danger";
    delBtn.textContent = "Delete";
    delBtn.onclick = function () { deleteKey(k.apiKey); };
    actions.appendChild(delBtn);
    root.appendChild(el);
  });
}

function renderSyncIntervalChips() {
  var root = document.getElementById("syncIntervalChips");
  if (!root) return;
  root.innerHTML = "";
  syncIntervalPresets.forEach(function (secs) {
    var el = document.createElement("button");
    el.type = "button";
    el.className = "chip" + (selectedSyncInterval === secs ? " active" : "");
    el.textContent = formatInterval(secs);
    el.onclick = function () {
      selectedSyncInterval = secs;
      renderSyncIntervalChips();
    };
    root.appendChild(el);
  });
}

function setInputValue(id, value) {
  var el = document.getElementById(id);
  if (el) el.value = String(value);
}

function numInput(id, fallback) {
  var el = document.getElementById(id);
  var n = el ? Number(el.value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function applySettings(settings, presets) {
  if (!settings) return;
  if (Array.isArray(presets) && presets.length) {
    syncIntervalPresets = presets.slice();
  }
  if (settings.strategy) {
    currentStrategy = settings.strategy;
    selectedStrategy = settings.strategy;
  }
  if (Number.isFinite(settings.usageSyncIntervalSecs)) {
    selectedSyncInterval = Number(settings.usageSyncIntervalSecs);
    if (syncIntervalPresets.indexOf(selectedSyncInterval) < 0) {
      syncIntervalPresets = syncIntervalPresets.concat([selectedSyncInterval]).sort(function (a, b) { return a - b; });
    }
  }
  setInputValue("maxFailures", settings.maxNetworkFailures != null ? settings.maxNetworkFailures : 5);
  setInputValue("quotaLead", settings.quotaProbeLeadSecs != null ? settings.quotaProbeLeadSecs : 3600);
  setInputValue("costSearch", settings.costSearch != null ? settings.costSearch : 1);
  setInputValue("costExtract", settings.costExtract != null ? settings.costExtract : 1);
  setInputValue("costCrawl", settings.costCrawl != null ? settings.costCrawl : 1);
  setInputValue("costMap", settings.costMap != null ? settings.costMap : 1);
  setInputValue("costResearch", settings.costResearch != null ? settings.costResearch : 15);
  renderStrategies();
  renderSyncIntervalChips();
}

function settingsPayload(extra) {
  var body = {
    strategy: selectedStrategy,
    usageSyncIntervalSecs: selectedSyncInterval,
    maxNetworkFailures: numInput("maxFailures", 5),
    quotaProbeLeadSecs: numInput("quotaLead", 3600),
    costSearch: numInput("costSearch", 1),
    costExtract: numInput("costExtract", 1),
    costCrawl: numInput("costCrawl", 1),
    costMap: numInput("costMap", 1),
    costResearch: numInput("costResearch", 15)
  };
  if (extra) {
    Object.keys(extra).forEach(function (k) { body[k] = extra[k]; });
  }
  return body;
}

function saveSettings() {
  var btn = document.getElementById("saveSettingsBtn");
  btn.disabled = true;
  setMsg("settingsMsg", "Saving...");
  api("/api/settings", {
    method: "PUT",
    body: JSON.stringify(settingsPayload())
  })
    .then(handle)
    .then(function (data) {
      applySettings(data.settings, data.usageSyncIntervalPresets);
      if (data.keys) renderKeys(data.keys);
      setMsg("settingsMsg", "Saved: " + selectedStrategy + " · sync ≥ " + formatInterval(selectedSyncInterval));
    })
    .catch(function (e) { setMsg("settingsMsg", e.message, true); })
    .finally(function () { btn.disabled = false; });
}

function resetCounters() {
  if (!confirm("Reset proxy request counters for all keys?")) return;
  setMsg("settingsMsg", "Resetting...");
  api("/api/settings", {
    method: "PUT",
    body: JSON.stringify(settingsPayload({ resetCounters: true }))
  })
    .then(handle)
    .then(function (data) {
      applySettings(data.settings, data.usageSyncIntervalPresets);
      renderKeys(data.keys || []);
      setMsg("settingsMsg", "Counters reset");
    })
    .catch(function (e) { setMsg("settingsMsg", e.message, true); });
}

function reactivate(apiKey, btn) {
  btn.disabled = true;
  api("/api/keys/reactivate", { method: "POST", body: JSON.stringify({ apiKey: apiKey }) })
    .then(handle)
    .then(function (data) {
      renderKeys(data.keys || []);
      setMsg("listMsg", "Key enabled");
    })
    .catch(function (e) { setMsg("listMsg", e.message, true); })
    .finally(function () { btn.disabled = false; });
}

function addKey() {
  var value = document.getElementById("keyInput").value.trim();
  if (!value) { setMsg("addMsg", "Enter a key", true); return; }
  var note = document.getElementById("noteInput").value.trim();
  setMsg("addMsg", "Adding...");
  api("/api/keys", { method: "POST", body: JSON.stringify({ apiKey: value, note: note }) })
    .then(handle)
    .then(function () {
      document.getElementById("keyInput").value = "";
      document.getElementById("noteInput").value = "";
      setMsg("addMsg", "Added");
      return loadKeys(false);
    })
    .catch(function (e) { setMsg("addMsg", e.message, true); });
}

function deleteKey(apiKey) {
  if (!confirm("Delete this key?")) return;
  api("/api/keys", { method: "DELETE", body: JSON.stringify({ apiKey: apiKey }) })
    .then(handle)
    .then(function () { return loadKeys(false); })
    .catch(function (e) { setMsg("listMsg", e.message, true); });
}

function syncUsage(force) {
  var syncBtn = document.getElementById("syncBtn");
  var forceBtn = document.getElementById("forceSyncBtn");
  if (syncBtn) syncBtn.disabled = true;
  if (forceBtn) forceBtn.disabled = true;
  setMsg("listMsg", force ? "Force syncing..." : "Syncing stale keys...");
  api("/api/keys/sync", {
    method: "POST",
    body: JSON.stringify({ force: !!force })
  })
    .then(handle)
    .then(function (data) {
      if (data.settings) applySettings(data.settings);
      renderKeys(data.keys || []);
      setMsg(
        "listMsg",
        "Synced " + (data.synced || 0) +
          ", skipped " + (data.skipped || 0) +
          " (interval ≥ " + formatInterval(selectedSyncInterval) + ")"
      );
    })
    .catch(function (e) { setMsg("listMsg", e.message, true); })
    .finally(function () {
      if (syncBtn) syncBtn.disabled = false;
      if (forceBtn) forceBtn.disabled = false;
    });
}

function syncOne(apiKey, btn) {
  btn.disabled = true;
  setMsg("listMsg", "Syncing...");
  api("/api/keys/sync", { method: "POST", body: JSON.stringify({ apiKey: apiKey, force: true }) })
    .then(handle)
    .then(function (data) {
      if (data.settings) applySettings(data.settings);
      renderKeys(data.keys || []);
      var left = data.key ? (data.key.creditRemaining + " / " + data.key.creditLimit) : "";
      setMsg("listMsg", "Updated " + left);
    })
    .catch(function (e) { setMsg("listMsg", e.message, true); })
    .finally(function () { btn.disabled = false; });
}

function loadKeys(forceRefresh) {
  var path = forceRefresh ? "/api/keys?refresh=1" : "/api/keys";
  var btn = document.getElementById("refreshBtn");
  if (btn) btn.disabled = true;
  return api(path)
    .then(handle)
    .then(function (data) {
      showApp();
      applySettings(data.settings, data.usageSyncIntervalPresets);
      renderKeys(data.keys || []);
      setMsg("listMsg", "");
    })
    .catch(function (e) {
      if (e.message !== "unauthorized") setMsg("listMsg", e.message, true);
    })
    .finally(function () { if (btn) btn.disabled = false; });
}

init();
</script>
</body>
</html>`;

export const ADMIN_HTML = HTML;
