/* Live CelesTrak SOCRATES close approaches for /mission/, /system/ and exopace-android.
   Public CelesTrak source, no key:
   - https://celestrak.org/SOCRATES/sort-minRange.csv (~21 MB, ~187k rows, regenerated a few times a day)
   Only the first 64 KB is fetched with Range: bytes=0-65535 (HTTP 206). sort-minRange.csv is pre-sorted by
   minimum range ascending and sort-maxProb.csv by MAX_PROB descending, so the head holds the top 30.
   Downloading the whole ~21 MB file timed out on Cloudflare Pages. If Range is ignored (HTTP 200), the
   stream is stopped after ~60 valid rows.
   count = valid rows read from that head (partial: true), not the whole file.
   Edge copy: 15 minutes (caches.default), one per sort.
   Always answers JSON; when CelesTrak is unreachable it returns HTTP 200 with status "unavailable" so the
   browser console stays clean and the pages explain it.
   GET|HEAD /api/conjunctions             closest approach first (minRangeKm ascending)
   GET|HEAD /api/conjunctions?sort=prob   highest MAX_PROB first */

import Conjunctions from "../../assets/exo-conjunctions.js";
const { splitCsvLine, parseTcaMs, unavailable, MAX_EVENTS } = Conjunctions;

const FEED = "https://celestrak.org/SOCRATES/sort-minRange.csv";
const TTL = 900;
const TIMEOUT_MS = 6000; /* CelesTrak from Cloudflare Pages has been timing out (~20 s, 522); fail fast and use the snapshot */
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

const FEED_PROB = "https://celestrak.org/SOCRATES/sort-maxProb.csv";
const RANGE_BYTES = 65536; /* ~575 rows: far more than the top 30, and ~64 KB instead of ~21 MB */
const EARLY_STOP_ROWS = 60;

/* Reads a stream, optionally stopping once EARLY_STOP_ROWS valid rows are parsed. */
async function readPrefix(stream, stopAfter) {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      if (stopAfter) {
        /* A chunk can hold far more than needed: cut to the first stopAfter + 2 lines (a quoted newline only makes the cut earlier). */
        let idx = -1;
        for (let k = 0, from = 0; k < stopAfter + 2; k++) { idx = text.indexOf("\n", from); if (idx < 0) break; from = idx + 1; }
        if (idx >= 0) { try { await reader.cancel(); } catch { /* ignore */ } return { text: text.slice(0, idx + 1), complete: false }; }
      }
    }
  } finally {
    text += dec.decode();
  }
  return { text, complete: true };
}

function dropPartialLastLine(text) {
  if (/\r?\n$/.test(text)) return text;
  const nl = text.lastIndexOf("\n");
  return nl >= 0 ? text.slice(0, nl + 1) : "";
}

/* Fetches only the head of the pre-sorted file:
   - sort-minRange.csv is sorted by TCA_RANGE ascending, sort-maxProb.csv by MAX_PROB descending,
     so the first 64 KB always contains the top 30 for that order.
   - Range: bytes=0-65535 -> 206 with the head. If the server ignores Range (200), stream and stop early. */

async function getFeed(sort) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const url = sort === "prob" ? FEED_PROB : FEED;
    const res = await fetch(url, { headers: Object.assign({}, UA, { range: "bytes=0-" + (RANGE_BYTES - 1) }), signal: ctl.signal });
    if (!res.ok || !res.body) {  return null; }
    let text, partial;
    if (res.status === 206) {
      text = await res.text();
      const m = /bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers.get("content-range") || "");
      partial = !(m && m[3] !== "*" && Number(m[2]) + 1 >= Number(m[3]));
      if (partial) text = dropPartialLastLine(text);
    } else {
      const got = await readPrefix(res.body, EARLY_STOP_ROWS);
      text = got.complete ? got.text : dropPartialLastLine(got.text);
      partial = !got.complete;
    }
    const parsed = await parseStream(new Blob([text]).stream());
    if (!parsed) {  return null; }
    const lm = Date.parse(res.headers.get("last-modified") || "");
    return { count: parsed.count, minRangeKm: parsed.minRangeKm, events: sort === "prob" ? parsed.probEvents : parsed.events, generatedMs: Number.isFinite(lm) ? lm : null, partial };
  } catch (e) {
    
    return null;
  } finally {
    clearTimeout(timer);
  }
}


/* Saved head of each pre-sorted SOCRATES file, committed under /data/socrates/.
   Used only when this Pages deployment cannot reach celestrak.org. Labeled status "cached", never "live".
   Last-Modified of the saved files: Fri, 25 Dec 2026 23:57:50 GMT. */
const SNAPSHOT_MS = Date.parse("Fri, 25 Dec 2026 23:57:50 GMT");

async function getSnapshot(ctx, sort) {
  const path = sort === "prob" ? "/data/socrates/socrates-maxProb.csv" : "/data/socrates/socrates-minRange.csv";
  const url = new URL(path, ctx.request.url);
  try {
    let res = null;
    if (ctx.env && ctx.env.ASSETS && typeof ctx.env.ASSETS.fetch === "function") {
      res = await ctx.env.ASSETS.fetch(new Request(url));
    }
    if (!res || !res.ok) res = await fetch(url);
    if (!res || !res.ok) return null;
    const text = dropPartialLastLine(await res.text());
    const parsed = await parseStream(new Blob([text]).stream());
    if (!parsed) return null;
    return { count: parsed.count, minRangeKm: parsed.minRangeKm, events: sort === "prob" ? parsed.probEvents : parsed.events, generatedMs: SNAPSHOT_MS, partial: true };
  } catch {
    return null;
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
    partial: !!stored.partial,
    events: stored.events,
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
  const key = new Request(sort === "prob" ? CACHE_KEY + "?sort=prob" : CACHE_KEY);
  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) return await fromCache(hit, sort, method);
    } catch { /* cache trouble never blocks the live read */ }
  }
  let got = await getFeed(sort);
  const now = Date.now();
  let cached = false;
  if (!got) {
    got = await getSnapshot(ctx, sort);
    cached = !!got;
  }
  if (!got) {
    const body = Object.assign(unavailable(now), { sort });
    return reply(body, method, { "cache-control": "no-store", "x-conjunctions-source": "unavailable", "x-conjunctions-age-s": "0" });
  }
  const updatedAtMs = got.generatedMs || now;
  const stored = {
    status: cached ? "cached" : "live",
    source: SOURCE,
    updatedAt: new Date(updatedAtMs).toISOString(),
    updatedAtMs,
    count: got.count,
    minRangeKm: got.minRangeKm,
    events: got.events,
    partial: got.partial,
  };
  const cacheRes = new Response(JSON.stringify(stored), { status: 200, headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "x-content-type-options": "nosniff",
    "cache-control": "public, max-age=" + TTL + ", stale-while-revalidate=1800",
    "x-conjunctions-source": cached ? "snapshot-cached" : "celestrak-socrates",
    "x-conjunctions-age-s": "0",
    "x-conjunctions-fetched-ms": String(now),
  } });
  if (cache && ctx.waitUntil) {
    try { ctx.waitUntil(cache.put(key, cacheRes.clone())); } catch { /* ignore */ }
  }
  const headers = new Headers(cacheRes.headers);
  return new Response(method === "HEAD" ? null : JSON.stringify(publicBody(stored, sort)), { status: 200, headers });
}
