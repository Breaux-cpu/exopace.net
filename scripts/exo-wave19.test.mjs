import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HmsFires = require("../assets/exo-hms-fires.js");
const FloodNat = require("../assets/exo-flood-national.js");
const TakZip = require("../assets/exo-tak-zip.js");
const MissionExport = require("../assets/exo-mission-export.js");
const Cot = require("../assets/exo-cot.js");

import { fetchAllPages, onRequest as hmsOnRequest } from "../functions/api/hms-fires.js";
import { onRequest as floodNatOnRequest } from "../functions/api/flood-national.js";

test("HMS Fires buildQueryUrl includes FID, orderByFields=FID, offset, and CONUS envelope", () => {
  const u0 = HmsFires.buildQueryUrl(0, "conus");
  assert.match(u0, /outFields=.*FID/);
  assert.match(u0, /orderByFields=FID/);
  assert.match(u0, /resultOffset=0/);
  assert.match(u0, /resultRecordCount=2000/);
  assert.match(u0, /geometryType=esriGeometryEnvelope/);
  const u2 = HmsFires.buildQueryUrl(2000, "global");
  assert.match(u2, /resultOffset=2000/);
  assert.doesNotMatch(u2, /geometryType=esriGeometryEnvelope/);
});

test("HMS Fires normalize handles FRP=-999 as null, FRP=0 as 0, dedupes by coords+time+sat, and sets CC0 attribution", () => {
  const features = [
    { type: "Feature", id: 1, geometry: { type: "Point", coordinates: [-95.3698, 29.7604] }, properties: { FID: 1, YearDay: "2026359", Time: "1745", Satellite: "GOES-EAST", Method: "ANALYSIS", FRP: -999 } },
    { type: "Feature", id: 2, geometry: { type: "Point", coordinates: [-95.3698, 29.7604] }, properties: { FID: 99, YearDay: "2026359", Time: "1745", Satellite: "GOES-EAST", Method: "ANALYSIS", FRP: -999 } },
    { type: "Feature", id: 3, geometry: { type: "Point", coordinates: [-118.25, 34.05] }, properties: { FID: 3, YearDay: "2026360", Time: "415", Satellite: "NOAA 21", Method: "VIIRS", FRP: 0 } },
    { type: "Feature", id: 4, geometry: { type: "Point", coordinates: [-120.5, 38.2] }, properties: { FID: 4, YearDay: "2026360", Time: "1800", Satellite: "GOES-WEST", Method: "NGFS", FRP: 124.6 } },
  ];
  const out = HmsFires.normalize(features, Date.UTC(2026, 11, 26, 6, 0, 0), { scope: "conus", pages: 2 });
  assert.equal(out.status, "ok");
  assert.equal(out.count, 3);
  assert.equal(out.attribution, "Source: NOAA/NESDIS Hazard Mapping System (CC0)");
  assert.equal(out.maxFrp, 124.6);
  assert.equal(out.counts.highFrp, 1);
  assert.equal(out.counts.unknownFrp, 1);
  assert.equal(out.fires[0].frp, 124.6);
  assert.equal(out.fires[1].frp, 0);
  assert.equal(out.fires[1].time, "0415");
  assert.equal(out.fires[2].frp, null);
  assert.equal(out.fires[2].band, "unknown");
});

test("HMS Fires fetchAllPages paginates on properties.exceededTransferLimit", async () => {
  let calls = 0;
  const mockFetch = async (url) => {
    calls++;
    const isFirst = url.includes("resultOffset=0");
    return {
      ok: true,
      json: async () => ({
        type: "FeatureCollection",
        properties: { exceededTransferLimit: isFirst },
        features: [
          { type: "Feature", id: calls, geometry: { type: "Point", coordinates: [-95 - calls, 30] }, properties: { FID: calls, YearDay: "2026360", Time: "1200", Satellite: "GOES-EAST", Method: "NGFS", FRP: 22 } },
        ],
      }),
    };
  };
  const r = await fetchAllPages("conus", mockFetch);
  assert.equal(calls, 2);
  assert.equal(r.pages, 2);
  assert.equal(r.features.length, 2);
  assert.equal(r.truncated, false);
});

test("/api/hms-fires rejects POST with 405 and falls back to TLE_KV stale on upstream failure", async () => {
  const res405 = await hmsOnRequest({ request: new Request("https://exopace.net/api/hms-fires", { method: "POST" }) });
  assert.equal(res405.status, 405);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network down"); };
  try {
    const stalePayload = { status: "ok", count: 2, fires: [] };
    const kv = { get: async () => structuredClone(stalePayload), put: async () => {} };
    const res = await hmsOnRequest({ request: new Request("https://exopace.net/api/hms-fires"), env: { TLE_KV: kv } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-hms-fires-source"), "kv-stale");
    const j = await res.json();
    assert.equal(j.stale, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("NWPS Flood National buildLayerUrl uses obstime on layer 0 and fcsttime on layer 15", () => {
  const u0 = FloodNat.buildLayerUrl(0);
  const u15 = FloodNat.buildLayerUrl(15);
  assert.match(u0, /MapServer\/0\/query/);
  assert.match(u0, /obstime/);
  assert.doesNotMatch(u0, /fcsttime/);
  assert.match(u15, /MapServer\/15\/query/);
  assert.match(u15, /fcsttime/);
  assert.doesNotMatch(u15, /obstime/);
  assert.match(u0, /action/);
});

test("NWPS Flood National rejects HTTP 200 ArcGIS error bodies and handles not_defined honestly", () => {
  assert.equal(FloodNat.parseLayer({ error: { code: 400, message: "Failed to execute query." } }, true), null);
  assert.equal(FloodNat.normStatus("not_defined"), "not_defined");
  assert.equal(FloodNat.normStatus("obs_not_current"), "obs_not_current");
  const obs = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [-95.4, 29.8] }, properties: { gaugelid: "HSTT2", location: "Buffalo Bayou", state: "TX", status: "major", observed: 42.5, units: "ft", obstime: "2026-12-26 04:30:00", waterbody: "Buffalo Bayou" } },
      { type: "Feature", geometry: { type: "Point", coordinates: [-95.5, 29.9] }, properties: { gaugelid: "NDEF1", location: "No Cat Creek", state: "TX", status: "not_defined", observed: 5.0, units: "ft", obstime: "2026-12-26 04:30:00" } },
    ],
  };
  const fcst = {
    type: "FeatureCollection",
    features: [
      { type: "Feature", geometry: { type: "Point", coordinates: [-95.4, 29.8] }, properties: { gaugelid: "HSTT2", location: "Buffalo Bayou", state: "TX", status: "moderate", forecast: 38.0, units: "ft", fcsttime: "2026-12-26 12:00:00", waterbody: "Buffalo Bayou" } },
    ],
  };
  const out = FloodNat.normalize(obs, fcst, Date.UTC(2026, 11, 26, 6, 0, 0));
  assert.equal(out.status, "ok");
  assert.equal(out.attribution, "Source: NOAA/NWS National Water Prediction Service");
  assert.equal(out.observedCounts.major, 1);
  assert.equal(out.observedCounts.total, 1);
  assert.equal(out.forecastCounts.moderate, 1);
  assert.equal(out.observed[0].time, "2026-12-26 04:30:00");
});

test("/api/flood-national rejects POST with 405 and falls back to TLE_KV stale when both layers fail", async () => {
  const res405 = await floodNatOnRequest({ request: new Request("https://exopace.net/api/flood-national", { method: "POST" }) });
  assert.equal(res405.status, 405);

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("network down"); };
  try {
    const stalePayload = { status: "ok", observedCounts: { total: 1 }, observed: [] };
    const kv = { get: async () => structuredClone(stalePayload), put: async () => {} };
    const res = await floodNatOnRequest({ request: new Request("https://exopace.net/api/flood-national"), env: { TLE_KV: kv } });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-flood-nat-source"), "kv-stale");
    const j = await res.json();
    assert.equal(j.stale, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Tactical export collectLiveState reads real /api/seismic events schema (fixes silent quake-drop bug)", async () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    EXO_OBSERVER: { lat: 29.76, lon: -95.36, callsign: "JB-TEST" },
    EXO_SEISMIC_DATA: {
      status: "live",
      source: "USGS",
      count: 1,
      events: [{ id: "us7000test", mag: 5.5, place: "Palu, Indonesia", lat: -0.9, lon: 119.8, depthKm: 10, pager: "green", mmi: 4.5, felt: 18, tsunami: true }],
    },
    EXO_ALERTS_DATA: { alerts: [] },
    EXO_HAZARDS_DATA: { events: [] },
    EXO_AIRSPACE_DATA: {
      sigmets: [],
      isigmets: [],
      tfrs: [{ notam: "6/1234", type: "VIP", state: "TX", ring: [[-95.5, 29.6], [-95.2, 29.6], [-95.2, 29.9], [-95.5, 29.9], [-95.5, 29.6]] }],
    },
    EXO_VOLCANOES_DATA: { volcanoes: [] },
    EXO_LAUNCHES_DATA: { launches: [] },
    EXO_SMOKE_DATA: { plumes: [] },
    EXO_PIREPS_DATA: { reports: [] },
    EXO_STORMS_DATA: { status: "quiet", storms: [], features: [] },
    EXO_MARINE_WARNINGS_DATA: { warnings: [{ id: "M1", event: "Gale Warning", severity: "Severe", lat: 28.5, lon: -94.5, areaDesc: "Galveston Bay" }] },
    EXO_VAAC_DATA: { advisories: [{ id: "VA1", volcanoName: "Fuego", lat: 14.47, lon: -90.88, maxFl: "FL180" }] },
    EXO_NAVWARN_DATA: {
      warnings: [
        { id: "NW1", msgNumber: "HYDROLANT 100/26", category: "ROCKET/SPACE", navArea: "IV", lat: 28.5, lon: -80.1, geometry: { type: "Polygon", coordinates: [[[-80.5, 28.2], [-79.7, 28.2], [-79.7, 28.8], [-80.5, 28.8], [-80.5, 28.2]]] } },
        { id: "NW2", msgNumber: "HYDROPAC 200/26", category: "HAZARD", navArea: "XII", lat: 21.3, lon: -157.8, geometry: { type: "LineString", coordinates: [[-158.0, 21.2], [-157.5, 21.4]] } },
      ],
    },
    EXO_CA_ALERTS_DATA: {
      alerts: [{ id: "CA1", title: "Winter Storm Warning", alertType: "warning", severityLabel: "Warning", province: "ON", lat: 45.4, lon: -75.7, geometry: { type: "Polygon", coordinates: [[[-76.0, 45.2], [-75.4, 45.2], [-75.4, 45.6], [-76.0, 45.6], [-76.0, 45.2]]] } }],
    },
    EXO_TSUNAMI_DATA: { status: "quiet", activeCount: 0, active: [] },
    EXO_GAIRMET_DATA: {
      items: [
        { id: "FZLVL:1", hazard: "FZLVL", label: "FZLVL", name: "Freezing Level", kind: "line", levels: "080", lines: [[[-100, 35], [-95, 36], [-90, 35]]] },
        { id: "TURB:1", hazard: "TURB-HI", label: "TURB HI", name: "High Turbulence", kind: "area", levels: "FL240-FL400", rings: [[[-102, 32], [-96, 32], [-96, 37], [-102, 37], [-102, 32]]] },
      ],
    },
    EXO_TAF_DATA: { tafs: [{ id: "KIAH", lat: 29.98, lon: -95.34, cat: "MVFR", groups: 4, raw: "KIAH 260520Z 2606/2712" }] },
    EXO_HMS_FIRES_DATA: { fires: [{ id: "HMSF-1", lat: 30.1, lon: -95.2, satellite: "GOES-EAST", method: "NGFS", frp: 85.2, yearDay: "2026360", time: "1200" }] },
    EXO_FLOOD_NATIONAL_DATA: { observed: [{ id: "NWPS-OBS-HSTT2", lid: "HSTT2", location: "Buffalo Bayou", state: "TX", status: "major", stage: 42.5, units: "ft", lat: 29.8, lon: -95.4 }] },
  };
  try {
    const state = await TakZip.collectLiveState();
    assert.equal(state.quakes.length, 1);
    assert.equal(state.quakes[0].pager, "green");
    assert.equal(state.tfrs.length, 1);
    assert.equal(state.navwarn.length, 2);
    assert.equal(state.caAlerts.length, 1);
    assert.equal(state.gairmets.length, 2);
    assert.equal(state.tafs.length, 1);

    // GeoJSON preserves Polygon and LineString geometries and PAGER/MMI/felt
    const gj = MissionExport.buildGeoJson(state);
    const fc = JSON.parse(gj.text);
    const eqFeat = fc.features.find((f) => f.properties.kind === "EARTHQUAKE");
    assert.ok(eqFeat, "Earthquake must be exported");
    assert.match(eqFeat.properties.description, /PAGER GREEN/);
    assert.match(eqFeat.properties.description, /MMI 4.5/);
    assert.match(eqFeat.properties.description, /18 felt/);
    assert.match(eqFeat.properties.description, /USGS tsunami flag — check Tsunami.gov/);

    const tfrFeat = fc.features.find((f) => f.properties.kind === "TFR");
    assert.equal(tfrFeat.geometry.type, "Polygon");
    const caFeat = fc.features.find((f) => f.properties.kind === "CA_ALERT");
    assert.equal(caFeat.geometry.type, "Polygon");
    const fzlvlFeat = fc.features.find((f) => f.id === "GAIR-FZLVL:1");
    assert.equal(fzlvlFeat.geometry.type, "LineString");
    assert.equal(fzlvlFeat.properties.kind, "GAIRMET");
    const navLine = fc.features.find((f) => f.id === "NAV-NW2");
    assert.equal(navLine.geometry.type, "LineString");

    // KML preserves <Polygon> and <LineString>
    const kml = MissionExport.buildKml(state);
    assert.match(kml.text, /<Polygon><outerBoundaryIs><LinearRing>/);
    assert.match(kml.text, /<LineString><coordinates>/);

    // Print SITREP includes Waves 14-19 sections and Tsunami status line
    const sitrep = MissionExport.buildPrintBriefing(state);
    assert.match(sitrep.tsunamiLine, /NOAA Tsunami.gov: QUIET/);
    const kinds = sitrep.sections.map((s) => s.kind);
    for (const k of ["EARTHQUAKE", "TFR", "MARINE_WARNING", "VAAC_ASH", "NAVWARN", "CA_ALERT", "GAIRMET", "TAF", "HMS_FIRE", "FLOOD_GAUGE"]) {
      assert.ok(kinds.includes(k), "SITREP missing section " + k);
    }

    // TAK ZIP includes CoT entries for Wave 14-18 layers + PAGER/MMI/felt
    const pkg = TakZip.buildTakPackage(Object.assign({}, state, { cot: Cot }));
    assert.ok(pkg.cotCount >= 10, "Expected >=10 CoT entries, got " + pkg.cotCount);
    const zipStr = Buffer.from(pkg.bytes).toString("latin1");
    assert.match(zipStr, /PAGER GREEN/);
    assert.match(zipStr, /FAA TFR/);
    assert.match(zipStr, /NGA NAVWARN/);
    assert.match(zipStr, /Environment Canada/);
  } finally {
    globalThis.window = prevWin;
  }
});

test("Wave 19 wiring: sw.js exopace-moc-v186 precaches Wave 19 assets, bypasses new APIs, Fold 344px pill scroll, and vm.Script syntax", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(sw.includes('const CACHE = "exopace-moc-v186"'));
  assert.ok(sw.includes("/assets/exo-hms-fires.js"));
  assert.ok(sw.includes("/assets/exo-flood-national.js"));
  assert.ok(sw.includes("/assets/exo-flood-national-ui.js"));
  assert.ok(sw.includes("/api/hms-fires"));
  assert.ok(sw.includes("/api/flood-national"));

  const html = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  assert.ok(html.includes("exo-fld-panel"));
  assert.ok(!html.includes("--exo-pill-h: 128px"));

  for (const rel of [
    "assets/exo-hms-fires.js",
    "assets/exo-flood-national.js",
    "assets/exo-flood-national-ui.js",
    "assets/exo-smoke-ui.js",
    "assets/exo-tak-zip.js",
    "assets/exo-mission-export.js",
    "sw.js",
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    new vm.Script(src, { filename: rel });
    assert.ok(!/purple|#8b5cf6|#a855f7|#9333ea|#7c3aed/i.test(src), rel + " must not contain purple");
    assert.ok(!/font-family:[^;]*Inter\b/i.test(src), rel + " must not use Inter font");
    assert.ok(!/\bstarfield\b|\bstars\b/i.test(src), rel + " must not reference stars");
  }
});
