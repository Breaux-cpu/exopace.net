/* NOAA NWPS Nearest River & Flood Gauges proxy for /mission/ STATION panel.
   Queries https://api.water.noaa.gov/nwps/v1/gauges bbox (never deprecated waterservices.usgs.gov).
   15-min edge cache + TLE_KV stale fallback.
   GET|HEAD /api/flood?lat=<lat>&lon=<lon> */

import Flood from "../../assets/exo-flood.js";
const { buildNwpsBboxUrl, parseNwpsGauges } = Flood;

const TTL = 900;
const KV_TTL = 7200;
const TIMEOUT_MS = 10000;
const HEADERS = {
  accept: "application/json",
  "user-agent": "EXOpace/1.0 (https://exopace.net)",
};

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

  const fetchImpl = typeof ctx.fetchImpl === "function" ? ctx.fetchImpl : fetch;
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  const bucketKey = lat.toFixed(1) + "," + lon.toFixed(1);
  const cacheReq = new Request("https://exopace.net/api/flood/_bbox/" + encodeURIComponent(bucketKey));
  const kvKey = "flood:nwps:v1:" + bucketKey;
  let rawJson = null;
  let source = "live";

  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        rawJson = await hit.json();
        source = "edge-cache";
      }
    } catch { /* ignore */ }
  }

  if (!rawJson) {
    const nwpsUrl = buildNwpsBboxUrl(lat, lon, 0.6);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetchImpl(nwpsUrl, { headers: HEADERS, signal: ctl.signal });
      if (res.ok) rawJson = await res.json();
    } catch {
      rawJson = null;
    } finally {
      clearTimeout(timer);
    }

    if (rawJson) {
      source = "live";
      if (cache && ctx.waitUntil) {
        try {
          ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(rawJson), {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "public, max-age=" + TTL,
            },
          })));
        } catch { /* ignore */ }
      }
      if (kv && ctx.waitUntil) {
        try {
          ctx.waitUntil(kv.put(kvKey, JSON.stringify(rawJson), { expirationTtl: KV_TTL }));
        } catch { /* ignore */ }
      }
    } else if (kv) {
      try {
        const stale = await kv.get(kvKey, "json");
        if (stale) {
          rawJson = stale;
          source = "kv-stale";
        }
      } catch { /* ignore */ }
    }
  }

  if (!rawJson) {
    return reply({
      status: "none",
      source: "unavailable",
      count: 0,
      gauges: [],
    }, method, 200, { "cache-control": "public, max-age=120" });
  }

  const parsed = parseNwpsGauges(rawJson, lat, lon, { maxCount: 5 });
  if (!parsed.gauges.length) {
    return reply({
      status: "none",
      source: source,
      count: 0,
      gauges: [],
    }, method, 200, { "cache-control": "public, max-age=" + TTL });
  }

  return reply({
    status: "ok",
    source: source,
    count: parsed.totalActive,
    gauges: parsed.gauges,
  }, method, 200, { "cache-control": "public, max-age=" + TTL });
}
