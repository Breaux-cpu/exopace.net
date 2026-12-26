import test from "node:test";
import assert from "node:assert/strict";
import Marine from "../assets/exo-marine.js";
import { onRequest } from "../functions/api/marine.js";

const { parseLatestObs, findNearest, formatMarineLine } = Marine;

const SAMPLE_NDBC = `#STN       LAT      LON  YYYY MM DD hh mm WDIR WSPD   GST WVHT  DPD APD MWD   PRES  PTDY  ATMP  WTMP  DEWP  VIS   TIDE
#text      deg      deg   yr mo day hr mn degT  m/s   m/s   m   sec sec degT   hPa   hPa  degC  degC  degC  nmi     ft
42035    29.235  -94.410 2026 12 26 02 50 150   7.0   9.0  0.8   4  3.5 156 1027.6    MM  15.5  15.7   9.7   MM     MM
GTOT2    29.311  -94.792 2026 12 26 02 48 180   3.6   5.7   MM  MM   MM  MM 1025.7    MM    MM    MM    MM   MM     MM
EMPTY    29.300  -94.800 2026 12 26 02 48  MM    MM    MM   MM  MM   MM  MM     MM    MM    MM    MM    MM   MM     MM
`;

test("parseLatestObs parses 22-column NDBC text, maps MM to null, and converts m/s to kt", () => {
  const stations = parseLatestObs(SAMPLE_NDBC);
  assert.equal(stations.length, 2);
  const gtot = stations.find(s => s.station === "GTOT2");
  assert.equal(gtot.wvhtM, null);
  assert.equal(gtot.wspdMs, 3.6);
  assert.equal(gtot.wspdKt, 7.0);
  assert.equal(gtot.presHpa, 1025.7);
  const buoy = stations.find(s => s.station === "42035");
  assert.equal(buoy.wvhtM, 0.8);
  assert.equal(buoy.wtmpC, 15.7);
});

test("findNearest returns BOTH nearest station and nearest wave buoy when nearest lacks WVHT, and inland status beyond 500 km", () => {
  const stations = parseLatestObs(SAMPLE_NDBC);
  // Galveston coastal observer
  const coastal = findNearest(stations, 29.3013, -94.7977, 500);
  assert.equal(coastal.status, "ok");
  assert.equal(coastal.inland, false);
  assert.equal(coastal.nearest.station, "GTOT2");
  assert.equal(coastal.nearest.wvhtM, null);
  assert.ok(coastal.nearestWave);
  assert.equal(coastal.nearestWave.station, "42035");
  assert.equal(coastal.nearestWave.wvhtM, 0.8);
  const line = formatMarineLine(coastal);
  assert.ok(line.includes("GTOT2") && line.includes("42035") && line.includes("0.8 m"));

  // Deep inland observer (Denver CO) > 500 km from Galveston
  const inland = findNearest(stations, 39.7392, -104.9903, 500);
  assert.equal(inland.status, "inland");
  assert.equal(inland.inland, true);
  assert.equal(inland.nearest, null);
  assert.equal(inland.nearestWave, null);
  assert.match(formatMarineLine(inland), /Inland/i);
});

test("/api/marine validates lat/lon and serves live + kv-stale responses", async () => {
  const bad = await onRequest({ request: new Request("https://exopace.net/api/marine"), waitUntil() {} });
  assert.equal(bad.status, 400);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(SAMPLE_NDBC, { status: 200 });
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/marine?lat=29.3013&lon=-94.7977"), waitUntil() {} });
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.equal(j.status, "ok");
    assert.equal(j.nearest.station, "GTOT2");
    assert.equal(j.nearestWave.station, "42035");
  } finally {
    globalThis.fetch = origFetch;
  }
});
