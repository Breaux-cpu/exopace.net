/* Live NOAA HMS Wildfire Smoke polygons for /mission/.
   Public-domain NOAA Hazard Mapping System via ArcGIS GeoJSON mirror, no key.
   Edge copy: 30 minutes (caches.default) + TLE_KV stale fallback.
   GET|HEAD /api/smoke */

import Smoke from "../../assets/exo-smoke.js";
const { HMS_URL, normalize } = Smoke;

const TTL = 1800;
const KV_KEY = "smoke:hms:v1";
const KV_TTL = 21600;
const TIMEOUT_MS = 10000;
const UA = { accept: "application/geo+json, application/json", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/smoke";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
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
        const stored = Number(hit.headers.get("x-smoke-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-smoke-source", "edge-cache");
        headers.set("x-smoke-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* ignore cache failure */ }
  }

  let geo = null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(HMS_URL, { headers: UA, signal: ctl.signal });
    if (res.ok) geo = await res.json();
  } catch {
    geo = null;
  } finally {
    clearTimeout(timer);
  }

  const now = Date.now();
  const body = normalize(geo, now);
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  if (body.status === "ok") {
    const out = reply(body, method, {
      "cache-control": "public, max-age=" + TTL,
      "x-smoke-source": "live",
      "x-smoke-age-s": "0",
      "x-smoke-fetched-ms": String(now),
    });
    if (cache && ctx.waitUntil) {
      try {
        const copy = reply(body, "GET", {
          "cache-control": "public, max-age=" + TTL,
          "x-smoke-source": "live",
          "x-smoke-age-s": "0",
          "x-smoke-fetched-ms": String(now),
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
      if (stale && stale.status === "ok") {
        stale.stale = true;
        return reply(stale, method, {
          "cache-control": "public, max-age=120",
          "x-smoke-source": "kv-stale",
          "x-smoke-age-s": "0",
        });
      }
    } catch { /* ignore */ }
  }

  return reply(body, method, {
    "cache-control": "no-store",
    "x-smoke-source": "unavailable",
    "x-smoke-age-s": "0",
  });
}
