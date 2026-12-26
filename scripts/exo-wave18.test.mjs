import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { handleGairmet, _resetMemoryForTests as resetG } from "../functions/api/gairmet.js";
import { handleTaf, parseQuery, _resetMemoryForTests as resetT } from "../functions/api/taf.js";
import { check } from "./check-precache.mjs";

const require = createRequire(import.meta.url);
const G = require("../assets/exo-gairmet.js");
const T = require("../assets/exo-taf.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FX = path.join(ROOT, "scripts/fixtures/wave18");
const fx = (n) => fs.readFileSync(path.join(FX, n), "utf8");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function ctx(url, method = "GET", env = {}) {
  return { request: new Request(url, { method }), env, waits: [], waitUntil(p) { this.waits.push(p); } };
}
function upstream(map) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const hit = map(String(url));
    if (hit instanceof Error) throw hit;
    return hit;
  };
  fn.calls = calls;
  return fn;
}
const jsonRes = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

test("wave18 gairmet: fore accepts 0/3/6/9/12, defaults to 3, rejects others", () => {
  assert.equal(G.parseFore(null), 3);
  for (const f of [0, 3, 6, 9, 12]) assert.equal(G.parseFore(String(f)), f);
  assert.equal(G.parseFore("4"), null);
  assert.equal(G.parseFore("abc"), null);
  assert.equal(G.parseFore("-3"), null);
});

test("wave18 gairmet normalize: +3h fixture keeps freezing-level LineStrings as lines and polygons as areas", () => {
  const fc = JSON.parse(fx("gairmet-fore3.geojson"));
  const out = G.normalize(fc, 3);
  assert.equal(out.count, 49);
  assert.equal(out.lines, 15);
  assert.equal(out.areas, 34);
  const fz = out.items.filter((x) => x.hazard === "FZLVL");
  assert.equal(fz.length, 15);
  assert.ok(fz.every((x) => x.kind === "line" && x.lines.length >= 1 && x.rings.length === 0));
  assert.ok(fz.some((x) => x.levels === "SFC"));
  assert.ok(fz.some((x) => /ft$/.test(x.levels)));
  const mf = out.items.filter((x) => x.hazard === "M_FZLVL");
  assert.ok(mf.every((x) => x.kind === "area" && x.rings.length >= 1));
  const ice = out.items.find((x) => x.hazard === "ICE" && /freezing level/.test(x.levels));
  assert.ok(ice, "ICE carries freezing-level base/top");
  assert.ok(out.items.some((x) => x.severity === "MOD"));
  assert.equal(out.source, "Source: NOAA Aviation Weather Center (aviationweather.gov)");
  assert.equal(out.coverage, "CONUS");
});

test("wave18 gairmet: truncated dueTo is kept as received, labels come from hazard codes", () => {
  const out = G.normalize(JSON.parse(fx("gairmet-fore3.geojson")), 3);
  const trunc = out.items.find((x) => /^USTAINED/.test(x.dueTo));
  assert.ok(trunc, "fixture has the truncated dueTo");
  assert.equal(trunc.hazard, "SFC_WND");
  assert.equal(trunc.label, "SFC WIND");
  assert.ok(!/SUSTAINED/.test(trunc.dueTo), "does not invent the missing letter");
});

test("wave18 gairmet: antimeridian crossings are split, longitudes normalized", () => {
  assert.equal(G.normLon(190), -170);
  assert.equal(G.normLon(-190), 170);
  const line = G.splitAtAntimeridian([[170, 10], [179, 11], [-179, 12], [-170, 13]], false);
  assert.equal(line.length, 2);
  assert.equal(line[0][line[0].length - 1][0], 180);
  assert.equal(line[1][0][0], -180);
  const fc = { type: "FeatureCollection", features: [{ type: "Feature", properties: { hazard: "ICE", tag: "X" }, geometry: { type: "Polygon", coordinates: [[[178, 50], [-178, 50], [-178, 55], [178, 55], [178, 50]]] } }] };
  const out = G.normalize(fc, 3);
  assert.equal(out.count, 1);
  assert.equal(out.items[0].rings.length, 2);
  for (const ring of out.items[0].rings) {
    for (let i = 1; i < ring.length; i++) assert.ok(Math.abs(ring[i][0] - ring[i - 1][0]) <= 180, "no jump across the date line");
  }
  const ln = { type: "FeatureCollection", features: [{ type: "Feature", properties: { hazard: "FZLVL", level: "080" }, geometry: { type: "LineString", coordinates: [[181, 50], [200, 52]] } }] };
  const o2 = G.normalize(ln, 0);
  assert.deepEqual(o2.items[0].lines[0], [[-179, 50], [-160, 52]]);
});

test("wave18 /api/gairmet: proxies geojson with fore, caches, ignores type, 400 on bad fore, 405 on POST", async () => {
  resetG();
  const up = upstream(() => jsonRes(fx("gairmet-fore0.geojson")));
  const res = await handleGairmet(ctx("https://exopace.net/api/gairmet?fore=0&type=sierra"), { fetch: up, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fore, 0);
  assert.equal(body.status, "active");
  assert.ok(body.count > 0);
  assert.match(up.calls[0], /format=geojson&fore=0$/);
  assert.ok(!/type=/.test(up.calls[0]));
  assert.match(res.headers.get("cache-control"), /max-age=300/);
  const d = await handleGairmet(ctx("https://exopace.net/api/gairmet"), { fetch: up, cache: null });
  assert.equal((await d.json()).fore, 3);
  assert.equal((await handleGairmet(ctx("https://exopace.net/api/gairmet?fore=5"), { fetch: up, cache: null })).status, 400);
  assert.equal((await handleGairmet(ctx("https://exopace.net/api/gairmet", "POST"), { fetch: up, cache: null })).status, 405);
  const h = await handleGairmet(ctx("https://exopace.net/api/gairmet", "HEAD"), { fetch: up, cache: null });
  assert.equal(h.status, 200);
  assert.equal(await h.text(), "");
});

test("wave18 /api/gairmet: 204 is quiet; upstream failure falls back to TLE_KV stale copy, else unavailable", async () => {
  resetG();
  const empty = await handleGairmet(ctx("https://exopace.net/api/gairmet?fore=12"), { fetch: upstream(() => new Response(null, { status: 204 })), cache: null });
  const eb = await empty.json();
  assert.equal(eb.status, "quiet");
  assert.equal(eb.count, 0);

  resetG();
  const store = new Map();
  const env = { TLE_KV: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } } };
  const okc = ctx("https://exopace.net/api/gairmet?fore=6");
  const ok = await handleGairmet(okc, { fetch: upstream(() => jsonRes(fx("gairmet-fore3.geojson"))), cache: null, env });
  assert.equal((await ok.json()).status, "active");
  await Promise.all(okc.waits);
  assert.ok(store.has("gairmet:v1:fore6"));
  resetG();
  const stale = await handleGairmet(ctx("https://exopace.net/api/gairmet?fore=6"), { fetch: upstream(() => new Error("down")), cache: null, env });
  const sb = await stale.json();
  assert.equal(stale.status, 200);
  assert.equal(sb.status, "stale");
  assert.equal(sb.stale, true);
  assert.equal(sb.count, 49);
  resetG();
  const none = await handleGairmet(ctx("https://exopace.net/api/gairmet?fore=9"), { fetch: upstream(() => jsonRes("maintenance", 503)), cache: null, env: {} });
  const nb = await none.json();
  assert.equal(none.status, 200);
  assert.equal(nb.status, "unavailable");
  assert.deepEqual(nb.items, []);
});

test("wave18 taf normalize: full multi-group JSON keeps every FM/TEMPO/BECMG period", () => {
  const rows = JSON.parse(fx("taf-bbox.json"));
  const tafs = T.normalize(rows);
  assert.equal(tafs.length, 45);
  assert.equal(tafs.reduce((n, t) => n + t.groups, 0), 173);
  const kuts = tafs.find((t) => t.id === "KUTS");
  assert.equal(kuts.groups, 4);
  assert.deepEqual(kuts.periods.map((p) => p.label), ["BASE", "FM", "FM", "FM"]);
  assert.equal(kuts.periods[0].wshear.spd, 35);
  assert.equal(kuts.periods[2].wgst, 24);
  assert.ok(tafs.some((t) => t.periods.some((p) => p.change === "TEMPO")));
  assert.ok(tafs.some((t) => t.periods.some((p) => p.change === "BECMG")));
  assert.ok(kuts.raw.startsWith("TAF KUTS"));
  assert.ok(kuts.from > 1e9 && kuts.from < 1e11, "unix seconds");
});

test("wave18 taf: flight category, visibility fractions, ids and bbox validation", () => {
  assert.equal(T.flightCategory(null, 10), "VFR");
  assert.equal(T.flightCategory(2500, 10), "MVFR");
  assert.equal(T.flightCategory(800, 10), "IFR");
  assert.equal(T.flightCategory(400, 10), "LIFR");
  assert.equal(T.flightCategory(5000, 0.5), "LIFR");
  assert.equal(T.flightCategory(null, null), "");
  assert.equal(T.visMiles("6+"), 6);
  assert.equal(T.visMiles("1/2"), 0.5);
  assert.equal(T.visMiles("1 1/2"), 1.5);
  assert.deepEqual(T.parseIds("kiah, khou,KIAH"), ["KIAH", "KHOU"]);
  assert.equal(T.parseIds("KIAH;DROP"), null);
  assert.deepEqual(T.parseBox("25,-100,35,-90"), [25, -100, 35, -90]);
  assert.equal(T.parseBox("0,-100,40,-90"), null);
  assert.equal(parseQuery(new URLSearchParams("")).error != null, true);
  assert.equal(parseQuery(new URLSearchParams("ids=KIAH")).kind, "ids");
});

test("wave18 /api/taf: ids and bbox use format=json (never geojson), 400 on bad input, stale KV fallback", async () => {
  resetT();
  const up = upstream((u) => jsonRes(u.includes("ids=") ? fx("taf-ids.json") : fx("taf-bbox.json")));
  const a = await handleTaf(ctx("https://exopace.net/api/taf?ids=KIAH,KHOU,KJFK"), { fetch: up, cache: null });
  assert.equal(a.status, 200);
  const ab = await a.json();
  assert.equal(ab.count, 3);
  assert.ok(ab.tafs.every((t) => t.groups >= 1));
  assert.ok(ab.groups > ab.count, "multiple forecast groups returned");
  const b = await handleTaf(ctx("https://exopace.net/api/taf?bbox=25,-100,35,-90"), { fetch: up, cache: null });
  const bb = await b.json();
  assert.equal(bb.count, 45);
  assert.equal(bb.groups, 173);
  assert.ok(up.calls.every((u) => u.includes("format=json") && !u.includes("geojson")));
  assert.equal((await handleTaf(ctx("https://exopace.net/api/taf"), { fetch: up, cache: null })).status, 400);
  assert.equal((await handleTaf(ctx("https://exopace.net/api/taf?bbox=1,2,3"), { fetch: up, cache: null })).status, 400);
  assert.equal((await handleTaf(ctx("https://exopace.net/api/taf?ids=<script>"), { fetch: up, cache: null })).status, 400);
  assert.equal((await handleTaf(ctx("https://exopace.net/api/taf?ids=KIAH", "DELETE"), { fetch: up, cache: null })).status, 405);

  resetT();
  const store = new Map();
  const env = { TLE_KV: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } } };
  const tc = ctx("https://exopace.net/api/taf?ids=KIAH");
  await handleTaf(tc, { fetch: up, cache: null, env });
  await Promise.all(tc.waits);
  resetT();
  const st = await handleTaf(ctx("https://exopace.net/api/taf?ids=KIAH"), { fetch: upstream(() => new Error("down")), cache: null, env });
  const stb = await st.json();
  assert.equal(stb.status, "stale");
  assert.equal(stb.count, 3);
  resetT();
  const q = await handleTaf(ctx("https://exopace.net/api/taf?ids=ZZZZ"), { fetch: upstream(() => new Response(null, { status: 204 })), cache: null });
  assert.equal((await q.json()).status, "quiet");
});

test("wave18 precache: SW BOOT lists cover every /mission/ and /mesh/ boot reference", () => {
  const r = check();
  assert.deepEqual(r.problems, []);
  assert.ok(r.mocBoot >= r.missionRefs);
});

test("wave18 wiring: cache versions, API bypass, Mission G-AIRMET/TAF buttons, mrtc 1.5, brand, vm.Script syntax", () => {
  const sw = read("sw.js");
  const msw = read("mesh/sw.js");
  assert.match(sw, /const CACHE = "exopace-moc-v186";/);
  assert.match(msw, /const CACHE = "exopace-mesh-v95";/);
  assert.match(sw, /\/api\/gairmet/);
  assert.match(sw, /\/api\/taf/);
  const traffic = read("exo-traffic.js");
  assert.match(traffic, /button\("G-AIRMET"/);
  assert.match(traffic, /button\("TAF"/);
  assert.match(traffic, /exo-gairmet-ui\.js/);
  const html = read("mission/index.html");
  assert.match(html, /maximumRenderTimeChange: 1\.5/);
  const ui = read("assets/exo-gairmet-ui.js");
  assert.match(ui, /Source: NOAA Aviation Weather Center \(aviationweather\.gov\)/);
  assert.match(read("assets/exo-gairmet.js"), /Source: NOAA Aviation Weather Center \(aviationweather\.gov\)/);
  for (const f of ["sw.js", "mesh/sw.js", "exo-traffic.js", "assets/exo-gairmet.js", "assets/exo-taf.js", "assets/exo-gairmet-ui.js", "functions/api/gairmet.js", "functions/api/taf.js", "scripts/check-precache.mjs"]) {
    const src = read(f).replace(/^#!.*\n/, "");
    if (/^(functions|scripts)\//.test(f)) execFileSync(process.execPath, ["--check", path.join(ROOT, f)]);
    else new vm.Script(src, { filename: f });
  }
  const brand = ["sw.js", "mesh/sw.js", "exo-traffic.js", "assets/exo-gairmet.js", "assets/exo-taf.js", "assets/exo-gairmet-ui.js", "functions/api/gairmet.js", "functions/api/taf.js"].map(read).join("\n");
  assert.ok(!/purple/i.test(brand), "no purple");
  assert.ok(!/\bInter\b/.test(brand), "no Inter font");
  assert.ok(!/star/i.test(brand.replace(/start\w*/gi, "").replace(/\/mesh\//g, "")), "no stars");
});
