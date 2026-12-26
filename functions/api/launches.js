/* Upcoming orbital launches proxy: The Space Devs Launch Library 2 (v2.3.0 normal mode).
   Rate limit is 15 req/hr on ll.thespacedevs.com (shared across Cloudflare egress IPs), so we combine:
   1) Cloudflare caches.default with a 45-minute TTL (s-maxage=2700, stale-while-revalidate=3600)
   2) TLE_KV persistence (key "launches:v1:latest", TTL 86400s) when bound
   3) In-isolate last-good memory fallback
   4) Automatic cold-start fallback to The Space Devs' official unthrottled mirror
      (https://lldev.thespacedevs.com/2.3.0/launches/upcoming/?limit=10) when primary returns 429/error
      and no cached/KV snapshot exists yet.
   GET /api/launches */

import launchesMod from "../../assets/exo-launches.js";

const UPSTREAM = "https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=10";
const MIRROR_UPSTREAM = "https://lldev.thespacedevs.com/2.3.0/launches/upcoming/?limit=10";
const CACHE_KEY = "https://exopace.net/_cache/launches/v1";
const KV_KEY = "launches:v1:latest";
const TTL_SEC = 2700; // 45 minutes
const SWR_SEC = 3600;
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
    if (raw && Array.isArray(raw.launches) && raw.launches.length) return raw;
  } catch (e) { /* KV miss or unbound */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch (e) { /* best-effort KV persist */ }
}

function staleCopy(snapshot, reason) {
  return Object.assign({}, snapshot, {
    status: "stale",
    stale: true,
    staleReason: reason || "upstream_fallback",
  });
}

async function fetchJson(fetchFn, url) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, {
      headers: { "user-agent": UA, accept: "application/json" },
      signal: ctl ? ctl.signal : undefined,
    });
    if (timer) clearTimeout(timer);
    if (!res.ok) return { ok: false, status: res.status, error: "http_" + res.status };
    const raw = await res.json();
    return { ok: true, status: res.status, raw };
  } catch (err) {
    if (timer) clearTimeout(timer);
    return { ok: false, status: 0, error: err && err.name === "AbortError" ? "timeout" : "network_error" };
  }
}

export async function handleLaunches(context, deps) {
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
        if (parsed && Array.isArray(parsed.launches) && parsed.launches.length) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, 200, { "x-exo-launches": "cache" });
          }
        }
      }
    } catch (e) { /* ignore cache read error */ }
  }

  const primary = await fetchJson(fetchFn, UPSTREAM);
  if (primary.ok) {
    const body = launchesMod.normalize(primary.raw, now);
    if (body.status === "live") {
      memLastGood = body;
      const resp = json(body, 200, { "x-exo-launches": "live" });
      const puts = [];
      if (cache) puts.push(cache.put(cacheReq, resp.clone()).catch(() => {}));
      puts.push(writeKv(env, body));
      if (context && typeof context.waitUntil === "function") context.waitUntil(Promise.all(puts));
      else await Promise.all(puts);
      return resp;
    }
  }

  const upstreamError = primary.error || "unexpected_payload";

  // 1) Prefer last-good cached/KV/memory snapshot on 429/error
  const fallback = cachedPayload || (await readKv(env)) || memLastGood;
  if (fallback) {
    const stale = staleCopy(fallback, upstreamError);
    return json(stale, 200, {
      "cache-control": "public, max-age=300, s-maxage=300, stale-while-revalidate=3600",
      "x-exo-launches": "stale",
    });
  }

  // 2) Cold-start fallback to official unthrottled LL2 dev mirror if primary was 429/unavailable
  const mirror = await fetchJson(fetchFn, MIRROR_UPSTREAM);
  if (mirror.ok) {
    const body = launchesMod.normalize(mirror.raw, now);
    if (body.status === "live" && body.count > 0) {
      const mirrorBody = Object.assign({}, body, {
        stale: false,
        mirror: true,
        source: "The Space Devs (Launch Library 2 mirror)",
      });
      memLastGood = mirrorBody;
      const resp = json(mirrorBody, 200, { "x-exo-launches": "mirror" });
      const puts = [];
      if (cache) puts.push(cache.put(cacheReq, resp.clone()).catch(() => {}));
      puts.push(writeKv(env, mirrorBody));
      if (context && typeof context.waitUntil === "function") context.waitUntil(Promise.all(puts));
      else await Promise.all(puts);
      return resp;
    }
  }

  return json(launchesMod.unavailable(now, upstreamError || "Launch Library 2 unavailable"), 200, {
    "cache-control": "no-store",
    "x-exo-launches": "unavailable",
  });
}

export async function onRequestGet(context) {
  return handleLaunches(context);
}

export function _resetMemCacheForTest() {
  memLastGood = null;
}
