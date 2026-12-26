import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { handleNavWarn } from "../functions/api/navwarn.js";
import { handleCaAlerts } from "../functions/api/ca-alerts.js";

const require = createRequire(import.meta.url);
const NW = require("../assets/exo-navwarn.js");
const CA = require("../assets/exo-ca-alerts.js");
const WX = require("../assets/exo-space-weather.js");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW = Date.parse("2026-12-26T05:00:00Z");

/* --- 1. NGA Maritime Broadcast Warnings --- */

test("wave16 NGA parser: handles header suffixes, skips in-force index, applies same-area and cross-area cancellations, drops expired self-cancels, keeps UFN and newer-than-list", () => {
  const pacText = [
    "251451Z DEC 26",
    "HYDROPAC 3839/26(GEN).",
    "1. HYDROPAC WARNINGS IN FORCE AS OF 251451Z DEC 26.",
    "   3789/26, 3790/26, 808/26, 627/26, 3836/26, 3837/26.",
    "2. THE SUMMARY OF ALL HYDROPAC WARNINGS IN FORCE IS AVAILABLE.",
    "",
    "031200Z MAR 26",
    "HYDROPAC 627/26(62).",
    "GULF OF OMAN.",
    "GPS, GNSS, AND AIS INTERFERENCE REPORTED IN VICINITY OF",
    "FUJAIRAH (25-07.33N 056-20.05E) UNTIL FURTHER NOTICE.",
    "",
    "101000Z DEC 26",
    "HYDROPAC 808/26(83).",
    "SOUTH PACIFIC.",
    "UNLIT BUOY AT 15-30N 175-15W.",
    "CANCEL THIS MSG 011200Z JAN 27.",
    "",
    "151000Z DEC 26",
    "HYDROPAC 3789/26(83).",
    "WESTERN PACIFIC.",
    "DRIFTING BARGE AT 12-00.00N 130-00.00E.",
    "",
    "201000Z DEC 26",
    "HYDROPAC 3807/26(GEN).",
    "CANCEL HYDROPAC 3789/26, 3790/26 AND HYDROLANT 3652/26.",
    "HAZARDOUS OPERATIONS IN AREA BOUND BY",
    "20-00.0N 140-00.0E, 21-00.0N 140-00.0E, 21-00.0N 141-00.0E, 20-00.0N 141-00.0E.",
    "",
    "251527Z DEC 26",
    "HYDROPAC 3840/26.",
    "SOUTH PACIFIC.",
    "SPACE DEBRIS SPLASHDOWN AREAS BOUND BY:",
    "A. 30-00.0S 150-00.0W, 31-00.0S 150-00.0W, 31-00.0S 149-00.0W.",
    "B. 35-00.0S 145-00.0W, 36-00.0S 145-00.0W, 36-00.0S 144-00.0W.",
    "CANCEL THIS MSG 302359Z DEC 26.",
    "",
    "011000Z DEC 26",
    "HYDROPAC 3600/26.",
    "EXPIRED NOTICE AT 10-00N 120-00E.",
    "CANCEL THIS MSG 081736Z DEC 26.",
    "",
    "251200Z DEC 26",
    "HYDROPAC 3837/26(62).",
    "GULF OF OMAN.",
    "VESSEL SUFFERED A SECURITY INCIDENT AT 25-15.50N 057-10.20E.",
  ].join("\n");

  const lanText = [
    "181000Z DEC 26",
    "HYDROLANT 3652/26(GEN).",
    "NORTH ATLANTIC.",
    "CABLE OPERATIONS TRACKLINE JOINING 40-00N 050-00W, 41-00N 049-00W.",
    "",
    "051000Z AUG 26",
    "HYDROLANT 2305/26(55).",
    "BLACK SEA.",
    "DRIFITNG MINES AND ATTACKS FROM UNMANNED VEHICLES REPORTED.",
  ].join("\n");

  const out = NW.normalizeDailyTexts(
    [
      { area: "HYDROPAC", text: pacText },
      { area: "HYDROLANT", text: lanText },
    ],
    NOW
  );

  assert.equal(out.status, "live");
  assert.equal(out.cancelledDropped, 2, "must drop HYDROPAC 3789/26 and cross-area HYDROLANT 3652/26");
  assert.equal(out.expiredDropped, 1, "must drop expired HYDROPAC 3600/26");

  const ids = out.warnings.map((w) => w.id);
  assert.ok(!ids.includes("HYDROPAC 3839/26"), "in-force index message must be skipped");
  assert.ok(!ids.includes("HYDROPAC 3789/26"), "cancelled same-area message must be dropped");
  assert.ok(!ids.includes("HYDROPAC 3790/26"), "missing-text message must not emit blank entry");
  assert.ok(!ids.includes("HYDROLANT 3652/26"), "cross-area cancelled message must be dropped");
  assert.ok(!ids.includes("HYDROPAC 3600/26"), "expired self-cancel must be dropped");
  assert.ok(ids.includes("HYDROPAC 3840/26"), "newer-than-list message must be kept");
  assert.ok(ids.includes("HYDROPAC 808/26"), "suffixed header (83) must be parsed");

  const gnss = out.warnings.find((w) => w.id === "HYDROPAC 627/26");
  assert.equal(gnss.category, "GNSS/AIS");
  assert.equal(gnss.untilFurtherNotice, true);
  assert.equal(gnss.geometry.type, "Point");

  const mines = out.warnings.find((w) => w.id === "HYDROLANT 2305/26");
  assert.equal(mines.category, "MINES/USV");
  assert.equal(mines.geometry, null);

  const sec = out.warnings.find((w) => w.id === "HYDROPAC 3837/26");
  assert.equal(sec.category, "SECURITY");

  const space = out.warnings.find((w) => w.id === "HYDROPAC 3840/26");
  assert.equal(space.category, "ROCKET/SPACE");
  assert.equal(space.geometry.type, "MultiPolygon");
  assert.equal(space.geometry.coordinates.length, 2);
});

test("wave16 NGA coords: rejects out-of-range coordinates, parses DMS with seconds, flags antimeridian", () => {
  assert.equal(NW.parseCoordPair(91, 0, null, "N", 10, 0, null, "E"), null);
  assert.equal(NW.parseCoordPair(10, 60, null, "N", 10, 0, null, "E"), null);
  assert.equal(NW.parseCoordPair(10, 0, null, "N", 181, 0, null, "E"), null);
  const dms = NW.parseCoordPair(25, 30, 36, "N", 80, 15, 0, "W");
  assert.deepEqual(dms, [-80.25, 25.51]);

  const track = NW.buildGeometry("TRACKLINE JOINING 10-00N 179-00E, 10-00N 179-00W.");
  assert.equal(track.antimeridian, true);
  assert.equal(track.geometry.type, "MultiPoint");
});

test("wave16 /api/navwarn: live text, JSON fallback when texts fail, TLE_KV stale fallback, unavailable 200", async () => {
  const kvStore = new Map();
  const env = {
    TLE_KV: {
      get: async (k) => (kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null),
      put: async (k, v) => { kvStore.set(k, v); },
    },
  };
  const sampleTxt = "251500Z DEC 26\nHYDROPAC 900/26.\nROCKET LAUNCHING AT 20-00.0N 150-00.0E.";
  const mockLive = async (url) => {
    if (String(url).includes("DailyMemPAC")) return new Response(sampleTxt, { status: 200 });
    return new Response("down", { status: 503 });
  };

  const r1 = await handleNavWarn(
    { request: new Request("https://exopace.net/api/navwarn"), env },
    { cache: null, fetch: mockLive, now: () => NOW }
  );
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.status, "live");
  assert.equal(b1.source, "nga-daily-text");
  assert.equal(b1.count, 1);
  assert.match(b1.attribution, /not for navigation/i);

  const rPost = await handleNavWarn({ request: new Request("https://exopace.net/api/navwarn", { method: "POST" }), env }, { cache: null });
  assert.equal(rPost.status, 405);

  /* When daily texts fail and JSON returns 200 JSON, prefer JSON */
  const rJson = await handleNavWarn(
    { request: new Request("https://exopace.net/api/navwarn"), env },
    {
      cache: null,
      now: () => NOW,
      fetch: async (url) => {
        if (String(url).includes("output=json")) {
          return new Response(JSON.stringify([{ navArea: "HYDROPAC", msgNumber: 901, msgYear: 2026, status: "A", text: "GPS INTERFERENCE AT 25-00N 056-00E." }]), { status: 200 });
        }
        return new Response("404", { status: 404 });
      },
    }
  );
  const bJson = await rJson.json();
  assert.equal(bJson.source, "nga-json");
  assert.equal(bJson.count, 1);

  /* When both fail, TLE_KV serves stale copy */
  const rStale = await handleNavWarn(
    { request: new Request("https://exopace.net/api/navwarn"), env },
    { cache: null, now: () => NOW, fetch: async () => new Response("503", { status: 503 }) }
  );
  assert.equal(rStale.status, 200);
  assert.equal(rStale.headers.get("x-exopace-cache"), "STALE");
  const bStale = await rStale.json();
  assert.equal(bStale.stale, true);
  assert.equal(bStale.count, 1);
});

/* --- 2. Environment Canada Alerts --- */

test("wave16 ECCC normalizer: drops ended alerts, keys by feature.id (not region feature_id), preserves English text verbatim, rounds coords, includes attribution", () => {
  const feed = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "alert-001_fea1-100",
        geometry: { type: "Polygon", coordinates: [[[-55.123456, 47.654321], [-55.0, 47.654321], [-55.0, 47.7], [-55.123456, 47.654321]]] },
        properties: {
          feature_id: "fea1-100",
          feature_name_en: "Connaigre",
          province: "NL",
          alert_code: "WND",
          alert_type: "warning",
          alert_name_en: "wind warning",
          alert_text_en: "Strong winds gusting to 90 km/h expected tonight.",
          status_en: "issued",
          publication_datetime: "2026-12-26T01:00:00Z",
          expiration_datetime: "2026-12-26T12:00:00Z",
        },
      },
      {
        type: "Feature",
        id: "alert-002_fea1-100",
        geometry: { type: "Polygon", coordinates: [[[-55.123456, 47.654321], [-55.0, 47.654321], [-55.0, 47.7], [-55.123456, 47.654321]]] },
        properties: {
          feature_id: "fea1-100",
          feature_name_en: "Connaigre",
          province: "NL",
          alert_code: "RNF",
          alert_type: "warning",
          alert_name_en: "rainfall warning",
          alert_text_en: "Heavy rain 40 to 60 mm.",
          status_en: "continued",
          publication_datetime: "2026-12-26T02:00:00Z",
          expiration_datetime: "2026-12-26T14:00:00Z",
        },
      },
      {
        type: "Feature",
        id: "alert-003_fea1-200",
        geometry: { type: "Polygon", coordinates: [[[-79.9, 43.5], [-79.8, 43.5], [-79.8, 43.6], [-79.9, 43.5]]] },
        properties: {
          feature_id: "fea1-200",
          feature_name_en: "Halton Hills - Milton",
          province: "ON",
          alert_code: "SPS",
          alert_type: "statement",
          alert_name_en: "special weather statement",
          alert_text_en: "Ended statement.",
          status_en: "ended",
          publication_datetime: "2026-12-25T23:54:00Z",
          expiration_datetime: "2026-12-26T05:01:00Z",
        },
      },
    ],
  };

  const out = CA.normalize(feed, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.count, 2, "must keep both Connaigre alerts with same feature_id and drop ended alert");
  assert.equal(out.endedDropped, 1);
  assert.equal(out.attribution, "Environment and Climate Change Canada");
  assert.equal(out.alerts[0].title, "rainfall warning");
  assert.equal(out.alerts[0].alertTextEn, "Heavy rain 40 to 60 mm.");
  assert.deepEqual(out.alerts[0].geometry.coordinates[0][0], [-55.123, 47.654]);
});

test("wave16 /api/ca-alerts: live GET, HEAD, POST 405, TLE_KV stale fallback", async () => {
  const kvStore = new Map();
  const env = {
    TLE_KV: {
      get: async (k) => (kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null),
      put: async (k, v) => { kvStore.set(k, v); },
    },
  };
  const feed = {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      id: "ca-1",
      geometry: { type: "Polygon", coordinates: [[[-79.5, 43.7], [-79.4, 43.7], [-79.4, 43.8], [-79.5, 43.7]]] },
      properties: { feature_id: "r1", feature_name_en: "Toronto", province: "ON", alert_type: "warning", alert_name_en: "snowfall warning", alert_text_en: "15 cm expected.", status_en: "issued" },
    }],
  };

  const r1 = await handleCaAlerts(
    { request: new Request("https://exopace.net/api/ca-alerts"), env },
    { cache: null, now: () => NOW, fetch: async () => new Response(JSON.stringify(feed), { status: 200 }) }
  );
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.count, 1);
  assert.equal(b1.attribution, "Environment and Climate Change Canada");

  const rHead = await handleCaAlerts(
    { request: new Request("https://exopace.net/api/ca-alerts", { method: "HEAD" }), env },
    { cache: null, now: () => NOW, fetch: async () => new Response(JSON.stringify(feed), { status: 200 }) }
  );
  assert.equal(rHead.status, 200);
  assert.equal(await rHead.text(), "");

  const rStale = await handleCaAlerts(
    { request: new Request("https://exopace.net/api/ca-alerts"), env },
    { cache: null, now: () => NOW, fetch: async () => { throw new Error("eccc down"); } }
  );
  assert.equal(rStale.status, 200);
  assert.equal(rStale.headers.get("x-exopace-cache"), "STALE");
  const bStale = await rStale.json();
  assert.equal(bStale.stale, true);
  assert.equal(bStale.count, 1);
});

/* --- 3. SWPC 3-Day R/S/G Forecast Probabilities --- */

test("wave16 SWPC 3-day R/S/G forecast: extracts keys 1..3 from noaa-scales.json with zero extra requests", () => {
  const scalesJson = {
    "0": { DateStamp: "2026-12-26", TimeStamp: "04:53:00", R: { Scale: "0", Text: "none" }, S: { Scale: "0", Text: "none" }, G: { Scale: "0", Text: "none" } },
    "1": { DateStamp: "2026-12-26", TimeStamp: "04:53:00", R: { Scale: null, MinorProb: "5", MajorProb: "1" }, S: { Scale: null, Prob: "1" }, G: { Scale: "0", Text: "none" } },
    "2": { DateStamp: "2026-12-27", TimeStamp: "00:00:00", R: { Scale: null, MinorProb: "10", MajorProb: "1" }, S: { Scale: null, Prob: "1" }, G: { Scale: "1", Text: "minor" } },
    "3": { DateStamp: "2026-12-28", TimeStamp: "00:00:00", R: { Scale: null, MinorProb: "10", MajorProb: "1" }, S: { Scale: null, Prob: "1" }, G: { Scale: "0", Text: "none" } },
  };
  const fs3 = WX.parseForecastScales(scalesJson);
  assert.equal(fs3.length, 3);
  assert.deepEqual(fs3[0], { day: 1, date: "2026-12-26", rMinorProb: 5, rMajorProb: 1, sProb: 1, gScale: 0, gText: "none" });
  assert.equal(fs3[1].gScale, 1);

  const norm = WX.normalize(scalesJson, [{ time_tag: "2026-12-26 03:00:00", Kp: "2.33" }], NOW);
  assert.equal(norm.forecastScales.length, 3);
  const desc = WX.describe(norm, NOW);
  assert.ok(desc.detail.some((d) => d.startsWith("3-Day R/S/G Outlook:") && d.includes("R1-2 5%/R3+ 1%") && d.includes("S1+ 1%")));
  assert.ok(desc.line.includes("3-Day R/S/G Outlook:"));
});

/* --- 4. Wiring, Brand Compliance, and Browser Asset Syntax --- */

test("wave16: sw.js exopace-moc-v184, mission/index.html wiring, brand compliance, and vm.Script syntax", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v184";/);
  assert.ok(sw.includes('p.startsWith("/api/navwarn")'));
  assert.ok(sw.includes('p.startsWith("/api/ca-alerts")'));

  const html = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  assert.ok(html.includes('id="exo-nav"'));
  assert.ok(html.includes('id="exo-nav-panel"'));
  assert.ok(html.includes("/assets/exo-navwarn.js"));
  assert.ok(html.includes("/assets/exo-navwarn-ui.js"));
  assert.ok(html.includes("/assets/exo-ca-alerts.js"));
  assert.ok(html.includes("maximumRenderTimeChange: 1.5"));

  const wave16Files = [
    "assets/exo-navwarn.js",
    "assets/exo-navwarn-ui.js",
    "assets/exo-ca-alerts.js",
    "assets/exo-alerts-ui.js",
    "assets/exo-space-weather.js",
    "functions/api/navwarn.js",
    "functions/api/ca-alerts.js",
  ];
  for (const rel of wave16Files) {
    const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(!/purple|#8b5cf6|#a855f7|#9333ea|#7c3aed/i.test(txt), rel + " must not contain purple");
    assert.ok(!/font-family:[^;]*Inter\b/i.test(txt), rel + " must not use Inter font");
    assert.ok(!/\bstarfield\b|\bstars\b/i.test(txt), rel + " must not reference stars");
  }

  const browserAssets = [
    "assets/exo-navwarn.js",
    "assets/exo-navwarn-ui.js",
    "assets/exo-ca-alerts.js",
    "assets/exo-alerts-ui.js",
    "assets/exo-space-weather.js",
  ];
  for (const rel of browserAssets) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(() => new vm.Script(code, { filename: rel }), rel + " must parse cleanly");
  }
});
