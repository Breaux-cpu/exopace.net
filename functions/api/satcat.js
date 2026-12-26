/* On-demand CelesTrak SATCAT per-object enrichment for /mission/ satellite dossier.
   Public source, no key:
   - https://celestrak.org/satcat/records.php?CATNR=<id>&FORMAT=JSON
   Edge cache: 24 hours (caches.default) + TLE_KV stale fallback.
   GET|HEAD /api/satcat?catnr=<digits> */

import Satcat from "../../assets/exo-satcat.js";
const { normalizeCatnr, parseSatcatText, unavailable } = Satcat;

const UPSTREAM = "https://celestrak.org/satcat/records.php?FORMAT=JSON&CATNR=";
const TTL_LIVE = 86400;
const TTL_NOT_FOUND = 3600;
const TIMEOUT_MS = 8000;
const KV_PREFIX = "satcat:v1:";

function reply(body, method, status, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return reply({ error: "GET only" }, method, 405, { allow: "GET, HEAD", "cache-control": "no-store" });
  }
  const url = new URL(ctx.request.url);
  const catnr = normalizeCatnr(url.searchParams.get("catnr"));
  if (!catnr) {
    return reply({ status: "invalid", catnr: null, record: null, error: "catnr must be a positive integer" }, method, 400, { "cache-control": "no-store" });
  }

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request("https://exopace.net/api/satcat?catnr=" + catnr);
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const stored = Number(hit.headers.get("x-satcat-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-satcat-source", "edge-cache");
        headers.set("x-satcat-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* ignore cache errors */ }
  }

  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let text = null;
  let fetchErr = null;
  try {
    const res = await fetch(UPSTREAM + encodeURIComponent(catnr), {
      headers: {
        accept: "application/json, text/plain",
        "user-agent": "EXOpace/1.0 (+https://exopace.net)",
      },
      signal: ctl.signal,
    });
    if (!res.ok) {
      fetchErr = "CelesTrak SATCAT answered HTTP " + res.status;
    } else {
      text = await res.text();
    }
  } catch (e) {
    fetchErr = e && e.name === "AbortError" ? "CelesTrak SATCAT timed out after 8 s" : "CelesTrak SATCAT could not be reached";
  } finally {
    clearTimeout(timer);
  }

  if (fetchErr != null) {
    if (kv) {
      try {
        const saved = await kv.get(KV_PREFIX + catnr);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && parsed.record) {
            parsed.status = "stale";
            return reply(parsed, method, 200, {
              "cache-control": "public, max-age=300",
              "x-satcat-source": "kv-stale",
              "x-satcat-age-s": "0",
            });
          }
        }
      } catch { /* ignore kv errors */ }
    }
    return reply(unavailable(catnr, Date.now(), fetchErr), method, 200, {
      "cache-control": "no-store",
      "x-satcat-source": "unavailable",
      "x-satcat-age-s": "0",
    });
  }

  const body = parseSatcatText(text, catnr, Date.now());
  const ttl = body.status === "live" ? TTL_LIVE : TTL_NOT_FOUND;
  const res = reply(body, "GET", 200, {
    "cache-control": "public, max-age=" + ttl + ", stale-while-revalidate=" + ttl,
    "x-satcat-source": body.status === "live" ? "celestrak" : "not-found",
    "x-satcat-age-s": "0",
    "x-satcat-fetched-ms": String(Date.now()),
  });

  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(cacheKey, res.clone())); } catch { /* ignore */ }
  }
  if (kv && body.status === "live" && ctx.waitUntil) {
    try { ctx.waitUntil(kv.put(KV_PREFIX + catnr, JSON.stringify(body), { expirationTtl: 7 * 86400 })); } catch { /* ignore */ }
  }
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
