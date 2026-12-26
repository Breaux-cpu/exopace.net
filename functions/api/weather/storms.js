/* Live NOAA NHC tropical cyclones with forecast cones & tracks for /mission/.
   Public-domain NOAA NHC sources, no key:
   - https://www.nhc.noaa.gov/CurrentStorms.json
   - https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather/MapServer/<layer>/query?where=1%3D1&outFields=*&f=geojson
   Distinguishes status: "quiet" (0 active storms) from "unavailable" (NHC failed).
   Skips all MapServer cone/track requests when activeStorms is empty.
   GET|HEAD /api/weather/storms */

const CURRENT_STORMS_URL = "https://www.nhc.noaa.gov/CurrentStorms.json";
const MAPSERVER_BASE = "https://mapservices.weather.noaa.gov/tropical/rest/services/tropical/NHC_tropical_weather/MapServer";
const UA = { accept: "application/json", "user-agent": "exopace.net (https://exopace.net)" };
const TIMEOUT_MS = 6000;

function signed(text, positive, negative) {
  const raw = String(text || "").trim();
  const match = raw.match(/^(-?[0-9.]+)\s*([A-Za-z])?$/);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const hemi = (match[2] || "").toUpperCase();
  if (hemi === negative) return -Math.abs(value);
  if (hemi === positive) return Math.abs(value);
  return value;
}

const LABELS = {
  TD: "Tropical depression",
  TS: "Tropical storm",
  HU: "Hurricane",
  TY: "Typhoon",
  ST: "Tropical storm",
  TC: "Tropical cyclone",
  STD: "Subtropical depression",
  SS: "Subtropical storm",
  PTC: "Potential tropical cyclone",
  DB: "Disturbance",
};

/* Exact verified NHC_tropical_weather MapServer layer IDs per binNumber. */
export const NHC_BIN_LAYERS = {
  AT1: { track: 7, cone: 8 },
  AT2: { track: 33, cone: 34 },
  AT3: { track: 59, cone: 60 },
  AT4: { track: 85, cone: 86 },
  AT5: { track: 111, cone: 112 },
  EP1: { track: 137, cone: 138 },
  EP2: { track: 163, cone: 164 },
  EP3: { track: 189, cone: 190 },
  EP4: { track: 215, cone: 216 },
  EP5: { track: 241, cone: 242 },
  CP1: { track: 267, cone: 268 },
  CP2: { track: 293, cone: 294 },
  CP3: { track: 319, cone: 320 },
  CP4: { track: 345, cone: 346 },
  CP5: { track: 371, cone: 372 },
};

export function mapServerLayersForBin(binNumber) {
  if (!binNumber) return null;
  const key = String(binNumber).trim().toUpperCase();
  return NHC_BIN_LAYERS[key] || null;
}

export function normalizeStormFeatures(activeStorms) {
  const storms = Array.isArray(activeStorms) ? activeStorms : [];
  const features = [];
  for (let i = 0; i < storms.length; i++) {
    const storm = storms[i];
    if (!storm) continue;
    const lat = Number.isFinite(Number(storm.latitudeNumeric))
      ? Number(storm.latitudeNumeric)
      : signed(storm.latitude, "N", "S");
    const lon = Number.isFinite(Number(storm.longitudeNumeric))
      ? Number(storm.longitudeNumeric)
      : signed(storm.longitude, "E", "W");
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const code = String(storm.classification || "").toUpperCase();
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: {
        kind: "storm",
        id: storm.id ? String(storm.id) : "",
        binNumber: storm.binNumber ? String(storm.binNumber).toUpperCase() : "",
        name: storm.name ? String(storm.name) : "Storm",
        label: LABELS[code] || code || "Storm",
        wind: storm.intensity ? String(storm.intensity) + " kt" : "",
        pressure: storm.pressure ? String(storm.pressure) + " mb" : "",
        when: storm.lastUpdate ? String(storm.lastUpdate) : "",
      },
    });
  }
  return features;
}

export function normalizeConeFeatures(geojson, stormMeta) {
  const feats = geojson && Array.isArray(geojson.features) ? geojson.features : [];
  const out = [];
  for (let i = 0; i < feats.length; i++) {
    const f = feats[i];
    const g = f && f.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon") || !Array.isArray(g.coordinates)) continue;
    out.push({
      type: "Feature",
      geometry: { type: g.type, coordinates: g.coordinates },
      properties: {
        kind: "cone",
        id: stormMeta && stormMeta.id ? String(stormMeta.id) : "",
        name: stormMeta && stormMeta.name ? String(stormMeta.name) : "",
        binNumber: stormMeta && stormMeta.binNumber ? String(stormMeta.binNumber) : "",
      },
    });
  }
  return out;
}

export function normalizeTrackFeatures(geojson, stormMeta) {
  const feats = geojson && Array.isArray(geojson.features) ? geojson.features : [];
  const out = [];
  for (let i = 0; i < feats.length; i++) {
    const f = feats[i];
    const g = f && f.geometry;
    if (!g || (g.type !== "LineString" && g.type !== "MultiLineString") || !Array.isArray(g.coordinates)) continue;
    out.push({
      type: "Feature",
      geometry: { type: g.type, coordinates: g.coordinates },
      properties: {
        kind: "forecast-track",
        id: stormMeta && stormMeta.id ? String(stormMeta.id) : "",
        name: stormMeta && stormMeta.name ? String(stormMeta.name) : "",
        binNumber: stormMeta && stormMeta.binNumber ? String(stormMeta.binNumber) : "",
      },
    });
  }
  return out;
}

export function buildStormsPayload(activeStorms, shapesByBin, nowMs) {
  const fetchedAt = new Date(nowMs || Date.now()).toISOString();
  const points = normalizeStormFeatures(activeStorms);
  if (!points.length) {
    return {
      type: "FeatureCollection",
      status: "quiet",
      count: 0,
      features: [],
      source: "NOAA NHC",
      fetchedAt,
    };
  }
  const features = points.slice();
  const map = shapesByBin || {};
  for (let i = 0; i < points.length; i++) {
    const p = points[i].properties;
    const shapes = p.binNumber ? map[p.binNumber] : null;
    if (!shapes) continue;
    if (shapes.cone) features.push(...normalizeConeFeatures(shapes.cone, p));
    if (shapes.track) features.push(...normalizeTrackFeatures(shapes.track, p));
  }
  return {
    type: "FeatureCollection",
    status: "active",
    count: points.length,
    features,
    source: "NOAA NHC",
    fetchedAt,
  };
}

async function fetchJson(url, timeoutMs) {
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

function reply(body, method, cacheControl) {
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function onRequest(ctx) {
  const method = ctx && ctx.request ? ctx.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }
  const now = Date.now();
  const data = await fetchJson(CURRENT_STORMS_URL, TIMEOUT_MS);
  if (!data || !Array.isArray(data.activeStorms)) {
    return reply({
      type: "FeatureCollection",
      status: "unavailable",
      count: 0,
      features: [],
      error: "NOAA NHC active storms feed unavailable",
      source: "NOAA NHC",
      fetchedAt: new Date(now).toISOString(),
    }, method, "no-store");
  }

  if (data.activeStorms.length === 0) {
    return reply(buildStormsPayload([], null, now), method, "public, max-age=300");
  }

  /* Only when activeStorms is non-empty, fetch each storm's MapServer forecast cone and track. */
  const bins = [];
  const seen = new Set();
  for (const s of data.activeStorms) {
    const bin = s && s.binNumber ? String(s.binNumber).trim().toUpperCase() : "";
    if (!bin || seen.has(bin)) continue;
    const layers = mapServerLayersForBin(bin);
    if (!layers) continue;
    seen.add(bin);
    bins.push({ bin, layers });
  }

  const shapesByBin = {};
  await Promise.allSettled(bins.map(async ({ bin, layers }) => {
    const q = "/query?where=1%3D1&outFields=*&f=geojson";
    const [cone, track] = await Promise.all([
      fetchJson(MAPSERVER_BASE + "/" + layers.cone + q, TIMEOUT_MS),
      fetchJson(MAPSERVER_BASE + "/" + layers.track + q, TIMEOUT_MS),
    ]);
    shapesByBin[bin] = { cone, track };
  }));

  return reply(buildStormsPayload(data.activeStorms, shapesByBin, now), method, "public, max-age=300");
}
