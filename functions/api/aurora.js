/* Live NOAA SWPC OVATION global aurora forecast for /mission/ and /system/.
   Public NOAA SWPC source, no key:
   - https://services.swpc.noaa.gov/json/ovation_aurora_latest.json
   Downsamples the 65,160 raw coordinates into 2 deg lat x 4 deg lon cells keeping only probability >= 10.
   Edge copy: 5 minutes (caches.default). Always answers JSON; when SWPC is unreachable it returns
   HTTP 200 with status "unavailable" (never fake data).
   GET|HEAD /api/aurora */

import Aurora from "../../assets/exo-aurora.js";
const { normalize, unavailable } = Aurora;

const FEED = "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json";
const TTL = 300;
const TIMEOUT_MS = 8000;
const UA = { accept: "application/json", "user-agent": "EXOpace/1.0 (+https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/aurora";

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
    if (!res.ok) return { feed: null, error: "NOAA SWPC answered HTTP " + res.status };
    try {
      return { feed: await res.json(), error: null };
    } catch {
      return { feed: null, error: "NOAA SWPC returned invalid JSON" };
    }
  } catch (e) {
    return { feed: null, error: e && e.name === "AbortError" ? "NOAA SWPC timed out after 8 s" : "NOAA SWPC could not be reached" };
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: {
        "content-type": "application/json; charset=utf-8",
        allow: "GET, HEAD",
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      },
    });
  }
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-aurora-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-aurora-source", "edge-cache");
        headers.set("x-aurora-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* cache trouble never blocks the live read */ }
  }
  const got = await getJson(FEED);
  const body = got.feed ? normalize(got.feed, Date.now()) : unavailable(Date.now(), got.error);
  if (body.status !== "live") {
    return reply(body, method, { "cache-control": "no-store", "x-aurora-source": "unavailable", "x-aurora-age-s": "0" });
  }
  const res = reply(body, "GET", {
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=600",
    "x-aurora-source": "swpc-ovation",
    "x-aurora-age-s": "0",
    "x-aurora-fetched-ms": String(Date.now()),
  });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch { /* ignore */ }
  }
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
