/* Nearest NOAA CO-OPS coastal tide station & next High/Low predictions for /mission/ Station panel.
   Sources: NOAA CO-OPS MDAPI waterlevels stations (24h cache) + DataGetter hilo predictions (begin_date + range=48).
   Excludes Great Lakes stations (HTTP 400 on predictions) and returns status:"inland" beyond 250 km.
   GET|HEAD /api/tides?lat=<lat>&lon=<lon> */

import Tides from "../../assets/exo-tides.js";
const { STATIONS_URL, MAX_RANGE_KM, filterCoastalTidalStations, findNearestTideStation, buildPredictionsUrl, parsePredictions } = Tides;

const STATION_TTL = 86400;
const PRED_TTL = 3600;
const KV_KEY = "tides:coops:stations:v1";
const KV_TTL = 172800;
const TIMEOUT_MS = 10000;
const UA = { accept: "application/json", "user-agent": "exopace.net (https://exopace.net)" };
const STATION_CACHE_KEY = "https://exopace.net/api/tides/_stations_v1";

function reply(body, method, status, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

async function fetchJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal });
    if (!res.ok) return { ok: false, status: res.status, json: null };
    const json = await res.json();
    return { ok: true, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: null };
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

  const now = Date.now();
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  const stReq = new Request(STATION_CACHE_KEY);

  let stations = null;
  let stationSource = "live";

  if (cache) {
    try {
      const hit = await cache.match(stReq);
      if (hit) {
        stations = await hit.json();
        stationSource = "edge-cache";
      }
    } catch { /* ignore */ }
  }

  if (!stations) {
    const res = await fetchJson(STATIONS_URL);
    if (res.ok && res.json) {
      stations = filterCoastalTidalStations(res.json);
      stationSource = "live";
      if (cache && ctx.waitUntil) {
        try {
          ctx.waitUntil(cache.put(stReq, new Response(JSON.stringify(stations), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + STATION_TTL },
          })));
        } catch { /* ignore */ }
      }
      if (kv && ctx.waitUntil) {
        try {
          ctx.waitUntil(kv.put(KV_KEY, JSON.stringify(stations), { expirationTtl: KV_TTL }));
        } catch { /* ignore */ }
      }
    } else if (kv) {
      try {
        const saved = await kv.get(KV_KEY, "json");
        if (Array.isArray(saved) && saved.length) {
          stations = saved;
          stationSource = "kv-stale";
        }
      } catch { /* ignore */ }
    }
  }

  if (!stations || !stations.length) {
    return reply({
      status: "unavailable",
      fetchedAt: new Date(now).toISOString(),
      source: "unavailable",
    }, method, 200, { "cache-control": "no-store", "x-tides-source": "unavailable" });
  }

  const nearest = findNearestTideStation(stations, lat, lon, MAX_RANGE_KM);
  if (!nearest) {
    return reply({
      status: "inland",
      maxRangeKm: MAX_RANGE_KM,
      fetchedAt: new Date(now).toISOString(),
      source: stationSource,
    }, method, 200, { "cache-control": "public, max-age=1800", "x-tides-source": stationSource });
  }

  const predUrl = buildPredictionsUrl(nearest.station.id, now);
  const predCacheReq = new Request("https://exopace.net/api/tides/_pred_" + nearest.station.id + "_" + predUrl.slice(predUrl.indexOf("begin_date=")));
  let predJson = null;
  let predSource = "live";

  if (cache) {
    try {
      const hit = await cache.match(predCacheReq);
      if (hit) {
        predJson = await hit.json();
        predSource = "edge-cache";
      }
    } catch { /* ignore */ }
  }

  if (!predJson) {
    const pRes = await fetchJson(predUrl);
    if (pRes.ok && pRes.json && !pRes.json.error) {
      predJson = pRes.json;
      predSource = "live";
      if (cache && ctx.waitUntil) {
        try {
          ctx.waitUntil(cache.put(predCacheReq, new Response(JSON.stringify(predJson), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + PRED_TTL },
          })));
        } catch { /* ignore */ }
      }
    }
  }

  if (!predJson) {
    return reply({
      status: "unavailable",
      station: nearest.station,
      fetchedAt: new Date(now).toISOString(),
      source: "unavailable",
    }, method, 200, { "cache-control": "no-store", "x-tides-source": "unavailable" });
  }

  const parsed = parsePredictions(predJson, now);
  return reply({
    status: parsed.ok ? "ok" : "unavailable",
    station: nearest.station,
    datum: "MLLW",
    nextHigh: parsed.nextHigh,
    nextLow: parsed.nextLow,
    upcoming: parsed.upcoming,
    fetchedAt: new Date(now).toISOString(),
    source: predSource,
  }, method, 200, {
    "cache-control": "public, max-age=900",
    "x-tides-source": predSource,
  });
}
