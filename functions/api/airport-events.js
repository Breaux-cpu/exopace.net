/* FAA NAS Airport Events proxy for /mission/ Airport Ops panel.
   Upstream (no CORS, preflight 403):
     - https://nasstatus.faa.gov/api/airport-events (JSON)
     - https://nasstatus.faa.gov/api/airport-status-information (XML, merged for multi-NOTAM airports)
   Edge cache: 5m + TLE_KV stale fallback.
   GET|HEAD /api/airport-events */

import Airports from "../../assets/exo-airports.js";
const { parseAirportEvents, countByKind } = Airports;

const EDGE_TTL = 300;
const KV_TTL = 3600;
const TIMEOUT_MS = 8000;
const FAA_JSON_URL = "https://nasstatus.faa.gov/api/airport-events";
const FAA_XML_URL = "https://nasstatus.faa.gov/api/airport-status-information";
const UA = "EXOpace/1.0 (https://exopace.net)";

function reply(body, method, status, maxAge) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "public, max-age=" + (maxAge != null ? maxAge : EDGE_TTL),
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  };
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: status || 200, headers });
}

async function fetchTextWithTimeout(url, accept, fetchImpl) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      headers: { accept, "user-agent": UA },
      signal: ctl.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, text: null };
    return { ok: true, status: res.status, text: await res.text() };
  } catch {
    return { ok: false, status: 0, text: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" },
    });
  }

  const fetchImpl = typeof ctx.fetchImpl === "function" ? ctx.fetchImpl : fetch;
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const kv = ctx.env && ctx.env.TLE_KV ? ctx.env.TLE_KV : null;
  const cacheReq = new Request("https://exopace.net/api/airport-events/_v1");
  const kvKey = "faa:nas:airport-events:v1";

  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const cached = await hit.json();
        return reply(Object.assign({}, cached, { source: "edge-cache" }), method, 200, EDGE_TTL);
      }
    } catch { /* ignore */ }
  }

  const [jsonRes, xmlRes] = await Promise.all([
    fetchTextWithTimeout(FAA_JSON_URL, "application/json", fetchImpl),
    fetchTextWithTimeout(FAA_XML_URL, "application/xml, text/xml", fetchImpl),
  ]);

  let parsedJson = null;
  if (jsonRes.ok && jsonRes.text) {
    try { parsedJson = JSON.parse(jsonRes.text); } catch { parsedJson = null; }
  }

  if (Array.isArray(parsedJson)) {
    const events = parseAirportEvents(parsedJson, xmlRes.ok ? xmlRes.text : "");
    const payload = {
      status: "ok",
      source: "live",
      updatedAt: new Date().toISOString(),
      counts: countByKind(events),
      events,
    };
    if (cache && ctx.waitUntil) {
      try {
        ctx.waitUntil(cache.put(cacheReq, new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + EDGE_TTL },
        })));
      } catch { /* ignore */ }
    }
    if (kv && ctx.waitUntil) {
      try {
        ctx.waitUntil(kv.put(kvKey, JSON.stringify(payload), { expirationTtl: KV_TTL }));
      } catch { /* ignore */ }
    }
    return reply(payload, method, 200, EDGE_TTL);
  }

  if (kv) {
    try {
      const stale = await kv.get(kvKey, "json");
      if (stale && Array.isArray(stale.events)) {
        return reply(Object.assign({}, stale, { source: "kv-stale" }), method, 200, 120);
      }
    } catch { /* ignore */ }
  }

  return reply({
    status: "unavailable",
    note: "FAA NAS airport events temporarily unavailable",
    updatedAt: null,
    counts: countByKind([]),
    events: [],
  }, method, 200, 120);
}
