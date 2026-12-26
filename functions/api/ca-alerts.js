/* Environment and Climate Change Canada (ECCC) MSC GeoMet active weather alerts proxy.
   Source: https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=10000
   5-minute edge cache (caches.default) + TLE_KV stale fallback (24 h) + in-memory fallback.
   GET|HEAD /api/ca-alerts */

import CaAlerts from "../../assets/exo-ca-alerts.js";

const CACHE_KEY = "https://exopace.net/_cache/ca-alerts/v1";
const KV_KEY = "ca-alerts:v1:latest";
const TTL_SEC = 300;
const SWR_SEC = 600;
const KV_TTL_SEC = 86400;
const TIMEOUT_MS = 10000;
const UA = "EXOpace/1.0 (+https://exopace.net)";

let memLastGood = null;

function json(body, method, status, extraHeaders) {
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        "x-content-type-options": "nosniff",
        "cache-control": status && status >= 400
          ? "no-store"
          : (body && body.status === "unavailable"
            ? "no-store"
            : "public, max-age=" + TTL_SEC + ", s-maxage=" + TTL_SEC + ", stale-while-revalidate=" + SWR_SEC),
      },
      extraHeaders || {}
    ),
  });
}

async function readKv(env) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(KV_KEY, "json");
    if (raw && Array.isArray(raw.alerts)) return raw;
  } catch { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best-effort */ }
}

export async function handleCaAlerts(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") {
    return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  }

  const fetchFn = (deps && deps.fetch) || fetch;
  const cache = (deps && deps.cache !== undefined)
    ? deps.cache
    : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const env = context && context.env ? context.env : null;
  const url = context && context.request ? new URL(context.request.url) : null;
  const bypass = url && url.searchParams.get("refresh") === "1";

  const cacheReq = new Request(CACHE_KEY, { method: "GET" });
  let cachedPayload = null;
  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const parsed = await hit.clone().json().catch(() => null);
        if (parsed && Array.isArray(parsed.alerts)) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, method, 200, { "x-exopace-cache": "HIT", "x-ca-alerts-source": "edge-cache" });
          }
        }
      }
    } catch { /* cache miss */ }
  }

  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(CaAlerts.UPSTREAM_URL, {
      headers: { accept: "application/geo+json, application/json", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res || !res.ok) throw new Error("ECCC answered HTTP " + (res ? res.status : "0"));
    const feed = await res.json();
    const payload = CaAlerts.normalize(feed, now);
    if (payload.status === "unavailable") throw new Error(payload.error || "invalid ECCC feed");

    memLastGood = payload;
    const outRes = json(payload, "GET", 200, { "x-exopace-cache": "MISS", "x-ca-alerts-source": "eccc" });
    if (cache) {
      const putP = cache.put(cacheReq, outRes.clone()).catch(() => {});
      if (context && context.waitUntil) context.waitUntil(putP);
      else await putP;
    }
    const kvP = writeKv(env, payload);
    if (context && context.waitUntil) context.waitUntil(kvP);
    else await kvP;
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(outRes.headers) }) : outRes;
  } catch (err) {
    const staleCopy = cachedPayload || (await readKv(env)) || memLastGood;
    if (staleCopy && Array.isArray(staleCopy.alerts)) {
      const out = Object.assign({}, staleCopy, { status: "stale", stale: true });
      return json(out, method, 200, { "x-exopace-cache": "STALE", "x-ca-alerts-source": "stale-kv" });
    }
    return json(CaAlerts.unavailable(now, err && err.message ? err.message : "ECCC unavailable"), method, 200, {
      "x-exopace-cache": "MISS",
      "x-ca-alerts-source": "unavailable",
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function onRequest(context) {
  return handleCaAlerts(context);
}
