/* NOAA NWS Marine & Offshore Warnings proxy with bundled zone centroids.
   Source: https://api.weather.gov/alerts/active?status=actual&message_type=alert&region_type=marine
   5-minute edge cache + TLE_KV stale fallback + in-memory fallback.
   GET|HEAD /api/marine-warnings */

import marineZones from "../../assets/exo-marine-zones.js";
import marineWarningsMod from "../../assets/exo-marine-warnings.js";

const UPSTREAM = marineWarningsMod.UPSTREAM_URL;
const CACHE_KEY = "https://exopace.net/_cache/marine-warnings/v1";
const KV_KEY = "marine-warnings:v1:latest";
const TTL_SEC = 300;
const SWR_SEC = 600;
const KV_TTL_SEC = 86400;
const TIMEOUT_MS = 12000;
const UA = "EXOpace/1.0 (https://exopace.net)";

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
          : "public, max-age=" + TTL_SEC + ", s-maxage=" + TTL_SEC + ", stale-while-revalidate=" + SWR_SEC,
      },
      extraHeaders || {}
    ),
  });
}

async function readKv(env) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(KV_KEY, "json");
    if (raw && Array.isArray(raw.warnings)) return raw;
  } catch { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best-effort */ }
}

export async function handleMarineWarnings(context, deps) {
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
        if (parsed && Array.isArray(parsed.warnings)) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, method, 200, { "x-exopace-cache": "HIT" });
          }
        }
      }
    } catch { /* cache miss */ }
  }

  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(UPSTREAM, {
      headers: {
        accept: "application/geo+json, application/json",
        "user-agent": UA,
      },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res || !res.ok) throw new Error("NWS marine HTTP " + (res ? res.status : "err"));
    const data = await res.json();
    const payload = marineWarningsMod.normalize(data, now, marineZones);
    memLastGood = payload;

    const toStore = json(payload, "GET", 200, { "x-exopace-cache": "MISS" });
    if (cache) {
      const p = cache.put(cacheReq, toStore.clone()).catch(() => {});
      if (context && typeof context.waitUntil === "function") context.waitUntil(p);
      else await p;
    }
    const kvP = writeKv(env, payload);
    if (context && typeof context.waitUntil === "function") context.waitUntil(kvP);
    else await kvP;

    return json(payload, method, 200, { "x-exopace-cache": "MISS" });
  } catch (err) {
    const fallback = cachedPayload || (await readKv(env)) || memLastGood;
    if (fallback) {
      const staleBody = Object.assign({}, fallback, {
        stale: true,
        error: String(err && err.message ? err.message : err),
      });
      return json(staleBody, method, 200, {
        "x-exopace-cache": "STALE",
        "cache-control": "public, max-age=60, s-maxage=60",
      });
    }
    return json(
      {
        ok: false,
        source: marineWarningsMod.SOURCE,
        fetchedAt: new Date(now).toISOString(),
        stale: false,
        count: 0,
        plottedCount: 0,
        warnings: [],
        error: "NWS marine warnings upstream unavailable",
      },
      method,
      502
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function onRequest(context) {
  return handleMarineWarnings(context);
}
