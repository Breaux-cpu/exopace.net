import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/seismic.js";

const require = createRequire(import.meta.url);
const S = require("../assets/exo-seismic.js");

const NOW = Date.parse("2026-12-26T01:00:00Z");
const feat = (id, mag, place, time, lon, lat, depth, extra = {}) => ({
  type: "Feature",
  id,
  properties: Object.assign({ mag, place, time, url: "https://earthquake.usgs.gov/earthquakes/eventpage/" + id, tsunami: 0, title: "M " + mag + " - " + place }, extra),
  geometry: { type: "Point", coordinates: [lon, lat, depth] },
});
const feed = (features, generated = Date.parse("2026-12-26T00:58:07Z")) => ({
  type: "FeatureCollection",
  metadata: { generated, url: "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson", title: "USGS Magnitude 4.5+ Earthquakes, Past Day", status: 200, api: "2.8.2", count: features.length },
  features,
});
const SAMPLE = feed([
  feat("us7000u8jv", 5.5, "199 km N of Palu, Indonesia", Date.parse("2026-12-25T21:52:23.612Z"), 119.93, 0.8933, 35),
  feat("us7000u8i2", 4.9, "135 km SW of Puerto Madero, Mexico", Date.parse("2026-12-25T15:18:16.354Z"), -93.2365, 13.787, 10),
  feat("us7000u8gw", 6.2, "South Sandwich Islands region", Date.parse("2026-12-25T11:45:56.417Z"), -27.7758, -56.0527, 114.591, { tsunami: 1 }),
]);

test("normalizes the USGS GeoJSON schema into the clean event shape, newest first", () => {
  const out = S.normalize(SAMPLE, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.source, "USGS");
  assert.equal(out.updatedAt, "2026-12-26T00:58:07.000Z");
  assert.equal(out.count, 3);
  assert.equal(out.maxMag, 6.2);
  assert.deepEqual(out.events.map((e) => e.id), ["us7000u8jv", "us7000u8i2", "us7000u8gw"]);
  assert.deepEqual(out.events[0], {
    id: "us7000u8jv", mag: 5.5, place: "199 km N of Palu, Indonesia", time: "2026-12-25T21:52:23.612Z",
    lat: 0.8933, lon: 119.93, depthKm: 35, tsunami: false, url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000u8jv",
    pager: null, mmi: null, cdi: null, felt: null, sig: null,
  });
  assert.equal(out.events[2].tsunami, true);
  assert.equal(out.events[2].depthKm, 114.6);
});

test("magnitude sorting puts the largest first, ties broken by newest", () => {
  const out = S.normalize(SAMPLE, NOW, "mag");
  assert.deepEqual(out.events.map((e) => e.mag), [6.2, 5.5, 4.9]);
  const tie = [feat("a", 4.5, "A", 1000, 1, 1, 1), feat("b", 4.5, "B", 5000, 1, 1, 1)];
  assert.deepEqual(S.normalize(feed(tie), NOW, "mag").events.map((e) => e.id), ["b", "a"]);
});

test("drops malformed features, caps the list at 50, and keeps the full count", () => {
  const many = [];
  for (let i = 0; i < 60; i++) many.push(feat("e" + i, 4.5 + (i % 3) / 10, "P" + i, 1_700_000_000_000 + i * 1000, 10, 10, 5));
  many.push(feat("bad-coord", 5, "X", NOW, 999, 10, 5));
  many.push({ type: "Feature", id: "no-geom", properties: { mag: 5, time: NOW } });
  many.push(feat("no-mag", null, "X", NOW, 10, 10, 5));
  const out = S.normalize(feed(many), NOW);
  assert.equal(out.count, 60);
  assert.equal(out.events.length, 50);
  assert.equal(out.events[0].id, "e59");
});

test("an empty day is live with zero events; a broken feed is unavailable", () => {
  const empty = S.normalize(feed([]), NOW);
  assert.equal(empty.status, "live");
  assert.equal(empty.count, 0);
  assert.equal(empty.maxMag, null);
  assert.deepEqual(empty.events, []);
  for (const bad of [null, {}, { features: "x" }, "text"]) {
    const u = S.normalize(bad, NOW);
    assert.equal(u.status, "unavailable");
    assert.equal(u.source, "USGS");
    assert.equal(u.count, 0);
    assert.deepEqual(u.events, []);
  }
});

test("event URLs stay on earthquake.usgs.gov", () => {
  const f = feat("evil", 5, "X", NOW, 1, 1, 1, { url: "https://example.com/phish" });
  assert.equal(S.normalize(feed([f]), NOW).events[0].url, "https://earthquake.usgs.gov/earthquakes/eventpage/evil");
});

test("descriptions format the toggle, the System row, bands and depth", () => {
  const d = S.describe(S.normalize(SAMPLE, NOW), NOW);
  assert.equal(d.pill, "SEISMIC 3 · M6.2");
  assert.equal(d.short, "EQ 3");
  assert.equal(d.level, "major");
  assert.equal(d.line, "LIVE · 3 M4.5+ quakes (max M6.2) · past 24 h · updated 2 min ago · USGS");
  const one = S.describe(S.normalize(feed([SAMPLE.features[1]]), NOW), NOW);
  assert.match(one.line, /^LIVE · 1 M4\.5\+ quake \(max M4\.9\)/);
  assert.equal(one.level, "active");
  const quiet = S.describe(S.normalize(feed([]), NOW), NOW);
  assert.equal(quiet.pill, "SEISMIC 0");
  assert.equal(quiet.level, "quiet");
  assert.match(quiet.line, /^LIVE · 0 M4\.5\+ quakes · past 24 h/);
  const stale = S.describe(S.normalize(SAMPLE, NOW), NOW + 2 * 3600 * 1000);
  assert.equal(stale.stale, true);
  assert.match(stale.line, /^STALE/);
  const down = S.describe(S.normalize(null, NOW), NOW);
  assert.equal(down.level, "unavailable");
  assert.match(down.line, /^UNAVAILABLE/);
  assert.equal(S.describe(null, NOW).pill, "SEISMIC —");
  assert.equal(S.band({ mag: 4.9 }), "moderate");
  assert.equal(S.band({ mag: 5.5 }), "major");
  /* Wave 17: the USGS tsunami flag alone no longer marks the band; only a matched active Tsunami.gov bulletin does. */
  assert.equal(S.band({ mag: 4.6, tsunami: true }), "moderate");
  assert.equal(S.band({ mag: 4.6, tsunami: true }, true), "tsunami");
  assert.equal(S.depthWords(35), "35 km deep");
  assert.equal(S.depthWords(null), "depth unknown");
  assert.equal(S.fmtMag(5), "M5.0");
  assert.equal(S.agoWords("2026-12-25T22:00:00Z", NOW), "3 h ago");
});

const FEED = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_day.geojson";
function mockFetch(v) {
  return async (url) => {
    assert.equal(url, FEED);
    if (v === "throw") throw new Error("network");
    if (v === "503") return new Response("down", { status: 503 });
    if (v === "badjson") return new Response("{", { status: 200 });
    return new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("Pages Function returns live normalized JSON with cache and CORS headers; HEAD has no body", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch(SAMPLE);
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/seismic"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("x-seismic-source"), "usgs");
    const body = await res.json();
    assert.equal(body.status, "live");
    assert.equal(body.count, 3);
    assert.equal(body.events[0].id, "us7000u8jv");
    const mag = await onRequest({ request: new Request("https://exopace.net/api/seismic?sort=mag"), waitUntil() {} });
    assert.deepEqual((await mag.json()).events.map((e) => e.mag), [6.2, 5.5, 4.9]);
    const head = await onRequest({ request: new Request("https://exopace.net/api/seismic", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("x-seismic-source"), "usgs");
    assert.match(head.headers.get("cache-control"), /max-age=300/);
    const post = await onRequest({ request: new Request("https://exopace.net/api/seismic", { method: "POST" }), waitUntil() {} });
    assert.equal(post.status, 405);
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function answers HTTP 200 unavailable JSON when USGS fails", async () => {
  const real = globalThis.fetch;
  try {
    for (const mode of ["throw", "503", "badjson"]) {
      globalThis.fetch = mockFetch(mode);
      const res = await onRequest({ request: new Request("https://exopace.net/api/seismic"), waitUntil() {} });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-seismic-source"), "unavailable");
      const body = await res.json();
      assert.equal(body.status, "unavailable");
      assert.equal(body.source, "USGS");
      assert.equal(body.count, 0);
      assert.deepEqual(body.events, []);
    }
    globalThis.fetch = mockFetch("throw");
    const head = await onRequest({ request: new Request("https://exopace.net/api/seismic", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function serves the 5-minute edge copy and can re-sort it by magnitude", async () => {
  const real = globalThis.fetch;
  const store = new Map();
  globalThis.caches = { default: {
    async match(k) { const v = store.get(k.url); return v ? v.clone() : undefined; },
    async put(k, v) { store.set(k.url, v); },
  } };
  let calls = 0;
  globalThis.fetch = async () => { calls++; return mockFetch(SAMPLE)(FEED); };
  try {
    const waits = [];
    const first = await onRequest({ request: new Request("https://exopace.net/api/seismic"), waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal((await first.json()).count, 3);
    const second = await onRequest({ request: new Request("https://exopace.net/api/seismic"), waitUntil() {} });
    assert.equal(second.headers.get("x-seismic-source"), "edge-cache");
    assert.equal(calls, 1);
    assert.equal((await second.json()).events[0].id, "us7000u8jv");
    const mag = await onRequest({ request: new Request("https://exopace.net/api/seismic?sort=mag"), waitUntil() {} });
    assert.equal(mag.headers.get("x-seismic-source"), "edge-cache");
    assert.deepEqual((await mag.json()).events.map((e) => e.mag), [6.2, 5.5, 4.9]);
    const head = await onRequest({ request: new Request("https://exopace.net/api/seismic", { method: "HEAD" }), waitUntil() {} });
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("x-seismic-source"), "edge-cache");
  } finally {
    globalThis.fetch = real;
    delete globalThis.caches;
  }
});

test("service worker is v170, skips /api/seismic, and pages load the seismic scripts without banned styling", async () => {
  const fs = await import("node:fs");
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /exopace-moc-v185/);
  assert.match(sw, /p\.startsWith\("\/api\/seismic"\)\) return true/);
  const mission = fs.readFileSync(new URL("../mission/index.html", import.meta.url), "utf8");
  const system = fs.readFileSync(new URL("../system/index.html", import.meta.url), "utf8");
  assert.match(mission, /id="exo-seis"/);
  assert.match(mission, /exo-seismic-ui\.js/);
  assert.match(mission, /@media \(max-width: 480px\)[\s\S]*--exo-pill-h: 76px/);
  assert.match(system, /id="sys-seis"/);
  assert.ok(system.indexOf('id="sys-swx"') < system.indexOf('id="sys-seis"'));
  assert.ok(system.indexOf('id="sys-seis"') < system.indexOf('id="sys-target"'));
  for (const f of ["assets/exo-seismic.js", "assets/exo-seismic-ui.js"]) {
    const src = fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /font-family:[^;]*Inter|purple/i);
  }
  assert.doesNotMatch(mission, /font-family:[^;"]*Inter|purple/i);
});
