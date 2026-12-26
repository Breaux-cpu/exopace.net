/* Live NOAA/NESDIS HMS Satellite Fire Detections for /mission/.
   Public-domain NOAA Hazard Mapping System via ArcGIS GeoJSON mirror (CC0), no key.
   Paginates with orderByFields=FID + resultOffset checking properties.exceededTransferLimit.
   Edge cache: 15 minutes (caches.default) + 24 h TLE_KV stale fallback.
   GET|HEAD /api/hms-fires */

import HmsFires from "../../assets/exo-hms-fires.js";
const { PAGE_SIZE, MAX_PAGES, buildQueryUrl, needsNextPage, normalize } = HmsFires;

const TTL = 900;
const KV_TTL = 86400;
const TIMEOUT_MS = 10000;
const UA = { accept: "application/geo+json, application/json", "user-agent": "exopace.net (https://exopace.net)" };

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function fetchJsonWithTimeout(url, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers: UA, signal: ctl.signal });
    if (!res || !res.ok) return null;
    const json = await res.json();
    if (!json || typeof json !== "object" || json.error || !Array.isArray(json.features)) return null;
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAllPages(scope, fetchImpl) {
  const fn = fetchImpl || fetch;
  const all = [];
  let pages = 0;
  let truncated = false;
  for (let p = 0; p < MAX_PAGES; p++) {
    const url = buildQueryUrl(p * PAGE_SIZE, scope);
    const page = await fetchJsonWithTimeout(url, fn);
    if (!page) {
      if (p === 0) return { features: null, pages: 0, truncated: false };
      truncated = true;
      break;
    }
    pages++;
    for (let i = 0; i < page.features.length; i++) all.push(page.features[i]);
    if (!needsNextPage(page) || page.features.length === 0) break;
    if (p === MAX_PAGES - 1) truncated = true;
  }
  return { features: all, pages, truncated };
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  let scope = "conus";
  try {
    const u = new URL(ctx.request.url);
    if (u.searchParams.get("scope") === "global") scope = "global";
  } catch { /* default conus */ }

  const cacheKeyUrl = "https://exopace.net/api/hms-fires?scope=" + scope;
  const kvKey = "hms-fires:v1:" + scope;
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(cacheKeyUrl);

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-hms-fires-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-hms-fires-source", "edge-cache");
        headers.set("x-hms-fires-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* ignore cache failure */ }
  }

  const fetched = await fetchAllPages(scope, fetch);
  const now = Date.now();
  const body = normalize(fetched.features, now, { scope, pages: fetched.pages, truncated: fetched.truncated });
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  if (body.status === "ok" || body.status === "quiet") {
    const out = reply(body, method, {
      "cache-control": "public, max-age=" + TTL,
      "x-hms-fires-source": "live",
      "x-hms-fires-age-s": "0",
      "x-hms-fires-fetched-ms": String(now),
    });
    if (cache && ctx.waitUntil) {
      try {
        const copy = reply(body, "GET", {
          "cache-control": "public, max-age=" + TTL,
          "x-hms-fires-source": "live",
          "x-hms-fires-age-s": "0",
          "x-hms-fires-fetched-ms": String(now),
        });
        ctx.waitUntil(cache.put(key, copy));
      } catch { /* ignore */ }
    }
    if (kv && ctx.waitUntil) {
      try {
        ctx.waitUntil(kv.put(kvKey, JSON.stringify(body), { expirationTtl: KV_TTL }));
      } catch { /* ignore */ }
    }
    return out;
  }

  if (kv) {
    try {
      const stale = await kv.get(kvKey, "json");
      if (stale && (stale.status === "ok" || stale.status === "quiet")) {
        stale.stale = true;
        return reply(stale, method, {
          "cache-control": "public, max-age=120",
          "x-hms-fires-source": "kv-stale",
          "x-hms-fires-age-s": "0",
        });
      }
    } catch { /* ignore */ }
  }

  return reply(body, method, {
    "cache-control": "no-store",
    "x-hms-fires-source": "unavailable",
    "x-hms-fires-age-s": "0",
  });
}
