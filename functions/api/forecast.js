/* NWS 12-Hour Tactical Surface Forecast proxy for /mission/ STATION panel.
   2-hop lookup:
     1) https://api.weather.gov/points/{lat},{lon} (24h edge cache by 0.01 deg grid key)
     2) properties.forecastHourly (30m edge cache + TLE_KV stale fallback)
   Non-US (404) & offshore (500 or null forecastHourly) return HTTP 200 { status: "unsupported" }.
   GET|HEAD /api/forecast?lat=<lat>&lon=<lon> */

import Forecast from "../../assets/exo-forecast.js";
const { roundGridKey, extractPeriods, summarize12h } = Forecast;

const POINTS_TTL = 86400;
const HOURLY_TTL = 1800;
const KV_TTL = 7200;
const TIMEOUT_MS = 10000;
const NWS_HEADERS = {
  accept: "application/geo+json",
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

async function fetchJsonWithTimeout(url, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers: NWS_HEADERS, signal: ctl.signal });
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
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

  const fetchImpl = typeof ctx.fetchImpl === "function" ? ctx.fetchImpl : fetch;
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;

  const gridKey = roundGridKey(lat, lon);
  const pointsCacheReq = new Request("https://exopace.net/api/forecast/_points/" + encodeURIComponent(gridKey));
  let pointMeta = null;

  if (cache) {
    try {
      const hit = await cache.match(pointsCacheReq);
      if (hit) pointMeta = await hit.json();
    } catch { /* ignore */ }
  }

  if (!pointMeta) {
    const ptsUrl = "https://api.weather.gov/points/" + lat.toFixed(4) + "," + lon.toFixed(4);
    const pts = await fetchJsonWithTimeout(ptsUrl, fetchImpl);
    if (pts.status === 404 || pts.status === 500) {
      pointMeta = { unsupported: true };
    } else if (pts.ok && pts.data && pts.data.properties) {
      const p = pts.data.properties;
      if (!p.forecastHourly) {
        pointMeta = { unsupported: true };
      } else {
        const rel = p.relativeLocation && p.relativeLocation.properties ? p.relativeLocation.properties : null;
        const loc = rel && rel.city ? (rel.city + (rel.state ? ", " + rel.state : "")) : "";
        pointMeta = {
          unsupported: false,
          gridId: p.gridId || "",
          gridX: p.gridX,
          gridY: p.gridY,
          location: loc,
          forecastHourly: p.forecastHourly,
        };
      }
    } else {
      return reply({
        status: "unavailable",
        note: "NWS points service temporarily unavailable",
        periods: [],
        summary: null,
      }, method, 200, { "cache-control": "public, max-age=120" });
    }

    if (cache && ctx.waitUntil) {
      try {
        ctx.waitUntil(cache.put(pointsCacheReq, new Response(JSON.stringify(pointMeta), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=" + (pointMeta.unsupported ? 3600 : POINTS_TTL),
          },
        })));
      } catch { /* ignore */ }
    }
  }

  if (pointMeta.unsupported) {
    return reply({
      status: "unsupported",
      note: "US & territories only",
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      periods: [],
      summary: null,
    }, method, 200, { "cache-control": "public, max-age=3600" });
  }

  const hourlyCacheReq = new Request(
    "https://exopace.net/api/forecast/_hourly/" +
    encodeURIComponent(pointMeta.gridId + "_" + pointMeta.gridX + "_" + pointMeta.gridY)
  );
  const kvKey = "forecast:nws:v1:" + pointMeta.gridId + ":" + pointMeta.gridX + "," + pointMeta.gridY;
  let payload = null;
  let source = "live";

  if (cache) {
    try {
      const hit = await cache.match(hourlyCacheReq);
      if (hit) {
        payload = await hit.json();
        source = "edge-cache";
      }
    } catch { /* ignore */ }
  }

  if (!payload) {
    const hr = await fetchJsonWithTimeout(pointMeta.forecastHourly, fetchImpl);
    if (hr.ok && hr.data && hr.data.properties && Array.isArray(hr.data.properties.periods)) {
      const periods = extractPeriods(hr.data, 12);
      const summary = summarize12h(periods);
      payload = {
        status: "ok",
        source: "live",
        gridId: pointMeta.gridId,
        location: pointMeta.location,
        updatedAt: hr.data.properties.updateTime || hr.data.properties.generatedAt || new Date().toISOString(),
        summary: summary,
        periods: periods,
      };
      if (cache && ctx.waitUntil) {
        try {
          ctx.waitUntil(cache.put(hourlyCacheReq, new Response(JSON.stringify(payload), {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "public, max-age=" + HOURLY_TTL,
            },
          })));
        } catch { /* ignore */ }
      }
      if (kv && ctx.waitUntil) {
        try {
          ctx.waitUntil(kv.put(kvKey, JSON.stringify(payload), { expirationTtl: KV_TTL }));
        } catch { /* ignore */ }
      }
    } else if (kv) {
      try {
        const stale = await kv.get(kvKey, "json");
        if (stale && stale.periods) {
          payload = Object.assign({}, stale, { source: "kv-stale" });
          source = "kv-stale";
        }
      } catch { /* ignore */ }
    }
  }

  if (!payload) {
    return reply({
      status: "unavailable",
      note: "NWS hourly forecast temporarily unavailable",
      periods: [],
      summary: null,
    }, method, 200, { "cache-control": "public, max-age=120" });
  }

  return reply(Object.assign({}, payload, { source: source }), method, 200, {
    "cache-control": "public, max-age=" + HOURLY_TTL,
  });
}
