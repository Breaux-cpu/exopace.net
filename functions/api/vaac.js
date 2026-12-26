/* NOAA OSPO Washington VAAC Volcanic Ash Advisories (+6/+12/+18 h forecasts) proxy.
   Regional coverage: Americas (Washington VAAC); global ash clouds are served by VA SIGMETs.
   5-minute edge cache + TLE_KV stale fallback + in-memory fallback.
   GET|HEAD /api/vaac */

import vaacMod from "../../assets/exo-vaac.js";

const INDEX_URL = vaacMod.INDEX_URL;
const CACHE_KEY = "https://exopace.net/_cache/vaac/v1";
const KV_KEY = "vaac:washington:v1:latest";
const TTL_SEC = 300;
const SWR_SEC = 600;
const KV_TTL_SEC = 86400;
const INDEX_TIMEOUT_MS = 10000;
const XML_TIMEOUT_MS = 8000;
const MAX_XML_FETCHES = 12;
const UA = "EXOpace/1.0 (https://exopace.net)";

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
          : "public, max-age=" + TTL_SEC + ", s-maxage=" + TTL_SEC + ", stale-while-revalidate=" + SWR_SEC,
      },
      extraHeaders || {}
    ),
  });
}

async function readKv(env) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.get !== "function") return null;
    const raw = await env.TLE_KV.get(KV_KEY, "json");
    if (raw && Array.isArray(raw.advisories)) return raw;
  } catch { /* KV miss */ }
  return null;
}

async function writeKv(env, payload) {
  try {
    if (!env || !env.TLE_KV || typeof env.TLE_KV.put !== "function") return;
    await env.TLE_KV.put(KV_KEY, JSON.stringify(payload), { expirationTtl: KV_TTL_SEC });
  } catch { /* best-effort */ }
}

async function fetchText(fetchFn, url, timeoutMs) {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(url, {
      headers: { "user-agent": UA },
      signal: ctl ? ctl.signal : undefined,
    });
    if (!res || !res.ok) throw new Error("HTTP " + (res ? res.status : "err"));
    return await res.text();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleVaac(context, deps) {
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
        if (parsed && Array.isArray(parsed.advisories)) {
          cachedPayload = parsed;
          if (!bypass) {
            return json(parsed, method, 200, { "x-exopace-cache": "HIT" });
          }
        }
      }
    } catch { /* cache miss */ }
  }

  try {
    const indexHtml = await fetchText(fetchFn, INDEX_URL, INDEX_TIMEOUT_MS);
    const entries = vaacMod.parseIndex(indexHtml).slice(0, MAX_XML_FETCHES);

    const parsedList = await Promise.all(
      entries.map(async (entry) => {
        try {
          const xml = await fetchText(fetchFn, entry.xmlUrl, XML_TIMEOUT_MS);
          return vaacMod.parseIwxxm(xml, entry);
        } catch {
          return null;
        }
      })
    );

    const byVolcano = new Map();
    let endedDropped = 0;
    for (const adv of parsedList) {
      if (!adv) continue;
      const vKey = (adv.volcanoNumber || adv.volcanoName || adv.id).toUpperCase();
      const prev = byVolcano.get(vKey);
      const tCur = Date.parse(adv.issueTime || "") || 0;
      const tPrev = prev ? (Date.parse(prev.issueTime || "") || 0) : -1;
      if (!prev || tCur >= tPrev) byVolcano.set(vKey, adv);
    }

    const advisories = [];
    for (const adv of byVolcano.values()) {
      if (adv.ended) {
        endedDropped++;
        continue;
      }
      advisories.push(adv);
    }
    advisories.sort((a, b) => (Date.parse(b.issueTime || "") || 0) - (Date.parse(a.issueTime || "") || 0));

    const payload = {
      ok: true,
      source: vaacMod.SOURCE,
      coverage: vaacMod.COVERAGE,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      count: advisories.length,
      endedDropped,
      advisories,
    };
    memLastGood = payload;

    const toStore = json(payload, "GET", 200, { "x-exopace-cache": "MISS" });
    if (cache) {
      const p = cache.put(cacheReq, toStore.clone()).catch(() => {});
      if (context && typeof context.waitUntil === "function") context.waitUntil(p);
      else await p;
    }
    const kvP = writeKv(env, payload);
    if (context && typeof context.waitUntil === "function") context.waitUntil(kvP);
    else await kvP;

    return json(payload, method, 200, { "x-exopace-cache": "MISS" });
  } catch (err) {
    const fallback = cachedPayload || (await readKv(env)) || memLastGood;
    if (fallback) {
      const staleBody = Object.assign({}, fallback, {
        stale: true,
        error: String(err && err.message ? err.message : err),
      });
      return json(staleBody, method, 200, {
        "x-exopace-cache": "STALE",
        "cache-control": "public, max-age=60, s-maxage=60",
      });
    }
    return json(
      {
        ok: false,
        source: vaacMod.SOURCE,
        coverage: vaacMod.COVERAGE,
        fetchedAt: new Date(now).toISOString(),
        stale: false,
        count: 0,
        endedDropped: 0,
        advisories: [],
        error: "Washington VAAC upstream unavailable",
      },
      method,
      502
    );
  }
}

export async function onRequest(context) {
  return handleVaac(context);
}
