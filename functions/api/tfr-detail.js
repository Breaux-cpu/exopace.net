/* On-demand FAA TFR detail XML proxy for /mission/ AIRSPACE dialog.
   Public US Government source, no key:
   - https://tfr.faa.gov/download/detail_<n>_<seq>.xml
   Edge cache: 30 minutes (caches.default) + TLE_KV stale fallback.
   GET|HEAD /api/tfr-detail?notam=<n>/<seq> */

import TfrDetail from "../../assets/exo-tfr-detail.js";
const { normalizeNotam, notamXmlUrl, parseTfrDetailXml, unavailable } = TfrDetail;

const TTL_LIVE = 1800;
const TTL_NOT_FOUND = 300;
const TIMEOUT_MS = 8000;
const KV_PREFIX = "tfr-detail:v1:";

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
  const notam = normalizeNotam(url.searchParams.get("notam"));
  if (!notam) {
    return reply(
      { status: "invalid", notam: null, error: "notam must match <digits>/<digits>" },
      method,
      400,
      { "cache-control": "no-store" }
    );
  }

  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const cacheKey = new Request("https://exopace.net/api/tfr-detail?notam=" + encodeURIComponent(notam));
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const stored = Number(hit.headers.get("x-tfr-fetched-ms")) || 0;
        const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
        const headers = new Headers(hit.headers);
        headers.set("x-tfr-source", "edge-cache");
        headers.set("x-tfr-age-s", String(age));
        return new Response(method === "HEAD" ? null : hit.body, { status: 200, headers });
      }
    } catch { /* ignore cache errors */ }
  }

  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  const upstream = notamXmlUrl(notam);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let xml = null;
  let fetchErr = null;
  try {
    const res = await fetch(upstream, {
      headers: {
        accept: "application/xml, text/xml;q=0.9, */*;q=0.1",
        "user-agent": "exopace.net (https://exopace.net)",
      },
      signal: ctl.signal,
    });
    if (!res.ok) {
      fetchErr = "FAA TFR detail answered HTTP " + res.status;
    } else {
      xml = await res.text();
    }
  } catch (e) {
    fetchErr = e && e.name === "AbortError" ? "FAA TFR detail timed out after 8 s" : "FAA TFR detail could not be reached";
  } finally {
    clearTimeout(timer);
  }

  if (fetchErr != null) {
    if (kv) {
      try {
        const saved = await kv.get(KV_PREFIX + notam);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed && parsed.notam) {
            parsed.status = "stale";
            return reply(parsed, method, 200, {
              "cache-control": "public, max-age=300",
              "x-tfr-source": "kv-stale",
              "x-tfr-age-s": "0",
            });
          }
        }
      } catch { /* ignore kv errors */ }
    }
    return reply(unavailable(notam, Date.now(), fetchErr), method, 200, {
      "cache-control": "no-store",
      "x-tfr-source": "unavailable",
      "x-tfr-age-s": "0",
    });
  }

  const body = parseTfrDetailXml(xml, notam, Date.now());
  const ttl = body.status === "live" ? TTL_LIVE : TTL_NOT_FOUND;
  const res = reply(body, "GET", 200, {
    "cache-control": "public, max-age=" + ttl + ", stale-while-revalidate=" + ttl,
    "x-tfr-source": body.status === "live" ? "faa" : "not-found",
    "x-tfr-age-s": "0",
    "x-tfr-fetched-ms": String(Date.now()),
  });

  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(cacheKey, res.clone())); } catch { /* ignore */ }
  }
  if (kv && body.status === "live" && ctx.waitUntil) {
    try { ctx.waitUntil(kv.put(KV_PREFIX + notam, JSON.stringify(body), { expirationTtl: 7 * 86400 })); } catch { /* ignore */ }
  }
  if (method === "HEAD") return new Response(null, { status: 200, headers: new Headers(res.headers) });
  return res;
}
