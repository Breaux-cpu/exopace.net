/* USGS Elevated Volcanoes with Aviation Color Codes proxy.
   Source: https://volcanoes.usgs.gov/vsc/api/volcanoApi/elevated
   Note: USGS VSC returns JSON with content-type: text/html, so we always parse text as JSON.
   15-minute edge cache + TLE_KV fallback + in-memory fallback.
   GET /api/volcanoes */

import volcanoesMod from "../../assets/exo-volcanoes.js";

const UPSTREAM = "https://volcanoes.usgs.gov/vsc/api/volcanoApi/elevated";
const CACHE_KEY = "https://exopace.net/_cache/volcanoes/v1";
const KV_KEY = "volcanoes:v1:latest";
const TTL_SEC = 900; // 15 minutes
const SWR_SEC = 1800;
const KV_TTL_SEC = 86400;
const TIMEOUT_MS = 10000;
const UA = "EXOpace/1.0 (https://exopace.net)";

let memLastGood = null;

function json(body, status, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      {
        "content-type": "application/json; charset=utf-8",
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
    if (raw && Array.isArray(raw.volcanoes)) return raw;
  } catch (e) { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch (e) { /* best-effort */ }
}

export async function handleVolcanoes(context, deps) {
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
        if (parsed && Array.isArray(parsed.volcanoes)) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, 200, { "x-exo-volcanoes": "cache" });
          }
        }
      }
    } catch (e) { /* ignore */ }
  }

  let upstreamError = "";
  try {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
    const res = await fetchFn(UPSTREAM, {
      headers: { "user-agent": UA, accept: "application/json, text/plain, */*" },
      signal: ctl ? ctl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (res.ok) {
      const text = await res.text();
      const parsed = JSON.parse(text);
      const body = volcanoesMod.normalize(parsed, now);
      if (body.status === "live") {
        memLastGood = body;
        const resp = json(body, 200, { "x-exo-volcanoes": "live" });
        const puts = [];
        if (cache) puts.push(cache.put(cacheReq, resp.clone()).catch(() => {}));
        puts.push(writeKv(env, body));
        if (context && typeof context.waitUntil === "function") {
          context.waitUntil(Promise.all(puts));
        } else {
          await Promise.all(puts);
        }
        return resp;
      }
      upstreamError = body.error || "unexpected_payload";
    } else {
      upstreamError = "http_" + res.status;
    }
  } catch (err) {
    upstreamError = err && err.name === "AbortError" ? "timeout" : "network_error";
  }

  const fallback = cachedPayload || (await readKv(env)) || memLastGood;
  if (fallback) {
    const stale = Object.assign({}, fallback, {
      status: "stale",
      stale: true,
      staleReason: upstreamError || "fallback",
    });
    return json(stale, 200, {
      "cache-control": "public, max-age=300, s-maxage=300, stale-while-revalidate=1800",
      "x-exo-volcanoes": "stale",
    });
  }

  return json(volcanoesMod.unavailable(now, upstreamError || "USGS Volcano API unavailable"), 200, {
    "cache-control": "no-store",
    "x-exo-volcanoes": "unavailable",
  });
}

export async function onRequestGet(context) {
  return handleVolcanoes(context);
}

export function _resetMemCacheForTest() {
  memLastGood = null;
}
