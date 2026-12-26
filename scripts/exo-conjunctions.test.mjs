import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onRequest, parseStream } from "../functions/api/conjunctions.js";

const require = createRequire(import.meta.url);
const C = require("../assets/exo-conjunctions.js");

const HEADER = "NORAD_CAT_ID_1,OBJECT_NAME_1,DSE_1,NORAD_CAT_ID_2,OBJECT_NAME_2,DSE_2,TCA,TCA_RANGE,TCA_RELATIVE_SPEED,MAX_PROB,DILUTION";
const ROWS = [
  "69549,STARLINK-37871 [+],3.703,100157,STARLINK-38152 [+],3.703,2026-12-28 18:43:58.916,0.011,0.635,1.000E+00,0.000",
  "25544,ISS (ZARYA) [+],0.5,48274,CSS (TIANHE) [+],0.7,2026-12-27 01:02:03.000,2.5,10.1,1.2E-03,0.01",
  "100882,\"CREW DRAGON 13, DOCKED\" [+],1.1,101527,CYGNUS NG-25 [+],1.2,2026-12-26T12:00:00Z,0.8,0.01,5.0E-02,0.02",
  "12345,\"QUOTE \"\"X\"\" SAT\",0.1,5,VANGUARD 1 [+],3,2026-12-29 00:00:00,7.25,1.5,1E-05,0.1",
  "bad,row",
  "abc,NAME,1,2,NAME2,1,2026-12-29 00:00:00,1,1,1,1",
  "111,NO TCA,1,222,B,1,not a date,1,1,1,1",
  "333,NEG,1,444,B,1,2026-12-29 00:00:00,-1,1,1,1",
];
const CSV = [HEADER, ...ROWS].join("\r\n") + "\r\n";
const GEN = Date.parse("2026-12-25T23:57:50Z");

test("splits RFC-4180 lines with quoted commas and escaped quotes", () => {
  assert.deepEqual(C.splitCsvLine('1,"A, B",2'), ["1", "A, B", "2"]);
  assert.deepEqual(C.splitCsvLine('1,"Q ""X"" S",2'), ["1", 'Q "X" S', "2"]);
  assert.deepEqual(C.splitCsvLine("a,,c"), ["a", "", "c"]);
});

test("parses SOCRATES TCA as UTC, with or without fraction and T/Z", () => {
  assert.equal(new Date(C.parseTcaMs("2026-12-28 18:43:58.916")).toISOString(), "2026-12-28T18:43:58.916Z");
  assert.equal(new Date(C.parseTcaMs("2026-12-26T12:00:00Z")).toISOString(), "2026-12-26T12:00:00.000Z");
  assert.equal(C.parseTcaMs("not a date"), null);
});

test("normalizes CSV: quoted names, 5- and 6-digit NORADs, bad rows dropped, closest first", () => {
  const out = C.normalize(CSV, GEN);
  assert.equal(out.status, "live");
  assert.equal(out.source, "CelesTrak SOCRATES");
  assert.equal(out.updatedAt, "2026-12-25T23:57:50.000Z");
  assert.equal(out.updatedAtMs, GEN);
  assert.equal(out.count, 4);
  assert.equal(out.minRangeKm, 0.011);
  assert.deepEqual(out.events.map((e) => e.minRangeKm), [0.011, 0.8, 2.5, 7.25]);
  assert.deepEqual(out.events[0], {
    id: "69549-100157-" + Date.parse("2026-12-28T18:43:58.916Z"),
    norad1: "69549", name1: "STARLINK-37871 [+]", norad2: "100157", name2: "STARLINK-38152 [+]",
    tca: "2026-12-28T18:43:58.916Z", tcaMs: Date.parse("2026-12-28T18:43:58.916Z"),
    minRangeKm: 0.011, relVelKmS: 0.635, maxProb: 1, daysSinceEpoch1: 3.703, daysSinceEpoch2: 3.703,
  });
  assert.equal(out.events[1].name1, "CREW DRAGON 13, DOCKED [+]");
  assert.equal(out.events[1].norad1, "100882");
  assert.equal(out.events[1].norad2, "101527");
  assert.equal(out.events[3].name1, 'QUOTE "X" SAT');
});

test("sort=prob orders by MAX_PROB descending and caps at 30", () => {
  const out = C.normalize(CSV, GEN, "prob");
  assert.deepEqual(out.events.map((e) => e.maxProb), [1, 0.05, 0.0012, 0.00001]);
  const many = [HEADER];
  for (let i = 0; i < 45; i++) many.push(`${1000 + i},A,1,${2000 + i},B,1,2026-12-27 00:00:00,${(i / 10).toFixed(1)},1,${(i / 100).toFixed(2)},0`);
  const capped = C.normalize(many.join("\n"), GEN);
  assert.equal(capped.count, 45);
  assert.equal(capped.events.length, 30);
  assert.equal(capped.events[0].minRangeKm, 0);
  const byProb = C.normalize(many.join("\n"), GEN, "prob");
  assert.equal(byProb.events[0].maxProb, 0.44);
  assert.equal(byProb.events.length, 30);
});

test("streaming parser matches the in-memory parser for both orders", async () => {
  const chunks = [];
  for (let i = 0; i < CSV.length; i += 7) chunks.push(CSV.slice(i, i + 7));
  const stream = new ReadableStream({ start(ctl) { for (const c of chunks) ctl.enqueue(new TextEncoder().encode(c)); ctl.close(); } });
  const s = await parseStream(stream);
  const full = C.normalize(CSV, GEN);
  assert.equal(s.count, full.count);
  assert.equal(s.minRangeKm, full.minRangeKm);
  assert.deepEqual(s.events, full.events);
  assert.deepEqual(s.probEvents, C.normalize(CSV, GEN, "prob").events);
  const bad = await parseStream(new Blob(["<html>nope</html>"]).stream());
  assert.equal(bad, null);
});

test("bad or empty feeds are unavailable", () => {
  for (const bad of ["", null, "<html></html>", HEADER + "\n"]) {
    const u = C.normalize(bad, GEN);
    assert.equal(u.status, "unavailable");
    assert.equal(u.source, "CelesTrak SOCRATES");
    assert.equal(u.count, 0);
    assert.equal(u.minRangeKm, null);
    assert.deepEqual(u.events, []);
  }
});

test("severity bands and TCA countdown match the Android wording", () => {
  assert.equal(C.severity(0.011), "CRITICAL");
  assert.equal(C.severity(0.999), "CRITICAL");
  assert.equal(C.severity(1.0), "WATCH");
  assert.equal(C.severity(4.99), "WATCH");
  assert.equal(C.severity(5.0), "NOMINAL");
  const now = Date.parse("2026-12-26T00:00:00Z");
  assert.equal(C.countdown(now + (2 * 3600 + 14 * 60) * 1000, now), "T-02h 14m");
  assert.equal(C.countdown(now + (3 * 86400 + 5 * 3600) * 1000, now), "T-3d 05h");
  assert.equal(C.countdown(now + (4 * 60 + 9) * 1000, now), "T-04m 09s");
  assert.equal(C.countdown(now - 1000, now), "PASSED");
});

test("descriptions format the CONJ button and the System row", () => {
  const now = GEN + 3 * 3600 * 1000;
  const d = C.describe(C.normalize(CSV, GEN), now);
  assert.equal(d.pill, "CONJ 4 · 0.01 km");
  assert.equal(d.short, "CONJ 4");
  assert.equal(d.level, "critical");
  assert.equal(d.line, "LIVE · 4 close approaches (min 0.01 km) · 2 critical · 1 watch · updated 3 h ago · CelesTrak SOCRATES");
  assert.equal(C.describe(C.normalize("", GEN), now).level, "unavailable");
  assert.equal(C.describe(null, now).pill, "CONJ —");
  assert.equal(C.describe(C.normalize(CSV, GEN), GEN + 30 * 3600 * 1000).stale, true);
});

function csvResponse(text, status = 200) {
  return new Response(text, { status, headers: { "content-type": "application/octet-stream", "last-modified": "Fri, 25 Dec 2026 23:57:50 GMT" } });
}
function csvRange(text, status = 206, extra = {}) {
  const headers = Object.assign({ "content-type": "application/octet-stream", "last-modified": "Fri, 25 Dec 2026 23:57:50 GMT" }, extra);
  if (status === 206 && !headers["content-range"]) headers["content-range"] = "bytes 0-" + (text.length - 1) + "/21234854";
  return new Response(text, { status, headers });
}
const PROB_CSV = [HEADER, ROWS[0], ROWS[2], ROWS[1], ROWS[3]].join("\n") + "\n";

test("Pages Function streams live CSV into normalized JSON with cache and CORS headers; HEAD has no body", async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, init) => { calls++; assert.equal(url, "https://celestrak.org/SOCRATES/sort-minRange.csv"); assert.equal(init.headers.range, "bytes=0-65535"); return csvRange(CSV); };
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=900, stale-while-revalidate=1800");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("x-conjunctions-source"), "celestrak-socrates");
    const body = await res.json();
    assert.equal(body.status, "live");
    assert.equal(body.updatedAt, "2026-12-25T23:57:50.000Z");
    assert.equal(body.count, 4);
    assert.equal(body.minRangeKm, 0.011);
    assert.equal(body.sort, "range");
    assert.equal(body.probEvents, undefined);
    assert.equal(body.events[0].norad2, "100157");
    assert.equal(body.partial, true);
    const head = await onRequest({ request: new Request("https://exopace.net/api/conjunctions", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const post = await onRequest({ request: new Request("https://exopace.net/api/conjunctions", { method: "POST" }), waitUntil() {} });
    assert.equal(post.status, 405);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function answers HTTP 200 unavailable JSON when CelesTrak fails", async () => {
  const real = globalThis.fetch;
  try {
    for (const mode of ["throw", "503", "html"]) {
      globalThis.fetch = async () => {
        if (mode === "throw") throw new Error("network");
        if (mode === "503") return new Response("down", { status: 503 });
        return csvResponse("<html>maintenance</html>");
      };
      const res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-conjunctions-source"), "unavailable");
      const body = await res.json();
      assert.equal(body.status, "unavailable");
      assert.equal(body.count, 0);
      assert.equal(body.minRangeKm, null);
      assert.deepEqual(body.events, []);
      assert.equal(typeof body.updatedAtMs, "number");
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function serves the 15-minute edge copy per sort", async () => {
  const real = globalThis.fetch;
  const store = new Map();
  globalThis.caches = { default: {
    async match(k) { const v = store.get(k.url); return v ? v.clone() : undefined; },
    async put(k, v) { store.set(k.url, v); },
  } };
  let calls = 0;
  globalThis.fetch = async (url) => { calls++; return csvRange(url.includes("sort-maxProb") ? PROB_CSV : CSV); };
  try {
    const waits = [];
    const first = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal((await first.json()).events[0].minRangeKm, 0.011);
    const second = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
    assert.equal(second.headers.get("x-conjunctions-source"), "edge-cache");
    assert.match(second.headers.get("cache-control"), /max-age=900/);
    const b2 = await second.json();
    assert.equal(b2.sort, "range");
    assert.equal(b2.probEvents, undefined);
    const prob = await onRequest({ request: new Request("https://exopace.net/api/conjunctions?sort=prob"), waitUntil() {} });
    const bp = await prob.json();
    assert.equal(bp.sort, "prob");
    assert.deepEqual(bp.events.map((e) => e.maxProb), [1, 0.05, 0.0012, 0.00001]);
    assert.equal(bp.probEvents, undefined);
    const head = await onRequest({ request: new Request("https://exopace.net/api/conjunctions?sort=prob", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = real;
    delete globalThis.caches;
  }
});

test("service worker is v170, skips /api/conjunctions, and pages load the scripts without banned styling", async () => {
  const fs = await import("node:fs");
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /exopace-moc-v185/);
  assert.match(sw, /p\.startsWith\("\/api\/conjunctions"\)\) return true/);
  const mission = fs.readFileSync(new URL("../mission/index.html", import.meta.url), "utf8");
  const system = fs.readFileSync(new URL("../system/index.html", import.meta.url), "utf8");
  assert.match(mission, /id="exo-conj"/);
  assert.match(mission, /aria-label="CONJ — · Conjunctions/);
  assert.match(mission, /exo-conjunctions-ui\.js/);
  assert.match(system, /id="sys-conj"/);
  assert.ok(system.indexOf('id="sys-seis"') < system.indexOf('id="sys-conj"'));
  assert.ok(system.indexOf('id="sys-conj"') < system.indexOf('id="sys-target"'));
  for (const f of ["assets/exo-conjunctions.js", "assets/exo-conjunctions-ui.js"]) {
    const src = fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /font-family:[^;]*Inter|purple/i);
  }
  assert.doesNotMatch(mission, /font-family:[^;"]*Inter|purple/i);
});

test("Range prefix drops the cut-off last line, and a 200 fallback stops early", async () => {
  const real = globalThis.fetch;
  try {
    const cut = CSV + "55555,CUT OFF MID";
    globalThis.fetch = async () => csvRange(cut, 206, { "content-range": "bytes 0-65535/21234854" });
    let res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
    let body = await res.json();
    assert.equal(body.status, "live");
    assert.equal(body.count, 4);
    assert.equal(body.partial, true);

    const many = [HEADER];
    for (let i = 0; i < 400; i++) many.push(String(3000 + i) + ",A,1," + String(4000 + i) + ",B,1,2026-12-27 00:00:00," + (i / 10).toFixed(1) + ",1,0.01,0");
    globalThis.fetch = async () => csvRange(many.join("\n") + "\n", 200);
    res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
    body = await res.json();
    assert.equal(body.status, "live");
    assert.equal(body.partial, true);
    assert.ok(body.count >= 60 && body.count < 400, "stopped early, read " + body.count);
    assert.equal(body.events.length, 30);
    assert.equal(body.events[0].minRangeKm, 0);

    globalThis.fetch = async (url) => { assert.equal(url, "https://celestrak.org/SOCRATES/sort-maxProb.csv"); return csvRange(PROB_CSV); };
    res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions?sort=prob"), waitUntil() {} });
    body = await res.json();
    assert.equal(body.sort, "prob");
    assert.deepEqual(body.events.map((e) => e.maxProb), [1, 0.05, 0.0012, 0.00001]);
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function falls back to the saved SOCRATES snapshot, labeled cached, when CelesTrak fails", async () => {
  const fs = await import("node:fs");
  const real = globalThis.fetch;
  const snap = fs.readFileSync(new URL("../data/socrates/socrates-minRange.csv", import.meta.url), "utf8");
  const snapProb = fs.readFileSync(new URL("../data/socrates/socrates-maxProb.csv", import.meta.url), "utf8");
  const seen = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.startsWith("https://celestrak.org/")) throw new Error("network");
    if (u.endsWith("/data/socrates/socrates-minRange.csv")) return new Response(snap, { status: 200 });
    if (u.endsWith("/data/socrates/socrates-maxProb.csv")) return new Response(snapProb, { status: 200 });
    throw new Error("unexpected " + u);
  };
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/conjunctions"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-conjunctions-source"), "snapshot-cached");
    assert.equal(res.headers.get("x-conjunctions-diag"), null);
    assert.match(res.headers.get("cache-control"), /max-age=900/);
    const body = await res.json();
    assert.equal(body.status, "cached");
    assert.equal(body.updatedAt, "2026-12-25T23:57:50.000Z");
    assert.equal(body.events.length, 30);
    assert.equal(body.partial, true);
    for (let i = 1; i < body.events.length; i++) assert.ok(body.events[i].minRangeKm >= body.events[i - 1].minRangeKm);
    const prob = await onRequest({ request: new Request("https://exopace.net/api/conjunctions?sort=prob"), waitUntil() {} });
    const pb = await prob.json();
    assert.equal(pb.status, "cached");
    assert.equal(pb.sort, "prob");
    for (let i = 1; i < pb.events.length; i++) assert.ok(pb.events[i].maxProb <= pb.events[i - 1].maxProb);
    const view = C.describe(body, Date.parse("2026-12-26T02:00:00Z"));
    assert.match(view.line, /^CACHED · /);
    assert.match(view.line, /snapshot/);
    assert.equal(view.stale, true);
    const head = await onRequest({ request: new Request("https://exopace.net/api/conjunctions", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally {
    globalThis.fetch = real;
  }
});
