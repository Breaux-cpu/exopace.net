import test from "node:test";
import assert from "node:assert";
import { trimSigmets, trimIsigmets, trimTfrs, normalizeLon, onRequest } from "../functions/api/weather/airspace.js";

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

test("International SIGMETs parse Polygon + MultiPolygon and normalize antimeridian >180 longitudes", () => {
  assert.strictEqual(Math.round(normalizeLon(183.933) * 1000) / 1000, -176.067);
  assert.strictEqual(Math.round(normalizeLon(-185.5) * 1000) / 1000, 174.5);

  const nowSec = Math.floor(Date.parse("2026-12-26T02:00:00Z") / 1000);
  const geojson = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          firId: "SEFG", firName: "SEFG GUAYAQUIL", seriesId: "A4", hazard: "VA",
          qualifier: "ERUPTION MT REVENTADOR", validTimeFrom: "2026-12-25T21:55:00.000Z",
          validTimeTo: "2026-12-26T03:55:00.000Z", base: 0, top: 15000, rawSigmet: "SEFG VA SIGMET",
        },
        geometry: {
          type: "Polygon",
          coordinates: [[[-77.66, -0.06], [-77.65, -0.08], [-77.73, -0.13], [-77.66, -0.06]]],
        },
      },
      {
        type: "Feature",
        properties: {
          firId: "PAZA", firName: "PAZA ANCHORAGE", seriesId: "KILO 1", hazard: "VA",
          qualifier: "ERUPTION MT SHEVELUCH", validTimeFrom: "2026-12-26T00:03:00.000Z",
          validTimeTo: "2026-12-26T06:03:00.000Z", base: 0, top: 33000, rawSigmet: "PAZA VA ANTIMERIDIAN",
        },
        geometry: {
          type: "MultiPolygon",
          coordinates: [
            [[[178.717, 62.167], [180, 61.507], [180, 59.886], [176.467, 61.55], [178.717, 62.167]]],
            [[[180, 61.507], [183.933, 59.483], [182.517, 58.7], [180, 59.886], [180, 61.507]]],
          ],
        },
      },
      {
        type: "Feature",
        properties: {
          firId: "OLD", hazard: "TURB", validTimeFrom: "2026-12-25T00:00:00.000Z",
          validTimeTo: "2026-12-25T06:00:00.000Z",
        },
        geometry: {
          type: "Polygon",
          coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]],
        },
      },
    ],
  };

  const out = trimIsigmets(geojson, nowSec);
  assert.strictEqual(out.length, 2, "keeps Polygon and antimeridian MultiPolygon, drops expired");
  assert.strictEqual(out[0].hazard, "VA");
  assert.strictEqual(out[0].firId, "SEFG");
  assert.strictEqual(out[0].hi, 15000);
  assert.strictEqual(out[1].firId, "PAZA");
  assert.strictEqual(out[1].rings.length, 2);
  // Second ring had >180 longitudes; all normalized cleanly into [-180, 180] with 180 -> -180
  for (const pt of out[1].rings[1]) {
    assert.ok(pt[0] >= -180 && pt[0] <= 180, "normalized lon in [-180, 180]");
  }
  assert.strictEqual(out[1].rings[1][0][0], -180);
  assert.strictEqual(out[1].rings[1][1][0], -176.067);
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

test("airspace Pages Function returns US SIGMETs, International SIGMETs, TFRs, and counts", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("airsigmet")) {
      return new Response(JSON.stringify([
        { seriesId: "1E", airSigmetType: "SIGMET", hazard: "TURB", validTimeFrom: 100, validTimeTo: 9999999999, coords: [{ lon: -80, lat: 30 }, { lon: -79, lat: 30 }, { lon: -79, lat: 31 }] },
      ]), { status: 200 });
    }
    if (u.includes("isigmet")) {
      return new Response(JSON.stringify({
        type: "FeatureCollection",
        features: [{
          type: "Feature",
          properties: { firId: "PAZA", seriesId: "K1", hazard: "VA", validTimeFrom: "2026-01-01T00:00:00Z", validTimeTo: "2099-01-01T00:00:00Z", base: 0, top: 30000 },
          geometry: { type: "Polygon", coordinates: [[[179, 60], [181, 60], [181, 61], [179, 60]]] },
        }],
      }), { status: 200 });
    }
    if (u.includes("exportTfrList")) {
      return new Response(JSON.stringify([{ notam_id: "6/1000", type: "VIP", description: "Test TFR" }]), { status: 200 });
    }
    return new Response(JSON.stringify({
      features: [{ properties: { NOTAM_KEY: "6/1000-1" }, geometry: { type: "Polygon", coordinates: [[[-80, 26], [-79, 26], [-79, 27], [-80, 26]]] } }],
    }), { status: 200 });
  };
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/weather/airspace"), waitUntil() {} });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.usSigmetCount, 1);
    assert.strictEqual(body.isigmetCount, 1);
    assert.strictEqual(body.tfrCount, 1);
    assert.strictEqual(body.sigmets.length, 1);
    assert.strictEqual(body.isigmets.length, 1);
    assert.strictEqual(body.isigmets[0].hazard, "VA");
  } finally {
    globalThis.fetch = real;
  }
});
