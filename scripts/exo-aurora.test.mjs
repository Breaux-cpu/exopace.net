import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/aurora.js";

const require = createRequire(import.meta.url);
const A = require("../assets/exo-aurora.js");

const NOW = Date.parse("2026-12-26T02:30:00Z");

test("normLon normalizes 0..360 and arbitrary longitudes into [-180, 180)", () => {
  assert.equal(A.normLon(0), 0);
  assert.equal(A.normLon(179), 179);
  assert.equal(A.normLon(180), -180);
  assert.equal(A.normLon(181), -179);
  assert.equal(A.normLon(359), -1);
  assert.equal(A.normLon(360), 0);
  assert.equal(A.normLon(-95), -95);
  assert.equal(A.normLon(-180), -180);
  assert.equal(A.normLon("bad"), null);
});

test("normalize downsamples into 2x4 cells, keeps max probability >= 10, computes north/south peaks", () => {
  const feed = {
    "Observation Time": "2026-12-26T02:18:00Z",
    "Forecast Time": "2026-12-26T03:17:00Z",
    coordinates: [
      [350, 68, 14],
      [351, 69, 64],
      [181, -72, 42],
      [20, 65, 9],
      [10, -80, 5],
      ["bad", 60, 50],
      [10, 95, 80],
    ],
  };
  const out = A.normalize(feed, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.source, "NOAA SWPC OVATION");
  assert.equal(out.observationTime, "2026-12-26T02:18:00.000Z");
  assert.equal(out.forecastTime, "2026-12-26T03:17:00.000Z");
  assert.equal(out.peakProbability, 64);
  assert.equal(out.northPeak, 64);
  assert.equal(out.southPeak, 42);
  assert.equal(out.cellCount, 2);
  assert.deepEqual(out.cells, [
    { lat: 69, lon: -10, p: 64 },
    { lat: -71, lon: -178, p: 42 },
  ]);
});

test("colorFor uses emerald for 10-49% and amber for >= 50%", () => {
  assert.equal(A.colorFor(12), "#10B981");
  assert.equal(A.colorFor(35), "#34D399");
  assert.equal(A.colorFor(50), "#F59E0B");
  assert.equal(A.colorFor(88), "#F59E0B");
});

test("describe handles live, warn, stale, and unavailable honestly", () => {
  const live = A.describe({
    status: "live",
    fetchedAt: "2026-12-26T02:25:00.000Z",
    observationTime: "2026-12-26T02:18:00.000Z",
    peakProbability: 64,
    northPeak: 64,
    southPeak: 42,
    cellCount: 118,
    cells: [{ lat: 69, lon: -10, p: 64 }],
  }, NOW);
  assert.equal(live.level, "warn");
  assert.equal(live.line, "LIVE · Peak 64% (N 64% / S 42%) · 118 cells · NOAA OVATION");

  const stale = A.describe({
    status: "live",
    fetchedAt: "2026-12-25T23:00:00.000Z",
    peakProbability: 18,
    northPeak: 18,
    southPeak: 10,
    cellCount: 12,
    cells: [],
  }, NOW);
  assert.equal(stale.level, "stale");
  assert.ok(stale.line.startsWith("STALE · Peak 18%"));

  const down = A.describe(A.unavailable(NOW, "NOAA SWPC answered HTTP 503"), NOW);
  assert.equal(down.level, "unavailable");
  assert.equal(down.line, "UNAVAILABLE · NOAA SWPC answered HTTP 503");
});

test("Pages Function /api/aurora handles GET, HEAD, 405, and upstream failure", async () => {
  const origFetch = globalThis.fetch;
  try {
    const postRes = await onRequest({ request: new Request("https://exopace.net/api/aurora", { method: "POST" }) });
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers.get("allow"), "GET, HEAD");
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    assert.equal(postRes.headers.get("access-control-allow-origin"), "*");

    globalThis.fetch = async () => new Response(JSON.stringify({
      "Observation Time": "2026-12-26T02:18:00Z",
      "Forecast Time": "2026-12-26T03:17:00Z",
      coordinates: [[350, 68, 22], [181, -72, 15], [0, 0, 0]],
    }), { status: 200, headers: { "content-type": "application/json" } });

    const getRes = await onRequest({ request: new Request("https://exopace.net/api/aurora", { method: "GET" }) });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("access-control-allow-origin"), "*");
    const body = await getRes.json();
    assert.equal(body.status, "live");
    assert.equal(body.peakProbability, 22);
    assert.equal(body.cellCount, 2);

    const headRes = await onRequest({ request: new Request("https://exopace.net/api/aurora", { method: "HEAD" }) });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    globalThis.fetch = async () => new Response("err", { status: 503 });
    const failRes = await onRequest({ request: new Request("https://exopace.net/api/aurora", { method: "GET" }) });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.headers.get("cache-control"), "no-store");
    const failBody = await failRes.json();
    assert.equal(failBody.status, "unavailable");
    assert.equal(failBody.cellCount, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Mission, System, and Service Worker wire Aurora cleanly and bump cache to exopace-moc-v180", () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const mission = fs.readFileSync(path.join(root, "mission/index.html"), "utf8");
  const sys = fs.readFileSync(path.join(root, "system/index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");

  assert.match(mission, /id="exo-aurora-toggle"/);
  assert.match(mission, /assets\/exo-aurora\.js/);
  assert.match(mission, /assets\/exo-aurora-ui\.js/);
  assert.match(sys, /id="sys-aurora"/);
  assert.match(sys, /Aurora forecast/);
  assert.match(sw, /const CACHE = "exopace-moc-v180";/);
  assert.match(sw, /p\.startsWith\("\/api\/aurora"\)/);
});
