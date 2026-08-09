/**
 * SearXNG API compatibility layer.
 *
 * Lets omp (and other SearXNG clients) call this proxy via the
 * SearXNG protocol while the upstream call stays Tavily:
 *
 *   GET|POST /search?format=json|csv|rss&q=<query>[&time_range=...]
 *             [&categories=...][&language=...][&safesearch=...][&pageno=...][&limit=...]
 *   GET /config            engine table
 *   GET /healthz           liveness probe
 *   GET /autocompleter?q=  suggestions (empty: Tavily has no suggest API)
 *   GET /opensearch.xml    OpenSearch description
 *
 * omp's searxng adapter (verified against the copy embedded in omp 17.2.12)
 * sends: q, format, pageno, time_range, categories, engines(sometimes), language,
 * and reads: results[].url|title|content|publishedDate|published_date, suggestions.
 *
 * Extra response fields (category, favicon, thumbnail, img_src, answers) follow
 * the official SearXNG search API docs (docs.searxng.org/dev/search_api.html):
 * those fields are optional for clients that do not use them.
 */

export type SearxngFormat = "json" | "csv" | "rss";

export type SearxngQueryParams = {
  query: string;
  maxResults: number;
  /** 1-based page number (SearXNG pageno). Tavily has no offset, so paging
   *  is emulated by requesting more results and slicing. */
  pageno: number;
  topic?: "general" | "news" | "finance";
  timeRange?: "day" | "week" | "month" | "year" | "d" | "w" | "m" | "y";
  country?: string;
  safeSearch?: boolean;
  exactMatch?: boolean;
  format: SearxngFormat;
};

/** Default result count per request; omp clamps its own cap to 1..20. */
const DEFAULT_MAX_RESULTS = 10;
const MAX_RESULTS_CAP = 20;

const SEARXNG_TIME_RANGES = ["day", "week", "month", "year", "d", "w", "m", "y"];

/**
 * SearXNG language tag (e.g. "en", "en-US", "zh-TW") -> Tavily country name.
 * Tavily `country` applies only when topic is general and expects a full
 * country name (Tavily Search API reference). Unmapped tags are dropped.
 * Keys are lowercase with "-" replaced by "_" (see normalizeLanguageTag).
 */
const LANGUAGE_TO_COUNTRY: Record<string, string> = {
  en: "United States",
  en_us: "United States",
  en_gb: "United Kingdom",
  zh: "China",
  zh_cn: "China",
  zh_hk: "Hong Kong",
  zh_tw: "Taiwan",
  de: "Germany",
  fr: "France",
  es: "Spain",
  it: "Italy",
  pt: "Portugal",
  pt_br: "Brazil",
  ru: "Russia",
  ja: "Japan",
  ko: "South Korea",
  nl: "Netherlands",
  pl: "Poland",
  tr: "Turkey",
  vi: "Vietnam",
  th: "Thailand",
  id: "Indonesia",
  ar: "Saudi Arabia",
  hi: "India",
  sv: "Sweden",
  no: "Norway",
  da: "Denmark",
  fi: "Finland",
  cs: "Czech Republic",
  el: "Greece",
  ro: "Romania",
  uk: "Ukraine",
  hu: "Hungary",
  he: "Israel",
};

function normalizeLanguageTag(raw: string): string {
  // en-US -> en_us, zh-TW -> zh_tw; keys above use lowercase + underscore.
  return raw.trim().toLowerCase().replace(/-/g, "_");
}

/** Map a SearXNG language tag to a Tavily country name, if known. */
export function languageToCountry(language?: string): string | undefined {
  if (!language) return undefined;
  return LANGUAGE_TO_COUNTRY[normalizeLanguageTag(language)];
}
/**
 * Parse a SearXNG request (query params or form body via URLSearchParams)
 * into Tavily-compatible search params. `format` is validated against the
 * official set (json/csv/rss); anything else yields null (caller 400s).
 */
export function parseSearxngSearch(params: URLSearchParams): SearxngQueryParams | null {
  const rawFormat = (params.get("format") ?? "json").toLowerCase();
  const format: SearxngFormat | undefined = ["json", "csv", "rss"].includes(rawFormat)
    ? (rawFormat as SearxngFormat)
    : undefined;
  if (!format) return null;

  const query = (params.get("q") ?? "").trim();
  if (!query) return null;

  const rawMax = Number(params.get("limit") ?? "");
  const maxResults =
    Number.isFinite(rawMax) && rawMax > 0
      ? Math.min(Math.max(1, Math.round(rawMax)), MAX_RESULTS_CAP)
      : DEFAULT_MAX_RESULTS;

  const rawPageno = Number(params.get("pageno") ?? "");
  const pageno =
    Number.isFinite(rawPageno) && rawPageno >= 1 ? Math.floor(rawPageno) : 1;

  const categories = (params.get("categories") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  let topic: SearxngQueryParams["topic"];
  if (categories.includes("news")) topic = "news";
  else if (categories.includes("finance")) topic = "finance";

  const rawRange = params.get("time_range") ?? "";
  const timeRange = SEARXNG_TIME_RANGES.includes(rawRange)
    ? (rawRange as SearxngQueryParams["timeRange"])
    : undefined;

  const safeRaw = params.get("safesearch") ?? "";
  const safeSearch = safeRaw === "1" || safeRaw === "2";

  // omp web_search wraps quoted phrases (e.g. "John Smith"); surface that as
  // Tavily exact_match so synonyms/semantic variants are bypassed.
  const exactMatch = /["“”][^"“”]+["“”]/.test(query) || /"[^"]+"/.test(query);

  const country = languageToCountry(params.get("language") ?? undefined);

  return { query, maxResults, topic, timeRange, country, safeSearch, exactMatch, format, pageno };
}

/** Build the engines table served by GET /config (omp engine-name mapping). */
export function searxngConfigResponse(): unknown {
  return {
    categories: ["general", "news", "finance", "web"],
    plugins: [],
    engines: [
      {
        name: "tavily",
        shortcut: "tv",
        engine: "tavily",
        categories: ["general", "news", "finance", "web"],
      },
    ],
  };
}

/**
 * Convert a Tavily /search JSON payload into the SearXNG JSON response shape.
 * Maps every Tavily field SearXNG has a natural home for: url/title/content/
 * score/published_date/favicon/images; Tavily `answer` becomes `answers[0]`.
 */
export function toSearxngResponse(
  tavilyData: unknown,
  requestTopic?: "general" | "news" | "finance",
  /** Caller-supplied page slice (SearXNG pageno emulation); defaults to data.results. */
  resultsOverride?: Array<Record<string, unknown>>
): unknown {
  const data =
    tavilyData && typeof tavilyData === "object"
      ? (tavilyData as Record<string, unknown>)
      : {};

  const rawResults =
    resultsOverride ??
    (Array.isArray(data.results)
      ? (data.results as Array<Record<string, unknown>>)
      : []);

  const results = rawResults.map((r) => {
    const url = typeof r.url === "string" ? r.url : "";
    const publishedDate = parseIsoDate(r.published_date);
    const favicon = typeof r.favicon === "string" ? r.favicon : undefined;
    const rawImages = Array.isArray(r.images)
      ? (r.images as Array<Record<string, unknown>>)
      : [];
    const firstImage = rawImages.find((img) => typeof img.url === "string");
    const imgSrc = typeof firstImage?.url === "string" ? firstImage.url : undefined;

    return {
      url,
      title: typeof r.title === "string" ? r.title : url,
      content: typeof r.content === "string" ? r.content : "",
      publishedDate,
      published_date: publishedDate,
      score: typeof r.score === "number" ? r.score : undefined,
      engine: "tavily",
      // Tavily only echoes `topic` with auto_parameters; use the request-side
      // topic so the category field actually reflects what was searched.
      category: requestTopic ?? "general",
      favicon,
      thumbnail: imgSrc,
      img_src: imgSrc,
    };
  });

  const answer = typeof data.answer === "string" && data.answer ? data.answer : undefined;

  return {
    query: typeof data.query === "string" ? data.query : "",
    number_of_results: results.length,
    results,
    suggestions: [],
    answers: answer ? [answer] : [],
    corrections: [],
    infoboxes: [],
    unresponsive_engines: [],
  };
}

/** Normalize a publish date to ISO 8601 (what SearXNG advertises). */
function parseIsoDate(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? new Date(t).toISOString() : raw;
}

/**
 * Render a SearXNG `results` array as CSV (official `format=csv`).
 * Columns mirror the JSON result objects.
 */
export function toSearxngCsv(results: Array<Record<string, unknown>>): string {
  const cols = ["url", "title", "content", "publishedDate", "score", "engine", "category"];
  const esc = (v: unknown): string => {
    const s = v === undefined || v === null ? "" : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = results.map((r) =>
    cols.map((c) => esc(r[c])).join(",")
  );
  return [cols.join(","), ...rows].join("\r\n") + "\r\n";
}

/**
 * Render a SearXNG `results` response as RSS 2.0 (same `format *args`).
 */
export function toSearxngRss(
  query: string,
  results: Array<Record<string, unknown>>,
  baseUrl: string
): string {
  const esc = (v: unknown): string =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const items = results
    .map((r) => {
      const link = esc(r.url);
      return [
        "    <item>",
        `      <title>${esc(r.title)}</title>`,
        `      <link>${link}</link>`,
        `      <description>${esc(r.content)}</description>`,
        r.publishedDate ? `      <pubDate>${esc(r.publishedDate)}</pubDate>` : "",
        `      <guid isPermaLink="false">${link}</guid>`,
        "    </item>",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0">`,
    `  <channel>`,
    `    <title>tavily-proxy SearXNG</title>`,
    `    <link>${esc(baseUrl)}</link>`,
    `    <description>Searches proxied through Tavily for query: ${esc(query)}</description>`,
    items,
    `  </channel>`,
    `</rss>`,
  ].join("\n");
}