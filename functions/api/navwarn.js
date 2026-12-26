/* NGA Maritime Broadcast Warnings proxy (NAVAREA IV/XII, HYDROLANT/PAC/ARC).
   Tries NGA daily in-force text files in parallel (8 s timeout each), falls back to NGA JSON API
   when maintenance ends, then TLE_KV stale fallback (48 h), then HTTP 200 unavailable JSON.
   Edge cache: 30 minutes (caches.default).
   GET|HEAD /api/navwarn */

import NavWarn from "../../assets/exo-navwarn.js";

const CACHE_KEY = "https://exopace.net/_cache/navwarn/v1";
const KV_KEY = "navwarn:v1:latest";
const TTL_SEC = 1800;
const SWR_SEC = 3600;
const KV_TTL_SEC = 48 * 3600;
const TIMEOUT_MS = 8000;
const UA = "EXOpace/1.0 (+https://exopace.net)";

let memLastGood = null;

function json(body, method, status, extraHeaders) {
  return new Response(method === "HEAD" ? null : JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign(
      {
        "content-type": "application/json; charset=utf-8",
        "access-control-allow-origin": "*",
        "x-content-type-options": "nosniff",
        "cache-control": status && status >= 400
          ? "no-store"
          : (body && body.status === "unavailable"
            ? "no-store"
            : "public, max-age=" + TTL_SEC + ", s-maxage=" + TTL_SEC + ", stale-while-revalidate=" + SWR_SEC),
      },
      extraHeaders || {}
    ),
  });
}

async function readKv(env) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(KV_KEY, "json");
    if (raw && Array.isArray(raw.warnings)) return raw;
  } catch { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best-effort */ }
}

async function fetchWithTimeout(fetchFn, url, accept) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, {
      headers: { accept: accept || "text/plain, */*", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res || !res.ok) return null;
    const ct = res.headers && res.headers.get ? String(res.headers.get("content-type") || "") : "";
    const lastModified = res.headers && res.headers.get ? res.headers.get("last-modified") : null;
    const body = await res.text();
    return { body, contentType: ct, lastModified };
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleNavWarn(context, deps) {
  const method = context && context.request ? context.request.method : "GET";
  if (method !== "GET" && method !== "HEAD") {
    return json({ ok: false, error: "GET or HEAD only" }, method, 405, { allow: "GET, HEAD" });
  }

  const fetchFn = (deps && deps.fetch) || fetch;
  const cache = (deps && deps.cache !== undefined)
    ? deps.cache
    : (typeof caches !== "undefined" && caches.default ? caches.default : null);
  const now = (deps && deps.now) ? deps.now() : Date.now();
  const env = context && context.env ? context.env : null;
  const url = context && context.request ? new URL(context.request.url) : null;
  const bypass = url && url.searchParams.get("refresh") === "1";

  const cacheReq = new Request(CACHE_KEY, { method: "GET" });
  let cachedPayload = null;
  if (cache) {
    try {
      const hit = await cache.match(cacheReq);
      if (hit) {
        const parsed = await hit.clone().json().catch(() => null);
        if (parsed && Array.isArray(parsed.warnings)) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, method, 200, { "x-exopace-cache": "HIT", "x-navwarn-source": "edge-cache" });
          }
        }
      }
    } catch { /* cache miss */ }
  }

  /* Primary: 5 daily in-force text files in parallel */
  const settled = await Promise.allSettled(
    NavWarn.DAILY_FILES.map(async (f) => {
      const got = await fetchWithTimeout(fetchFn, f.url, "text/plain");
      if (!got || /<html/i.test(got.body.slice(0, 200))) return null;
      return { area: f.area, text: got.body, lastModified: got.lastModified };
    })
  );
  const areaPayloads = settled
    .filter((s) => s.status === "fulfilled" && s.value)
    .map((s) => s.value);

  let payload = areaPayloads.length ? NavWarn.normalizeDailyTexts(areaPayloads, now) : null;

  /* Fallback to NGA JSON API if daily text files disappeared (e.g., maintenance ended) */
  if (!payload || payload.status === "unavailable") {
    const gotJson = await fetchWithTimeout(fetchFn, NavWarn.JSON_API_URL, "application/json");
    if (gotJson && !/<html/i.test(gotJson.body.slice(0, 200))) {
      try {
        const parsed = JSON.parse(gotJson.body);
        const norm = NavWarn.normalizeNgaJson(parsed, now);
        if (norm) payload = norm;
      } catch { /* ignore invalid JSON */ }
    }
  }

  if (payload && payload.status !== "unavailable") {
    memLastGood = payload;
    const res = json(payload, "GET", 200, { "x-exopace-cache": "MISS", "x-navwarn-source": payload.source });
    if (cache) {
      const putP = cache.put(cacheReq, res.clone()).catch(() => {});
      if (context && context.waitUntil) context.waitUntil(putP);
      else await putP;
    }
    const kvP = writeKv(env, payload);
    if (context && context.waitUntil) context.waitUntil(kvP);
    else await kvP;
    return method === "HEAD" ? new Response(null, { status: 200, headers: new Headers(res.headers) }) : res;
  }

  /* Stale fallback: edge cache -> TLE_KV -> in-memory */
  const staleCopy = cachedPayload || (await readKv(env)) || memLastGood;
  if (staleCopy && Array.isArray(staleCopy.warnings)) {
    const out = Object.assign({}, staleCopy, { status: "stale", stale: true });
    return json(out, method, 200, { "x-exopace-cache": "STALE", "x-navwarn-source": "stale-kv" });
  }

  return json(NavWarn.unavailable(now, "NGA Maritime Safety Information did not answer"), method, 200, {
    "x-exopace-cache": "MISS",
    "x-navwarn-source": "unavailable",
  });
}

export async function onRequest(context) {
  return handleNavWarn(context);
}
