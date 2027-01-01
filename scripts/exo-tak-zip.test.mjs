import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const TAK = require("../assets/exo-tak-zip.js");
const root = join(import.meta.dirname, "..");

test("IEEE 802.3 CRC-32 matches standard check value 0xcbf43926", () => {
  assert.equal(TAK.crc32("123456789"), 0xcbf43926);
});

test("ringCentroid computes true centroid and handles antimeridian-crossing rings", () => {
  const box = [[8, 18], [12, 18], [12, 22], [8, 22], [8, 18]];
  const c1 = TAK.ringCentroid(box);
  assert.ok(Math.abs(c1.lon - 10) < 0.01, "expected lon ~10, got " + c1.lon);
  assert.ok(Math.abs(c1.lat - 20) < 0.01, "expected lat ~20, got " + c1.lat);

  const anti = [[179, -18], [-179, -18], [-179, -16], [179, -16], [179, -18]];
  const c2 = TAK.ringCentroid(anti);
  assert.ok(Math.abs(c2.lon) > 179.5, "expected antimeridian lon near +/-180, got " + c2.lon);
  assert.ok(Math.abs(c2.lat - (-17)) < 0.01, "expected lat ~-17, got " + c2.lat);
});

test("buildStoredZip writes valid method-0 UTF-8 ZIP verified by unzip -t", () => {
  const bytes = TAK.buildStoredZip([
    { name: "MANIFEST/manifest.xml", data: '<MissionPackageManifest version="2"/>' },
    { name: "cot/Kīlauea-火山.cot", data: "<event/>" },
  ], new Date("2026-12-26T03:00:00Z"));

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  assert.equal(dv.getUint16(6, true), 0x0800);
  assert.equal(dv.getUint16(8, true), 0);

  const tmp = join(tmpdir(), "exopace-tak-utf8-test.zip");
  writeFileSync(tmp, bytes);
  try {
    const out = execFileSync("unzip", ["-t", tmp], { encoding: "utf8" });
    assert.match(out, /No errors detected/);
  } finally {
    try { unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
});

test("buildTakPackage emits valid MANIFEST/manifest.xml + 12-field CoT v2.0 entries verified by unzip -t", () => {
  const pkg = TAK.buildTakPackage({
    now: Date.parse("2026-12-26T03:00:00Z"),
    observer: { lat: 35.3418, lon: -89.897, callsign: "EXOPACE-GS" },
    target: { kind: "sat", id: "25544", name: "ISS (ZARYA)", lat: 21.5, lon: -45.2, altKm: 420 },
    alerts: [{ id: "gdacs-1", title: "Volcano Alert", lat: 10.4, lon: 123.1, source: "GDACS", severity: "ORANGE" }],
    hazards: [{ id: "eonet-1", title: "Wildfire Alpha", lat: 34.1, lon: -118.4, categoryTitle: "Wildfires" }],
    quakes: [{ id: "us-1", mag: 5.4, place: "Tonga", lat: -20.1, lon: -174.5 }],
    sigmets: [
      { id: "s1", kind: "SIGMET", hazard: "TURB", firId: "KZLA", ring: [[-120, 33], [-116, 33], [-116, 36], [-120, 36]] },
      { id: "i1", kind: "ISIGMET", hazard: "VA", firId: "NFFF", ring: [[179, -18], [-179, -18], [-179, -16], [179, -16]] },
    ],
    volcanoes: [{ vnum: "311120", name: "Great Sitkin", colorCode: "ORANGE", alertLevel: "WATCH", region: "Alaska (AVO)", lat: 52.0765, lon: -176.1109, synopsis: "Slow lava eruption" }],
    launches: [{ id: "f9-15-21", name: "Falcon 9 | Starlink 15-21", rocket: "Falcon 9", padName: "SLC-4E", lat: 34.632, lon: -120.611, net: "2026-12-26T20:00:00Z", statusAbbrev: "Go" }],
  });

  assert.equal(pkg.entries[0], "MANIFEST/manifest.xml");
  assert.equal(pkg.cotCount, 9);
  assert.match(pkg.manifestXml, /<MissionPackageManifest version="2">/);
  assert.match(pkg.manifestXml, /onReceiveImport" value="true"/);
  for (const name of pkg.entries.slice(1)) {
    assert.ok(pkg.manifestXml.includes('zipEntry="' + name + '"'), "manifest missing " + name);
  }

  const tmp = join(tmpdir(), "exopace-tak-pkg-test.zip");
  writeFileSync(tmp, pkg.bytes);
  try {
    const testOut = execFileSync("unzip", ["-t", tmp], { encoding: "utf8" });
    assert.match(testOut, /No errors detected/);

    for (const entry of pkg.entries.slice(1)) {
      const xml = execFileSync("unzip", ["-p", tmp, entry], { encoding: "utf8" });
      for (const attr of ["version=", "uid=", "type=", "how=", "time=", "start=", "stale=", "lat=", "lon=", "hae=", "ce=", "le="]) {
        assert.ok(xml.includes(attr), entry + " missing CoT attribute " + attr);
      }
      assert.doesNotMatch(xml, /type="b-a-o-can"/);
      assert.doesNotMatch(xml, /type="a-u-P"/);
      if (entry.includes("SIGMET-i1")) {
        const m = xml.match(/lon="([^"]+)"/);
        assert.ok(m && Math.abs(Number(m[1])) > 179.5, "VA SIGMET centroid should be near antimeridian, got " + (m && m[1]));
      }
    }
  } finally {
    try { unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
});

test("Mission wires #exo-pill-tak-zip next to #exo-pill-cot with matching accessible name", () => {
  const mission = readFileSync(join(root, "mission/index.html"), "utf8");
  assert.match(mission, /id="exo-pill-tak-zip"[^>]*aria-label="TAK \.ZIP · Download ATAK Data Package">TAK \.ZIP<\/button>/);
  assert.match(mission, /\/assets\/exo-tak-zip\.js/);
});

test("buildTakPackage includes Heavy and Medium smoke plumes and skips Light smoke", () => {
  const pkg = TAK.buildTakPackage({
    smoke: [
      { id: "hms-1", density: "Heavy", satellite: "GOES-WEST", lat: 38.5, lon: -120.2, startAt: "2026-12-25T13:00:00Z", endAt: "2026-12-25T16:00:00Z" },
      { id: "hms-2", density: "Medium", satellite: "GOES-EAST", lat: 35.1, lon: -105.4, startAt: "2026-12-25T14:00:00Z", endAt: "2026-12-25T17:00:00Z" },
      { id: "hms-3", density: "Light", satellite: "GOES-EAST", lat: 30.2, lon: -95.3, startAt: "2026-12-25T15:00:00Z", endAt: "2026-12-25T18:00:00Z" },
    ],
    now: Date.parse("2026-12-26T00:00:00Z"),
  });
  assert.equal(pkg.cotCount, 3); // 1 default observer + 2 Heavy/Medium smoke plumes
  assert.ok(pkg.entries.some(e => e.includes("hms-1")));
  assert.ok(pkg.entries.some(e => e.includes("hms-2")));
  assert.ok(!pkg.entries.some(e => e.includes("hms-3")));
});

test("buildTakPackage includes top Urgent PIREPs (UUA) and skips routine UA", () => {
  const pkg = TAK.buildTakPackage({
    now: Date.parse("2026-12-26T04:00:00Z"),
    observer: { lat: 29.76, lon: -95.36, callsign: "OPS" },
    pireps: [
      { id: "UUA-PWK-0", urgent: true, station: "PWK", altitudeLabel: "SFC", aircraft: "C700", hazard: "LLWS", lat: 42.1143, lon: -87.9015, raw: "PWK UUA /RM LLWS" },
      { id: "UA-LMT-1", urgent: false, station: "LMT", altitudeLabel: "FL380", aircraft: "B738", hazard: "TB LGT", lat: 40.49, lon: -121.61, raw: "LMT UA" },
    ],
  });
  assert.ok(pkg.entries.some(e => e.includes("PIREP-UUA-PWK-0.cot")));
  assert.ok(!pkg.entries.some(e => e.includes("UA-LMT-1")));
});

test("collectLiveState reads real /api/seismic events schema with PAGER/MMI/felt", async () => {
  const prevWin = globalThis.window;
  globalThis.window = {
    EXO_OBSERVER: { lat: 29.76, lon: -95.36, callsign: "EXOPACE-GS" },
    EXO_SEISMIC_DATA: {
      status: "live",
      source: "USGS",
      count: 1,
      events: [{ id: "us-real-1", mag: 5.5, place: "Palu, Indonesia", lat: -0.9, lon: 119.8, pager: "green", mmi: 4.5, felt: 12 }],
    },
    EXO_ALERTS_DATA: { alerts: [] },
    EXO_HAZARDS_DATA: { events: [] },
    EXO_AIRSPACE_DATA: { sigmets: [], isigmets: [], tfrs: [] },
    EXO_VOLCANOES_DATA: { volcanoes: [] },
    EXO_LAUNCHES_DATA: { launches: [] },
    EXO_SMOKE_DATA: { plumes: [] },
    EXO_PIREPS_DATA: { reports: [] },
    EXO_STORMS_DATA: { storms: [], features: [] },
    EXO_MARINE_WARNINGS_DATA: { warnings: [] },
    EXO_VAAC_DATA: { advisories: [] },
    EXO_NAVWARN_DATA: { warnings: [] },
    EXO_CA_ALERTS_DATA: { alerts: [] },
    EXO_TSUNAMI_DATA: { status: "quiet", active: [] },
    EXO_GAIRMET_DATA: { items: [] },
  };
  try {
    const state = await TAK.collectLiveState();
    assert.equal(state.quakes.length, 1);
    assert.equal(state.quakes[0].id, "us-real-1");
    const pkg = TAK.buildTakPackage(state);
    assert.ok(pkg.entries.some((e) => e.includes("EQ-us-real-1")));
  } finally {
    globalThis.window = prevWin;
  }
});

test("buildTakPackage skips unlocated alerts and exports located alerts after them", () => {
  const alerts = [null, undefined, "", "  ", false].map((lat, i) => ({ id: "missing-" + i, title: "Unlocated", lat, lon: lat }));
  alerts.push({ id: "located-zero", title: "Zero coordinates", lat: 0, lon: 0 });
  alerts.push({ id: "located", title: "Located alert", lat: 35.5, lon: -117.8 });
  const pkg = TAK.buildTakPackage({ observer: { lat: 35.34, lon: -89.9 }, alerts });
  assert.deepEqual(pkg.entries.filter(e => e.includes("ALRT")), [
    "cot/EXOPACE-ALRT-located-zero.cot",
    "cot/EXOPACE-ALRT-located.cot"
  ]);
});
