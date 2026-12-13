/* Airspace hazards for the Mission globe, from two US government sources with no key:
   - SIGMETs and AIRMETs: NOAA Aviation Weather Center Data API (aviationweather.gov/api/data/airsigmet)
   - Temporary flight restrictions: FAA tfr.faa.gov (current TFR list + its GeoServer shapes)
   Neither sends a CORS header, so the browser asks this same-origin function. Edge copy: 5 minutes.
   GET /api/weather/airspace */

const SIG = "https://aviationweather.gov/api/data/airsigmet?format=json";
const TFR_LIST = "https://tfr.faa.gov/tfrapi/exportTfrList";
const TFR_SHAPES = "https://tfr.faa.gov/geoserver/TFR/ows?service=WFS&version=1.1.0&request=GetFeature&typeName=TFR:V_TFR_LOC&maxFeatures=1000&outputFormat=application/json&srsname=EPSG:4326";
const TTL = 300;
const UA = { "user-agent": "exopace.net (https://exopace.net)", accept: "application/json" };

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + TTL }, extra || {}),
  });
}

function ring(points) {
  const out = [];
  for (const p of Array.isArray(points) ? points : []) {
    const lon = Number(Array.isArray(p) ? p[0] : p && p.lon);
    const lat = Number(Array.isArray(p) ? p[1] : p && p.lat);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) out.push([Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4]);
  }
  return out.length >= 3 ? out : null;
}

/* SIGMET/AIRMET rows -> {id, kind, hazard, from, to, lo, hi, raw, ring}; drops rows already expired at nowSec. */
export function trimSigmets(rows, nowSec) {
  const out = [];
  for (const s of Array.isArray(rows) ? rows : []) {
    const r = ring(s && s.coords);
    if (!r) continue;
    const to = Number(s.validTimeTo) || 0;
    if (to && nowSec && to < nowSec) continue;
    out.push({
      id: "s" + out.length,
      kind: /AIRMET/i.test(s.airSigmetType) ? "AIRMET" : "SIGMET",
      hazard: String(s.hazard || "").toUpperCase(),
      series: s.seriesId ? String(s.seriesId) : "",
      from: Number(s.validTimeFrom) || 0,
      to,
      lo: s.altitudeLow1 == null ? null : Number(s.altitudeLow1),
      hi: s.altitudeHi1 == null ? null : Number(s.altitudeHi1),
      raw: s.rawAirSigmet ? String(s.rawAirSigmet).slice(0, 1200) : "",
      ring: r,
    });
  }
  return out;
}

/* FAA TFR list + shapes -> only shapes whose NOTAM is on the current list (the shape layer keeps some old ones). */
export function trimTfrs(list, shapes) {
  const current = new Map();
  for (const t of Array.isArray(list) ? list : []) if (t && t.notam_id) current.set(String(t.notam_id), t);
  const out = [];
  const feats = shapes && Array.isArray(shapes.features) ? shapes.features : [];
  for (const f of feats) {
    const p = (f && f.properties) || {};
    const key = String(p.NOTAM_KEY || "");
    const notam = key.split("-")[0];
    const meta = current.get(notam);
    if (!meta) continue;
    const g = f.geometry || {};
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    polys.forEach((poly, i) => {
      const r = ring(poly && poly[0]);
      if (!r) return;
      out.push({
        id: "t" + out.length,
        notam,
        type: String(meta.type || p.LEGAL || ""),
        title: String(p.TITLE || meta.description || ""),
        state: String(meta.state || p.STATE || ""),
        facility: String(meta.facility || p.CNS_LOCATION_ID || ""),
        link: "https://tfr.faa.gov/tfr3/?page=detail_" + notam.replace("/", "_"),
        ring: r,
      });
    });
  }
  return out;
}

async function get(url, ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms || 9000);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal });
    if (res.status === 204) return { ok: true, body: [] };
    if (!res.ok) return { ok: false, why: "answered " + res.status };
    return { ok: true, body: await res.json() };
  } catch (e) {
    return { ok: false, why: "did not answer in time" };
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest(ctx) {
  const key = new Request("https://exopace.net/api/weather/airspace");
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const [sig, list, shapes] = await Promise.all([get(SIG), get(TFR_LIST), get(TFR_SHAPES, 12000)]);
  const errors = {};
  if (!sig.ok) errors.sigmet = "Aviation Weather Center " + sig.why + ".";
  if (!list.ok || !shapes.ok) errors.tfr = "FAA TFR service " + (!list.ok ? list.why : shapes.why) + ".";
  const body = {
    fetched: Date.now(),
    sources: { sigmet: "NOAA Aviation Weather Center", tfr: "FAA tfr.faa.gov" },
    sigmets: sig.ok ? trimSigmets(sig.body, Math.floor(Date.now() / 1000)) : [],
    tfrs: list.ok && shapes.ok ? trimTfrs(list.body, shapes.body) : [],
    tfrListed: list.ok && Array.isArray(list.body) ? list.body.length : null,
    errors,
  };
  const bad = errors.sigmet && errors.tfr;
  const res = json(body, bad ? 502 : 200, Object.keys(errors).length ? { "cache-control": "public, max-age=60" } : undefined);
  if (cache && ctx.waitUntil && !Object.keys(errors).length) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
