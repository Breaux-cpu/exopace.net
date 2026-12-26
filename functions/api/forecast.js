/* 12-Hour Tactical Surface Forecast proxy for /mission/ STATION panel.
   Primary (US & territories): NWS api.weather.gov 2-hop lookup
     1) https://api.weather.gov/points/{lat},{lon} (24h edge cache by 0.01 deg grid key)
     2) properties.forecastHourly (30m edge cache + TLE_KV stale fallback)
   Global Fallback (non-US 404, offshore 500 or null forecastHourly):
     MET Norway Locationforecast 2.0 compact (CC BY 4.0 / NLOD 2.0, requires attribution)
     - 4-decimal coords per MET Norway TOS
     - Custom identifying User-Agent (never Dalvik/generic)
     - Honors Expires + If-Modified-Since (304 Not Modified) + TLE_KV stale fallback
   GET|HEAD /api/forecast?lat=<lat>&lon=<lon> */

import Forecast from "../../assets/exo-forecast.js";
const { roundGridKey, extractPeriods, extractMetNoPeriods, summarize12h } = Forecast;

const POINTS_TTL = 86400;
const HOURLY_TTL = 1800;
const METNO_MIN_TTL = 300;
const METNO_MAX_TTL = 3600;
const KV_TTL = 7200;
const TIMEOUT_MS = 10000;
const UA = "EXOpace/1.0 (https://exopace.net)";
const NWS_HEADERS = {
  accept: "application/geo+json",
  "user-agent": UA,
};

function reply(body, method, status, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

async function fetchWithTimeout(url, headers, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers, signal: ctl.signal });
    let data = null;
    if (res.status !== 304) {
      try { data = await res.json(); } catch { data = null; }
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      expires: res.headers ? res.headers.get("expires") : null,
      lastModified: res.headers ? res.headers.get("last-modified") : null,
    };
  } catch {
    return { ok: false, status: 0, data: null, expires: null, lastModified: null };
  } finally {
    clearTimeout(timer);
  }
}

function ttlFromExpires(expiresHeader, nowMs) {
  if (!expiresHeader) return HOURLY_TTL;
  const expMs = Date.parse(expiresHeader);
  if (!Number.isFinite(expMs)) return HOURLY_TTL;
  const sec = Math.floor((expMs - (nowMs || Date.now())) / 1000);
  if (!Number.isFinite(sec) || sec <= 0) return METNO_MIN_TTL;
  return Math.max(METNO_MIN_TTL, Math.min(METNO_MAX_TTL, sec));
}

async function handleMetNoFallback(lat, lon, gridKey, method, ctx, fetchImpl, cache, kv) {
  const lat4 = lat.toFixed(4);
  const lon4 = lon.toFixed(4);
  const metCacheReq = new Request("https://exopace.net/api/forecast/_metno/" + encodeURIComponent(gridKey));
  const kvKey = "forecast:metno:v1:" + gridKey;
  const nowMs = Date.now();

  if (cache) {
    try {
      const hit = await cache.match(metCacheReq);
      if (hit) {
        const cachedPayload = await hit.json();
        return reply(Object.assign({}, cachedPayload, { source: "edge-cache" }), method, 200, {
          "cache-control": "public, max-age=" + HOURLY_TTL,
        });
      }
    } catch { /* ignore */ }
  }

  let kvEntry = null;
  if (kv) {
    try {
      kvEntry = await kv.get(kvKey, "json");
    } catch { kvEntry = null; }
  }

  if (kvEntry && kvEntry.payload && typeof kvEntry.expiresAt === "number" && kvEntry.expiresAt > nowMs) {
    const remTtl = Math.max(60, Math.min(METNO_MAX_TTL, Math.floor((kvEntry.expiresAt - nowMs) / 1000)));
    return reply(Object.assign({}, kvEntry.payload, { source: "kv-cache" }), method, 200, {
      "cache-control": "public, max-age=" + remTtl,
    });
  }

  const reqHeaders = {
    accept: "application/json",
    "user-agent": UA,
  };
  if (kvEntry && kvEntry.lastModified) {
    reqHeaders["if-modified-since"] = kvEntry.lastModified;
  }

  const metUrl = "https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=" + lat4 + "&lon=" + lon4;
  const res = await fetchWithTimeout(metUrl, reqHeaders, fetchImpl);

  let payload = null;
  let source = "live";
  let ttl = ttlFromExpires(res.expires, nowMs);
  let lastModified = res.lastModified || (kvEntry && kvEntry.lastModified) || null;

  if (res.status === 304 && kvEntry && kvEntry.payload) {
    payload = Object.assign({}, kvEntry.payload, { source: "not-modified" });
    source = "not-modified";
  } else if ((res.status === 200 || res.status === 203) && res.data && res.data.properties && Array.isArray(res.data.properties.timeseries)) {
    const periods = extractMetNoPeriods(res.data, 12);
    const summary = summarize12h(periods, "metno");
    payload = {
      status: "ok",
      provider: "metno",
      source: "live",
      attribution: "Data from MET Norway",
      license: "CC BY 4.0 / NLOD 2.0",
      licenseUrl: "https://api.met.no/doc/License",
      deprecated: res.status === 203 ? true : undefined,
      lat: Number(lat4),
      lon: Number(lon4),
      updatedAt: (res.data.properties.meta && res.data.properties.meta.updated_at) || new Date(nowMs).toISOString(),
      summary: summary,
      periods: periods,
    };
  } else if (kvEntry && kvEntry.payload) {
    payload = Object.assign({}, kvEntry.payload, { source: "kv-stale" });
    source = "kv-stale";
    ttl = 120;
  }

  if (!payload) {
    return reply({
      status: "unavailable",
      provider: "metno",
      note: "MET Norway forecast temporarily unavailable",
      lat: Number(lat4),
      lon: Number(lon4),
      periods: [],
      summary: null,
    }, method, 200, { "cache-control": "public, max-age=120" });
  }

  if (source !== "kv-stale") {
    const expiresAt = nowMs + ttl * 1000;
    if (cache && ctx.waitUntil) {
      try {
        ctx.waitUntil(cache.put(metCacheReq, new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "public, max-age=" + ttl,
          },
        })));
      } catch { /* ignore */ }
    }
    if (kv && ctx.waitUntil) {
      try {
        ctx.waitUntil(kv.put(kvKey, JSON.stringify({
          payload,
          lastModified,
          expiresAt,
        }), { expirationTtl: KV_TTL }));
      } catch { /* ignore */ }
    }
  }

  return reply(Object.assign({}, payload, { source }), method, 200, {
    "cache-control": "public, max-age=" + ttl,
  });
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
    const pts = await fetchWithTimeout(ptsUrl, NWS_HEADERS, fetchImpl);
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
        provider: "nws",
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
    return handleMetNoFallback(lat, lon, gridKey, method, ctx, fetchImpl, cache, kv);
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
    const hr = await fetchWithTimeout(pointMeta.forecastHourly, NWS_HEADERS, fetchImpl);
    if (hr.ok && hr.data && hr.data.properties && Array.isArray(hr.data.properties.periods)) {
      const periods = extractPeriods(hr.data, 12);
      const summary = summarize12h(periods, "nws");
      payload = {
        status: "ok",
        provider: "nws",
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
          payload = Object.assign({ provider: "nws" }, stale, { source: "kv-stale" });
          source = "kv-stale";
        }
      } catch { /* ignore */ }
    }
  }

  if (!payload) {
    return reply({
      status: "unavailable",
      provider: "nws",
      note: "NWS hourly forecast temporarily unavailable",
      periods: [],
      summary: null,
    }, method, 200, { "cache-control": "public, max-age=120" });
  }

  return reply(Object.assign({ provider: "nws" }, payload, { source: source }), method, 200, {
    "cache-control": "public, max-age=" + HOURLY_TTL,
  });
}
