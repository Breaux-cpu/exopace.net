// Airport weather (METAR) for a map box, from the NOAA Aviation Weather Center
// Data API (aviationweather.gov, US government, no key). That API sends no CORS
// header, so the browser asks this same-origin function. Edge copy: 5 minutes.
// GET /api/weather/metar?bbox=minLat,minLon,maxLat,maxLon  (span up to 25 x 35 degrees)

const UPSTREAM = "https://aviationweather.gov/api/data/metar";
const TTL = 300;
const MAX = 400;

function json(body, status, extra) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=" + TTL,
    }, extra || {}),
  });
}

export function parseBox(raw) {
  const p = String(raw || "").split(",").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n))) return null;
  let [a, b, c, d] = p;
  if (a > c) [a, c] = [c, a];
  if (b > d) [b, d] = [d, b];
  if (a < -90 || c > 90 || b < -180 || d > 180) return null;
  if (c - a > 25 || d - b > 35) return null;
  const r = (n) => Math.round(n * 10) / 10;
  return [r(a), r(b), r(c), r(d)];
}

export function extractAltim(s) {
  if (s && s.altim != null && s.altim !== "") {
    const v = Number(s.altim);
    if (Number.isFinite(v) && v > 800 && v < 1100) return Math.round(v * 10) / 10;
  }
  const raw = s && s.rawOb ? String(s.rawOb) : "";
  const inHg = raw.match(/\bA(\d{4})\b/);
  if (inHg) {
    const hpa = (Number(inHg[1]) / 100) * 33.8638866667;
    if (Number.isFinite(hpa)) return Math.round(hpa * 10) / 10;
  }
  const qnh = raw.match(/\bQ(\d{4})\b/);
  if (qnh) {
    const hpa = Number(qnh[1]);
    if (Number.isFinite(hpa) && hpa > 800 && hpa < 1100) return hpa;
  }
  return null;
}

export function extractCeilingFt(clouds) {
  if (!Array.isArray(clouds) || !clouds.length) return null;
  let lowest = null;
  for (const c of clouds) {
    if (!c) continue;
    const cov = String(c.cover || "").toUpperCase();
    if (cov !== "BKN" && cov !== "OVC" && cov !== "VV") continue;
    if (c.base == null || c.base === "") continue;
    const base = Number(c.base);
    if (!Number.isFinite(base) || base < 0) continue;
    if (lowest === null || base < lowest) lowest = Math.round(base);
  }
  return lowest;
}

export function trim(rows) {
  const out = [];
  for (const s of Array.isArray(rows) ? rows : []) {
    if (!s || !s.icaoId) continue;
    const lat = Number(s.lat), lon = Number(s.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const clouds = Array.isArray(s.clouds)
      ? s.clouds.slice(0, 4).map((c) => ({ cover: String(c.cover || ""), base: c.base == null ? null : Number(c.base) }))
      : [];
    out.push({
      id: String(s.icaoId),
      name: s.name ? String(s.name) : "",
      lat, lon,
      cat: /^(VFR|MVFR|IFR|LIFR)$/.test(s.fltCat) ? s.fltCat : "",
      obs: Number(s.obsTime) || 0,
      wdir: s.wdir == null ? null : s.wdir,
      wspd: s.wspd == null ? null : Number(s.wspd),
      wgst: s.wgst == null ? null : Number(s.wgst),
      visib: s.visib == null ? null : s.visib,
      clouds,
      temp: s.temp == null ? null : Number(s.temp),
      altim: extractAltim(s),
      ceilingFt: extractCeilingFt(s.clouds),
      raw: s.rawOb ? String(s.rawOb) : "",
    });
    if (out.length >= MAX) break;
  }
  return out;
}

export async function onRequest(ctx) {
  const url = new URL(ctx.request.url);
  const box = parseBox(url.searchParams.get("bbox"));
  if (!box) return json({ error: "Give bbox=minLat,minLon,maxLat,maxLon, no wider than 25 by 35 degrees." }, 400, { "cache-control": "no-store" });
  const key = new Request("https://exopace.net/api/weather/metar?bbox=" + box.join(","));
  const cache = typeof caches !== "undefined" ? caches.default : null;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 9000);
    const res = await fetch(UPSTREAM + "?format=json&bbox=" + box.join(","), {
      headers: { accept: "application/json", "user-agent": "exopace.net (https://exopace.net)" },
      signal: ctl.signal,
    });
    clearTimeout(timer);
    if (res.status === 204) {
      const empty = json({ source: "NOAA Aviation Weather Center", fetched: Date.now(), stations: [] });
      if (cache && ctx.waitUntil) ctx.waitUntil(cache.put(key, empty.clone()));
      return empty;
    }
    if (!res.ok) return json({ error: "Aviation Weather Center answered " + res.status + ".", stations: [] }, 502, { "cache-control": "no-store" });
    const rows = await res.json();
    const body = json({ source: "NOAA Aviation Weather Center", fetched: Date.now(), stations: trim(rows) });
    if (cache && ctx.waitUntil) ctx.waitUntil(cache.put(key, body.clone()));
    return body;
  } catch (err) {
    return json({ error: "Aviation Weather Center did not answer in time.", stations: [] }, 502, { "cache-control": "no-store" });
  }
}
