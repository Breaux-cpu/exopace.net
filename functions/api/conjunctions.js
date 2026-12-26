/* Live CelesTrak SOCRATES close approaches for /mission/, /system/ and exopace-android.
   Public CelesTrak source, no key:
   - https://celestrak.org/SOCRATES/sort-minRange.csv (~21 MB, ~187k rows, regenerated a few times a day)
   The CSV is parsed as a stream and only the best 30 rows per sort are kept, so memory stays small
   (holding the whole file would exceed the Worker memory limit).
   Edge copy: 15 minutes (caches.default). The cached copy carries both orders; ?sort=prob is served from it.
   Always answers JSON; when CelesTrak is unreachable it returns HTTP 200 with status "unavailable" so the
   browser console stays clean and the pages explain it.
   GET|HEAD /api/conjunctions             closest approach first (minRangeKm ascending)
   GET|HEAD /api/conjunctions?sort=prob   highest MAX_PROB first */

import Conjunctions from "../../assets/exo-conjunctions.js";
const { splitCsvLine, parseTcaMs, unavailable, MAX_EVENTS } = Conjunctions;

const FEED = "https://celestrak.org/SOCRATES/sort-minRange.csv";
const TTL = 900;
const TIMEOUT_MS = 25000;
const UA = { accept: "text/csv, */*", "user-agent": "exopace.net (https://exopace.net)" };
const CACHE_KEY = "https://exopace.net/api/conjunctions";
const SOURCE = "CelesTrak SOCRATES";

function reply(body, method, extra) {
  const headers = Object.assign({
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
  }, extra || {});
  return new Response(method === "HEAD" ? null : JSON.stringify(body), { status: 200, headers });
}

const round = (n, d) => { const f = 10 ** d; return Math.round(n * f) / f; };
const num = (v) => { if (v == null || String(v).trim() === "") return null; const n = Number(String(v).trim()); return Number.isFinite(n) ? n : null; };
const norad = (v) => { const s = String(v == null ? "" : v).trim(); return /^\d{1,9}$/.test(s) ? s : ""; };

function cmpRange(a, b) { return (a.minRangeKm - b.minRangeKm) || (b.maxProb - a.maxProb) || (a.tcaMs - b.tcaMs); }
function cmpProb(a, b) { return (b.maxProb - a.maxProb) || (a.minRangeKm - b.minRangeKm) || (a.tcaMs - b.tcaMs); }

/* Keeps the best MAX_EVENTS items under cmp. */
function keeper(cmp) {
  const top = [];
  return {
    top,
    add(ev) {
      if (top.length >= MAX_EVENTS && cmp(ev, top[top.length - 1]) >= 0) return;
      let i = top.length;
      while (i > 0 && cmp(ev, top[i - 1]) < 0) i--;
      top.splice(i, 0, ev);
      if (top.length > MAX_EVENTS) top.pop();
    },
  };
}

export async function parseStream(stream) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let ix = null;
  let headerSeen = false;
  let count = 0;
  let min = null;
  const byRange = keeper(cmpRange);
  const byProb = keeper(cmpProb);

  const row = (line) => {
    if (!line.trim()) return;
    if (!headerSeen) {
      headerSeen = true;
      const header = splitCsvLine(line.replace(/^\uFEFF/, "")).map((x) => x.trim().toUpperCase());
      ix = {
        n1: header.indexOf("NORAD_CAT_ID_1"), name1: header.indexOf("OBJECT_NAME_1"), dse1: header.indexOf("DSE_1"),
        n2: header.indexOf("NORAD_CAT_ID_2"), name2: header.indexOf("OBJECT_NAME_2"), dse2: header.indexOf("DSE_2"),
        tca: header.indexOf("TCA"), range: header.indexOf("TCA_RANGE"), speed: header.indexOf("TCA_RELATIVE_SPEED"), prob: header.indexOf("MAX_PROB"),
      };
      return;
    }
    if (!ix || ix.n1 < 0) return;
    const c = splitCsvLine(line);
    const n1 = norad(c[ix.n1]), n2 = norad(c[ix.n2]);
    if (!n1 || !n2) return;
    const tcaMs = parseTcaMs(c[ix.tca]);
    const range = num(c[ix.range]);
    if (tcaMs == null || range == null || range < 0) return;
    const id = n1 + "-" + n2 + "-" + tcaMs;
    count++;
    const r = round(range, 3);
    if (min == null || r < min) min = r;
    const name1 = ix.name1 >= 0 ? String(c[ix.name1] || "").trim() : "";
    const name2 = ix.name2 >= 0 ? String(c[ix.name2] || "").trim() : "";
    const ev = {
      id, norad1: n1, name1: name1 || "NORAD " + n1, norad2: n2, name2: name2 || "NORAD " + n2,
      tca: new Date(tcaMs).toISOString(), tcaMs, minRangeKm: r,
      relVelKmS: round(num(c[ix.speed]) || 0, 3),
      maxProb: num(c[ix.prob]) || 0,
      daysSinceEpoch1: round(num(c[ix.dse1]) || 0, 3),
      daysSinceEpoch2: round(num(c[ix.dse2]) || 0, 3),
    };
    byRange.add(ev);
    byProb.add(ev);
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    let start = 0;
    while ((nl = buf.indexOf("\n", start)) !== -1) {
      row(buf.slice(start, nl).replace(/\r$/, ""));
      start = nl + 1;
    }
    buf = buf.slice(start);
  }
  buf += dec.decode();
  if (buf) row(buf.replace(/\r$/, ""));
  if (!ix || ix.n1 < 0 || ix.n2 < 0 || ix.tca < 0 || ix.range < 0 || !count) return null;
  return { count, minRangeKm: min, events: byRange.top, probEvents: byProb.top };
}

async function getFeed() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(FEED, { headers: UA, signal: ctl.signal });
    if (!res.ok || !res.body) return null;
    const parsed = await parseStream(res.body);
    if (!parsed) return null;
    const lm = Date.parse(res.headers.get("last-modified") || "");
    return Object.assign(parsed, { generatedMs: Number.isFinite(lm) ? lm : null });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function publicBody(stored, sort) {
  const out = {
    status: stored.status,
    source: stored.source,
    updatedAt: stored.updatedAt,
    updatedAtMs: stored.updatedAtMs,
    count: stored.count,
    minRangeKm: stored.minRangeKm,
    sort,
    events: sort === "prob" ? (stored.probEvents || stored.events) : stored.events,
  };
  return out;
}

function fromCache(hit, sort, method) {
  const stored = Number(hit.headers.get("x-conjunctions-fetched-ms")) || 0;
  const age = stored ? Math.max(0, Math.round((Date.now() - stored) / 1000)) : 0;
  const headers = new Headers(hit.headers);
  headers.set("x-conjunctions-source", "edge-cache");
  headers.set("x-conjunctions-age-s", String(age));
  headers.delete("content-length");
  if (method === "HEAD") return new Response(null, { status: 200, headers });
  return hit.json().then((body) => new Response(JSON.stringify(publicBody(body, sort)), { status: 200, headers }));
}

export async function onRequest(ctx) {
  const method = ctx.request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ error: "GET only" }), { status: 405, headers: { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" } });
  }
  const sort = new URL(ctx.request.url).searchParams.get("sort") === "prob" ? "prob" : "range";
  const cache = typeof caches !== "undefined" && caches.default ? caches.default : null;
  const key = new Request(CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return await fromCache(hit, sort, method);
    } catch { /* cache trouble never blocks the live read */ }
  }
  const got = await getFeed();
  const now = Date.now();
  if (!got) {
    const body = Object.assign(unavailable(now), { sort });
    return reply(body, method, { "cache-control": "no-store", "x-conjunctions-source": "unavailable", "x-conjunctions-age-s": "0" });
  }
  const updatedAtMs = got.generatedMs || now;
  const stored = {
    status: "live",
    source: SOURCE,
    updatedAt: new Date(updatedAtMs).toISOString(),
    updatedAtMs,
    count: got.count,
    minRangeKm: got.minRangeKm,
    events: got.events,
    probEvents: got.probEvents,
  };
  const cacheRes = new Response(JSON.stringify(stored), { status: 200, headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=1800",
    "x-conjunctions-source": "celestrak-socrates",
    "x-conjunctions-age-s": "0",
    "x-conjunctions-fetched-ms": String(now),
  } });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, cacheRes.clone())); } catch { /* ignore */ }
  }
  const headers = new Headers(cacheRes.headers);
  return new Response(method === "HEAD" ? null : JSON.stringify(publicBody(stored, sort)), { status: 200, headers });
}
