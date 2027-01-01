/* Live NASA EONET v3 open natural hazards for /mission/ and /system/.
   Public NASA source, no key:
   - https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100
   Edge copy: 5 minutes (caches.default). Last good copy in TLE_KV for up to 6 hours.
   After an upstream failure, a cooldown of 10 minutes (30 after HTTP 429) blocks new upstream calls.
   Always answers JSON; when EONET is unreachable it returns HTTP 200 with status "stale" or
   "unavailable" (never fake data) so the browser console stays clean and the pages explain it.
   GET|HEAD /api/hazards */

import Hazards from "../../assets/exo-hazards.js";
const { normalize, unavailable } = Hazards;

const FEED = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100";
const TTL = 300;
const STALE_MAX_MS = 6 * 60 * 60 * 1000;
const KV_KEY = "hazards:eonet:v1";
const KV_TTL = 86400;
const COOLDOWN_KV_KEY = "hazards:eonet:cooldown";
const COOLDOWN_MS = 10 * 60 * 1000;
const COOLDOWN_429_MS = 30 * 60 * 1000;
const MAX_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 8000;
const UA = { accept: "application/json", "user-agent": "EXOpace/1.0 (+https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/hazards";
const COOLDOWN_CACHE_KEY = "https://exopace.net/api/hazards#cooldown";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

function defer(ctx, run) {
  if (!ctx.waitUntil) return;
  try {
    ctx.waitUntil(Promise.resolve().then(run).catch(() => { /* storage trouble never blocks the response */ }));
  } catch { /* ignore */ }
}

function retryAfterMs(value, now) {
  if (!value) return 0;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 1000);
  const at = Date.parse(s);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

async function getJson(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: UA, signal: ctl.signal });
    if (!res.ok) {
      const delay = res.status === 429 || res.status === 503 ? retryAfterMs(res.headers.get("retry-after"), Date.now()) : 0;
      return { feed: null, limited: res.status === 429, delay, error: "NASA EONET answered HTTP " + res.status };
    }
    try {
      return { feed: await res.json(), error: null };
    } catch {
      return { feed: null, error: "NASA EONET returned invalid JSON" };
    }
  } catch (e) {
    return { feed: null, error: e && e.name === "AbortError" ? "NASA EONET timed out after 8 s" : "NASA EONET could not be reached" };
  } finally {
    clearTimeout(timer);
  }
}

async function readCooldown(kv, cache, now) {
  const [saved, local] = await Promise.all([
    (async () => {
      try { return kv ? await kv.get(COOLDOWN_KV_KEY, "json") : null; } catch { return null; }
    })(),
    (async () => {
      try {
        const hit = cache ? await cache.match(new Request(COOLDOWN_CACHE_KEY)) : null;
        return hit ? await hit.json() : null;
      } catch { return null; }
    })(),
  ]);
  let active = null;
  for (const c of [saved, local]) {
    if (c && typeof c.until === "number" && Number.isFinite(c.until) && c.until > now && (!active || c.until > active.until)) active = c;
  }
  return active;
}

async function readSaved(kv, now) {
  if (!kv) return null;
  try {
    const saved = await kv.get(KV_KEY, "json");
    if (!saved || saved.status !== "live" || !Array.isArray(saved.events)) return null;
    const at = Date.parse(saved.fetchedAt);
    if (!Number.isFinite(at) || at > now + 60000 || now - at > STALE_MAX_MS) return null;
    return saved;
  } catch { return null; }
}

function liveReply(body, source) {
  const at = Date.parse(body.fetchedAt);
  const age = Math.max(0, Math.floor((Date.now() - at) / 1000));
  return reply(body, "GET", {
    "cache-control": "public, max-age=" + Math.max(1, TTL - age) + ", stale-while-revalidate=600",
    "x-hazards-source": source,
    "x-hazards-age-s": String(age),
    "x-hazards-fetched-ms": String(at),
  });
}

async function fallback(kv, method, error, cooldown) {
  const now = Date.now();
  const saved = await readSaved(kv, now);
  const retry = String(Math.max(1, Math.ceil((cooldown.until - now) / 1000)));
  if (saved) {
    return reply(Object.assign({}, saved, {
      status: "stale",
      stale: true,
      retryAt: cooldown.until,
      error,
    }), method, {
      "cache-control": "no-store",
      "retry-after": retry,
      "x-hazards-source": "kv-stale",
      "x-hazards-age-s": String(Math.max(0, Math.round((now - Date.parse(saved.fetchedAt)) / 1000))),
    });
  }
  return reply(Object.assign(unavailable(now, error), { retryAt: cooldown.until }), method, {
    "cache-control": "no-store",
    "retry-after": retry,
    "x-hazards-source": "unavailable",
    "x-hazards-age-s": "0",
  });
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), { status: 405, headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "access-control-allow-origin": "*", "cache-control": "no-store" } });
  }
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        const stored = Number(hit.headers.get("x-hazards-fetched-ms")) || 0;
        if (!stored || Date.now() - stored < TTL * 1000) {
          const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
          const headers = new Headers(hit.headers);
          headers.set("x-hazards-source", "edge-cache");
          headers.set("x-hazards-age-s", String(age));
          return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
        }
      }
    } catch { /* cache trouble never blocks the live read */ }
  }

  const cooldown = await readCooldown(kv, cache, Date.now());
  if (cooldown) return fallback(kv, method, cooldown.reason || "NASA EONET did not answer", cooldown);

  // Share a fresh copy across edge locations to avoid repeated upstream calls and KV writes.
  const shared = await readSaved(kv, Date.now());
  if (shared && Date.now() - Date.parse(shared.fetchedAt) < TTL * 1000) {
    const res = liveReply(shared, "kv-fresh");
    if (cache) defer(ctx, () => cache.put(key, res.clone()));
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(res.headers) }) : res;
  }

  const got = await getJson(FEED);
  const now = Date.now();
  const body = got.feed ? normalize(got.feed, now) : unavailable(now, got.error);
  if (body.status !== "live") {
    const base = got.limited ? COOLDOWN_429_MS : COOLDOWN_MS;
    const duration = Math.max(base, Math.min(MAX_COOLDOWN_MS, got.delay || 0));
    const next = { until: now + duration, reason: body.error || got.error || "NASA EONET did not answer", limited: !!got.limited };
    const ttl = Math.ceil(duration / 1000);
    if (kv) defer(ctx, () => kv.put(COOLDOWN_KV_KEY, JSON.stringify(next), { expirationTtl: ttl }));
    if (cache) defer(ctx, () => cache.put(new Request(COOLDOWN_CACHE_KEY),
      reply(next, "GET", { "cache-control": "public, max-age=" + ttl })));
    return fallback(kv, method, next.reason, next);
  }

  const res = liveReply(body, "eonet");
  if (cache) defer(ctx, () => cache.put(key, res.clone()));
  if (kv) defer(ctx, () => kv.put(KV_KEY, JSON.stringify(body), { expirationTtl: KV_TTL }));
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
