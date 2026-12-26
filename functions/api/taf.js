/* NOAA Aviation Weather Center TAF proxy.
   GET|HEAD /api/taf?ids=KIAH,KHOU        station IDs (3-4 alphanumerics, up to 50)
   GET|HEAD /api/taf?bbox=s,w,n,e        map box, max 25 x 35 degrees (same limits as /api/weather/metar)
   Always requests upstream format=json: format=geojson returns only the first time group.
   5-minute edge cache per query + TLE_KV stale fallback (6 h) + in-memory fallback.
   204 upstream = valid request with no TAFs -> empty list, status "quiet". */

import T from "../../assets/exo-taf.js";

const UPSTREAM = "https://aviationweather.gov/api/data/taf";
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

export function parseQuery(params) {
  const idsRaw = params.get("ids");
  const boxRaw = params.get("bbox");
  if (idsRaw != null && idsRaw !== "") {
    const ids = T.parseIds(idsRaw);
    if (!ids) return { error: "ids must be 1 to 50 comma-separated station IDs (3-4 letters or digits)." };
    return { kind: "ids", key: "ids=" + ids.slice().sort().join(","), upstream: "ids=" + ids.join(",") , ids };
  }
  if (boxRaw != null && boxRaw !== "") {
    const box = T.parseBox(boxRaw);
    if (!box) return { error: "Give bbox=minLat,minLon,maxLat,maxLon, no wider than 25 by 35 degrees." };
    return { kind: "bbox", key: "bbox=" + box.join(","), upstream: "bbox=" + box.join(","), box };
  }
  return { error: "Give ids=KIAH,KHOU or bbox=minLat,minLon,maxLat,maxLon." };
}

async function readKv(env, key) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(key, "json");
    if (raw && Array.isArray(raw.tafs)) return raw;
  } catch { /* miss */ }
  return null;
}
async function writeKv(env, key, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(key, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best effort */ }
}

export async function fetchUpstream(fetchFn, q) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(UPSTREAM + "?format=json&" + q.upstream, {
      headers: { accept: "application/json", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res) return { ok: false };
    if (res.status === 204) return { ok: true, rows: [] };
    if (!res.ok) return { ok: false };
    const text = await res.text();
    if (!text.trim()) return { ok: true, rows: [] };
    let rows;
    try { rows = JSON.parse(text); } catch { return { ok: false }; }
    if (!Array.isArray(rows)) return { ok: false };
    return { ok: true, rows };
  } catch {
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleTaf(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  const url = new URL(context.request.url);
  const q = parseQuery(url.searchParams);
  if (q.error) return json({ ok: false, error: q.error, tafs: [] }, method, 400);
  const fetchFn = (deps && deps.fetch) || fetch;
  const cache = deps && deps.cache !== undefined ? deps.cache : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const env = (deps && deps.env) || (context && context.env) || null;
  const now = deps && deps.now ? deps.now() : Date.now();
  const cacheReq = new Request("https://exopace.net/_cache/taf/v1/" + q.key, { method: "GET" });
  const kvKey = "taf:v1:" + q.key;
  const query = q.kind === "ids" ? { ids: q.ids } : { bbox: q.box };

  if (cache && url.searchParams.get("refresh") !== "1") {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) return json(await hit.json(), method, 200, { "x-exopace-cache": "HIT" });
    } catch { /* miss */ }
  }

  const up = await fetchUpstream(fetchFn, q);
  if (up.ok) {
    const tafs = T.normalize(up.rows);
    const payload = {
      ok: true,
      status: tafs.length ? "active" : "quiet",
      stale: false,
      source: T.SOURCE,
      query,
      count: tafs.length,
      groups: tafs.reduce((n, t) => n + t.groups, 0),
      fetched: now,
      tafs,
    };
    mem.set(q.key, payload);
    if (mem.size > 200) mem.delete(mem.keys().next().value);
    const res = json(payload, "GET", 200, { "x-exopace-cache": "MISS" });
    if (cache) {
      const p = cache.put(cacheReq, res.clone()).catch(() => {});
      if (context.waitUntil) context.waitUntil(p); else await p;
    }
    const kv = writeKv(env, kvKey, payload);
    if (context.waitUntil) context.waitUntil(kv); else await kv;
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(res.headers) }) : res;
  }

  const stale = mem.get(q.key) || (await readKv(env, kvKey));
  if (stale && Array.isArray(stale.tafs)) {
    return json(Object.assign({}, stale, { status: "stale", stale: true }), method, 200, { "x-exopace-cache": "STALE" });
  }
  return json({
    ok: false, status: "unavailable", stale: false, source: T.SOURCE, query, count: 0, groups: 0, fetched: now, tafs: [],
    error: "NOAA Aviation Weather Center did not answer",
  }, method, 200, { "x-exopace-cache": "MISS" });
}

export function _resetMemoryForTests() { mem.clear(); }

export async function onRequest(context) {
  return handleTaf(context);
}
