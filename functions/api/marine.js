/* Nearest NDBC marine buoy for /mission/ Station panel.
   Proxies https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt (no CORS upstream, public domain).
   15-min edge cache on raw NDBC table + TLE_KV stale fallback.
   GET|HEAD /api/marine?lat=<lat>&lon=<lon> */

import Marine from "../../assets/exo-marine.js";
const { NDBC_URL, MAX_RANGE_KM, parseLatestObs, findNearest } = Marine;

const TTL = 900;
const KV_KEY = "marine:ndbc:v1";
const KV_TTL = 7200;
const TIMEOUT_MS = 10000;
const UA = { accept: "text/plain", "user-agent": "exopace.net (https://exopace.net)" };
const RAW_CACHE_KEY = "https://exopace.net/api/marine/_raw";

function reply(body, method, status, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  const url = new URL(ctx.request.url);
  const latStr = url.searchParams.get("lat");
  const lonStr = url.searchParams.get("lon");
  const lat = latStr != null && latStr.trim() !== "" ? Number(latStr) : NaN;
  const lon = lonStr != null && lonStr.trim() !== "" ? Number(lonStr) : NaN;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return reply({ error: "Valid lat (-90..90) and lon (-180..180) query parameters are required" }, method, 400, {
      "cache-control": "no-store",
    });
  }

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const rawKey = new Request(RAW_CACHE_KEY);
  let rawText = null;
  let source = "live";
  let ageS = 0;

  if (cache) {
    try {
      const hit = await cache.match(rawKey);
      if (hit) {
        rawText = await hit.text();
        const stored = Number(hit.headers.get("x-marine-fetched-ms")) || 0;
        ageS = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        source = "edge-cache";
      }
    } catch { /* ignore */ }
  }

  const now = Date.now();
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  if (!rawText) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(NDBC_URL, { headers: UA, signal: ctl.signal });
      if (res.ok) rawText = await res.text();
    } catch {
      rawText = null;
    } finally {
      clearTimeout(timer);
    }

    if (rawText) {
      source = "live";
      if (cache && ctx.waitUntil) {
        try {
          ctx.waitUntil(cache.put(rawKey, new Response(rawText, {
            status: 200,
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "cache-control": "public, max-age=" + TTL,
              "x-marine-fetched-ms": String(now),
            },
          })));
        } catch { /* ignore */ }
      }
      if (kv && ctx.waitUntil) {
        try {
          ctx.waitUntil(kv.put(KV_KEY, rawText, { expirationTtl: KV_TTL }));
        } catch { /* ignore */ }
      }
    } else if (kv) {
      try {
        const stale = await kv.get(KV_KEY, "text");
        if (stale) {
          rawText = stale;
          source = "kv-stale";
        }
      } catch { /* ignore */ }
    }
  }

  if (!rawText) {
    return reply({
      status: "unavailable",
      inland: false,
      maxRangeKm: MAX_RANGE_KM,
      observer: { lat, lon },
      nearest: null,
      nearestWave: null,
      stationCount: 0,
      updatedAt: new Date(now).toISOString(),
      source: "NOAA NDBC",
    }, method, 200, {
      "cache-control": "no-store",
      "x-marine-source": "unavailable",
      "x-marine-age-s": "0",
    });
  }

  const stations = parseLatestObs(rawText);
  const body = findNearest(stations, lat, lon, MAX_RANGE_KM, now);
  if (source === "kv-stale") body.stale = true;

  return reply(body, method, 200, {
    "cache-control": "public, max-age=300",
    "x-marine-source": source,
    "x-marine-age-s": String(ageS),
  });
}
