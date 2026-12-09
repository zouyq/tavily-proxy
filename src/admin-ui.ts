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
    --mono: "IBM Plex M ono", ui-monospace, monospace;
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
  button.ghost { background: #fff; color: var(--text); border: 1px solid var(--line); }
  button.ghost:hover { background: #f8fafc; border-color: #cbd5e1; }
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
    border: 1px solid #cbd5e1; background: #fff; color: var(--text); border-radius: 999px;
    padding: 6px 12px; font-size: 13px; font-weight: 700; cursor: pointer;
  }
  .chip:hover { border-color: var(--accent); background: #f8fafc; }
  .chip.active {
    border-color: var(--accent); background: var(--accent); color: #fff;
  }
  .chip.active:hover { background: var(--accent-2); border-color: var(--accent-2); color: #fff; }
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
  textarea {
    width: 100%; min-height: 96px; border: 1px solid var(--line); border-radius: 12px;
    padding: 12px 13px; font: inherit; font-family: var(--mono); font-size: 12px;
    background: #f8fafc; color: var(--text); resize: vertical;
  }
  textarea:focus { outline: 2px solid rgba(15,118,110,.18); border-color: var(--accent); }
  .add-form { display: grid; gap: 10px; }
  .add-form .row { margin: 0; }
  .charts { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 12px; }
  .chart-card {
    border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; background: #f8fafc;
  }
  .chart-card-wide { grid-column: 1 / -1; }
  .chart-card h3 { margin: 0 0 4px; font-size: 14px; }
  .chart-card .meta { margin-bottom: 8px; }
  .chart-wrap { position: relative; height: 220px; }
  .geo-map {
    height: 340px; border-radius: 12px; border: 1px solid var(--line);
    background: #e8eef5; z-index: 0;
  }
  .geo-map .leaflet-container { font: inherit; border-radius: 12px; }
  .geo-legend {
    display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px;
    font-size: 12px; color: var(--muted);
  }
  .geo-legend span {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 4px 8px; border-radius: 999px; background: #fff; border: 1px solid var(--line);
  }
  .geo-legend i {
    width: 8px; height: 8px; border-radius: 50%; background: var(--accent); display: inline-block;
  }
  .geo-empty {
    height: 340px; display: grid; place-items: center; color: var(--muted);
    border-radius: 12px; border: 1px dashed var(--line); background: #f1f5f9;
  }
  .lang-bar { display: flex; justify-content: flex-end; margin-bottom: 10px; }
  .lang-switch {
    display: inline-flex; border: 1px solid var(--line); border-radius: 999px;
    overflow: hidden; background: #fff;
  }
  .lang-switch button {
    border: 0; border-radius: 0; background: transparent; color: var(--text);
    padding: 6px 12px; font-size: 12px; font-weight: 700;
  }
  .lang-switch button:hover { background: #f8fafc; }
  .lang-switch button.active { background: var(--accent); color: #fff; }
  .collapse-toggle { cursor: pointer; user-select: none; }
  .collapse-toggle .chevron {
    color: var(--muted); font-size: 12px; transition: transform .18s ease;
    display: inline-block;
  }
  .collapse-toggle.open .chevron { transform: rotate(180deg); }
  .collapse-body { display: none; }
  .collapse-body.open { display: block; }
  .tabs {
    display: flex; gap: 4px; margin-bottom: 14px; padding: 4px;
    border: 1px solid var(--line); border-radius: 14px; background: var(--surface);
    box-shadow: var(--shadow);
  }
  .tab {
    flex: 1; border: 0; border-radius: 10px; background: transparent;
    color: var(--muted); padding: 10px 12px; font: inherit; font-weight: 700; cursor: pointer;
  }
  .tab:hover { background: #f8fafc; color: var(--text); }
  .tab.active { background: var(--accent); color: #fff; }
  .tab.active:hover { background: var(--accent-2); color: #fff; }
  .tab-panel { display: none; }
  .tab-panel.active { display: block; }
  @media (max-width: 900px) {
    .stats { grid-template-columns: repeat(2, minmax(0,1fr)); }
    .strategies { grid-template-columns: 1fr; }
    .key { grid-template-columns: 1fr; }
    .actions { justify-content: flex-start; }
    .field-grid { grid-template-columns: 1fr 1fr; }
    .charts { grid-template-columns: 1fr; }
    .geo-map, .geo-empty { height: 280px; }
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
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>${CSS}</style>
</head>
<body>
<div class="shell">
  <div class="lang-bar">
    <div class="lang-switch" role="group" aria-label="Language">
      <button type="button" class="lang-btn" data-lang="en" onclick="setLang('en')">EN</button>
      <button type="button" class="lang-btn" data-lang="zh" onclick="setLang('zh')">中文</button>
    </div>
  </div>

  <div id="loginView">
    <div class="card login-card">
      <h1 data-i18n="console">Console</h1>
      <form class="row" onsubmit="login(); return false;">
        <input id="authInput" type="password" data-i18n-placeholder="password" placeholder="Password" autocomplete="current-password" />
        <button type="submit" id="loginBtn" data-i18n="sign_in">Sign in</button>
      </form>
      <div class="msg" id="loginMsg"></div>
    </div>
  </div>

  <div id="appView" style="display:none">
    <div class="top">
      <div>
        <div class="eyebrow" data-i18n="console">Console</div>
        <h1 data-i18n="key_pool">Key pool</h1>
      </div>
      <button class="ghost" onclick="logout()" data-i18n="sign_out">Sign out</button>
    </div>

    <div class="stats" id="stats"></div>

    <div class="tabs" role="tablist" aria-label="Console sections">
      <button type="button" class="tab active" data-tab="pool" onclick="setTab('pool')" data-i18n="tab_pool">Pool</button>
      <button type="button" class="tab" data-tab="analytics" onclick="setTab('analytics')" data-i18n="tab_analytics">Analytics</button>
      <button type="button" class="tab" data-tab="settings" onclick="setTab('settings')" data-i18n="tab_settings">Settings</button>
    </div>

    <div class="tab-panel active" id="tab-pool">
      <div class="card">
        <div class="section-head">
          <div>
            <h2 data-i18n="add_keys">Add keys</h2>
            <div class="meta" style="margin-top:4px" data-i18n="add_keys_desc">One per line, comma/semicolon, or JSON array ["tvly-...","tvly-..."].</div>
          </div>
        </div>
        <form class="add-form" onsubmit="addKey(); return false;">
          <textarea id="keyInput" data-i18n-placeholder="key_placeholder" placeholder="tvly-...&#10;tvly-..." autocomplete="off" spellcheck="false"></textarea>
          <div class="row">
            <input id="noteInput" type="text" data-i18n-placeholder="note_placeholder" placeholder="Note (optional, applied to all)" autocomplete="off" spellcheck="false" />
            <button type="submit" data-i18n="add">Add</button>
          </div>
        </form>
        <div class="msg" id="addMsg"></div>
      </div>

      <div class="card">
        <div class="section-head">
          <h2 data-i18n="pool">Pool</h2>
          <div class="row">
            <button class="ghost" id="refreshBtn" onclick="loadKeys(false)" data-i18n="refresh">Refresh</button>
            <button class="soft" id="syncBtn" onclick="syncUsage(false)" data-i18n="sync_usage">Sync usage</button>
            <button class="ghost" id="forceSyncBtn" onclick="syncUsage(true)" data-i18n="force_sync">Force sync</button>
          </div>
        </div>
        <div class="keys" id="keys"></div>
        <div class="empty" id="empty" style="display:none" data-i18n="no_keys">No keys yet.</div>
        <div class="msg" id="listMsg"></div>
      </div>
    </div>

    <div class="tab-panel" id="tab-analytics">
      <div class="card">
        <div class="section-head">
          <div>
            <h2 data-i18n="analytics">Analytics</h2>
            <div class="meta" style="margin-top:4px" data-i18n="analytics_desc">Pool charts and call location map.</div>
          </div>
        </div>
        <div class="charts">
          <div class="chart-card">
            <h3 data-i18n="chart_ext_credits">External · credits</h3>
            <div class="meta" data-i18n="chart_ext_credits_desc">Pool used vs remaining (proxy-facing aggregate)</div>
            <div class="chart-wrap"><canvas id="chartExtCredits"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_ext_endpoints">External · endpoints</h3>
            <div class="meta" data-i18n="chart_ext_endpoints_desc">Local S/E/C/M/R credit usage</div>
            <div class="chart-wrap"><canvas id="chartExtEndpoints"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_status">Upstream · status</h3>
            <div class="meta" data-i18n="chart_up_status_desc">Key status distribution</div>
            <div class="chart-wrap"><canvas id="chartUpStatus"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_fails">Upstream · failures</h3>
            <div class="meta" data-i18n="chart_up_fails_desc">Consecutive network failure buckets</div>
            <div class="chart-wrap"><canvas id="chartUpFails"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_remaining">Upstream · remaining</h3>
            <div class="meta" data-i18n="chart_up_remaining_desc">Credits left per key</div>
            <div class="chart-wrap"><canvas id="chartUpRemaining"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_picks">Upstream · picks</h3>
            <div class="meta" data-i18n="chart_up_picks_desc">Proxy pick count per key</div>
            <div class="chart-wrap"><canvas id="chartUpPicks"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_endpoint">Upstream · last endpoint</h3>
            <div class="meta" data-i18n="chart_up_endpoint_desc">Distribution of last call endpoint</div>
            <div class="chart-wrap"><canvas id="chartUpEndpoint"></canvas></div>
          </div>
          <div class="chart-card">
            <h3 data-i18n="chart_up_status_result">Upstream · last result</h3>
            <div class="meta" data-i18n="chart_up_status_result_desc">Outcome of each key's last call (ok / quota / 429 / auth / error)</div>
            <div class="chart-wrap"><canvas id="chartUpLastStatus"></canvas></div>
          </div>
          <div class="chart-card chart-card-wide">
            <h3 data-i18n="chart_up_geo">Upstream · call locations</h3>
            <div class="meta" data-i18n="chart_up_geo_desc">Client edge country / colo of each key's last call</div>
            <div id="geoMap" class="geo-map"></div>
            <div class="geo-legend" id="geoLegend"></div>
          </div>
        </div>
      </div>
    </div>

    <div class="tab-panel" id="tab-settings">
      <div class="card">
        <div class="section-head">
          <div>
            <h2 data-i18n="load_balancing">Load balancing</h2>
            <div class="meta" style="margin-top:4px" data-i18n="load_balancing_desc">Choose how healthy keys are selected for each request.</div>
          </div>
          <button class="soft" id="saveSettingsBtn" onclick="saveSettings()" data-i18n="save_settings">Save settings</button>
        </div>
        <div class="strategies" id="strategies"></div>
        <div class="sync-block">
          <h2 style="font-size:15px;margin:0 0 4px" data-i18n="sync_interval">Credit sync interval</h2>
          <div class="meta" data-i18n="sync_interval_desc">Minimum age before a key is eligible for soft /usage sync. Pool sync is one-by-one with gaps. Success calls deduct local credits (response cost, else defaults below).</div>
          <div class="chips" id="syncIntervalChips"></div>
        </div>
        <div class="sync-block">
          <h2 style="font-size:15px;margin:0 0 4px" data-i18n="failure_costs">Failure &amp; costs</h2>
          <div class="meta" data-i18n="failure_costs_desc">Network/auth failures are counted separately from quota exhaustion. Deprecated keys are probed hourly; exhausted keys are probed near monthly reset (UTC 1st).</div>
          <div class="field-grid">
            <div class="field"><label data-i18n="rate_limit">Rate limit / min</label><input id="rateLimitPerMin" type="number" min="0" placeholder="120" /><div class="meta" id="rateLimitHint" style="margin-top:2px"></div></div>
            <div class="field"><label data-i18n="max_failures">Max network failures</label><input id="maxFailures" type="number" min="1" max="100" /></div>
            <div class="field"><label data-i18n="quota_lead">Quota probe lead (sec)</label><input id="quotaLead" type="number" min="0" /></div>
            <div class="field"><label data-i18n="cost_search">Cost search</label><input id="costSearch" type="number" min="0" /></div>
            <div class="field"><label data-i18n="cost_extract">Cost extract</label><input id="costExtract" type="number" min="0" /></div>
            <div class="field"><label data-i18n="cost_crawl">Cost crawl</label><input id="costCrawl" type="number" min="0" /></div>
            <div class="field"><label data-i18n="cost_map">Cost map</label><input id="costMap" type="number" min="0" /></div>
            <div class="field"><label data-i18n="cost_research">Cost research</label><input id="costResearch" type="number" min="0" /></div>
          </div>
        </div>
        <div class="toolbar">
          <button class="ghost" onclick="resetCounters()" data-i18n="reset_counters">Reset request counters</button>
        </div>
        <div class="msg" id="settingsMsg"></div>
      </div>
    </div>
  </div>
</div>

<script>
const ADMIN_STORAGE = "tavilyProxyAdminKey";
const LANG_STORAGE = "tavilyProxyLang";
const STRATEGY_IDS = ["most_remaining", "least_requests", "round_robin", "lru"];

var I18N = {
  en: {
    console: "Console",
    key_pool: "Key pool",
    sign_in: "Sign in",
    sign_out: "Sign out",
    password: "Password",
    analytics: "Analytics",
    analytics_desc: "Pool charts and call location map.",
    tab_pool: "Pool",
    tab_analytics: "Analytics",
    tab_settings: "Settings",
    chart_ext_credits: "External · credits",
    chart_ext_credits_desc: "Pool used vs remaining (proxy-facing aggregate)",
    chart_ext_endpoints: "External · endpoints",
    chart_ext_endpoints_desc: "Local S/E/C/M/R credit usage",
    chart_up_status: "Upstream · status",
    chart_up_status_desc: "Key status distribution",
    chart_up_fails: "Upstream · failures",
    chart_up_fails_desc: "Consecutive network failure buckets",
    chart_up_remaining: "Upstream · remaining",
    chart_up_remaining_desc: "Credits left per key",
    chart_up_picks: "Upstream · picks",
    chart_up_picks_desc: "Proxy pick count per key",
    chart_up_endpoint: "Upstream · last endpoint",
    chart_up_endpoint_desc: "Distribution of last call endpoint",
    chart_up_status_result: "Upstream · last result",
    chart_up_status_result_desc: "Outcome of each key's last call (ok / quota / 429 / auth / error)",
    chart_up_geo: "Upstream · call locations",
    chart_up_geo_desc: "Client edge country / colo of each key's last call",
    load_balancing: "Load balancing",
    load_balancing_desc: "Choose how healthy keys are selected for each request.",
    save_settings: "Save settings",
    sync_interval: "Credit sync interval",
    sync_interval_desc: "Minimum age before a key is eligible for soft /usage sync. Pool sync is one-by-one with gaps. Success calls deduct local credits (response cost, else defaults below).",
    failure_costs: "Failure & costs",
    failure_costs_desc: "Network/auth failures are counted separately from quota exhaustion. Deprecated keys are probed hourly; exhausted keys are probed near monthly reset (UTC 1st).",
    max_failures: "Max network failures",
    quota_lead: "Quota probe lead (sec)",
    cost_search: "Cost search",
    cost_extract: "Cost extract",
    cost_crawl: "Cost crawl",
    cost_map: "Cost map",
    cost_research: "Cost research",
    reset_counters: "Reset request counters",
    rate_limit: "Rate limit / min (0 = off, blank = default)",
    rl_hint_default: "Effective: default 120/min per isolate (blank uses it; env RATE_LIMIT_PER_MIN overrides)",
    rl_hint_off: "Unlimited (0 \u2014 rate limiting off)",
    rl_hint_value: "Effective: {n} req/min per isolate",
    add_keys: "Add keys",
    add_keys_desc: "One per line, comma/semicolon, or JSON array [\\"tvly-...\\",\\"tvly-...\\"].",
    key_placeholder: "tvly-...\\ntvly-...",
    note_placeholder: "Note (optional, applied to all)",
    add: "Add",
    pool: "Pool",
    refresh: "Refresh",
    sync_usage: "Sync usage",
    force_sync: "Force sync",
    no_keys: "No keys yet.",
    unavailable: "Unavailable",
    invalid_credentials: "Invalid credentials",
    enter_password: "Enter password",
    sign_in_failed: "Sign in failed",
    stat_keys: "Keys",
    stat_healthy: "Healthy",
    stat_remaining: "Remaining",
    stat_requests: "Requests",
    stat_dep_exh: "dep {d} · exh {e}",
    stat_ready: "ready",
    stat_credits: "credits",
    stat_picks: "proxy picks",
    strategy_most_remaining_title: "Most remaining",
    strategy_most_remaining_desc: "Prefer higher local remaining credits. Best now that success deducts usage.",
    strategy_least_requests_title: "Least requests",
    strategy_least_requests_desc: "Fewest proxy picks first; ties break on remaining credits.",
    strategy_round_robin_title: "Round robin",
    strategy_round_robin_desc: "Rotate healthy keys in order (skips flaky keys with open failures).",
    strategy_lru_title: "LRU",
    strategy_lru_desc: "Least recently used; ties prefer more remaining / fewer failures.",
    no_note: "No note",
    added: "added",
    picks: "picks",
    net_fails: "net fails",
    err: "err",
    reset: "reset",
    last_used: "last used",
    synced: "synced",
    last_call: "last call",
    usage: "Usage",
    enable: "Enable",
    delete: "Delete",
    used: "used",
    plan: "plan",
    map_unavailable: "Map library unavailable",
    map_empty: "No call location data yet",
    saving: "Saving...",
    saved: "Saved: {s} · sync ≥ {i}",
    resetting: "Resetting...",
    counters_reset: "Counters reset",
    confirm_reset: "Reset proxy request counters for all keys?",
    key_enabled: "Key enabled",
    enter_keys: "Enter one or more keys",
    adding: "Adding {n}...",
    added_n: "Added {n}",
    skipped_n: ", skipped {n}",
    confirm_delete: "Delete this key?",
    force_syncing: "Force syncing...",
    syncing_stale: "Syncing stale keys...",
    synced_summary: "Synced {s}, skipped {k} (interval ≥ {i})",
    syncing: "Syncing...",
    updated: "Updated {v}",
    chart_used: "Used",
    chart_remaining: "Remaining",
    chart_credits: "credits",
    chart_fails_0: "0 fails",
    chart_fails_12: "1-2",
    chart_fails_3: "3+",
    ago_s: "{n}s ago",
    ago_m: "{n}m ago",
    ago_h: "{n}h ago",
    ago_d: "{n}d ago",
    none: "none",
    key_singular: "key",
    key_plural: "keys"
  },
  zh: {
    console: "控制台",
    key_pool: "Key 池",
    sign_in: "登录",
    sign_out: "退出",
    password: "密码",
    analytics: "统计分析",
    analytics_desc: "池图表与调用位置地图。",
    tab_pool: "Key 池",
    tab_analytics: "统计分析",
    tab_settings: "设置",
    chart_ext_credits: "对外 · 额度",
    chart_ext_credits_desc: "代理对外的已用 / 剩余额度汇总",
    chart_ext_endpoints: "对外 · 接口",
    chart_ext_endpoints_desc: "本地 S/E/C/M/R 额度消耗",
    chart_up_status: "上游 · 状态",
    chart_up_status_desc: "Key 状态分布",
    chart_up_fails: "上游 · 失败",
    chart_up_fails_desc: "连续网络失败次数分桶",
    chart_up_remaining: "上游 · 剩余",
    chart_up_remaining_desc: "各 Key 剩余额度",
    chart_up_picks: "上游 · 选用",
    chart_up_picks_desc: "各 Key 被代理选用次数",
    chart_up_endpoint: "上游 · 最近接口",
    chart_up_endpoint_desc: "最近一次调用的接口分布",
    chart_up_status_result: "上游 · 最近结果",
    chart_up_status_result_desc: "各 Key 最近一次调用结果（成功 / 额度 / 429 / 鉴权 / 错误）",
    chart_up_geo: "上游 · 调用位置",
    chart_up_geo_desc: "各 Key 最近一次调用的客户端边缘国家 / colo",
    load_balancing: "负载均衡",
    load_balancing_desc: "选择健康 Key 的请求调度策略。",
    save_settings: "保存设置",
    sync_interval: "额度同步间隔",
    sync_interval_desc: "Key 达到该空闲时长后才可软同步 /usage。池同步逐个执行并留间隔。成功调用会扣本地额度（优先响应成本，否则用下方默认值）。",
    failure_costs: "失败与成本",
    failure_costs_desc: "网络/鉴权失败与额度耗尽分开计数。废弃 Key 每小时探测；耗尽 Key 在每月 UTC 1 日重置前探测。",
    max_failures: "最大网络失败次数",
    quota_lead: "额度探测提前量（秒）",
    cost_search: "search 成本",
    cost_extract: "extract 成本",
    cost_crawl: "crawl 成本",
    cost_map: "map 成本",
    cost_research: "research 成本",
    reset_counters: "重置请求计数",
    rate_limit: "速率上限 / 分钟(0 = 关闭,留空 = 默认)",
    rl_hint_default: "当前生效:默认每 isolate 120/分钟(留空即用它;env RATE_LIMIT_PER_MIN 可覆盖)",
    rl_hint_off: "无限制(0 \u2014 已关闭限流)",
    rl_hint_value: "当前生效:每 isolate {n} 次/分钟",
    add_keys: "添加 Key",
    add_keys_desc: "每行一个，或用逗号/分号分隔，或 JSON 数组 [\\"tvly-...\\",\\"tvly-...\\"]。",
    key_placeholder: "tvly-...\\ntvly-...",
    note_placeholder: "备注（可选，应用到全部）",
    add: "添加",
    pool: "Key 池",
    refresh: "刷新",
    sync_usage: "同步额度",
    force_sync: "强制同步",
    no_keys: "暂无 Key。",
    unavailable: "服务不可用",
    invalid_credentials: "密码错误",
    enter_password: "请输入密码",
    sign_in_failed: "登录失败",
    stat_keys: "Keys",
    stat_healthy: "健康",
    stat_remaining: "剩余",
    stat_requests: "请求",
    stat_dep_exh: "废弃 {d} · 耗尽 {e}",
    stat_ready: "可用",
    stat_credits: "额度",
    stat_picks: "代理选用",
    strategy_most_remaining_title: "剩余最多",
    strategy_most_remaining_desc: "优先本地剩余额度更高的 Key（成功会扣费时更合适）。",
    strategy_least_requests_title: "请求最少",
    strategy_least_requests_desc: "代理选用次数更少的优先；并列看剩余额度。",
    strategy_round_robin_title: "轮询",
    strategy_round_robin_desc: "按顺序轮转健康 Key（跳过有连续失败的）。",
    strategy_lru_title: "最久未用",
    strategy_lru_desc: "优先最久未使用的；并列看剩余额度 / 失败更少。",
    no_note: "无备注",
    added: "添加于",
    picks: "选用",
    net_fails: "网络失败",
    err: "错误",
    reset: "重置",
    last_used: "上次使用",
    synced: "已同步",
    last_call: "最近调用",
    usage: "额度",
    enable: "启用",
    delete: "删除",
    used: "已用",
    plan: "套餐",
    map_unavailable: "地图组件不可用",
    map_empty: "暂无调用位置数据",
    saving: "保存中...",
    saved: "已保存：{s} · 同步 ≥ {i}",
    resetting: "重置中...",
    counters_reset: "计数已重置",
    confirm_reset: "确定重置所有 Key 的代理请求计数？",
    key_enabled: "Key 已启用",
    enter_keys: "请输入一个或多个 Key",
    adding: "正在添加 {n} 个...",
    added_n: "已添加 {n}",
    skipped_n: "，跳过 {n}",
    confirm_delete: "确定删除这个 Key？",
    force_syncing: "强制同步中...",
    syncing_stale: "正在同步过期 Key...",
    synced_summary: "已同步 {s}，跳过 {k}（间隔 ≥ {i}）",
    syncing: "同步中...",
    updated: "已更新 {v}",
    chart_used: "已用",
    chart_remaining: "剩余",
    chart_credits: "额度",
    chart_fails_0: "0 次",
    chart_fails_12: "1-2",
    chart_fails_3: "3+",
    ago_s: "{n} 秒前",
    ago_m: "{n} 分钟前",
    ago_h: "{n} 小时前",
    ago_d: "{n} 天前",
    none: "无",
    key_singular: "个 Key",
    key_plural: "个 Key"
  }
};

var latestKeys = [];
var currentStrategy = "most_remaining";
var selectedStrategy = "most_remaining";
var selectedSyncInterval = 86400;
var syncIntervalPresets = [900, 1800, 3600, 10800, 21600, 43200, 86400];
var chartInstances = {};
var geoMapInstance = null;
var geoMapLayer = null;
var currentTab = "pool";
var CHART_COLORS = ["#0f766e", "#0ea5e9", "#f59e0b", "#ef4444", "#8b5cf6", "#64748b", "#14b8a6", "#e11d48"];

function detectLang() {
  var saved = localStorage.getItem(LANG_STORAGE);
  if (saved === "en" || saved === "zh") return saved;
  var nav = (navigator.language || "en").toLowerCase();
  return nav.indexOf("zh") === 0 ? "zh" : "en";
}

var currentLang = detectLang();

function t(key, vars) {
  var table = I18N[currentLang] || I18N.en;
  var text = table[key] || I18N.en[key] || key;
  if (vars) {
    Object.keys(vars).forEach(function (k) {
      text = text.split("{" + k + "}").join(String(vars[k]));
    });
  }
  return text;
}

function applyI18n() {
  document.documentElement.lang = currentLang === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n]").forEach(function (el) {
    el.textContent = t(el.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) {
    el.setAttribute("placeholder", t(el.getAttribute("data-i18n-placeholder")));
  });
  document.querySelectorAll(".lang-btn").forEach(function (btn) {
    btn.classList.toggle("active", btn.getAttribute("data-lang") === currentLang);
  });
  var loginBtn = document.getElementById("loginBtn");
  if (loginBtn && !loginBtn.disabled) loginBtn.textContent = t("sign_in");
  renderStrategies();
  renderSyncIntervalChips();
  if (latestKeys && latestKeys.length) {
    renderStats(latestKeys);
    renderKeys(latestKeys);
  } else {
    renderStats([]);
  }
  if (currentTab === "analytics") loadStats();
}

function setLang(lang) {
  if (lang !== "en" && lang !== "zh") return;
  currentLang = lang;
  localStorage.setItem(LANG_STORAGE, lang);
  applyI18n();
}

function setTab(tab) {
  if (tab !== "pool" && tab !== "analytics" && tab !== "settings") return;
  currentTab = tab;
  document.querySelectorAll(".tab").forEach(function (btn) {
    btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
  });
  document.querySelectorAll(".tab-panel").forEach(function (panel) {
    panel.classList.toggle("active", panel.id === "tab-" + tab);
  });
  if (tab === "analytics") {
    loadStats().then(function () {
      setTimeout(function () {
        Object.keys(chartInstances).forEach(function (id) {
          if (chartInstances[id] && chartInstances[id].resize) chartInstances[id].resize();
        });
        if (geoMapInstance) geoMapInstance.invalidateSize();
      }, 60);
    });
  }
}

/* Approximate centroids for Cloudflare cf.country (ISO2). */
var COUNTRY_COORDS = {
  AD:[42.5,1.5], AE:[23.4,53.8], AF:[33.9,67.7], AL:[41.2,20.2], AM:[40.1,45.0],
  AR:[-38.4,-63.6], AT:[47.5,14.6], AU:[-25.3,133.8], AZ:[40.1,47.6], BA:[43.9,17.7],
  BD:[23.7,90.4], BE:[50.5,4.5], BG:[42.7,25.5], BH:[26.0,50.6], BO:[-16.3,-63.6],
  BR:[-14.2,-51.9], BY:[53.7,27.9], CA:[56.1,-106.3], CH:[46.8,8.2], CL:[-35.7,-71.5],
  CN:[35.9,104.2], CO:[4.6,-74.3], CR:[9.7,-83.8], CZ:[49.8,15.5], DE:[51.2,10.5],
  DK:[56.3,9.5], DO:[18.7,-70.2], DZ:[28.0,1.7], EC:[-1.8,-78.2], EE:[58.6,25.0],
  EG:[26.8,30.8], ES:[40.5,-3.7], ET:[9.1,40.5], FI:[61.9,25.7], FR:[46.2,2.2],
  GB:[55.4,-3.4], GE:[42.3,43.4], GH:[7.9,-1.0], GR:[39.1,21.8], GT:[15.8,-90.2],
  HK:[22.3,114.2], HR:[45.1,15.2], HU:[47.2,19.5], ID:[-0.8,113.9], IE:[53.1,-8.2],
  IL:[31.0,34.9], IN:[20.6,78.9], IQ:[33.2,43.7], IR:[32.4,53.7], IS:[64.9,-19.0],
  IT:[41.9,12.6], JO:[30.6,36.2], JP:[36.2,138.3], KE:[-0.0,37.9], KH:[12.6,105.0],
  KR:[35.9,127.8], KW:[29.3,47.5], KZ:[48.0,67.0], LB:[33.9,35.9], LK:[7.9,80.8],
  LT:[55.2,23.9], LU:[49.8,6.1], LV:[56.9,24.6], MA:[31.8,-7.1], MD:[47.4,28.4],
  MM:[21.9,95.9], MN:[46.9,103.8], MO:[22.2,113.5], MX:[23.6,-102.6], MY:[4.2,101.9],
  NG:[9.1,8.7], NL:[52.1,5.3], NO:[60.5,8.5], NP:[28.4,84.1], NZ:[-40.9,174.9],
  PA:[8.5,-80.8], PE:[-9.2,-75.0], PH:[12.9,121.8], PK:[30.4,69.3], PL:[51.9,19.1],
  PR:[18.2,-66.6], PT:[39.4,-8.2], PY:[-23.4,-58.4], QA:[25.4,51.2], RO:[45.9,24.9],
  RS:[44.0,21.0], RU:[61.5,105.3], SA:[23.9,45.1], SE:[60.1,18.6], SG:[1.4,103.8],
  SI:[46.2,14.9], SK:[48.7,19.7], TH:[15.9,100.9], TN:[33.9,9.5], TR:[38.9,35.2],
  TW:[23.7,120.9], UA:[48.4,31.2], US:[39.8,-98.6], UY:[-32.5,-55.8], UZ:[41.4,64.6],
  VE:[6.4,-66.6], VN:[14.1,108.3], ZA:[-30.6,22.9]
};

/* Common Cloudflare colo airport approximations. */
var COLO_COORDS = {
  AMS:[52.31,4.77], ARN:[59.65,17.92], ATL:[33.64,-84.43], AKL:[-37.01,174.79],
  BOM:[19.09,72.87], BUD:[47.44,19.26], CDG:[49.01,2.55], DEN:[39.86,-104.67],
  DFW:[32.90,-97.04], DXB:[25.25,55.36], EWR:[40.69,-74.17], FRA:[50.04,8.56],
  GRU:[-23.43,-46.47], HKG:[22.31,113.91], IAD:[38.95,-77.46], ICN:[37.46,126.44],
  JNB:[-26.14,28.25], KIX:[34.43,135.24], LAX:[33.94,-118.41], LHR:[51.47,-0.46],
  LIS:[38.77,-9.13], MAD:[40.47,-3.56], MEL:[-37.67,144.84], MIA:[25.80,-80.29],
  MRS:[43.44,5.21], MXP:[45.63,8.72], NRT:[35.77,140.39], ORD:[41.97,-87.91],
  ORY:[48.73,2.37], PER:[-31.94,115.97], SCL:[-33.39,-70.79], SEA:[47.45,-122.31],
  SIN:[1.36,103.99], SJC:[37.36,-121.93], SYD:[-33.95,151.18], VIE:[48.11,16.57],
  WAW:[52.17,20.97], ZRH:[47.46,8.55]
};

function formatInterval(secs) {
  if (secs < 3600) return Math.round(secs / 60) + "m";
  if (secs < 86400) return Math.round(secs / 3600) + "h";
  return Math.round(secs / 86400) + "d";
}

function timeAgo(secs) {
  if (!secs) return "-";
  var diff = Math.floor(Date.now() / 1000) - secs;
  if (diff < 60) return t("ago_s", { n: diff });
  if (diff < 3600) return t("ago_m", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("ago_h", { n: Math.floor(diff / 3600) });
  return t("ago_d", { n: Math.floor(diff / 86400) });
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
    setMsg("loginMsg", res.status === 503 ? t("unavailable") : t("invalid_credentials"), true);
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
    btn.textContent = busy ? "..." : t("sign_in");
  }
  if (input) input.disabled = !!busy;
}

function login() {
  var value = document.getElementById("authInput").value.trim();
  if (!value) {
    setMsg("loginMsg", t("enter_password"), true);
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
      if (e.message !== "unauthorized") setMsg("loginMsg", e.message || t("sign_in_failed"), true);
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
  applyI18n();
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
  var plan = key.planName ? escapeHtml(key.planName) : t("plan");
  return (
    '<div class="meta"><strong>' + remaining + " / " + (limit || "inf") +
    "</strong> · " + plan + "</div>" +
    '<div class="' + barClass + '"><i style="width:' + pct + '%"></i></div>' +
    '<div class="meta">' + t("used") + " " + usage +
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
  keys = keys || [];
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
    '<div class="stat"><div class="k">' + t("stat_keys") + '</div><div class="v">' + total + '</div><div class="h">' + t("stat_dep_exh", { d: deprecated, e: exhausted }) + '</div></div>' +
    '<div class="stat"><div class="k">' + t("stat_healthy") + '</div><div class="v">' + active + '</div><div class="h">' + t("stat_ready") + '</div></div>' +
    '<div class="stat"><div class="k">' + t("stat_remaining") + '</div><div class="v">' + remaining + '</div><div class="h">' + t("stat_credits") + '</div></div>' +
    '<div class="stat"><div class="k">' + t("stat_requests") + '</div><div class="v">' + requests + '</div><div class="h">' + t("stat_picks") + '</div></div>';
}

function destroyChart(id) {
  if (chartInstances[id]) {
    chartInstances[id].destroy();
    delete chartInstances[id];
  }
}

function upsertChart(id, config) {
  if (typeof Chart === "undefined") return;
  destroyChart(id);
  var canvas = document.getElementById(id);
  if (!canvas) return;
  chartInstances[id] = new Chart(canvas.getContext("2d"), config);
}

function mapToLabelsValues(obj) {
  var labels = Object.keys(obj || {});
  var values = labels.map(function (k) { return obj[k] || 0; });
  return { labels: labels, values: values };
}

function doughnutConfig(labels, values) {
  return {
    type: "doughnut",
    data: {
      labels: labels,
      datasets: [{
        data: values,
        backgroundColor: CHART_COLORS.slice(0, Math.max(values.length, 1)),
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 11 } } } }
    }
  };
}

function barConfig(labels, values, label, horizontal) {
  var valueAxis = {
    grid: { color: "rgba(148,163,184,.25)" },
    ticks: { font: { size: 10 } },
    beginAtZero: true
  };
  var categoryAxis = {
    grid: { display: false },
    ticks: { font: { size: 10 } }
  };
  return {
    type: "bar",
    data: {
      labels: labels.length ? labels : ["none"],
      datasets: [{
        label: label,
        data: values.length ? values : [0],
        backgroundColor: "#0f766e",
        borderRadius: 6,
        maxBarThickness: 28
      }]
    },
    options: {
      indexAxis: horizontal ? "y" : "x",
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: horizontal
        ? { x: valueAxis, y: categoryAxis }
        : { x: categoryAxis, y: valueAxis }
    }
  };
}

function renderCharts(stats) {
  if (!stats || !stats.external || !stats.upstream) return;
  var ext = stats.external;
  var up = stats.upstream;

  upsertChart("chartExtCredits", doughnutConfig(
    [t("chart_used"), t("chart_remaining")],
    [ext.creditUsage || 0, ext.creditRemaining || 0]
  ));

  var ep = ext.endpointUsage || {};
  upsertChart("chartExtEndpoints", barConfig(
    ["search", "extract", "crawl", "map", "research"],
    [ep.search || 0, ep.extract || 0, ep.crawl || 0, ep.map || 0, ep.research || 0],
    t("chart_credits"),
    false
  ));

  var st = up.status || {};
  upsertChart("chartUpStatus", doughnutConfig(
    ["active", "cooling", "exhausted", "deprecated"],
    [st.active || 0, st.cooling || 0, st.exhausted || 0, st.deprecated || 0]
  ));

  var fb = up.failureBuckets || {};
  upsertChart("chartUpFails", doughnutConfig(
    [t("chart_fails_0"), t("chart_fails_12"), t("chart_fails_3")],
    [fb["0"] || 0, fb["1-2"] || 0, fb["3+"] || 0]
  ));

  var byKey = up.byKey || [];
  upsertChart("chartUpRemaining", barConfig(
    byKey.map(function (k) { return k.mask; }),
    byKey.map(function (k) { return k.remaining; }),
    t("chart_remaining"),
    true
  ));
  upsertChart("chartUpPicks", barConfig(
    byKey.map(function (k) { return k.mask; }),
    byKey.map(function (k) { return k.picks; }),
    t("picks"),
    true
  ));

  var epDist = mapToLabelsValues(up.lastEndpoint);
  upsertChart("chartUpEndpoint", doughnutConfig(
    epDist.labels.length ? epDist.labels : [t("none")],
    epDist.values.length ? epDist.values : [0]
  ));

  var stDist = mapToLabelsValues(up.lastStatus);
  upsertChart("chartUpLastStatus", doughnutConfig(
    stDist.labels.length ? stDist.labels : [t("none")],
    stDist.values.length ? stDist.values : [0]
  ));

  renderGeoMap(up.lastCountry || {}, up.lastColo || {});
}

function buildGeoPoints(countryCounts, coloCounts) {
  var points = [];
  Object.keys(coloCounts || {}).forEach(function (code) {
    var c = COLO_COORDS[String(code).toUpperCase()];
    if (!c) return;
    points.push({
      kind: "colo",
      label: String(code).toUpperCase(),
      count: coloCounts[code] || 0,
      lat: c[0],
      lng: c[1]
    });
  });
  if (points.length) return points;
  Object.keys(countryCounts || {}).forEach(function (code) {
    var c = COUNTRY_COORDS[String(code).toUpperCase()];
    if (!c) return;
    points.push({
      kind: "country",
      label: String(code).toUpperCase(),
      count: countryCounts[code] || 0,
      lat: c[0],
      lng: c[1]
    });
  });
  return points;
}

function destroyGeoMap() {
  if (geoMapInstance) {
    geoMapInstance.remove();
    geoMapInstance = null;
    geoMapLayer = null;
  }
}

function renderGeoMap(countryCounts, coloCounts) {
  var host = document.getElementById("geoMap");
  var legend = document.getElementById("geoLegend");
  if (!host) return;

  var points = buildGeoPoints(countryCounts, coloCounts).filter(function (p) {
    return p.count > 0;
  });

  if (typeof L === "undefined") {
    destroyGeoMap();
    host.className = "geo-empty";
    host.textContent = t("map_unavailable");
    if (legend) legend.innerHTML = "";
    return;
  }

  if (!points.length) {
    destroyGeoMap();
    host.className = "geo-empty";
    host.textContent = t("map_empty");
    if (legend) legend.innerHTML = "";
    return;
  }

  host.className = "geo-map";

  if (!geoMapInstance) {
    host.innerHTML = "";
    geoMapInstance = L.map(host, {
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: true
    }).setView([20, 10], 2);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 6,
      attribution: "&copy; OpenStreetMap"
    }).addTo(geoMapInstance);
  } else if (geoMapLayer) {
    geoMapInstance.removeLayer(geoMapLayer);
  }

  geoMapLayer = L.layerGroup();
  var bounds = [];
  var maxCount = 1;
  points.forEach(function (p) {
    if (p.count > maxCount) maxCount = p.count;
  });

  points.forEach(function (p, idx) {
    var color = CHART_COLORS[idx % CHART_COLORS.length];
    var radius = 8 + Math.round((p.count / maxCount) * 14);
    var marker = L.circleMarker([p.lat, p.lng], {
      radius: radius,
      color: "#fff",
      weight: 2,
      fillColor: color,
      fillOpacity: 0.85
    });
    marker.bindPopup(
      "<strong>" + escapeHtml(p.label) + "</strong><br/>" +
      escapeHtml(p.kind) + " · " + p.count + " " +
      (p.count === 1 ? t("key_singular") : t("key_plural"))
    );
    marker.addTo(geoMapLayer);
    bounds.push([p.lat, p.lng]);
  });
  geoMapLayer.addTo(geoMapInstance);

  if (bounds.length === 1) {
    geoMapInstance.setView(bounds[0], 4);
  } else {
    geoMapInstance.fitBounds(bounds, { padding: [36, 36], maxZoom: 5 });
  }
  setTimeout(function () {
    if (geoMapInstance) geoMapInstance.invalidateSize();
  }, 40);

  if (legend) {
    legend.innerHTML = points.map(function (p, idx) {
      var color = CHART_COLORS[idx % CHART_COLORS.length];
      return "<span><i style='background:" + color + "'></i>" +
        escapeHtml(p.label) + " · " + p.count + "</span>";
    }).join("");
  }
}

function loadStats() {
  if (currentTab !== "analytics") return Promise.resolve();
  return api("/api/stats")
    .then(handle)
    .then(function (data) {
      renderCharts(data.stats);
    })
    .catch(function () { /* charts are optional */ });
}

function renderStrategies() {
  var root = document.getElementById("strategies");
  if (!root) return;
  root.innerHTML = "";
  STRATEGY_IDS.forEach(function (id) {
    var el = document.createElement("div");
    el.className = "strategy" + (selectedStrategy === id ? " active" : "");
    el.innerHTML =
      '<div class="title">' + escapeHtml(t("strategy_" + id + "_title")) + "</div>" +
      '<div class="desc">' + escapeHtml(t("strategy_" + id + "_desc")) + "</div>";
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
  if (currentTab === "analytics") loadStats();
  var root = document.getElementById("keys");
  var empty = document.getElementById("empty");
  if (!root || !empty) return;
  root.innerHTML = "";
  if (!latestKeys.length) {
    empty.style.display = "";
    empty.textContent = t("no_keys");
    return;
  }
  empty.style.display = "none";

  latestKeys.forEach(function (k) {
    var el = document.createElement("div");
    el.className = "key";
    el.innerHTML =
      "<div>" +
        '<div class="key-top"><code>' + escapeHtml(k.mask) + "</code>" + statusBadge(k) + "</div>" +
        '<div class="meta">' + (k.note ? escapeHtml(k.note) : t("no_note")) +
        " · " + t("added") + " " + timeAgo(k.addedAt) + "</div>" +
      "</div>" +
      "<div>" + creditBlock(k) +
        '<div class="meta" style="margin-top:6px">' + t("picks") + " " + (k.requestCount || 0) +
        " · " + t("net_fails") + " " + (k.consecutiveNetworkFailures || 0) +
        " · " + t("err") + " " + escapeHtml(k.lastErrorType || t("none")) +
        (k.quotaResetAt ? " · " + t("reset") + " " + formatReset(k.quotaResetAt) : "") +
        " · " + t("last_used") + " " + timeAgo(k.lastUsedAt) +
        " · " + t("synced") + " " + timeAgo(k.creditSyncedAt) + "</div>" +
        '<div class="meta">' + t("last_call") + " " + timeAgo(k.lastCallAt) +
        (k.lastCallEndpoint ? " · " + escapeHtml(k.lastCallEndpoint) : "") +
        (k.lastCallStatus ? " · " + escapeHtml(k.lastCallStatus) : "") +
        (k.lastClientIp ? " · ip " + escapeHtml(k.lastClientIp) : "") +
        (k.lastColo ? " · colo " + escapeHtml(k.lastColo) : "") +
        (k.lastCountry ? " · " + escapeHtml(k.lastCountry) : "") +
        "</div>" +
      "</div>" +
      '<div class="actions"></div>';

    var actions = el.querySelector(".actions");
    var usageBtn = document.createElement("button");
    usageBtn.className = "ghost";
    usageBtn.textContent = t("usage");
    usageBtn.onclick = function () { syncOne(k.apiKey, usageBtn); };
    actions.appendChild(usageBtn);
    if (k.status === "deprecated" || k.status === "exhausted") {
      var reactBtn = document.createElement("button");
      reactBtn.className = "soft";
      reactBtn.textContent = t("enable");
      reactBtn.onclick = function () { reactivate(k.apiKey, reactBtn); };
      actions.appendChild(reactBtn);
    }
    var delBtn = document.createElement("button");
    delBtn.className = "danger";
    delBtn.textContent = t("delete");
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
  // rateLimitPerMin: null -> fall back to env/default (empty input); 0 -> disabled.
  setInputValue("rateLimitPerMin", settings.rateLimitPerMin != null ? settings.rateLimitPerMin : "");
  renderRateLimitHint(settings.rateLimitPerMin);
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

function renderRateLimitHint(rl) {
  var hint = document.getElementById("rateLimitHint");
  if (!hint) return;
  if (rl === 0) hint.textContent = t("rl_hint_off");
  else if (rl === null || rl === undefined) hint.textContent = t("rl_hint_default");
  else hint.textContent = t("rl_hint_value", { n: rl });
}

function settingsPayload(extra) {
  var rlRaw = document.getElementById("rateLimitPerMin").value;
  var rateLimitPerMin = rlRaw === "" ? null : Number(rlRaw);
  var body = {
    strategy: selectedStrategy,
    usageSyncIntervalSecs: selectedSyncInterval,
    rateLimitPerMin: rateLimitPerMin,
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
  setMsg("settingsMsg", t("saving"));
  api("/api/settings", {
    method: "PUT",
    body: JSON.stringify(settingsPayload())
  })
    .then(handle)
    .then(function (data) {
      applySettings(data.settings, data.usageSyncIntervalPresets);
      if (data.keys) renderKeys(data.keys);
      setMsg("settingsMsg", t("saved", { s: selectedStrategy, i: formatInterval(selectedSyncInterval) }));
    })
    .catch(function (e) { setMsg("settingsMsg", e.message, true); })
    .finally(function () { btn.disabled = false; });
}

function resetCounters() {
  if (!confirm(t("confirm_reset"))) return;
  setMsg("settingsMsg", t("resetting"));
  api("/api/settings", {
    method: "PUT",
    body: JSON.stringify(settingsPayload({ resetCounters: true }))
  })
    .then(handle)
    .then(function (data) {
      applySettings(data.settings, data.usageSyncIntervalPresets);
      renderKeys(data.keys || []);
      setMsg("settingsMsg", t("counters_reset"));
    })
    .catch(function (e) { setMsg("settingsMsg", e.message, true); });
}

function reactivate(apiKey, btn) {
  btn.disabled = true;
  api("/api/keys/reactivate", { method: "POST", body: JSON.stringify({ apiKey: apiKey }) })
    .then(handle)
    .then(function (data) {
      renderKeys(data.keys || []);
      setMsg("listMsg", t("key_enabled"));
    })
    .catch(function (e) { setMsg("listMsg", e.message, true); })
    .finally(function () { btn.disabled = false; });
}

function parseKeyInput(raw) {
  var text = String(raw || "").trim();
  if (!text) return [];
  if (text.charAt(0) === "[") {
    try {
      var arr = JSON.parse(text);
      if (Array.isArray(arr)) {
        return arr.map(function (x) { return String(x || "").trim(); }).filter(Boolean);
      }
    } catch (e) { /* fall through */ }
  }
  return text.split(/[\\n,;]+/).map(function (s) { return s.trim(); }).filter(Boolean);
}

function addKey() {
  var keys = parseKeyInput(document.getElementById("keyInput").value);
  if (!keys.length) { setMsg("addMsg", t("enter_keys"), true); return; }
  var note = document.getElementById("noteInput").value.trim();
  setMsg("addMsg", t("adding", { n: keys.length }));
  var body = keys.length === 1
    ? { apiKey: keys[0], note: note }
    : { apiKeys: keys, note: note };
  api("/api/keys", { method: "POST", body: JSON.stringify(body) })
    .then(handle)
    .then(function (data) {
      document.getElementById("keyInput").value = "";
      document.getElementById("noteInput").value = "";
      var added = data.added != null ? data.added : 1;
      var skipped = data.skipped != null ? data.skipped : 0;
      setMsg("addMsg", t("added_n", { n: added }) + (skipped ? t("skipped_n", { n: skipped }) : ""));
      if (data.keys) renderKeys(data.keys);
      else return loadKeys(false);
    })
    .catch(function (e) { setMsg("addMsg", e.message, true); });
}

function deleteKey(apiKey) {
  if (!confirm(t("confirm_delete"))) return;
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
  setMsg("listMsg", force ? t("force_syncing") : t("syncing_stale"));
  api("/api/keys/sync", {
    method: "POST",
    body: JSON.stringify({ force: !!force })
  })
    .then(handle)
    .then(function (data) {
      if (data.settings) applySettings(data.settings);
      renderKeys(data.keys || []);
      setMsg("listMsg", t("synced_summary", {
        s: data.synced || 0,
        k: data.skipped || 0,
        i: formatInterval(selectedSyncInterval)
      }));
    })
    .catch(function (e) { setMsg("listMsg", e.message, true); })
    .finally(function () {
      if (syncBtn) syncBtn.disabled = false;
      if (forceBtn) forceBtn.disabled = false;
    });
}

function syncOne(apiKey, btn) {
  btn.disabled = true;
  setMsg("listMsg", t("syncing"));
  api("/api/keys/sync", { method: "POST", body: JSON.stringify({ apiKey: apiKey, force: true }) })
    .then(handle)
    .then(function (data) {
      if (data.settings) applySettings(data.settings);
      renderKeys(data.keys || []);
      var left = data.key ? (data.key.creditRemaining + " / " + data.key.creditLimit) : "";
      setMsg("listMsg", t("updated", { v: left }));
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
