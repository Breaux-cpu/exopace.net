/* NOAA SPC convective outlook proxy.
   GET|HEAD /api/spc?day=1|2|3&product=cat|torn|wind|hail|prob
   GET|HEAD /api/spc?product=watch|md returns active watches or mesoscale discussions.
   Public GeoJSON, no key. A missing outlook file (HTTP 404) is "quiet", not a
   made-up polygon. Network trouble is "unavailable" with an empty item list.
   5-minute edge copy of a live outlook. The service worker must not cache this. */

import SPC from "../../assets/exo-spc.js";
import { handleActiveSpc } from "../_shared/spc-active.js";

const TTL = 300;
const TIMEOUT_MS = 8000;
const UA = "EXOpace/1.0 (+https://exopace.net)";
const mem = new Map();

function json(body, method, status, extra) {
  const failed = body && (body.status === "unavailable" || body.status === "stale");
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      "cache-control": (status && status >= 400) || failed ? "no-store" : "public, max-age=" + TTL,
    }, extra || {}),
  });
}

export async function fetchUpstream(fetchFn, url) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, {
      headers: { accept: "application/geo+json, application/json", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res) return { ok: false, error: "no response" };
    if (res.status === 404 || res.status === 204) return { ok: true, empty: true, fc: { type: "FeatureCollection", features: [] } };
    if (!res.ok) return { ok: false, error: "upstream " + res.status };
    const text = await res.text();
    if (!text.trim()) return { ok: true, empty: true, fc: { type: "FeatureCollection", features: [] } };
    let fc;
    try { fc = JSON.parse(text); } catch { return { ok: false, error: "bad json" }; }
    if (!fc || !Array.isArray(fc.features)) return { ok: false, error: "bad shape" };
    return { ok: true, fc: fc };
  } catch {
    return { ok: false, error: "timeout" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleSpc(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  const url = new URL(context.request.url);
  const requested = (url.searchParams.get("product") || "").trim().toLowerCase();
  if (requested === "watch" || requested === "md") return handleActiveSpc(context, requested, deps);
  const day = SPC.parseDay(url.searchParams.get("day"));
  const product = SPC.parseProduct(url.searchParams.get("product"));
  if (day == null || product == null || (product === "prob" && day !== 3)) {
    return json({ ok: false, error: "day must be 1, 2, or 3 and product must be cat, torn, wind, or hail (prob is Day 3 only), watch, or md." }, method, 400);
  }
  const fetchFn = (deps && deps.fetch) || fetch;
  const cache = deps && deps.cache !== undefined ? deps.cache : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const now = deps && deps.now ? deps.now() : Date.now();
  const key = "https://exopace.net/_cache/spc/v1/" + day + "/" + product;
  const cacheReq = new Request(key, { method: "GET" });
  if (cache && url.searchParams.get("refresh") !== "1") {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const body = await hit.json();
        return json(body, method, 200, { "x-exopace-cache": "HIT" });
      }
    } catch { /* miss */ }
  }
  const upUrl = SPC.upstreamUrl(day, product);
  const up = await fetchUpstream(fetchFn, upUrl);
  if (up.ok) {
    const payload = Object.assign(SPC.normalize(up.fc, day, product), { stale: false, fetched: now });
    mem.set(key, payload);
    const res = json(payload, "GET", 200, { "x-exopace-cache": "MISS", "x-spc-upstream": up.empty ? "empty" : "live" });
    if (cache && payload.status === "active") {
      const p = cache.put(cacheReq, res.clone()).catch(() => {});
      if (context.waitUntil) context.waitUntil(p); else await p;
    }
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(res.headers) }) : res;
  }
  const stale = mem.get(key);
  if (stale && Array.isArray(stale.items)) {
    return json(Object.assign({}, stale, { status: "stale", stale: true }), method, 200, { "x-exopace-cache": "STALE" });
  }
  return json(Object.assign(SPC.normalize({ features: [] }, day, product), {
    ok: false,
    status: "unavailable",
    stale: false,
    fetched: now,
    error: "NOAA Storm Prediction Center did not answer",
  }), method, 200, { "x-exopace-cache": "MISS" });
}

export function _resetMemoryForTests() { mem.clear(); }

export async function onRequest(context) {
  return handleSpc(context);
}
