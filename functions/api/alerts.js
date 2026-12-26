/* Live GDACS Orange/Red global disaster alerts + NWS Extreme/Severe US alerts for /mission/ and /system/.
   Public sources, no key:
   - https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=Orange;Red (filtered to iscurrent === "true")
   - https://api.weather.gov/alerts/active?severity=Extreme,Severe
   Edge copy: 5 minutes (caches.default). Always answers JSON; when both upstreams fail it returns HTTP 200
   with status "unavailable" (never fake data) so the browser console stays clean and the pages explain it.
   GET|HEAD /api/alerts */

import Alerts from "../../assets/exo-alerts.js";
const { normalize } = Alerts;

const GDACS_FEED = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=Orange;Red";
const NWS_FEED = "https://api.weather.gov/alerts/active?severity=Extreme,Severe";
const TTL = 300;
const TIMEOUT_MS = 8000;
const CACHE_KEY = "https://exopace.net/api/alerts";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function getJson(url, name, accept) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        accept: accept || "application/json",
        "user-agent": "EXOpace/1.0 (+https://exopace.net)",
      },
      signal: ctl.signal,
    });
    if (!res.ok) return { feed: null, error: name + " answered HTTP " + res.status };
    try {
      return { feed: await res.json(), error: null };
    } catch {
      return { feed: null, error: name + " returned invalid JSON" };
    }
  } catch (e) {
    return { feed: null, error: e && e.name === "AbortError" ? name + " timed out after 8 s" : name + " could not be reached" };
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
        const stored = Number(hit.headers.get("x-alerts-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-alerts-source", "edge-cache");
        headers.set("x-alerts-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* cache trouble never blocks the live read */ }
  }
  const [gSettled, nSettled] = await Promise.allSettled([
    getJson(GDACS_FEED, "GDACS", "application/json"),
    getJson(NWS_FEED, "NWS", "application/geo+json"),
  ]);
  const gGot = gSettled.status === "fulfilled" ? gSettled.value : { feed: null, error: "GDACS could not be reached" };
  const nGot = nSettled.status === "fulfilled" ? nSettled.value : { feed: null, error: "NWS could not be reached" };
  const body = normalize(gGot, nGot, Date.now());
  if (body.status === "unavailable") {
    return reply(body, method, { "cache-control": "no-store", "x-alerts-source": "unavailable", "x-alerts-age-s": "0" });
  }
  const res = reply(body, "GET", {
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=600",
    "x-alerts-source": body.status === "live" ? "gdacs+nws" : "partial",
    "x-alerts-age-s": "0",
    "x-alerts-fetched-ms": String(Date.now()),
  });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch { /* ignore */ }
  }
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
