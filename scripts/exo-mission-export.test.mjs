import test from "node:test";
import assert from "node:assert/strict";
import MissionExport from "../assets/exo-mission-export.js";

const { buildGeoJson, buildKml, buildGpx, buildPrintBriefing, ringCentroid } = MissionExport;

const sampleState = {
  now: Date.parse("2026-12-26T04:00:00Z"),
  observer: { callsign: 'OPS <ALPHA> & "1"', lat: 29.7604, lon: -95.3698 },
  target: { name: "ISS (ZARYA)", norad: "25544", lat: 31.2, lon: -92.1, altKm: 418 },
  alerts: [{ id: "A1", source: "NWS", severity: "Severe", title: "Wind & Hail <Warning>", lat: 30.1, lon: -95.2 }],
  sigmets: [{
    id: "S1",
    hazard: "VA",
    firId: "PAZA",
    ring: [[179.0, 51.0], [-179.0, 51.0], [-179.0, 53.0], [179.0, 53.0], [179.0, 51.0]],
  }],
  volcanoes: [{ vnum: "311120", name: "Great Sitkin", colorCode: "ORANGE", alertLevel: "WATCH", lat: 52.0765, lon: -176.1109, region: "Aleutians", synopsis: "Lava dome" }],
  launches: [{ id: "L1", name: "Falcon 9 | Starlink", rocket: "Falcon 9", padName: "SLC-40", net: "2026-12-26T18:00:00Z", statusAbbrev: "Go", lat: 28.562, lon: -80.577 }],
  smoke: [{ id: "SMK1", density: "Heavy", satellite: "GOES-EAST", lat: 34.2, lon: -118.4 }, { id: "SMK2", density: "Light", satellite: "GOES-EAST", lat: 35.0, lon: -117.0 }],
  pireps: [
    { id: "UUA-1", urgent: true, station: "PWK", altitudeLabel: "SFC", aircraft: "C700", hazard: "LLWS", lat: 42.1143, lon: -87.9015, raw: "PWK UUA /RM LLWS +/-20 KT" },
    { id: "UA-1", urgent: false, station: "LMT", altitudeLabel: "FL380", aircraft: "B738", hazard: "TB LGT", lat: 40.49, lon: -121.61, raw: "LMT UA" },
  ],
};

test("buildGeoJson produces valid RFC 7946 FeatureCollection with antimeridian-safe SIGMET centroid", () => {
  const res = buildGeoJson(sampleState);
  assert.match(res.filename, /^exopace-mission-20261226-0400z\.geojson$/);
  const fc = JSON.parse(res.text);
  assert.equal(fc.type, "FeatureCollection");
  assert.equal(fc.metadata.source, "EXOpace");
  // Observer, Target, Alert, SIGMET, Volcano, Launch, Heavy Smoke (Light skipped), Urgent PIREP (UA skipped) = 8
  assert.equal(fc.features.length, 8);
  const sig = fc.features.find(f => f.properties.kind === "SIGMET");
  assert.ok(sig);
  assert.equal(sig.geometry.type, "Point");
  assert.ok(Math.abs(Math.abs(sig.geometry.coordinates[0]) - 180) < 0.01);
  assert.equal(sig.geometry.coordinates[1], 52);
  assert.ok(fc.features.some(f => f.properties.kind === "PIREP_URGENT"));
});

test("buildKml escapes XML special characters and emits valid KML 2.2 Placemarks", () => {
  const res = buildKml(sampleState);
  assert.match(res.filename, /\.kml$/);
  assert.ok(res.text.includes('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(res.text.includes('<kml xmlns="http://www.opengis.net/kml/2.2">'));
  assert.ok(res.text.includes("OPS &lt;ALPHA&gt; &amp; &quot;1&quot;"));
  assert.ok(res.text.includes("Wind &amp; Hail &lt;Warning&gt;"));
  assert.ok(res.text.includes("<Point><coordinates>-95.3698,29.7604,0</coordinates></Point>"));
  assert.equal((res.text.match(/<Placemark /g) || []).length, 8);
});

test("buildGpx escapes XML special characters and emits valid GPX 1.1 waypoints", () => {
  const res = buildGpx(sampleState);
  assert.match(res.filename, /\.gpx$/);
  assert.ok(res.text.includes('<gpx version="1.1" creator="EXOpace" xmlns="http://www.topografix.com/GPX/1/1">'));
  assert.ok(res.text.includes('<wpt lat="29.7604" lon="-95.3698">'));
  assert.ok(res.text.includes("<name>OPS &lt;ALPHA&gt; &amp; &quot;1&quot;</name>"));
  assert.equal((res.text.match(/<wpt /g) || []).length, 8);
});

test("buildPrintBriefing groups tactical sections cleanly", () => {
  const brief = buildPrintBriefing(sampleState);
  assert.equal(brief.title, "EXOPACE MISSION SITREP");
  assert.equal(brief.featureCount, 8);
  assert.ok(brief.sections.some(s => s.kind === "PIREP_URGENT"));
  assert.ok(ringCentroid([[179, 50], [-179, 50], [-179, 52], [179, 52]]).lat === 51);
});
