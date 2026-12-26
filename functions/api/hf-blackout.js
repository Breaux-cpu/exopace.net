// Live NOAA SWPC D-RAP HF radio absorption for /mission/ and /system/.
// Public NOAA SWPC source, no key:
// - https://services.swpc.noaa.gov/text/drap_global_frequencies.txt
// Edge copy: 5 minutes (caches.default). Always answers JSON; when SWPC is unreachable it returns
// HTTP 200 with status "unavailable" (never fake data).
// GET|HEAD /api/hf-blackout

import Drap from "../../assets/exo-drap.js";
const { parseDrap, unavailable } = Drap;

const FEED = "https://services.swpc.noaa.gov/text/drap_global_frequencies.txt";
const TTL = 300;
const TIMEOUT_MS = 8000;
const UA = { accept: "text/plain", "user-agent": "EXOpace/1.0 (+https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/hf-blackout";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function getText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal });
    if (!res.ok) return { text: null, error: "NOAA SWPC answered HTTP " + res.status };
    return { text: await res.text(), error: null };
  } catch (e) {
    return { text: null, error: e && e.name === "AbortError" ? "NOAA SWPC timed out after 8 s" : "NOAA SWPC could not be reached" };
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
        const stored = Number(hit.headers.get("x-drap-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-drap-source", "edge-cache");
        headers.set("x-drap-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* cache trouble never blocks the live read */ }
  }
  const got = await getText(FEED);
  const body = got.text ? parseDrap(got.text, Date.now()) : unavailable(Date.now(), got.error);
  if (body.status !== "live") {
    return reply(body, method, { "cache-control": "no-store", "x-drap-source": "unavailable", "x-drap-age-s": "0" });
  }
  const res = reply(body, "GET", {
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=600",
    "x-drap-source": "swpc-drap",
    "x-drap-age-s": "0",
    "x-drap-fetched-ms": String(Date.now()),
  });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch { /* ignore */ }
  }
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
