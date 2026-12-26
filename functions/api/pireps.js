/* Live AviationWeather PIREPs & Urgent PIREPs (UUA / UA).
   Proxies https://aviationweather.gov/data/cache/aircraftreports.cache.csv.gz
   (no CORS upstream, NWS public domain). Uses cache CSV to avoid the 400-row API cap
   that silently drops Urgent PIREPs. 10-min edge cache + TLE_KV stale fallback.
   GET|HEAD /api/pireps */

import Pireps from "../../assets/exo-pireps.js";
const { PIREP_CSV_URL, parseCsv } = Pireps;

const TTL = 600;
const KV_KEY = "pireps:awc:v1";
const KV_TTL = 7200;
const TIMEOUT_MS = 12000;
const UA = { accept: "application/gzip, text/plain, */*", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/pireps/_v1";

function reply(body, method, status, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

async function decodeMaybeGzip(res) {
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream === "function") {
    const ds = new DecompressionStream("gzip");
    const stream = new Blob([buf]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  return new TextDecoder("utf-8").decode(buf);
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheReq = new Request(CACHE_KEY);

  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const body = await hit.json();
        return reply(body, method, 200, {
          "cache-control": "public, max-age=" + TTL,
          "x-pireps-source": "edge-cache",
        });
      }
    } catch { /* ignore */ }
  }

  const now = Date.now();
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  let csvText = null;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(PIREP_CSV_URL, { headers: UA, signal: ctl.signal });
    if (res.ok) csvText = await decodeMaybeGzip(res);
  } catch {
    csvText = null;
  } finally {
    clearTimeout(timer);
  }

  if (csvText) {
    const parsed = parseCsv(csvText, now);
    parsed.source = "live";
    parsed.stale = false;
    if (cache && ctx.waitUntil) {
      try {
        ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(parsed), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + TTL },
        })));
      } catch { /* ignore */ }
    }
    if (kv && ctx.waitUntil) {
      try {
        ctx.waitUntil(kv.put(KV_KEY, JSON.stringify(parsed), { expirationTtl: KV_TTL }));
      } catch { /* ignore */ }
    }
    return reply(parsed, method, 200, {
      "cache-control": "public, max-age=" + TTL,
      "x-pireps-source": "live",
    });
  }

  if (kv) {
    try {
      const saved = await kv.get(KV_KEY, "json");
      if (saved && Array.isArray(saved.reports)) {
        saved.source = "kv-stale";
        saved.stale = true;
        return reply(saved, method, 200, {
          "cache-control": "public, max-age=120",
          "x-pireps-source": "kv-stale",
        });
      }
    } catch { /* ignore */ }
  }

  return reply({
    status: "unavailable",
    fetchedAt: new Date(now).toISOString(),
    source: "unavailable",
    stale: false,
    counts: { urgent: 0, routine: 0, total: 0, aireps: 0 },
    reports: [],
  }, method, 200, {
    "cache-control": "no-store",
    "x-pireps-source": "unavailable",
  });
}
