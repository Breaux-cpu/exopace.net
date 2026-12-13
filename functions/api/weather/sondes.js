/* Weather balloons (radiosondes) heard in the last hour, from SondeHub (api.v2.sondehub.org,
   open data, CC BY-SA 2.0, no key). We keep only the balloon's own reading and drop the
   receiving station's callsign and position.

   SondeHub asks not to poll /sondes regularly, so upstream is asked at most once per 5 minutes
   per edge location, however many visitors have BALLOONS on:
   - A good copy is served from the edge cache for 5 minutes.
   - After an upstream failure (including a 429 rate limit) a cooldown of 10 minutes (30 after a
     429) blocks any new upstream call; the last good copy, if under an hour old, is served
     marked stale, otherwise an error with the retry time.
   - Only the copy cached here answers clients; clients never reach SondeHub directly. */
const SRC = "https://api.v2.sondehub.org/sondes?last=3600";
const FRESH_MS = 5 * 60 * 1000;
const STALE_MAX_MS = 60 * 60 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;
const COOLDOWN_429_MS = 30 * 60 * 1000;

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

const KEY_DATA = new Request("https://exopace.net/api/weather/sondes#v2-data");
const KEY_COOL = new Request("https://exopace.net/api/weather/sondes#v2-cooldown");

function reply(body, code, maxAge) {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + maxAge },
  });
}

async function readJson(cache, key) {
  const hit = await cache.match(key);
  if (!hit) return null;
  try { return await hit.json(); } catch { return null; }
}

function stale(good, cool, now) {
  if (!good || now - good.fetched > STALE_MAX_MS) return null;
  return reply(Object.assign({}, good, { stale: true, retryAt: cool ? cool.until : null, upstream: cool ? cool.reason : "" }), 200, 60);
}

export async function onRequestGet({ waitUntil }) {
  const cache = caches.default;
  const now = Date.now();
  const good = await readJson(cache, KEY_DATA);
  if (good && now - good.fetched < FRESH_MS) return reply(good, 200, 60);

  const cool = await readJson(cache, KEY_COOL);
  if (cool && cool.until > now) {
    return stale(good, cool, now) || reply({ error: "SondeHub " + cool.reason, retryAt: cool.until, sondes: [] }, 503, 60);
  }

  let body;
  try {
    const r = await fetch(SRC, { headers: { "User-Agent": "exopace.net mission globe (https://exopace.net; weather balloons layer)" } });
    if (!r.ok) { const e = new Error(r.status === 429 ? "is limiting requests" : "answered " + r.status); e.limited = r.status === 429; throw e; }
    const raw = await r.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("sent an unreadable list");
    const at = Date.now();
    body = { fetched: at, source: "SondeHub (sondehub.org, CC BY-SA 2.0)", sondes: trimSondes(raw, at) };
    const keep = reply(body, 200, 3600);
    waitUntil(cache.put(KEY_DATA, keep));
    return reply(body, 200, 60);
  } catch (e) {
    const reason = e && e.message && /^(is limiting|answered|sent)/.test(e.message) ? e.message : "did not answer";
    const c = { until: Date.now() + (e && e.limited ? COOLDOWN_429_MS : COOLDOWN_MS), reason };
    waitUntil(cache.put(KEY_COOL, reply(c, 200, Math.round((c.until - Date.now()) / 1000))));
    return stale(good, c, Date.now()) || reply({ error: "SondeHub " + reason, retryAt: c.until, sondes: [] }, 503, 60);
  }
}
