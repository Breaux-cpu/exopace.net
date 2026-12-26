/* Live NOAA/NWS National Water Prediction Service (NWPS) National Flood-Gauge Status.
   Proxies riv_gauges MapServer layer 0 (observed action+) and layer 15 (full-period forecast).
   Edge cache: 10 minutes (caches.default) + 24 h TLE_KV stale fallback.
   GET|HEAD /api/flood-national */

import FloodNational from "../../assets/exo-flood-national.js";
const { buildLayerUrl, normalize } = FloodNational;

const TTL = 600;
const KV_KEY = "flood-national:v1";
const KV_TTL = 86400;
const TIMEOUT_MS = 10000;
const UA = { accept: "application/geo+json, application/json", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/flood-national";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function fetchLayer(layerId, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await (fetchImpl || fetch)(buildLayerUrl(layerId), { headers: UA, signal: ctl.signal });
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

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-flood-nat-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-flood-nat-source", "edge-cache");
        headers.set("x-flood-nat-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* ignore cache failure */ }
  }

  const [obsGeo, fcstGeo] = await Promise.all([fetchLayer(0, fetch), fetchLayer(15, fetch)]);
  const now = Date.now();
  const body = normalize(obsGeo, fcstGeo, now);
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  if (body.status === "ok" || body.status === "quiet") {
    const out = reply(body, method, {
      "cache-control": "public, max-age=" + TTL,
      "x-flood-nat-source": body.partial ? "live-partial" : "live",
      "x-flood-nat-age-s": "0",
      "x-flood-nat-fetched-ms": String(now),
    });
    if (cache && ctx.waitUntil) {
      try {
        const copy = reply(body, "GET", {
          "cache-control": "public, max-age=" + TTL,
          "x-flood-nat-source": body.partial ? "live-partial" : "live",
          "x-flood-nat-age-s": "0",
          "x-flood-nat-fetched-ms": String(now),
        });
        ctx.waitUntil(cache.put(key, copy));
      } catch { /* ignore */ }
    }
    if (kv && ctx.waitUntil) {
      try {
        ctx.waitUntil(kv.put(KV_KEY, JSON.stringify(body), { expirationTtl: KV_TTL }));
      } catch { /* ignore */ }
    }
    return out;
  }

  if (kv) {
    try {
      const stale = await kv.get(KV_KEY, "json");
      if (stale && (stale.status === "ok" || stale.status === "quiet")) {
        stale.stale = true;
        return reply(stale, method, {
          "cache-control": "public, max-age=120",
          "x-flood-nat-source": "kv-stale",
          "x-flood-nat-age-s": "0",
        });
      }
    } catch { /* ignore */ }
  }

  return reply(body, method, {
    "cache-control": "no-store",
    "x-flood-nat-source": "unavailable",
    "x-flood-nat-age-s": "0",
  });
}
