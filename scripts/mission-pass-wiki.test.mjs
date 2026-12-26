import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as V from "../assets/exo-visible.js";

const require = createRequire(import.meta.url);
const OS = require("../assets/exo-orbit-status.js");
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const GS = { lat: 35.3418, lon: -89.897, heightKm: 0.09 };

const ISS_TLE = {
  name: "ISS (ZARYA)",
  norad: "25544",
  l1: "1 25544U 98067A   26338.55351771  .00007806  00000+0  14599-3 0  9997",
  l2: "2 25544  51.6304 176.9557 0007358  94.4444 265.7385 15.49715844598166",
};

// Realistic 6-digit NORAD GP JSON (OMM) fixture for Crew Dragon 13 (100882)
const CREW_DRAGON_13_OMM = {
  OBJECT_NAME: "CREW DRAGON 13",
  OBJECT_ID: "2026-082A",
  EPOCH: "2026-12-25T12:00:00.000000",
  MEAN_MOTION: 15.49812345,
  ECCENTRICITY: 0.00062,
  INCLINATION: 51.6412,
  RA_OF_ASC_NODE: 182.451,
  ARG_OF_PERICENTER: 91.2,
  MEAN_ANOMALY: 268.9,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: "U",
  NORAD_CAT_ID: 100882,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 120,
  BSTAR: 0.000145,
  MEAN_MOTION_DOT: 0.00008,
  MEAN_MOTION_DDOT: 0,
};

test("nextPass computes an accurate, fast (<20ms) overhead pass for 5-digit ISS TLE", () => {
  const start = Date.parse("2026-12-05T04:30:00Z");
  const t0 = performance.now();
  const p = V.nextPass(ISS_TLE, GS, start, { horizonHours: 24, minEl: 10 });
  const elapsedMs = performance.now() - t0;
  assert.ok(p, "ISS has an overhead pass within 24 h");
  assert.ok(p.start >= start && p.end > p.start, "valid AOS/LOS window");
  assert.ok(p.maxEl >= 10 && p.maxEl <= 90, "valid max elevation");
  assert.ok(p.durationSec >= 30 && p.durationSec <= 900, "realistic LEO pass duration");
  assert.ok(p.startDir && p.endDir && p.maxDir, "compass directions populated");
  assert.ok(elapsedMs < 20, "fast non-blocking scan: " + elapsedMs.toFixed(2) + " ms");
});

test("nextPass and visiblePasses work for 6-digit NORAD GP JSON OMM (Crew Dragon 13, 100882)", () => {
  const start = Date.parse("2026-12-25T18:00:00Z");
  const row = { name: "CREW DRAGON 13", norad: "100882", omm: CREW_DRAGON_13_OMM };
  const t0 = performance.now();
  const p = V.nextPass(row, GS, start, { horizonHours: 48, minEl: 10 });
  const elapsedMs = performance.now() - t0;
  assert.ok(p, "Crew Dragon 13 has an overhead pass within 48 h");
  assert.ok(p.maxEl >= 10 && p.maxEl <= 90);
  assert.ok(p.durationSec > 0);
  assert.ok(elapsedMs < 20, "6-digit GP JSON pass scan <20ms: " + elapsedMs.toFixed(2) + " ms");

  // Also test passing a pre-built satrec (as Mission dossier does via window.EXOPACE_LOCKED_SAT.rec)
  const satrec = V.toSatrec(row);
  assert.ok(satrec);
  const pFromSatrec = V.nextPass({ satrec }, GS, start, { horizonHours: 48, minEl: 10 });
  assert.equal(pFromSatrec.start, p.start);
  assert.equal(Math.round(pFromSatrec.maxEl), Math.round(p.maxEl));

  // Mid-pass detection (inProgress === true)
  const mid = Math.floor((p.start + p.end) / 2);
  const pNow = V.nextPass(row, GS, mid, { horizonHours: 24, minEl: 10 });
  assert.ok(pNow && pNow.inProgress === true, "detects overhead pass already in progress");

  // visiblePasses accepts 6-digit GP JSON OMM cleanly
  const vis = V.visiblePasses(row, GS, start, 7);
  assert.ok(Array.isArray(vis), "visiblePasses returns array for 6-digit GP JSON OMM");
});

test("formatCountdown and parseObserverCoords handle tactical display & validation", () => {
  assert.equal(V.formatCountdown(45_000), "45s");
  assert.equal(V.formatCountdown((14 * 60 + 5) * 1000), "14m 05s");
  assert.equal(V.formatCountdown((3 * 3600 + 4 * 60 + 9) * 1000), "3h 04m 09s");
  assert.equal(V.formatCountdown((26 * 3600 + 12 * 60) * 1000), "1d 02h 12m");

  const ok = V.parseObserverCoords("35.15, -90.05");
  assert.deepEqual(ok, { lat: 35.15, lon: -90.05, heightKm: 0, place: "35.15, -90.05" });
  assert.equal(V.parseObserverCoords("95, 0"), null);
  assert.equal(V.parseObserverCoords("35, 190"), null);
  assert.equal(V.parseObserverCoords("not-coords"), null);
});

test("/system/ orbit status reads GP JSON (?format=json) headers including object count", () => {
  const sysHtml = readFileSync(join(ROOT, "system/index.html"), "utf8");
  assert.ok(sysHtml.includes('"/api/tle/" + group + "?format=json"'), "system/index.html requests GP JSON ?format=json");

  const NOW = Date.parse("2026-12-25T23:00:00.000Z");
  const mk = (group, count) => OS.classify({
    group, ok: true, status: 200,
    headers: new Headers({
      "x-tle-format": "omm-json",
      "x-tle-source": "kv-cron",
      "x-tle-cache": "HIT",
      "x-tle-count": String(count),
      "x-tle-age-seconds": "1200",
      "x-tle-newest-epoch": "2026-12-25T18:00:00.000Z",
    }),
  }, NOW);
  const recs = [mk("stations", 47), mk("visual", 160), mk("weather", 39)];
  assert.equal(recs[0].count, 47);
  assert.equal(recs[0].format, "omm-json");
  assert.match(OS.groupLine(recs[0]), /Stations · FRESH · Scheduled cache · 47 objects · copy 20 mins? old/);
  const sum = OS.summarize(recs);
  assert.equal(sum.level, "fresh");
  assert.equal(sum.summary, "FRESH · 246 objects (GP JSON) · all 3 orbit feeds are current");
});

test("Mission Wikipedia resolver maps 6-digit spacecraft directly and avoids 404 summary probes on unmapped names", () => {
  const bundle = readFileSync(join(ROOT, "assets/index-B5yAHF7-.js"), "utf8");
  // Extract satKnown, satHeuristic, satTitles from the bundle lines
  const lines = bundle.split("\n");
  const satKnownLine = lines.find((l) => l.startsWith("const satKnown="));
  const satHeuristicLine = lines.find((l) => l.startsWith("function satHeuristic("));
  const satTitlesLine = lines.find((l) => l.startsWith("function satTitles("));
  assert.ok(satKnownLine && satHeuristicLine && satTitlesLine, "Wikipedia helpers found in bundle");

  const fn = new Function(satKnownLine + "\n" + satHeuristicLine + "\n" + satTitlesLine + "\nreturn { satHeuristic, satTitles };");
  const { satTitles } = fn();

  assert.deepEqual(satTitles({ norad: "100882", name: "CREW DRAGON 13" }).direct, ["SpaceX_Dragon_2"]);
  assert.deepEqual(satTitles({ norad: "101527", name: "CYGNUS NG-25" }).direct, ["Cygnus_(spacecraft)"]);
  assert.deepEqual(satTitles({ norad: "100057", name: "SOYUZ MS-29" }).direct, ["Soyuz_(spacecraft)"]);
  assert.deepEqual(satTitles({ norad: "100712", name: "PROGRESS MS-35" }).direct, ["Progress_(spacecraft)"]);
  assert.deepEqual(satTitles({ norad: "101512", name: "SHENZHOU-24" }).direct, ["Shenzhou_(spacecraft)"]);
  assert.deepEqual(satTitles({ norad: "100530", name: "MTG-I2" }).direct, ["Meteosat_Third_Generation"]);
  assert.deepEqual(satTitles({ norad: "100657", name: "CZ-4B R/B" }).direct, ["Long_March_(rocket_family)"]);

  // Unmapped spacecraft must NOT put raw name into direct[] (which would 404 on /page/summary/<raw>)
  const unmapped = satTitles({ norad: "999999", name: "MYSTERY SAT 99" });
  assert.deepEqual(unmapped.direct, []);
  assert.equal(unmapped.query, "MYSTERY SAT 99");
});
