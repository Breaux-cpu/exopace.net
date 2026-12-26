/* Live USGS M4.5+ earthquakes (past day) for /mission/ and /system/.
   Public-domain USGS source, no key:
   - https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson
   Edge copy: 5 minutes (caches.default). Always answers JSON; when USGS is unreachable it returns
   HTTP 200 with status "unavailable" so the browser console stays clean and the pages explain it.
   GET|HEAD /api/seismic            newest first
   GET|HEAD /api/seismic?sort=mag  largest magnitude first */

import Seismic from "../../assets/exo-seismic.js";
const { normalize, unavailable } = Seismic;

const FEED = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
const TTL = 300;
const TIMEOUT_MS = 5000;
const UA = { accept: "application/json", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/seismic";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function byMag(body) {
  const events = Seismic.sortEvents(body.events.slice(), "mag");
  return Object.assign({}, body, { events, sort: "mag" });
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), { status: 405, headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const wantMag = new URL(ctx.request.url).searchParams.get("sort") === "mag";
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-seismic-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-seismic-source", "edge-cache");
        headers.set("x-seismic-age-s", String(age));
        if (wantMag && method !== "HEAD") {
          const body = byMag(await hit.json());
          headers.delete("content-length");
          return new Response(JSON.stringify(body), { status: 200, headers });
        }
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* cache trouble never blocks the live read */ }
  }
  const feed = await getJson(FEED);
  let body = feed ? normalize(feed, Date.now()) : unavailable(Date.now());
  if (body.status === "live") body.sort = "time";
  if (body.status !== "live") {
    return reply(wantMag ? Object.assign({}, body, { sort: "mag" }) : body, method, { "cache-control": "no-store", "x-seismic-source": "unavailable", "x-seismic-age-s": "0" });
  }
  const res = reply(body, "GET", {
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=600",
    "x-seismic-source": "usgs",
    "x-seismic-age-s": "0",
    "x-seismic-fetched-ms": String(Date.now()),
  });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch { /* ignore */ }
  }
  if (wantMag) {
    const headers = new Headers(res.headers);
    return new Response(method === "HEAD" ? null : JSON.stringify(byMag(body)), { status: 200, headers });
  }
  if (method === "HEAD") {
    const headers = new Headers(res.headers);
    return new Response(null, { status: 200, headers });
  }
  return res;
}
