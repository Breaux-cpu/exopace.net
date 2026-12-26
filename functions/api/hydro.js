/* USGS Water Data OGC API + NOAA CO-OPS Hydro proxy.
   Migrated off retiring waterservices.usgs.gov (Q1 2027 shutdown) to:
     - https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items
     - https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items
   Preserves backward-compatible response shape { ok, status, gauges, tides }
   and legacy parseUsgs support for existing tests.
   GET|HEAD /api/hydro?site=<usgs_site>&station=<coops_station> */

const EDGE_TTL = 300;
const KV_TTL = 7200;
const TIMEOUT_MS = 8000;
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const HEADERS = {
  accept: "application/json",
  "user-agent": "EXOpace/1.0 (https://exopace.net)",
};

function finiteNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value > -999990 ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Number(value.trim());
  if (!Number.isFinite(parsed) || parsed <= -999990) return null;
  return parsed;
}

function seriesSite(series) {
  const codes = series && series.sourceInfo && series.sourceInfo.siteCode;
  const id = Array.isArray(codes) && codes[0] ? codes[0].value : null;
  return typeof id === "string" && id.trim() ? id.trim() : null;
}

function seriesPoint(series) {
  const geo = series && series.sourceInfo && series.sourceInfo.geoLocation && series.sourceInfo.geoLocation.geogLocation;
  if (!geo) return null;
  const lat = finiteNumber(geo.latitude);
  const lon = finiteNumber(geo.longitude);
  if (lat == null || lon == null) return null;
  return { lat, lon };
}

function seriesCode(series) {
  const codes = series && series.variable && series.variable.variableCode;
  const id = Array.isArray(codes) && codes[0] ? String(codes[0].value || "") : "";
  if (id.indexOf("00065") === 0) return "stageFt";
  if (id.indexOf("00060") === 0) return "flowCfs";
  return null;
}

function seriesValue(series) {
  const rows = series && series.values && series.values[0] && series.values[0].value;
  if (!Array.isArray(rows) || !rows.length) return null;
  return finiteNumber(rows[0].value);
}

function parseUsgsLegacy(payload) {
  const series = payload && payload.value && payload.value.timeSeries;
  if (!Array.isArray(series)) return [];
  const bySite = new Map();
  for (const row of series) {
    const site = seriesSite(row);
    const point = seriesPoint(row);
    const field = seriesCode(row);
    const value = seriesValue(row);
    if (!site || !point || !field || value == null) continue;
    const gauge = bySite.get(site) || { site, lat: point.lat, lon: point.lon, stageFt: null, flowCfs: null };
    gauge[field] = value;
    bySite.set(site, gauge);
  }
  return [...bySite.values()].filter((gauge) => gauge.stageFt != null || gauge.flowCfs != null);
}

export function extractUsgsSiteName(locPayload) {
  const features = locPayload && Array.isArray(locPayload.features) ? locPayload.features : [];
  for (const f of features) {
    const name = f && f.properties && f.properties.monitoring_location_name;
    if (typeof name === "string" && name.trim()) return name.trim();
  }
  return null;
}

export function parseUsgsOgc(payload, siteName, nowMs) {
  const features = payload && Array.isArray(payload.features) ? payload.features : [];
  if (!features.length) return [];
  const cutoff = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs - MAX_AGE_MS : Date.now() - MAX_AGE_MS;
  const bySite = new Map();
  for (const f of features) {
    const p = f && f.properties;
    const coords = f && f.geometry && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : null;
    if (!p || !coords || coords.length < 2) continue;
    const rawId = typeof p.monitoring_location_id === "string" ? p.monitoring_location_id.trim() : "";
    const site = rawId.replace(/^USGS-/i, "");
    const lon = finiteNumber(coords[0]);
    const lat = finiteNumber(coords[1]);
    if (!site || lat == null || lon == null) continue;
    const code = String(p.parameter_code || "");
    const field = code === "00065" ? "stageFt" : (code === "00060" ? "flowCfs" : null);
    if (!field) continue;
    const value = finiteNumber(p.value);
    if (value == null) continue;
    const timeStr = typeof p.time === "string" && p.time.trim() ? p.time.trim() : null;
    if (timeStr) {
      const ts = Date.parse(timeStr);
      if (Number.isFinite(ts) && ts < cutoff) continue;
    }
    const gauge = bySite.get(site) || {
      site,
      name: siteName || null,
      lat,
      lon,
      stageFt: null,
      flowCfs: null,
      updatedAt: timeStr,
    };
    gauge[field] = value;
    if (timeStr && (!gauge.updatedAt || timeStr > gauge.updatedAt)) gauge.updatedAt = timeStr;
    bySite.set(site, gauge);
  }
  return [...bySite.values()].filter((g) => g.stageFt != null || g.flowCfs != null);
}

export function parseUsgs(payload, siteName, nowMs) {
  if (payload && Array.isArray(payload.features)) {
    return parseUsgsOgc(payload, siteName, nowMs);
  }
  return parseUsgsLegacy(payload);
}

export function parseTides(payload) {
  if (!payload || payload.error) return [];
  const rows = Array.isArray(payload.data) ? payload.data : [];
  const meta = payload.metadata || {};
  const lat = finiteNumber(meta.lat);
  const lon = finiteNumber(meta.lon);
  const tides = [];
  for (const row of rows) {
    const levelM = finiteNumber(row && row.v);
    if (levelM == null) continue;
    tides.push({
      station: meta.id != null ? String(meta.id) : null,
      lat,
      lon,
      levelM,
      time: row && row.t ? String(row.t) : null,
    });
  }
  return tides;
}

async function readJson(url, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { headers: HEADERS, signal: ctl.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function reply(body, method, status, maxAge) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=" + (maxAge != null ? maxAge : EDGE_TTL),
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  };
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

export async function onRequest(context) {
  const method = context.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  const empty = { ok: false, status: "NO SITE", gauges: [], tides: [] };
  let site = "";
  let station = "";
  try {
    const url = new URL(context.request.url);
    site = (url.searchParams.get("site") || "").trim();
    station = (url.searchParams.get("station") || "").trim();
  } catch {
    return reply(empty, method, 200, EDGE_TTL);
  }
  if (!/^\d{6,15}$/.test(site)) site = "";
  if (!/^\d{6,10}$/.test(station)) station = "";
  if (!site && !station) return reply(empty, method, 200, EDGE_TTL);

  const fetchImpl = typeof context.fetchImpl === "function" ? context.fetchImpl : fetch;
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = context.env && context.env.TLE_KV ? context.env.TLE_KV : null;
  const cacheKey = "https://exopace.net/api/hydro/_v2/" + encodeURIComponent(site + "_" + station);
  const cacheReq = new Request(cacheKey);
  const kvKey = "hydro:v2:" + site + ":" + station;

  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const cached = await hit.json();
        return reply(Object.assign({}, cached, { source: "edge-cache" }), method, 200, EDGE_TTL);
      }
    } catch { /* ignore */ }
  }

  try {
    const jobs = [];
    if (site) {
      const ogcUrl = "https://api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items?f=json&monitoring_location_id=USGS-" +
        encodeURIComponent(site) + "&parameter_code=00065,00060";
      const locUrl = "https://api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items?f=json&id=USGS-" +
        encodeURIComponent(site);
      jobs.push(readJson(ogcUrl, fetchImpl), readJson(locUrl, fetchImpl));
    } else {
      jobs.push(Promise.resolve(null), Promise.resolve(null));
    }
    if (station) {
      const coopsUrl = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=" +
        encodeURIComponent(station) + "&product=water_level&datum=MLLW&time_zone=gmt&units=metric&format=json&date=latest";
      jobs.push(readJson(coopsUrl, fetchImpl));
    } else {
      jobs.push(Promise.resolve(null));
    }

    const [ogcJson, locJson, coopsJson] = await Promise.all(jobs);
    const siteName = extractUsgsSiteName(locJson);
    const gauges = site ? parseUsgsOgc(ogcJson, siteName) : [];
    const tides = station ? parseTides(coopsJson) : [];
    const live = gauges.length > 0 || tides.length > 0;

    if (live) {
      const payload = { ok: true, status: "LIVE", source: "live", gauges, tides };
      if (cache && context.waitUntil) {
        try {
          context.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + EDGE_TTL },
          })));
        } catch { /* ignore */ }
      }
      if (kv && context.waitUntil) {
        try {
          context.waitUntil(kv.put(kvKey, JSON.stringify(payload), { expirationTtl: KV_TTL }));
        } catch { /* ignore */ }
      }
      return reply(payload, method, 200, EDGE_TTL);
    }

    if (kv) {
      try {
        const stale = await kv.get(kvKey, "json");
        if (stale && stale.ok) {
          return reply(Object.assign({}, stale, { source: "kv-stale" }), method, 200, 120);
        }
      } catch { /* ignore */ }
    }

    return reply({ ok: false, status: "OFFLINE", gauges: [], tides: [] }, method, 200, 60);
  } catch {
    if (kv) {
      try {
        const stale = await kv.get(kvKey, "json");
        if (stale && stale.ok) {
          return reply(Object.assign({}, stale, { source: "kv-stale" }), method, 200, 120);
        }
      } catch { /* ignore */ }
    }
    return reply({ ok: false, status: "OFFLINE", gauges: [], tides: [] }, method, 200, 60);
  }
}
