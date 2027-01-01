/* Airspace hazards for the Mission globe, from US government sources with no key:
   - US SIGMETs and AIRMETs: NOAA Aviation Weather Center (aviationweather.gov/api/data/airsigmet)
   - International SIGMETs (incl. Volcanic Ash): NOAA Aviation Weather Center (aviationweather.gov/api/data/isigmet)
   - Temporary flight restrictions: FAA tfr.faa.gov (current TFR list + its GeoServer shapes)
   None send a CORS header, so the browser asks this same-origin function. Edge copy: 5 minutes.
   GET /api/weather/airspace */

const SIG = "https://aviationweather.gov/api/data/airsigmet?format=json";
const ISIG = "https://aviationweather.gov/api/data/isigmet?format=geojson";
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

export function normalizeLon(lon) {
  let x = lon;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
}

function ring(points, wrapAntimeridian) {
  const raw = [];
  let hasOver180 = false;
  let hasUnderNeg180 = false;
  for (const p of Array.isArray(points) ? points : []) {
    const lon = Number(Array.isArray(p) ? p[0] : p && p.lon);
    const lat = Number(Array.isArray(p) ? p[1] : p && p.lat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90) continue;
    if (!wrapAntimeridian && Math.abs(lon) > 180) continue;
    if (wrapAntimeridian && Math.abs(lon) > 540) continue;
    if (lon > 180) hasOver180 = true;
    if (lon < -180) hasUnderNeg180 = true;
    raw.push([lon, lat]);
  }
  const out = [];
  for (const [lonRaw, lat] of raw) {
    let lon = lonRaw;
    if (wrapAntimeridian) {
      if (hasOver180 && lon === 180) lon = -180;
      else if (hasUnderNeg180 && lon === -180) lon = 180;
      else lon = normalizeLon(lon);
    }
    out.push([Math.round(lon * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4]);
  }
  return out.length >= 3 ? out : null;
}

function epochSec(v) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.floor(v) : 0;
  const n = Number(v);
  if (Number.isFinite(n)) return Math.floor(n);
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/* SIGMET/AIRMET rows -> {id, kind, hazard, from, to, lo, hi, raw, ring}; drops rows already expired at nowSec. */
export function trimSigmets(rows, nowSec) {
  const out = [];
  for (const s of Array.isArray(rows) ? rows : []) {
    const r = ring(s && s.coords, false);
    if (!r) continue;
    const to = epochSec(s.validTimeTo);
    if (to && nowSec && to < nowSec) continue;
    out.push({
      id: "s" + out.length,
      kind: /AIRMET/i.test(s.airSigmetType) ? "AIRMET" : "SIGMET",
      hazard: String(s.hazard || "").toUpperCase(),
      series: s.seriesId ? String(s.seriesId) : "",
      from: epochSec(s.validTimeFrom),
      to,
      lo: s.altitudeLow1 == null ? null : Number(s.altitudeLow1),
      hi: s.altitudeHi1 == null ? null : Number(s.altitudeHi1),
      raw: s.rawAirSigmet ? String(s.rawAirSigmet).slice(0, 1200) : "",
      ring: r,
    });
  }
  return out;
}

/* International SIGMET GeoJSON FeatureCollection -> normalized advisories (Polygon + MultiPolygon, antimeridian-safe). */
export function trimIsigmets(geojson, nowSec) {
  const feats = geojson && Array.isArray(geojson.features) ? geojson.features : [];
  const out = [];
  for (const f of feats) {
    const p = (f && f.properties) || {};
    const g = (f && f.geometry) || {};
    const to = epochSec(p.validTimeTo);
    if (to && nowSec && to < nowSec) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    const rings = [];
    for (const poly of polys) {
      const r = ring(poly && poly[0], true);
      if (r) rings.push(r);
    }
    if (!rings.length) continue;
    const lo = p.base == null || p.base === "" ? null : Number(p.base);
    const hi = p.top == null || p.top === "" ? null : Number(p.top);
    out.push({
      id: "i" + out.length,
      kind: "ISIGMET",
      scope: "intl",
      hazard: String(p.hazard || "").toUpperCase(),
      qualifier: p.qualifier ? String(p.qualifier) : "",
      firId: p.firId ? String(p.firId) : "",
      firName: p.firName ? String(p.firName) : "",
      series: p.seriesId ? String(p.seriesId) : "",
      from: epochSec(p.validTimeFrom),
      to,
      lo: Number.isFinite(lo) ? lo : null,
      hi: Number.isFinite(hi) ? hi : null,
      raw: p.rawSigmet ? String(p.rawSigmet).slice(0, 600) : "",
      ring: rings[0],
      rings,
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
    polys.forEach((poly) => {
      const r = ring(poly && poly[0], false);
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

/* FAA TFRs on the current list that have no geometry in the WFS shape layer (text-only notices,
   such as nationwide FDC notices or US-Mexico border UAS TFRs). Preserves permanent TFRs regardless of issue date. */
export function trimTextOnlyTfrs(list, mappedTfrs) {
  const mapped = new Set();
  for (const t of Array.isArray(mappedTfrs) ? mappedTfrs : []) {
    if (t && t.notam) mapped.add(String(t.notam));
  }
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || !item.notam_id) continue;
    const notam = String(item.notam_id).trim();
    if (!notam || mapped.has(notam) || seen.has(notam)) continue;
    seen.add(notam);
    out.push({
      notam,
      type: String(item.type || ""),
      title: String(item.description || ""),
      state: String(item.state || ""),
      facility: String(item.facility || ""),
      created: item.creation_date ? String(item.creation_date) : "",
      link: "https://tfr.faa.gov/tfr3/?page=detail_" + notam.replace("/", "_"),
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
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const settled = await Promise.allSettled([
    get(SIG, 9000),
    get(ISIG, 8000),
    get(TFR_LIST, 9000),
    get(TFR_SHAPES, 12000),
  ]);
  const sig = settled[0].status === "fulfilled" ? settled[0].value : { ok: false, why: "failed" };
  const isig = settled[1].status === "fulfilled" ? settled[1].value : { ok: false, why: "failed" };
  const list = settled[2].status === "fulfilled" ? settled[2].value : { ok: false, why: "failed" };
  let shapes = settled[3].status === "fulfilled" ? settled[3].value : { ok: false, why: "failed" };

  if (shapes.ok && (!shapes.body || !Array.isArray(shapes.body.features))) shapes = { ok: false, why: "returned an unreadable shape list" };

  const errors = {};
  if (!sig.ok) errors.sigmet = "Aviation Weather Center " + sig.why + ".";
  if (!isig.ok) errors.isigmet = "Aviation Weather Center international SIGMETs " + isig.why + ".";
  const tfrListed = list.ok && Array.isArray(list.body) ? list.body.length : null;
  const tfrShapesUnavailable = !!(list.ok && !shapes.ok);
  const tfrStatus = list.ok && shapes.ok ? "ok" : (tfrShapesUnavailable ? "partial" : "unavailable");
  if (!list.ok) errors.tfr = "FAA TFR service " + list.why + ".";
  else if (!shapes.ok) errors.tfr = "FAA TFR shapes " + shapes.why + (tfrListed != null ? " (" + tfrListed + " TFRs listed; shapes unavailable)" : "") + ".";

  const nowSec = Math.floor(Date.now() / 1000);
  const sigmets = sig.ok ? trimSigmets(sig.body, nowSec) : [];
  const isigmets = isig.ok ? trimIsigmets(isig.body, nowSec) : [];
  const tfrs = list.ok && shapes.ok ? trimTfrs(list.body, shapes.body) : [];
  const textOnlyTfrs = list.ok && shapes.ok ? trimTextOnlyTfrs(list.body, tfrs) : [];
  const unknownShapeTfrs = tfrShapesUnavailable ? trimTextOnlyTfrs(list.body, []) : [];
  const tfrNotams = new Set(tfrs.map((t) => t.notam));

  const body = {
    fetched: Date.now(),
    sources: {
      sigmet: "NOAA Aviation Weather Center",
      isigmet: "NOAA Aviation Weather Center (International)",
      tfr: "FAA tfr.faa.gov",
    },
    sigmets,
    isigmets,
    tfrs,
    textOnlyTfrs,
    usSigmetCount: sigmets.length,
    isigmetCount: isigmets.length,
    tfrCount: tfrNotams.size,
    tfrTextOnlyCount: textOnlyTfrs.length,
    tfrListed,
    unknownShapeTfrs,
    tfrShapesUnavailable,
    tfrStatus,
    errors,
  };
  const bad = errors.sigmet && errors.isigmet && errors.tfr;
  const res = json(body, bad ? 502 : 200, Object.keys(errors).length ? { "cache-control": "public, max-age=60" } : undefined);
  if (cache && ctx.waitUntil && !Object.keys(errors).length) ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
