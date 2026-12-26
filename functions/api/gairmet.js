/* NOAA Aviation Weather Center G-AIRMET (CONUS) proxy.
   GET|HEAD /api/gairmet?fore=0|3|6|9|12   (default fore=3)
   Upstream geojson already carries base/top/level/severity, so one upstream request per snapshot.
   5-minute edge cache (caches.default) per snapshot + TLE_KV stale fallback (6 h) + in-memory fallback.
   Always HTTP 200 JSON except 400 (bad fore) and 405. Empty = "none active", not an error.
   aviationweather.gov sends no CORS header, so the browser asks this same-origin function. */

import G from "../../assets/exo-gairmet.js";

const UPSTREAM = "https://aviationweather.gov/api/data/gairmet";
const TTL_SEC = 300;
const KV_TTL_SEC = 6 * 3600;
const TIMEOUT_MS = 12000;
const UA = "exopace.net (https://exopace.net)";
const mem = new Map();

function json(body, method, status, extra) {
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      "cache-control": (status && status >= 400) || (body && (body.status === "stale" || body.status === "unavailable"))
        ? "no-store"
        : "public, max-age=" + TTL_SEC + ", s-maxage=" + TTL_SEC,
    }, extra || {}),
  });
}

async function readKv(env, key) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(key, "json");
    if (raw && Array.isArray(raw.items)) return raw;
  } catch { /* miss */ }
  return null;
}
async function writeKv(env, key, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(key, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best effort */ }
}

export async function fetchUpstream(fetchFn, fore) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(UPSTREAM + "?format=geojson&fore=" + fore, {
      headers: { accept: "application/json", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res) return { ok: false, error: "no response" };
    if (res.status === 204) return { ok: true, fc: { type: "FeatureCollection", features: [] } };
    if (!res.ok) return { ok: false, error: "upstream " + res.status };
    const text = await res.text();
    if (!text.trim()) return { ok: true, fc: { type: "FeatureCollection", features: [] } };
    let fc;
    try { fc = JSON.parse(text); } catch { return { ok: false, error: "bad json" }; }
    if (!fc || !Array.isArray(fc.features)) return { ok: false, error: "bad shape" };
    return { ok: true, fc };
  } catch {
    return { ok: false, error: "timeout" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleGairmet(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  const url = new URL(context.request.url);
  const fore = G.parseFore(url.searchParams.get("fore"));
  if (fore == null) return json({ ok: false, error: "fore must be one of 0, 3, 6, 9, 12." }, method, 400);
  const fetchFn = (deps && deps.fetch) || fetch;
  const cache = deps && deps.cache !== undefined ? deps.cache : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const env = (deps && deps.env) || (context && context.env) || null;
  const now = deps && deps.now ? deps.now() : Date.now();
  const key = "https://exopace.net/_cache/gairmet/v1/" + fore;
  const kvKey = "gairmet:v1:fore" + fore;
  const cacheReq = new Request(key, { method: "GET" });

  if (cache && url.searchParams.get("refresh") !== "1") {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const body = await hit.json();
        return json(body, method, 200, { "x-exopace-cache": "HIT" });
      }
    } catch { /* miss */ }
  }

  const up = await fetchUpstream(fetchFn, fore);
  if (up.ok) {
    const payload = Object.assign(G.normalize(up.fc, fore), {
      status: up.fc.features.length ? "active" : "quiet",
      stale: false,
      fetched: now,
    });
    mem.set(fore, payload);
    const res = json(payload, "GET", 200, { "x-exopace-cache": "MISS" });
    if (cache) {
      const p = cache.put(cacheReq, res.clone()).catch(() => {});
      if (context.waitUntil) context.waitUntil(p); else await p;
    }
    const kv = writeKv(env, kvKey, payload);
    if (context.waitUntil) context.waitUntil(kv); else await kv;
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(res.headers) }) : res;
  }

  const stale = mem.get(fore) || (await readKv(env, kvKey));
  if (stale && Array.isArray(stale.items)) {
    return json(Object.assign({}, stale, { status: "stale", stale: true }), method, 200, { "x-exopace-cache": "STALE" });
  }
  return json({
    ok: false, status: "unavailable", stale: false, source: G.SOURCE, coverage: "CONUS", fore,
    count: 0, areas: 0, lines: 0, counts: {}, items: [], fetched: now, error: "NOAA Aviation Weather Center did not answer",
  }, method, 200, { "x-exopace-cache": "MISS" });
}

export function _resetMemoryForTests() { mem.clear(); }

export async function onRequest(context) {
  return handleGairmet(context);
}
