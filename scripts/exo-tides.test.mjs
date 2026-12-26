import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Tides from "../assets/exo-tides.js";
import { onRequest } from "../functions/api/tides.js";

const { filterCoastalTidalStations, findNearestTideStation, buildPredictionsUrl, parsePredictions, formatTidesLine } = Tides;

const sampleStations = {
  stations: [
    { id: "8771450", name: "Galveston Pier 21", state: "TX", lat: 29.31, lng: -94.7933, tidal: true, greatlakes: false, tideType: "Mixed" },
    { id: "9087044", name: "Calumet Harbor", state: "IL", lat: 41.7294, lng: -87.5383, tidal: false, greatlakes: true },
    { id: "9087057", name: "Milwaukee", state: "WI", lat: 43.0019, lng: -87.8869, tidal: true, greatlakes: true },
    { id: "9999999", name: "NonTidal", state: "LA", lat: 29.9, lng: -90.1, tidal: false, greatlakes: false },
  ],
};

const samplePreds = {
  predictions: [
    { t: "2026-12-26 01:07", v: "0.37", type: "H" },
    { t: "2026-12-26 03:55", v: "0.345", type: "L" },
    { t: "2026-12-26 08:47", v: "0.384", type: "H" },
    { t: "2026-12-26 17:30", v: "-0.266", type: "L" },
  ],
};

test("filterCoastalTidalStations excludes Great Lakes and non-tidal stations", () => {
  const coastal = filterCoastalTidalStations(sampleStations);
  assert.equal(coastal.length, 1);
  assert.equal(coastal[0].id, "8771450");
});

test("findNearestTideStation applies 250 km inland cutoff", () => {
  const coastal = filterCoastalTidalStations(sampleStations);
  // Galveston
  const galv = findNearestTideStation(coastal, 29.3013, -94.7977, 250);
  assert.ok(galv);
  assert.equal(galv.station.id, "8771450");
  assert.ok(galv.distanceKm < 2);
  // Denver -> inland
  const denver = findNearestTideStation(coastal, 39.7392, -104.9903, 250);
  assert.equal(denver, null);
});

test("buildPredictionsUrl uses begin_date and range=48 (never date=today)", () => {
  const url = buildPredictionsUrl("8771450", Date.parse("2026-12-26T03:44:00Z"));
  assert.ok(url.includes("begin_date=20261226"));
  assert.ok(url.includes("range=48"));
  assert.ok(url.includes("interval=hilo"));
  assert.ok(!url.includes("date=today"));
});

test("parsePredictions parses string heights (including negative) and picks next High & Low after now", () => {
  const now = Date.parse("2026-12-26T04:10:00Z");
  const parsed = parsePredictions(samplePreds, now);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.nextHigh.hhmmZ, "08:47Z");
  assert.equal(parsed.nextHigh.heightM, 0.38);
  assert.equal(parsed.nextHigh.heightFt, 1.3);
  assert.equal(parsed.nextLow.hhmmZ, "17:30Z");
  assert.equal(parsed.nextLow.heightM, -0.27);
  assert.equal(parsed.nextLow.heightFt, -0.9);
  const line = formatTidesLine({ status: "ok", station: { id: "8771450", name: "Galveston Pier 21", state: "TX", distanceKm: 1.1 }, nextHigh: parsed.nextHigh, nextLow: parsed.nextLow }, now);
  assert.ok(line.includes("Galveston Pier 21, TX (8771450)"));
  assert.ok(line.includes("Next HIGH 0.38 m (1.3 ft) at 08:47Z"));
  assert.ok(line.includes("Next LOW -0.27 m (-0.9 ft) at 17:30Z"));
});

test("/api/tides serves coastal predictions, inland status for Denver, and 400 on bad params", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.includes("stations.json")) return new Response(JSON.stringify(sampleStations), { status: 200 });
    if (s.includes("datagetter")) return new Response(JSON.stringify(samplePreds), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    const bad = await onRequest({ request: new Request("https://exopace.net/api/tides?lat=abc&lon=-95"), env: {} });
    assert.equal(bad.status, 400);

    const galvRes = await onRequest({ request: new Request("https://exopace.net/api/tides?lat=29.3013&lon=-94.7977"), env: {}, waitUntil() {} });
    assert.equal(galvRes.status, 200);
    const g = await galvRes.json();
    assert.equal(g.status, "ok");
    assert.equal(g.station.id, "8771450");

    const denRes = await onRequest({ request: new Request("https://exopace.net/api/tides?lat=39.7392&lon=-104.9903"), env: {}, waitUntil() {} });
    assert.equal(denRes.status, 200);
    const d = await denRes.json();
    assert.equal(d.status, "inland");
  } finally {
    globalThis.fetch = origFetch;
  }

  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v182";/);
  assert.ok(sw.includes("/api/tides"));
});
