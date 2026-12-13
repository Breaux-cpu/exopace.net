/* Weather balloons (radiosondes) heard in the last hour, from SondeHub (api.v2.sondehub.org,
   open data, CC BY-SA 2.0, no key). We keep only the balloon's own reading and drop the
   receiving station's callsign and position. Edge cache 60 s. */
const SRC = "https://api.v2.sondehub.org/sondes?last=3600";

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function trimSondes(raw, nowMs) {
  const out = [];
  for (const [serial, s] of Object.entries(raw || {})) {
    if (!s) continue;
    const lat = num(s.lat), lon = num(s.lon);
    if (lat == null || lon == null || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const t = Date.parse(s.datetime || s.time_received || "");
    if (!Number.isFinite(t) || nowMs - t > 3600 * 1000) continue;
    out.push({
      serial: String(serial).slice(0, 24),
      type: String(s.subtype || s.type || "").slice(0, 24),
      maker: String(s.manufacturer || "").slice(0, 24),
      lat, lon,
      alt: num(s.alt),
      up: num(s.vel_v),
      speed: num(s.vel_h),
      temp: num(s.temp),
      rh: num(s.humidity),
      t,
    });
  }
  out.sort((a, b) => b.t - a.t);
  return out.slice(0, 500);
}

export async function onRequestGet({ waitUntil }) {
  const cache = caches.default;
  const key = new Request("https://exopace.net/api/weather/sondes#v1");
  const hit = await cache.match(key);
  if (hit) return hit;
  let body, ttl = 60, code = 200;
  try {
    const r = await fetch(SRC, { headers: { "User-Agent": "exopace.net mission globe (https://exopace.net)" }, cf: { cacheTtl: 30 } });
    if (!r.ok) throw new Error("SondeHub " + r.status);
    const now = Date.now();
    body = { fetched: now, source: "SondeHub (sondehub.org, CC BY-SA 2.0)", sondes: trimSondes(await r.json(), now) };
  } catch (e) {
    body = { fetched: Date.now(), error: String(e.message || e).slice(0, 120), sondes: [] };
    ttl = 30; code = 502;
  }
  const res = new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + ttl },
  });
  if (code === 200) waitUntil(cache.put(key, res.clone()));
  return res;
}
