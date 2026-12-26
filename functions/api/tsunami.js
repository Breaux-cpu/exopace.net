/* NOAA Tsunami.gov official bulletin proxy (NTWC PAAQ + PTWC PHEB).
   Fetches both latest CAP bulletins, the per-bulletin JSON (segments[].category, coastal segments),
   and the Atom summary when the CAP has no <info> block or no category.
   5-minute edge cache (caches.default) + TLE_KV stale fallback (24 h) + in-memory fallback.
   Always HTTP 200 JSON. status: "active" | "quiet" | "partial" | "stale" | "unavailable".
   quiet = both centers fetched and parsed, no unexpired Warning/Advisory/Watch/Potential Threat.
   GET|HEAD /api/tsunami */

import Tsunami from "../../assets/exo-tsunami.js";

const CACHE_KEY = "https://exopace.net/_cache/tsunami/v1";
const KV_KEY = "tsunami:v1:latest";
const TTL_SEC = 300;
const SWR_SEC = 300;
const KV_TTL_SEC = 86400;
const TIMEOUT_MS = 8000;
const MAX_JSON_BYTES = 400000;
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
          : (body && (body.status === "unavailable" || body.status === "stale")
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
    if (raw && Array.isArray(raw.centers) && raw.centers.length) return raw;
  } catch { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best-effort */ }
}

async function getText(fetchFn, url, limit) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await fetchFn(url, {
      headers: { accept: "application/xml, text/xml, application/json, */*", "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res || !res.ok) return null;
    const body = await res.text();
    if (limit && body.length > limit) return body.slice(0, limit);
    return body;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function loadCenter(fetchFn, def, now) {
  const capText = await getText(fetchFn, def.cap);
  const cap = capText ? Tsunami.parseCap(capText) : null;
  if (!cap) return null;
  let atom = null;
  const capCategory = cap.event ? Tsunami.categoryFromEvent(cap.event) : null;
  if (!cap.hasInfo || !capCategory) {
    const atomText = await getText(fetchFn, def.atom);
    atom = atomText ? Tsunami.parseAtom(atomText) : null;
  }
  let jsonUrl = cap.jsonUrl;
  if (!jsonUrl && atom && atom.dir) jsonUrl = Tsunami.jsonUrlFromDir(atom.dir, def.twc);
  let bj = null;
  if (jsonUrl) {
    const jt = await getText(fetchFn, jsonUrl, MAX_JSON_BYTES * 2);
    if (jt) {
      try { bj = Tsunami.parseBulletinJson(JSON.parse(jt)); } catch { bj = null; }
    }
  }
  const rec = Tsunami.buildCenter(def, cap, atom, bj, now);
  /* A bulletin whose category cannot be determined is not proof of "quiet". */
  if (!rec || !rec.category) return null;
  return rec;
}

export async function handleTsunami(context, deps) {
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
        if (parsed && Array.isArray(parsed.centers) && parsed.centers.length) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(Tsunami.reevaluate(parsed, now), method, 200, { "x-exopace-cache": "HIT", "x-tsunami-source": "edge-cache" });
          }
        }
      }
    } catch { /* cache miss */ }
  }

  const results = await Promise.all(Tsunami.CENTERS.map((def) => loadCenter(fetchFn, def, now).catch(() => null)));
  const centers = [];
  const failed = [];
  results.forEach((r, i) => { if (r) centers.push(r); else failed.push(Tsunami.CENTERS[i].center); });

  if (centers.length) {
    const payload = Tsunami.summarize(centers, failed, now);
    if (!failed.length) {
      memLastGood = payload;
      const res = json(payload, "GET", 200, { "x-exopace-cache": "MISS", "x-tsunami-source": "tsunami.gov" });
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
    /* One center failed: answer with what we have, marked partial, and do not overwrite the last good copy. */
    return json(payload, method, 200, { "x-exopace-cache": "MISS", "x-tsunami-source": "partial" });
  }

  const staleCopy = cachedPayload || (await readKv(env)) || memLastGood;
  if (staleCopy && Array.isArray(staleCopy.centers) && staleCopy.centers.length) {
    const re = Tsunami.reevaluate(staleCopy, now);
    const out = Object.assign({}, re, { status: "stale", stale: true, upstreamStatus: re.status });
    return json(out, method, 200, { "x-exopace-cache": "STALE", "x-tsunami-source": "stale-kv" });
  }
  return json(Tsunami.unavailable(now, "NOAA Tsunami.gov did not answer"), method, 200, {
    "x-exopace-cache": "MISS",
    "x-tsunami-source": "unavailable",
  });
}

export function _resetMemoryForTests() { memLastGood = null; }

export async function onRequest(context) {
  return handleTsunami(context);
}
