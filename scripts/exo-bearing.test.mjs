import test from "node:test";
import assert from "node:assert/strict";
import Bearing from "../assets/exo-bearing.js";

const { bearingDeg, distanceKm, formatBearing, bearingRange } = Bearing;

test("bearingDeg & formatBearing return 3-digit zero-padded true bearings 000°T..359°T", () => {
  assert.equal(formatBearing(0), "000°T");
  assert.equal(formatBearing(359.8), "000°T");
  assert.equal(formatBearing(5.2), "005°T");
  assert.equal(formatBearing(90), "090°T");
  assert.equal(formatBearing(270), "270°T");

  // Due north from equator (0,0) -> (10,0)
  const north = bearingRange(0, 0, 10, 0);
  assert.equal(north.bearingText, "000°T");
  assert.ok(Math.abs(north.km - 1111.95) < 2);
  assert.ok(Math.abs(north.nm - 600.4) < 2);

  // Due east along equator (0,0) -> (0,10)
  const east = bearingRange(0, 0, 0, 10);
  assert.equal(east.bearingText, "090°T");
  assert.match(east.text, /^090°T · \d+ km \(\d+ NM\)$/);

  // Due west along equator (0,0) -> (0,-10)
  const west = bearingRange(0, 0, 0, -10);
  assert.equal(west.bearingText, "270°T");

  // Invalid coords return null
  assert.equal(bearingRange(95, 0, 10, 10), null);
  assert.equal(distanceKm(0, 0, NaN, 0), null);
  assert.equal(bearingDeg(0, 0, 0, 200), null);
});
