import test from "node:test";
import assert from "node:assert";
import { trimSigmets, trimTfrs } from "../functions/api/weather/airspace.js";

test("SIGMETs keep shape, hazard and times; expired ones drop", () => {
  const rows = [
    { seriesId: "12E", airSigmetType: "SIGMET", hazard: "convective", validTimeFrom: 100, validTimeTo: 2000, altitudeHi1: 44000, coords: [{ lon: -84.37, lat: 29.395 }, { lon: -83.888, lat: 27.45 }, { lon: -85.284, lat: 26.333 }], rawAirSigmet: "CONVECTIVE SIGMET 12E" },
    { seriesId: "OLD", airSigmetType: "AIRMET", hazard: "ICE", validTimeFrom: 1, validTimeTo: 50, coords: [{ lon: 0, lat: 0 }, { lon: 1, lat: 0 }, { lon: 1, lat: 1 }] },
    { seriesId: "BAD", airSigmetType: "SIGMET", coords: [{ lon: 0, lat: 0 }] },
  ];
  const out = trimSigmets(rows, 1000);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].kind, "SIGMET");
  assert.strictEqual(out[0].hazard, "CONVECTIVE");
  assert.strictEqual(out[0].hi, 44000);
  assert.deepStrictEqual(out[0].ring[0], [-84.37, 29.395]);
});

test("TFR shapes only for NOTAMs on the current FAA list", () => {
  const list = [{ notam_id: "6/2862", type: "VIP", state: "FL", facility: "ZMA", description: "Palm Beach, FL" }];
  const shapes = { features: [
    { properties: { NOTAM_KEY: "6/2862-1-FDC-F", TITLE: "Palm Beach, FL, Monday" }, geometry: { type: "Polygon", coordinates: [[[-80.1, 26.7], [-80.0, 26.7], [-80.0, 26.8], [-80.1, 26.7]]] } },
    { properties: { NOTAM_KEY: "5/6914-1-FDC-F", TITLE: "South Padre Island, TX, May 6, 2025" }, geometry: { type: "Polygon", coordinates: [[[-97.1, 26.0], [-97.0, 26.0], [-97.0, 26.1], [-97.1, 26.0]]] } },
  ] };
  const out = trimTfrs(list, shapes);
  assert.strictEqual(out.length, 1, "the 2025 shape no longer on the list is dropped");
  assert.strictEqual(out[0].notam, "6/2862");
  assert.strictEqual(out[0].type, "VIP");
  assert.strictEqual(out[0].link, "https://tfr.faa.gov/tfr3/?page=detail_6_2862");
});
