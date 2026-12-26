import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/hazards.js";

const require = createRequire(import.meta.url);
const H = require("../assets/exo-hazards.js");

const NOW = Date.parse("2026-12-26T02:00:00Z");
const pt = (lon, lat, date, magnitudeValue = null, magnitudeUnit = null) => ({ magnitudeValue, magnitudeUnit, date, type: "Point", coordinates: [lon, lat] });
const ev = (id, title, cat, geometry, extra = {}) => Object.assign({
  id, title, description: null, link: "https://eonet.gsfc.nasa.gov/api/v3/events/" + id, closed: null,
  categories: [{ id: cat, title: cat }], sources: [{ id: "X", url: "https://example.org/" }], geometry,
}, extra);
const FEED_JSON = {
  title: "EONET Events", description: "Natural events.", link: "https://eonet.gsfc.nasa.gov/api/v3/events",
  events: [
    ev("EONET_1", "Wildfire A", "wildfires", [pt(10, 20, "2026-12-20T00:00:00Z", 100, "acres"), pt(11, 21, "2026-12-24T00:00:00Z", 2500, "acres")]),
    ev("EONET_2", "Tropical Cyclone 08P", "severeStorms", [pt(-147, -10.3, "2026-12-22T06:00:00Z", 35, "kts"), pt(-149, -13.6, "2026-12-25T12:00:00Z", 60, "kts")]),
    ev("EONET_3", "Volcano V", "volcanoes", [pt(140, 35, "2026-12-23T00:00:00Z")]),
    ev("EONET_4", "Iceberg B22A", "seaLakeIce", [pt(-40, -60, "2026-12-21T00:00:00Z", 1200, "NM^2")]),
    ev("EONET_5", "Dust storm", "dustHaze", [{ magnitudeValue: null, magnitudeUnit: null, date: "2026-12-19T00:00:00Z", type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]] }]),
  ],
};

test("normalizes EONET v3 events: latest geometry, newest updated first, category counts", () => {
  const out = H.normalize(FEED_JSON, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.source, "NASA EONET v3");
  assert.equal(out.fetchedAt, "2026-12-26T02:00:00.000Z");
  assert.equal(out.count, 5);
  assert.deepEqual(out.events.map((e) => e.id), ["EONET_2", "EONET_1", "EONET_3", "EONET_4", "EONET_5"]);
  assert.deepEqual(out.categories, { wildfires: 1, severeStorms: 1, volcanoes: 1, seaLakeIce: 1, other: 1 });
  assert.deepEqual(out.events[1], {
    id: "EONET_1", title: "Wildfire A", categoryId: "wildfires", categoryTitle: "wildfires",
    lat: 21, lon: 11, updated: "2026-12-24T00:00:00.000Z", magnitudeValue: 2500, magnitudeUnit: "acres",
    sourceUrl: "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1",
  });
  assert.equal(out.events[2].magnitudeValue, null);
  assert.equal(out.events[2].magnitudeUnit, null);
});

test("Polygon uses the outer-ring centroid, including rings across the antimeridian", () => {
  const poly = H.normalize(FEED_JSON, NOW).events.find((e) => e.id === "EONET_5");
  assert.equal(poly.lat, 2);
  assert.equal(poly.lon, 2);
  const c = H.ringCentroid([[179, 10], [-179, 10], [-179, 12], [179, 12], [179, 10]]);
  assert.ok(Math.abs(Math.abs(c.lon) - 180) < 1e-9, "lon " + c.lon);
  assert.equal(c.lat, 11);
});

test("picks the latest valid geometry when the newest one is invalid, and skips events with no valid position", () => {
  const feed = { events: [
    ev("A", "A", "wildfires", [pt(5, 5, "2026-12-20T00:00:00Z"), pt("NaN", 999, "2026-12-25T00:00:00Z")]),
    ev("B", "B", "wildfires", [pt(null, 5, "2026-12-25T00:00:00Z")]),
    ev("C", "C", "wildfires", []),
    ev("", "no id", "wildfires", [pt(1, 1, "2026-12-25T00:00:00Z")]),
    { id: "D", title: "no geometry" },
  ] };
  const out = H.normalize(feed, NOW);
  assert.deepEqual(out.events.map((e) => e.id), ["A"]);
  assert.equal(out.events[0].lat, 5);
  assert.equal(out.events[0].updated, "2026-12-20T00:00:00.000Z");
});

test("deduplicates by id (keeping the newest), caps at 100, and counts categories of the returned list", () => {
  const events = [];
  for (let i = 0; i < 120; i++) events.push(ev("E" + i, "F" + i, i % 2 ? "wildfires" : "volcanoes", [pt(1, 1, new Date(Date.UTC(2026, 0, 1) + i * 3600000).toISOString())]));
  events.push(ev("E119", "dup older", "wildfires", [pt(2, 2, "2020-01-01T00:00:00Z")]));
  const out = H.normalize({ events }, NOW);
  assert.equal(out.count, 100);
  assert.equal(out.events.length, 100);
  assert.equal(out.events[0].id, "E119");
  assert.equal(out.events[0].title, "F119");
  assert.equal(new Set(out.events.map((e) => e.id)).size, 100);
  assert.equal(out.categories.wildfires + out.categories.volcanoes, 100);
});

test("an empty feed is live with zero events; a broken feed is unavailable with an error and no fake data", () => {
  const empty = H.normalize({ events: [] }, NOW);
  assert.equal(empty.status, "live");
  assert.equal(empty.count, 0);
  assert.deepEqual(empty.events, []);
  for (const bad of [null, {}, { events: "x" }, "text"]) {
    const u = H.normalize(bad, NOW);
    assert.equal(u.status, "unavailable");
    assert.equal(u.source, "NASA EONET v3");
    assert.equal(u.count, 0);
    assert.deepEqual(u.categories, {});
    assert.deepEqual(u.events, []);
    assert.ok(u.error);
  }
});

test("descriptions format the HAZ button, the System row, colours and magnitudes", () => {
  const d = H.describe(H.normalize(FEED_JSON, NOW), NOW);
  assert.equal(d.pill, "HAZ 5");
  assert.equal(d.short, "HAZ 5");
  assert.equal(d.level, "active");
  assert.equal(d.line, "LIVE · 5 open (1 wildfire, 1 severe storm, 1 volcano, 1 sea/lake ice, 1 other) · updated just now · NASA EONET v3");
  const stale = H.describe(H.normalize(FEED_JSON, NOW), NOW + 3 * 3600 * 1000);
  assert.equal(stale.stale, true);
  assert.match(stale.line, /^STALE · 5 open/);
  const down = H.describe(H.unavailable(NOW, "x"), NOW);
  assert.equal(down.level, "unavailable");
  assert.equal(down.pill, "HAZ —");
  assert.match(down.line, /^UNAVAILABLE/);
  assert.equal(H.describe(null, NOW).pill, "HAZ —");
  assert.equal(H.colorFor("wildfires"), "#FF5A36");
  assert.equal(H.colorFor("severeStorms"), "#38BDF8");
  assert.equal(H.colorFor("volcanoes"), "#F59E0B");
  assert.equal(H.colorFor("seaLakeIce"), "#93C5FD");
  assert.equal(H.colorFor("dustHaze"), "#93C5FD");
  assert.equal(H.magWords({ magnitudeValue: 2500, magnitudeUnit: "acres" }), "2,500 acres");
  assert.equal(H.magWords({ magnitudeValue: 1200, magnitudeUnit: "NM^2" }), "1,200 NM²");
  assert.equal(H.magWords({ magnitudeValue: null }), "");
});

const FEED = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100";
function mockFetch(v, seen) {
  return async (url, init) => {
    assert.equal(url, FEED);
    if (seen) seen.push(init);
    if (v === "throw") throw new Error("network");
    if (v === "abort") { const e = new Error("aborted"); e.name = "AbortError"; throw e; }
    if (v === "503") return new Response("down", { status: 503 });
    if (v === "badjson") return new Response("{", { status: 200 });
    return new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("Pages Function returns live normalized JSON with cache and CORS headers; HEAD has no body; POST is 405", async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = mockFetch(FEED_JSON, seen);
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/hazards"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=600");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.equal(res.headers.get("x-hazards-source"), "eonet");
    assert.equal(seen[0].headers["user-agent"], "EXOpace/1.0 (+https://exopace.net)");
    assert.ok(seen[0].signal, "upstream fetch has a timeout signal");
    const body = await res.json();
    assert.equal(body.status, "live");
    assert.equal(body.count, 5);
    assert.equal(body.events[0].id, "EONET_2");
    const head = await onRequest({ request: new Request("https://exopace.net/api/hazards", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("access-control-allow-origin"), "*");
    for (const method of ["POST", "PUT", "DELETE"]) {
      const r = await onRequest({ request: new Request("https://exopace.net/api/hazards", { method }), waitUntil() {} });
      assert.equal(r.status, 405);
      assert.equal(r.headers.get("allow"), "GET, HEAD");
    }
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function answers HTTP 200 unavailable JSON with an error when EONET fails", async () => {
  const real = globalThis.fetch;
  try {
    for (const mode of ["throw", "abort", "503", "badjson"]) {
      globalThis.fetch = mockFetch(mode);
      const res = await onRequest({ request: new Request("https://exopace.net/api/hazards"), waitUntil() {} });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.equal(res.headers.get("x-hazards-source"), "unavailable");
      const body = await res.json();
      assert.equal(body.status, "unavailable");
      assert.equal(body.source, "NASA EONET v3");
      assert.equal(body.count, 0);
      assert.deepEqual(body.categories, {});
      assert.deepEqual(body.events, []);
      assert.equal(typeof body.error, "string");
      assert.ok(body.fetchedAt);
    }
    globalThis.fetch = mockFetch("abort");
    const t = await onRequest({ request: new Request("https://exopace.net/api/hazards"), waitUntil() {} });
    assert.match((await t.json()).error, /timed out/);
    globalThis.fetch = mockFetch("throw");
    const head = await onRequest({ request: new Request("https://exopace.net/api/hazards", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function serves the 5-minute edge copy without calling EONET again", async () => {
  const real = globalThis.fetch;
  const store = new Map();
  globalThis.caches = { default: {
    async match(k) { const v = store.get(k.url); return v ? v.clone() : undefined; },
    async put(k, v) { store.set(k.url, v); },
  } };
  let calls = 0;
  globalThis.fetch = async () => { calls++; return mockFetch(FEED_JSON)(FEED); };
  try {
    const waits = [];
    const first = await onRequest({ request: new Request("https://exopace.net/api/hazards"), waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal((await first.json()).count, 5);
    const second = await onRequest({ request: new Request("https://exopace.net/api/hazards"), waitUntil() {} });
    assert.equal(second.headers.get("x-hazards-source"), "edge-cache");
    assert.equal(calls, 1);
    assert.equal((await second.json()).events[0].id, "EONET_2");
    const head = await onRequest({ request: new Request("https://exopace.net/api/hazards", { method: "HEAD" }), waitUntil() {} });
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("x-hazards-source"), "edge-cache");
  } finally {
    globalThis.fetch = real;
    delete globalThis.caches;
  }
});

test("service worker is v170, skips /api/hazards, and pages load the hazards scripts without banned styling", async () => {
  const fs = await import("node:fs");
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v171";/);
  assert.match(sw, /p\.startsWith\("\/api\/hazards"\)\) return true/);
  const mission = fs.readFileSync(new URL("../mission/index.html", import.meta.url), "utf8");
  const system = fs.readFileSync(new URL("../system/index.html", import.meta.url), "utf8");
  assert.match(mission, /id="exo-haz"/);
  assert.match(mission, /id="exo-haz-panel"/);
  assert.match(mission, /exo-hazards-ui\.js/);
  assert.match(mission, /PointPrimitiveCollection|exo-hazards-ui/);
  const ui = fs.readFileSync(new URL("../assets/exo-hazards-ui.js", import.meta.url), "utf8");
  assert.match(ui, /PointPrimitiveCollection/);
  assert.doesNotMatch(ui, /BillboardCollection|billboard/);
  assert.match(system, /id="sys-haz"/);
  assert.ok(system.indexOf('id="sys-seis"') < system.indexOf('id="sys-haz"'));
  assert.ok(system.indexOf('id="sys-haz"') < system.indexOf('id="sys-conj"'));
  for (const f of ["assets/exo-hazards.js", "assets/exo-hazards-ui.js"]) {
    const src = fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");
    assert.doesNotMatch(src, /font-family:[^;]*Inter|purple/i);
  }
  assert.doesNotMatch(mission, /font-family:[^;"]*Inter|purple/i);
  /* WCAG 2.5.3: the initial accessible name contains the visible HAZ text. */
  const label = mission.match(/id="exo-haz"[^>]*aria-label="([^"]+)"/);
  assert.ok(label && label[1].includes("HAZ —"));
});
