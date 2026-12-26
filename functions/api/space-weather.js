/* Live NOAA SWPC space weather for /mission/ and /system/.
   Public-domain NOAA sources, no key:
   - https://services.swpc.noaa.gov/products/noaa-scales.json (current R/S/G scales, key "0")
   - https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json (3-hour planetary Kp)
   - https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json (GOES X-ray flare class)
   - https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json (72h Kp forecast)
   Edge copy: 5 minutes (caches.default). Always answers JSON; when NOAA is unreachable it returns
   HTTP 200 with status "unavailable" so the browser console stays clean and the pages explain it.
   GET|HEAD /api/space-weather */

import SpaceWeather from "../../assets/exo-space-weather.js";
const { normalize, parseProtons } = SpaceWeather;

const SCALES = "https://services.swpc.noaa.gov/products/noaa-scales.json";
const KP = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";
const FLARES = "https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json";
const KP_FORECAST = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index-forecast.json";
const SOLAR_WIND = "https://services.swpc.noaa.gov/products/geospace/propagated-solar-wind-1-hour.json";
const PROTONS_PRIMARY = "https://services.swpc.noaa.gov/json/goes/primary/integral-protons-plot-6-hour.json";
const PROTONS_SECONDARY = "https://services.swpc.noaa.gov/json/goes/secondary/integral-protons-plot-6-hour.json";
const KYOTO_DST = "https://services.swpc.noaa.gov/products/kyoto-dst.json";
const TTL = 300;
const TIMEOUT_MS = 5000;
const EXTENDED_TIMEOUT_MS = 8000;
const UA = { accept: "application/json", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/space-weather";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

async function getJson(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || TIMEOUT_MS);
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

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), { status: 405, headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-swpc-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-swpc-source", "edge-cache");
        headers.set("x-swpc-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* cache trouble never blocks the live read */ }
  }
  const settled = await Promise.allSettled([
    getJson(SCALES, TIMEOUT_MS),
    getJson(KP, TIMEOUT_MS),
    getJson(FLARES, EXTENDED_TIMEOUT_MS),
    getJson(KP_FORECAST, EXTENDED_TIMEOUT_MS),
    getJson(SOLAR_WIND, EXTENDED_TIMEOUT_MS),
    getJson(PROTONS_PRIMARY, EXTENDED_TIMEOUT_MS),
    getJson(KYOTO_DST, EXTENDED_TIMEOUT_MS),
  ]);
  const scales = settled[0].status === "fulfilled" ? settled[0].value : null;
  const kp = settled[1].status === "fulfilled" ? settled[1].value : null;
  const flares = settled[2].status === "fulfilled" ? settled[2].value : null;
  const kpForecast = settled[3].status === "fulfilled" ? settled[3].value : null;
  const solarWind = settled[4].status === "fulfilled" ? settled[4].value : null;
  let protons = settled[5].status === "fulfilled" ? settled[5].value : null;
  const dst = settled[6].status === "fulfilled" ? settled[6].value : null;
  const now = Date.now();
  const parsedPrimary = parseProtons(protons, now);
  if (!parsedPrimary || parsedPrimary.stale) {
    const secondary = await getJson(PROTONS_SECONDARY, EXTENDED_TIMEOUT_MS);
    const parsedSecondary = parseProtons(secondary, now);
    if (parsedSecondary && (!parsedPrimary || !parsedSecondary.stale)) {
      protons = secondary;
    }
  }
  const body = normalize(scales, kp, now, flares, kpForecast, solarWind, protons, dst);
  if (body.status === "unavailable") {
    return reply(body, method, { "cache-control": "no-store", "x-swpc-source": "unavailable", "x-swpc-age-s": "0" });
  }
  const res = reply(body, "GET", {
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=600",
    "x-swpc-source": "noaa-swpc",
    "x-swpc-age-s": "0",
    "x-swpc-fetched-ms": String(Date.now()),
  });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, res.clone())); } catch { /* ignore */ }
  }
  if (method === "HEAD") {
    const headers = new Headers(res.headers);
    return new Response(null, { status: 200, headers });
  }
  return res;
}
