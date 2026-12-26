import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/alerts.js";

const require = createRequire(import.meta.url);
const A = require("../assets/exo-alerts.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const NOW = Date.parse("2026-12-26T02:00:00Z");
const GDACS_URL = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ;TC;FL;VO;DR;WF&alertlevel=Orange;Red";
const NWS_URL = "https://api.weather.gov/alerts/active?severity=Extreme,Severe";

const gdacsFeat = (id, level, type, name, country, date, geom, iscurrent = "true") => ({
  type: "Feature",
  geometry: geom === undefined ? { type: "Point", coordinates: [-79.547, 9.161] } : geom,
  properties: {
    eventid: id,
    episodeid: 1,
    eventtype: type,
    alertlevel: level,
    iscurrent,
    name,
    country,
    datemodified: date,
    url: { report: "https://www.gdacs.org/report.aspx?eventid=" + id + "&eventtype=" + type },
  },
});

const nwsFeat = (id, sev, event, areaDesc, sent, expires, geom) => ({
  type: "Feature",
  id: "https://api.weather.gov/alerts/" + id,
  geometry: geom === undefined ? { type: "Polygon", coordinates: [[[-75, 40], [-74, 40], [-74, 41], [-75, 41], [-75, 40]]] } : geom,
  properties: {
    "@id": "https://api.weather.gov/alerts/" + id,
    id,
    severity: sev,
    event,
    areaDesc,
    sent,
    expires,
  },
});

const GDACS_JSON = {
  type: "FeatureCollection",
  features: [
    gdacsFeat(101, "Red", "TC", "Tropical Cyclone Alpha", "Philippines", "2026-12-25T20:00:00"),
    gdacsFeat(102, "Orange", "DR", "Drought in  Aruba, , Panama", "Aruba, , Panama", "2026-12-25T18:00:00"),
    gdacsFeat(103, "Green", "EQ", "Minor Quake", "Chile", "2026-12-25T22:00:00"),
  ],
};

const NWS_JSON = {
  type: "FeatureCollection",
  features: [
    nwsFeat("urn:nws:1", "Extreme", "Tornado Emergency", "Dallas, TX; Tarrant, TX", "2026-12-25T23:00:00-06:00", "2026-12-26T06:00:00Z"),
    nwsFeat("urn:nws:2", "Severe", "Winter Storm Warning", "A, NY; B, NY; C, NY; D, NY; E, NY", "2026-12-25T21:00:00-05:00", "2026-12-26T15:00:00Z", null),
    nwsFeat("urn:nws:3", "Moderate", "Wind Advisory", "Cook, IL", "2026-12-25T23:30:00Z", "2026-12-26T05:00:00Z"),
  ],
};

test("normalizes GDACS Orange/Red and NWS Extreme/Severe, drops Green/Moderate, sorts RED first then newest", () => {
  const out = A.normalize({ feed: GDACS_JSON }, { feed: NWS_JSON }, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.source, "GDACS + NWS");
  assert.equal(out.fetchedAt, "2026-12-26T02:00:00.000Z");
  assert.equal(out.count, 4);
  assert.equal(out.redCount, 2);
  assert.equal(out.orangeCount, 2);
  assert.equal(out.gdacsCount, 2);
  assert.equal(out.nwsCount, 2);
  assert.equal(out.note, null);
  assert.deepEqual(out.alerts.map((a) => a.id), ["nws:urn:nws:1", "gdacs:TC:101", "nws:urn:nws:2", "gdacs:DR:102"]);
  assert.equal(out.alerts[0].severity, "RED");
  assert.equal(out.alerts[0].severityLabel, "Extreme");
  assert.equal(out.alerts[0].lat, 40.5);
  assert.equal(out.alerts[0].lon, -74.5);
  assert.equal(out.alerts[1].updated, "2026-12-25T20:00:00.000Z");
  assert.equal(out.alerts[2].lat, null);
  assert.equal(out.alerts[2].lon, null);
  assert.equal(out.alerts[2].area, "A, NY; B, NY; C, NY (+2 more)");
  assert.equal(out.alerts[3].area, "Aruba, Panama");
});

test("Polygon and MultiPolygon centroids unwrap cleanly across the antimeridian", () => {
  const c = A.ringCentroid([[179, 10], [-179, 10], [-179, 12], [179, 12], [179, 10]]);
  assert.ok(Math.abs(Math.abs(c.lon) - 180) < 1e-9);
  assert.equal(c.lat, 11);
  const mp = A.geomPoint({ type: "MultiPolygon", coordinates: [[[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]]] });
  assert.deepEqual(mp, { lat: 1, lon: 1 });
});

test("deduplicates by id and caps combined alerts at 60", () => {
  const features = [];
  for (let i = 0; i < 80; i++) {
    features.push(nwsFeat("id-" + i, i < 10 ? "Extreme" : "Severe", "Storm " + i, "Zone " + i, new Date(Date.UTC(2026, 11, 1) + i * 3600000).toISOString(), null, null));
  }
  features.push(nwsFeat("id-9", "Extreme", "Storm 9 older", "Zone 9", "2020-01-01T00:00:00Z", null, null));
  const out = A.normalize({ feed: { features: [] } }, { feed: { features } }, NOW);
  assert.equal(out.count, 60);
  assert.equal(out.alerts.length, 60);
  assert.equal(out.redCount, 10);
  assert.equal(out.orangeCount, 50);
  assert.equal(out.alerts[0].id, "nws:id-9");
  assert.equal(out.alerts[0].title, "Storm 9");
});

test("partial live when one upstream fails; unavailable with no fake data when both fail", () => {
  const onlyNws = A.normalize({ feed: null, error: "GDACS timed out" }, { feed: NWS_JSON }, NOW);
  assert.equal(onlyNws.status, "partial");
  assert.equal(onlyNws.gdacsCount, 0);
  assert.equal(onlyNws.nwsCount, 2);
  assert.match(onlyNws.note, /GDACS unavailable/);

  const onlyGdacs = A.normalize({ feed: GDACS_JSON }, { feed: null, error: "NWS HTTP 503" }, NOW);
  assert.equal(onlyGdacs.status, "partial");
  assert.equal(onlyGdacs.gdacsCount, 2);
  assert.equal(onlyGdacs.nwsCount, 0);
  assert.match(onlyGdacs.note, /NWS unavailable/);

  const down = A.normalize({ feed: null, error: "GDACS down" }, { feed: null, error: "NWS down" }, NOW);
  assert.equal(down.status, "unavailable");
  assert.equal(down.count, 0);
  assert.deepEqual(down.alerts, []);
  assert.match(down.error, /GDACS down/);
  assert.match(down.error, /NWS down/);
});

test("describe formats ALRT button, System row, colors and stale/partial/unavailable states", () => {
  const live = A.describe(A.normalize({ feed: GDACS_JSON }, { feed: NWS_JSON }, NOW), NOW);
  assert.equal(live.level, "critical");
  assert.equal(live.pill, "ALRT 4");
  assert.equal(live.line, "LIVE · 4 active (2 red/extreme, 2 orange/severe) · GDACS + NWS · updated just now");
  const stale = A.describe(A.normalize({ feed: GDACS_JSON }, { feed: NWS_JSON }, NOW), NOW + 2 * 3600 * 1000);
  assert.equal(stale.stale, true);
  assert.match(stale.line, /^STALE · 4 active/);
  const partial = A.describe(A.normalize({ feed: null, error: "x" }, { feed: NWS_JSON }, NOW), NOW);
  assert.match(partial.line, /^PARTIAL · 2 active/);
  const down = A.describe(A.unavailable(NOW, "down"), NOW);
  assert.equal(down.level, "unavailable");
  assert.equal(down.pill, "ALRT —");
  assert.match(down.line, /^UNAVAILABLE/);
  assert.equal(A.colorFor("RED"), "#EF4444");
  assert.equal(A.colorFor("ORANGE"), "#F97316");
});

function mockFetch(handlers, seen) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push({ url: String(url), headers: opts && opts.headers });
    const fn = handlers[String(url)];
    if (!fn) throw new Error("unexpected url: " + url);
    return fn();
  };
  return () => { globalThis.fetch = orig; };
}

test("Pages Function: GET live, HEAD 200, POST 405, CORS *, and edge cache", async () => {
  const seen = [];
  const restore = mockFetch({
    [GDACS_URL]: async () => new Response(JSON.stringify(GDACS_JSON), { status: 200 }),
    [NWS_URL]: async () => new Response(JSON.stringify(NWS_JSON), { status: 200 }),
  }, seen);
  const store = new Map();
  const origCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async (req) => { const r = store.get(req.url); return r ? r.clone() : undefined; },
      put: async (req, res) => { store.set(req.url, res.clone()); },
    },
  };
  try {
    const waits = [];
    const r1 = await onRequest({ request: new Request("https://exopace.net/api/alerts"), waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("access-control-allow-origin"), "*");
    assert.match(r1.headers.get("cache-control"), /max-age=300/);
    const body = await r1.json();
    assert.equal(body.status, "live");
    assert.equal(body.count, 4);
    assert.equal(seen.length, 2);

    /* Second GET hits edge cache without calling upstream. */
    const r2 = await onRequest({ request: new Request("https://exopace.net/api/alerts") });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("x-alerts-source"), "edge-cache");
    assert.equal(seen.length, 2);

    /* HEAD returns 200 with empty body. */
    const rh = await onRequest({ request: new Request("https://exopace.net/api/alerts", { method: "HEAD" }) });
    assert.equal(rh.status, 200);
    assert.equal(await rh.text(), "");

    /* POST returns 405 with Allow: GET, HEAD. */
    const rp = await onRequest({ request: new Request("https://exopace.net/api/alerts", { method: "POST" }) });
    assert.equal(rp.status, 405);
    assert.equal(rp.headers.get("allow"), "GET, HEAD");
  } finally {
    restore();
    globalThis.caches = origCaches;
  }
});

test("Pages Function: returns HTTP 200 unavailable with no-store when both upstreams fail", async () => {
  const seen = [];
  const restore = mockFetch({
    [GDACS_URL]: async () => new Response("err", { status: 502 }),
    [NWS_URL]: async () => { throw new Error("network"); },
  }, seen);
  const origCaches = globalThis.caches;
  globalThis.caches = undefined;
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/alerts") });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.status, "unavailable");
    assert.equal(body.count, 0);
    assert.deepEqual(body.alerts, []);
  } finally {
    restore();
    globalThis.caches = origCaches;
  }
});

test("Mission, System, and Service Worker wire ALRT cleanly and bump cache to exopace-moc-v181", () => {
  const mission = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  const system = fs.readFileSync(path.join(ROOT, "system/index.html"), "utf8");
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const ui = fs.readFileSync(path.join(ROOT, "assets/exo-alerts-ui.js"), "utf8");
  assert.match(mission, /id="exo-alrt"/);
  assert.match(mission, /id="exo-alrt-panel"/);
  assert.ok(mission.includes("/assets/exo-alerts.js"));
  assert.ok(mission.includes("/assets/exo-alerts-ui.js"));
  assert.match(system, /id="sys-alrt"/);
  assert.match(system, /Active alerts/);
  assert.ok(system.includes("/assets/exo-alerts.js"));
  assert.match(sw, /const CACHE = "exopace-moc-v181";/);
  assert.ok(sw.includes('p.startsWith("/api/alerts")'));
  assert.match(ui, /PointPrimitiveCollection/);
  assert.doesNotMatch(ui, /#9333ea|#a855f7|purple/i);
});

test("drops stale GDACS events where iscurrent is false, empty, or missing (Wave 13 bugfix)", () => {
  const mixed = {
    type: "FeatureCollection",
    features: [
      gdacsFeat(201, "Red", "EQ", "Old July Quake", "Peru", "2026-07-10T10:00:00", undefined, "false"),
      gdacsFeat(202, "Orange", "DR", "Old Nov Drought", "Kenya", "2026-11-20T10:00:00", undefined, false),
      gdacsFeat(203, "Red", "TC", "Missing Current Flag", "Fiji", "2026-10-01T10:00:00", undefined, null),
      gdacsFeat(204, "Red", "VO", "Empty Current Flag", "Italy", "2026-10-02T10:00:00", undefined, ""),
      gdacsFeat(205, "Red", "TC", "Active Cyclone Now", "Guam", "2026-12-25T23:00:00", undefined, "true"),
      gdacsFeat(206, "Orange", "FL", "Active Flood Bool", "Brazil", "2026-12-25T22:00:00", undefined, true),
    ],
  };
  const parsed = A.fromGdacs(mixed);
  assert.deepEqual(parsed.map((a) => a.id), ["gdacs:TC:205", "gdacs:FL:206"]);

  // When GDACS returns only historical iscurrent:"false" alerts, live NWS alerts must surface at top with gdacsCount 0
  const onlyStale = {
    type: "FeatureCollection",
    features: [gdacsFeat(301, "Red", "EQ", "Stale Red", "Chile", "2026-08-01T00:00:00", undefined, "false")],
  };
  const out = A.normalize({ feed: onlyStale }, { feed: NWS_JSON }, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.gdacsCount, 0);
  assert.equal(out.nwsCount, 2);
  assert.equal(out.alerts[0].source, "NWS");
});
