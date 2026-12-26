import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { handleTsunami, _resetMemoryForTests } from "../functions/api/tsunami.js";

const require = createRequire(import.meta.url);
const T = require("../assets/exo-tsunami.js");
const S = require("../assets/exo-seismic.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FX = path.join(ROOT, "scripts/fixtures/wave17");
const fx = (n) => fs.readFileSync(path.join(FX, n), "utf8");
const fxj = (n) => JSON.parse(fx(n));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const NTWC = T.CENTERS[0];
const PTWC = T.CENTERS[1];

/* Times inside each bulletin's validity window. */
const T_WARNING = Date.parse("2026-11-30T04:00:00Z"); // warning issued 03:43:51Z, expires 05:43:51Z
const T_THREAT = Date.parse("2026-12-18T13:30:00Z"); // potential threat issued 13:04:06Z, no <expires>
const T_NOW = Date.parse("2026-12-26T05:30:00Z");

function center(def, capName, jsonName, now, atomName) {
  const cap = T.parseCap(fx(capName));
  const bj = jsonName ? T.parseBulletinJson(fxj(jsonName)) : null;
  const atom = atomName ? T.parseAtom(fx(atomName)) : null;
  return T.buildCenter(def, cap, atom, bj, now);
}

test("wave17 tsunami CAP: parses -00:00 offsets, strips XML-DSig signature, reads event/expires/coords", () => {
  const cap = T.parseCap(fx("warning_PAAQCAP.xml"));
  assert.equal(cap.id, "PAAQ-2-tpaoox");
  assert.equal(cap.incident, "tpaoox");
  assert.equal(cap.event, "Tsunami Warning");
  assert.equal(new Date(cap.sentMs).toISOString(), "2026-11-30T03:43:51.000Z");
  assert.equal(new Date(cap.expiresMs).toISOString(), "2026-11-30T05:43:51.000Z");
  assert.equal(cap.params.EventLatLon, "51.770,177.150 0.000");
  assert.match(cap.jsonUrl, /^https:\/\/www\.tsunami\.gov\/events\/PAAQ\/2026\/11\/30\/tpaoox\/2\/WEAK51\/PAAQ\.json$/);
  assert.deepEqual(cap.areas[0].ugc, ["AKZ787", "AKZ795", "AKZ791"]);
  assert.equal(T.parseCap("<html>not cap</html>"), null);
  assert.equal(T.parseTime("2026-12-25T15:47:34 UTC"), Date.parse("2026-12-25T15:47:34Z"));
});

test("wave17 tsunami categories: Warning/Advisory active inside window; Information, Cancellation never active", () => {
  const warn = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_WARNING);
  assert.equal(warn.category, "Warning");
  assert.equal(warn.active, true);
  assert.equal(warn.center, "NTWC");
  assert.equal(warn.areas[0].desc, "Samalga Pass, Alaska (30 miles SW of Nikolski) to Attu, Alaska");
  assert.equal(warn.mag, 7.4);

  const adv = center(NTWC, "advisory_PAAQCAP.xml", "advisory_PAAQ.json", Date.parse("2026-11-30T05:00:00Z"));
  assert.equal(adv.category, "Advisory");
  assert.equal(adv.active, true);

  const canc = center(NTWC, "cancellation_PAAQCAP.xml", "cancellation_PAAQ.json", Date.parse("2026-11-30T05:10:00Z"));
  assert.equal(canc.category, "Cancellation");
  assert.equal(canc.active, false);

  const info = center(NTWC, "info_PAAQCAP.xml", null, Date.parse("2026-12-25T16:10:00Z"));
  assert.equal(info.category, "Information");
  assert.equal(info.active, false, "an unexpired Information Statement is not an alert");
  assert.equal(info.incident, "tqlyja");
});

test("wave17 tsunami expiry: latest bulletin past its <expires> is expired, so status is quiet", () => {
  const warnLater = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_NOW);
  assert.equal(warnLater.expired, true);
  assert.equal(warnLater.active, false);
  const ptwc = center(PTWC, "info_PHEBCAP.xml", null, T_NOW);
  const s = T.summarize([warnLater, ptwc], [], T_NOW);
  assert.equal(s.status, "quiet");
  assert.equal(s.activeCount, 0);
  const d = T.describe(s, T_NOW);
  assert.equal(d.level, "quiet");
  assert.match(d.line, /QUIET/);
  assert.match(d.line, /Source: NOAA Tsunami\.gov \(NTWC\/PTWC\)/);
});

test("wave17 tsunami PTWC Potential Threat: no <expires>, estimated 6 h window, flagged expiryEstimated", () => {
  const th = center(PTWC, "threat_PHEBCAP.xml", "threat_PHEB.json", T_THREAT);
  assert.equal(th.category, "Potential Threat");
  assert.equal(th.expiryEstimated, true);
  assert.equal(th.expiresAt, "2026-12-18T19:04:06.000Z");
  assert.equal(th.active, true);
  assert.equal(th.areas[0].desc, "JAPAN.");
  const old = center(PTWC, "threat_PHEBCAP.xml", "threat_PHEB.json", T_NOW);
  assert.equal(old.active, false);
  const rows = T.alertRows(T.summarize([th], [], T_THREAT));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, "ORANGE", "Potential Threat is not styled as a Warning");
  assert.equal(rows[0].badge, "THRT");
});

test("wave17 tsunami PTWC CAP without <info>: category comes from Atom summary / bulletin JSON", () => {
  const cap = T.parseCap(fx("noinfo_PHEBCAP.xml"));
  assert.equal(cap.hasInfo, false);
  assert.equal(cap.id, "PHEB-2-26334000");
  const bj = T.parseBulletinJson(fx("noinfo_PHEB.json") && fxj("noinfo_PHEB.json"));
  const rec = T.buildCenter(PTWC, cap, null, bj, T_NOW);
  // noinfo JSON has empty segments and empty areaList, and the CAP has no event: category stays unknown.
  assert.equal(rec.category, null);
  assert.equal(rec.categorySource, null);
  const atom = { category: "Information", dir: null, updatedMs: null, place: null, lat: null, lon: null };
  const rec2 = T.buildCenter(PTWC, cap, atom, bj, T_NOW);
  assert.equal(rec2.category, "Information");
  assert.equal(rec2.categorySource, "atom");
  assert.equal(rec2.active, false);
});

test("wave17 tsunami Atom: reads Category and bulletin directory; JSON URL uses the center id", () => {
  const atom = T.parseAtom(fx("info_PHEBAtom.xml"));
  assert.equal(atom.category, "Information");
  assert.equal(atom.dir, "https://www.tsunami.gov/events/PHEB/2026/12/18/26352050/1/WEGM42/");
  assert.equal(T.jsonUrlFromDir(atom.dir, "PHEB"), "https://www.tsunami.gov/events/PHEB/2026/12/18/26352050/1/WEGM42/PHEB.json");
  assert.equal(atom.lat, 17.34);
});

test("wave17 tsunami ALRT rows: only active danger bulletins; Warning is RED; information never listed", () => {
  const warn = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_WARNING);
  const info = center(PTWC, "info_PHEBCAP.xml", null, T_WARNING);
  const s = T.summarize([warn, info], [], T_WARNING);
  assert.equal(s.status, "active");
  assert.equal(s.topCategory, "Warning");
  const rows = T.alertRows(s);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, "RED");
  assert.equal(rows[0].badge, "WARN");
  assert.equal(rows[0].source, "TSUNAMI");
  assert.match(rows[0].title, /Tsunami Warning \(NTWC\)/);
  assert.equal(rows[0].lat, 51.77);
  const quiet = T.summarize([center(NTWC, "info_PAAQCAP.xml", null, T_NOW), info], [], T_NOW);
  assert.deepEqual(T.alertRows(quiet), []);
  const d = T.describe(s, T_WARNING);
  assert.equal(d.level, "critical");
  assert.match(d.line, /ACTIVE · Tsunami Warning \(NTWC\)/);
});

test("wave17 tsunami status honesty: one center down and none active is partial, not quiet; none reachable is unavailable", () => {
  const info = center(NTWC, "info_PAAQCAP.xml", null, T_NOW);
  const p = T.summarize([info], ["PTWC"], T_NOW);
  assert.equal(p.status, "partial");
  assert.equal(p.partial, true);
  assert.match(T.describe(p, T_NOW).line, /PARTIAL · PTWC unreachable/);
  const warn = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_WARNING);
  assert.equal(T.summarize([warn], ["PTWC"], T_WARNING).status, "active");
  const u = T.unavailable(T_NOW);
  assert.equal(u.status, "unavailable");
  assert.match(T.describe(u, T_NOW).line, /UNAVAILABLE/);
  assert.match(T.describe(null, T_NOW).line, /UNAVAILABLE/);
});

test("wave17 tsunami reevaluate: a cached active warning becomes quiet after its <expires>", () => {
  const warn = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_WARNING);
  const s = T.summarize([warn], [], T_WARNING);
  assert.equal(s.status, "active");
  const later = T.reevaluate(s, Date.parse("2026-11-30T06:00:00Z"));
  assert.equal(later.status, "quiet");
  assert.equal(later.centers[0].active, false);
});

/* ---- /api/tsunami handler ---- */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    const u = String(url);
    calls.push(u);
    const r = routes[u];
    if (r == null) return new Response("missing", { status: 404 });
    if (r instanceof Error) throw r;
    return new Response(r, { status: 200, headers: { "content-type": "text/xml" } });
  };
  fn.calls = calls;
  return fn;
}
function fakeCache() {
  const store = new Map();
  return {
    store,
    async match(req) { const hit = store.get(req.url); return hit ? hit.clone() : undefined; },
    async put(req, res) { store.set(req.url, res); },
  };
}
function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(k, type) { const v = store.get(k); if (v == null) return null; return type === "json" ? JSON.parse(v) : v; },
    async put(k, v) { store.set(k, v); },
  };
}
const CAP_NTWC = "https://www.tsunami.gov/events/xml/PAAQCAP.xml";
const CAP_PTWC = "https://www.tsunami.gov/events/xml/PHEBCAP.xml";
const ctx = (method = "GET", env = {}, q = "") => ({ request: new Request("https://exopace.net/api/tsunami" + q, { method }), env, waitUntil() {} });

test("wave17 /api/tsunami: live quiet with both information statements, edge cache HIT, HEAD, POST 405", async () => {
  const fetchFn = fakeFetch({
    [CAP_NTWC]: fx("info_PAAQCAP.xml"),
    [CAP_PTWC]: fx("info_PHEBCAP.xml"),
    "https://www.tsunami.gov/events/PAAQ/2026/12/25/tqlyja/1/WEAK53/PAAQ.json": JSON.stringify({ segments: [{ category: "Information" }] }),
    "https://www.tsunami.gov/events/PHEB/2026/12/18/26352050/1/WEGM42/PHEB.json": JSON.stringify({ segments: [{ category: "Information" }] }),
  });
  const cache = fakeCache();
  const r = await handleTsunami(ctx(), { fetch: fetchFn, cache, now: () => T_NOW });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.match(r.headers.get("cache-control"), /s-maxage=300/);
  const body = await r.json();
  assert.equal(body.status, "quiet");
  assert.equal(body.centers.length, 2);
  assert.deepEqual(body.centers.map((c) => c.center), ["NTWC", "PTWC"]);
  assert.equal(body.attribution, "Source: NOAA Tsunami.gov (NTWC/PTWC)");
  assert.equal(body.partial, false);

  const hit = await handleTsunami(ctx(), { fetch: fakeFetch({}), cache, now: () => T_NOW });
  assert.equal(hit.headers.get("x-exopace-cache"), "HIT");
  assert.equal((await hit.json()).status, "quiet");

  const head = await handleTsunami(ctx("HEAD"), { fetch: fetchFn, cache, now: () => T_NOW });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const post = await handleTsunami(ctx("POST"), { fetch: fetchFn, cache });
  assert.equal(post.status, 405);
});

test("wave17 /api/tsunami: active warning stored to TLE_KV; both feeds down -> stale from KV with expiry re-checked; no copy -> unavailable", async () => {
  const live = fakeFetch({
    [CAP_NTWC]: fx("warning_PAAQCAP.xml"),
    [CAP_PTWC]: fx("info_PHEBCAP.xml"),
    "https://www.tsunami.gov/events/PAAQ/2026/11/30/tpaoox/2/WEAK51/PAAQ.json": fx("warning_PAAQ.json"),
  });
  const kv = fakeKv();
  const r = await handleTsunami(ctx("GET", { TLE_KV: kv }), { fetch: live, cache: fakeCache(), now: () => T_WARNING });
  const body = await r.json();
  assert.equal(body.status, "active");
  assert.equal(body.topCategory, "Warning");
  assert.equal(kv.store.size, 1);

  const down = fakeFetch({ [CAP_NTWC]: new Error("timeout"), [CAP_PTWC]: new Error("timeout") });
  const stale = await handleTsunami(ctx("GET", { TLE_KV: kv }), { fetch: down, cache: fakeCache(), now: () => T_WARNING + 60000 });
  const sb = await stale.json();
  assert.equal(stale.status, 200);
  assert.equal(sb.status, "stale");
  assert.equal(sb.stale, true);
  assert.equal(sb.upstreamStatus, "active");
  assert.equal(stale.headers.get("cache-control"), "no-store");

  const staleExpired = await handleTsunami(ctx("GET", { TLE_KV: kv }), { fetch: down, cache: fakeCache(), now: () => T_NOW });
  const se = await staleExpired.json();
  assert.equal(se.status, "stale");
  assert.equal(se.upstreamStatus, "quiet", "expired warning in the stale copy is not reported active");
  assert.equal(se.centers[0].active, false);

  _resetMemoryForTests();
  const none = await handleTsunami(ctx(), { fetch: down, cache: fakeCache(), now: () => T_NOW });
  const nb = await none.json();
  assert.equal(none.status, 200);
  assert.equal(nb.status, "unavailable");
  assert.deepEqual(nb.centers, []);
});

test("wave17 /api/tsunami: one center down -> partial (not quiet); PTWC CAP without info uses Atom + JSON", async () => {
  const partial = fakeFetch({ [CAP_NTWC]: fx("info_PAAQCAP.xml"), [CAP_PTWC]: new Error("down") });
  const r = await handleTsunami(ctx(), { fetch: partial, cache: fakeCache(), now: () => T_NOW });
  const b = await r.json();
  assert.equal(b.status, "partial");
  assert.deepEqual(b.unavailableCenters, ["PTWC"]);
  assert.equal(b.centers.length, 1);

  const noinfo = fakeFetch({
    [CAP_NTWC]: fx("info_PAAQCAP.xml"),
    [CAP_PTWC]: fx("noinfo_PHEBCAP.xml"),
    "https://www.tsunami.gov/events/xml/PHEBAtom.xml": fx("info_PHEBAtom.xml"),
  });
  const r2 = await handleTsunami(ctx(), { fetch: noinfo, cache: fakeCache(), now: () => T_NOW });
  const b2 = await r2.json();
  assert.equal(b2.status, "quiet", "Atom summary supplies the category for a CAP without <info>");
  assert.ok(noinfo.calls.includes("https://www.tsunami.gov/events/xml/PHEBAtom.xml"));
  assert.equal(b2.centers[1].category, "Information");
  assert.equal(b2.centers[1].categorySource, "atom");

  const noinfoNoAtom = fakeFetch({ [CAP_NTWC]: fx("info_PAAQCAP.xml"), [CAP_PTWC]: fx("noinfo_PHEBCAP.xml") });
  const r2b = await handleTsunami(ctx(), { fetch: noinfoNoAtom, cache: fakeCache(), now: () => T_NOW });
  const b2b = await r2b.json();
  assert.equal(b2b.status, "partial", "a bulletin whose category cannot be determined is not counted as quiet");
  assert.deepEqual(b2b.unavailableCenters, ["PTWC"]);

  _resetMemoryForTests();
  const html = fakeFetch({ [CAP_NTWC]: "<html>maintenance</html>", [CAP_PTWC]: "<html>maintenance</html>" });
  const r3 = await handleTsunami(ctx(), { fetch: html, cache: fakeCache(), now: () => T_NOW });
  assert.equal((await r3.json()).status, "unavailable", "unparseable bodies are unavailable, not quiet");
});

/* ---- USGS PAGER / MMI / felt ---- */
const feat = (id, mag, extra = {}) => ({
  type: "Feature",
  id,
  properties: Object.assign({ mag, place: "Test", time: Date.parse("2026-12-25T15:47:34Z"), url: "https://earthquake.usgs.gov/earthquakes/eventpage/" + id, tsunami: 0 }, extra),
  geometry: { type: "Point", coordinates: [-139.1, 59.6, 8] },
});

test("wave17 seismic: keeps PAGER alert, MMI, CDI, felt, sig; drops invalid values", () => {
  const out = S.normalize({ type: "FeatureCollection", metadata: { generated: T_NOW }, features: [
    feat("us7000u7bn", 5.8, { alert: "yellow", mmi: 7.97, cdi: 7.6, felt: 16, sig: 662 }),
    feat("us7000u8jv", 5.5, { alert: "GREEN", mmi: 4.533 }),
    feat("bad", 4.6, { alert: "blue", mmi: 99, felt: -3, sig: "x" }),
    feat("none", 4.5, { alert: null, mmi: null, felt: null }),
  ] }, T_NOW);
  const by = Object.fromEntries(out.events.map((e) => [e.id, e]));
  assert.equal(by.us7000u7bn.pager, "yellow");
  assert.equal(by.us7000u7bn.mmi, 8);
  assert.equal(by.us7000u7bn.cdi, 7.6);
  assert.equal(by.us7000u7bn.felt, 16);
  assert.equal(by.us7000u7bn.sig, 662);
  assert.equal(by.us7000u8jv.pager, "green");
  assert.equal(by.us7000u8jv.mmi, 4.5);
  assert.equal(by.bad.pager, null);
  assert.equal(by.bad.mmi, null);
  assert.equal(by.bad.felt, null);
  assert.equal(by.bad.sig, null);
  assert.equal(by.none.pager, null);
  assert.deepEqual(S.impactWords(by.us7000u7bn), ["PAGER YELLOW", "MMI 8.0", "felt 16"]);
  assert.deepEqual(S.impactWords(by.none), []);
});

test("wave17 seismic tsunami flag: not a severe band by itself; honest wording; active only when Tsunami.gov matches", () => {
  const ev = S.normalize({ features: [feat("attqlyja", 4.1, { tsunami: 1 })] }, T_NOW).events[0];
  assert.equal(ev.tsunami, true);
  assert.equal(S.band(ev), "moderate", "USGS tsunami flag alone does not paint the marker as a tsunami alarm");
  assert.equal(S.tsunamiWords(ev, null), "USGS tsunami flag — check Tsunami.gov");
  const warn = center(NTWC, "warning_PAAQCAP.xml", "warning_PAAQ.json", T_WARNING);
  const info = center(NTWC, "info_PAAQCAP.xml", null, Date.parse("2026-12-25T16:00:00Z"));
  const quiet = T.summarize([info], [], Date.parse("2026-12-25T16:00:00Z"));
  assert.equal(T.matchEvent(quiet, ev, Date.parse("2026-12-25T16:00:00Z")), null, "information statement is not an active bulletin");
  const activeInfo = T.summarize([warn], [], T_WARNING);
  assert.equal(T.matchEvent(activeInfo, ev, T_WARNING), null, "unrelated warning is not matched");
  const same = Object.assign({}, warn, { incident: "tqlyja" });
  const m = T.matchEvent(T.summarize([same], [], T_WARNING), ev, T_WARNING);
  assert.ok(m, "USGS id attqlyja matches NTWC incident tqlyja");
  assert.equal(S.band(ev, true), "tsunami");
  assert.equal(S.tsunamiWords(ev, m), "Tsunami warning in effect (NTWC) — Tsunami.gov");
  const pagerRed = S.normalize({ features: [feat("x", 5.0, { alert: "red" })] }, T_NOW).events[0];
  assert.equal(S.band(pagerRed), "major");
});

/* ---- USGSTopo replacement + wiring ---- */
test("wave17 maps: USGS base and ATAK XML use USGSTopo, no retired USGSImageryTopo URL remains, labels say Topo", () => {
  const style = read("maps/style.js");
  assert.ok(style.includes("https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}"));
  assert.ok(style.includes('attribution: "USGS The National Map: Topo"'));
  const xml = read("maps/atak/usgs-imagery-topo.xml");
  assert.ok(xml.includes("USGSTopo/MapServer/tile/{$z}/{$y}/{$x}"));
  assert.ok(xml.includes("<name>EXOpace USGS Topo</name>"));
  for (const rel of ["maps/style.js", "maps/atak/usgs-imagery-topo.xml", "maps/atak/SETUP.txt", "maps/index.html", "maps/app.js", "maps/offline/pull.sh"]) {
    assert.ok(!read(rel).includes("USGSImageryTopo/MapServer"), rel + " still points at retired USGSImageryTopo");
    assert.ok(!/Imagery Topo/.test(read(rel)), rel + " still says Imagery Topo");
  }
  const app = read("maps/app.js");
  assert.ok(app.includes("USGS BASE UNAVAILABLE"));
  assert.ok(app.includes('id === "usgs"'));
  assert.ok(read("maps/index.html").includes("style.js?v=19"));
  assert.ok(read("maps/sw.js").includes("/maps/style.js?v=19"));
});

test("wave17 wiring: sw.js exopace-moc-v186 bypasses /api/tsunami, Mission loads tsunami scripts, mrtc 1.5, brand, vm.Script syntax", () => {
  const sw = read("sw.js");
  assert.match(sw, /const CACHE = "exopace-moc-v186";/);
  assert.ok(sw.includes('p.startsWith("/api/tsunami")'));
  const html = read("mission/index.html");
  assert.ok(html.includes("/assets/exo-tsunami.js?v=1"));
  assert.ok(html.indexOf("/assets/exo-tsunami.js") < html.indexOf("/assets/exo-seismic-ui.js"));
  assert.ok(html.indexOf("/assets/exo-tsunami.js") < html.indexOf("/assets/exo-alerts-ui.js"));
  assert.ok(html.includes('class="exo-alrt-tsu"'));
  assert.ok(html.includes('class="exo-seis-tsu"'));
  assert.ok(html.includes("maximumRenderTimeChange: 1.5"));
  assert.ok(read("assets/exo-alerts-ui.js").includes('"/api/tsunami"'));
  assert.ok(read("assets/exo-seismic-ui.js").includes("USGS tsunami flag") === false);
  assert.ok(read("assets/exo-seismic.js").includes("USGS tsunami flag — check Tsunami.gov"));
  assert.ok(!read("assets/exo-seismic-ui.js").includes("TSUNAMI FLAG"));
  for (const rel of ["assets/exo-tsunami.js", "assets/exo-seismic.js", "assets/exo-seismic-ui.js", "assets/exo-alerts-ui.js", "functions/api/tsunami.js", "maps/style.js", "maps/app.js"]) {
    const txt = read(rel);
    assert.ok(!/purple|#8b5cf6|#a855f7|#9333ea|#7c3aed/i.test(txt), rel + " must not contain purple");
    assert.ok(!/font-family:[^;]*Inter\b/i.test(txt), rel + " must not use Inter font");
    assert.ok(!/\bstarfield\b|\bstars\b/i.test(txt), rel + " must not reference stars");
  }
  for (const rel of ["assets/exo-tsunami.js", "assets/exo-seismic.js", "assets/exo-seismic-ui.js", "assets/exo-alerts-ui.js", "maps/style.js", "maps/app.js", "sw.js", "maps/sw.js"]) {
    assert.doesNotThrow(() => new vm.Script(read(rel), { filename: rel }), rel + " must parse cleanly");
  }
});
