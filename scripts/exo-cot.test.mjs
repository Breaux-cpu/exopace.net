import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const COT = require("../assets/exo-cot.js");

const NOW = Date.parse("2026-12-26T02:30:00Z");
const REQUIRED_EVENT_ATTRS = ["version", "uid", "type", "how", "time", "start", "stale"];
const REQUIRED_POINT_ATTRS = ["lat", "lon", "hae", "ce", "le"];

function assertAll12Fields(xml) {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'), "missing XML header");
  for (const attr of REQUIRED_EVENT_ATTRS) {
    assert.match(xml, new RegExp('<event[^>]*\\s' + attr + '="[^"]+"'), "missing event@" + attr);
  }
  assert.match(xml, /<event[^>]*\sversion="2\.0"/);
  for (const attr of REQUIRED_POINT_ATTRS) {
    assert.match(xml, new RegExp('<point[^>]*\\s' + attr + '="[^"]+"'), "missing point@" + attr);
  }
  assert.ok(!xml.includes("b-a-o-can"), "must NEVER emit b-a-o-can (Cancel Alert)");
  assert.ok(!xml.includes("a-u-P"), "must NEVER emit unconfirmed a-u-P");
}

test("forObserver emits valid CoT v2.0 with a-f-G-U-C and all 12 required fields", () => {
  const out = COT.forObserver({ lat: 29.7604, lon: -95.3698, mgrs: "15RTN7085094270", now: NOW });
  assert.equal(out.type, "a-f-G-U-C");
  assert.equal(out.filename, "exopace-obs.cot");
  assertAll12Fields(out.xml);
  assert.ok(out.xml.includes('type="a-f-G-U-C"'));
  assert.ok(out.xml.includes('how="h-e"'));
  assert.ok(out.xml.includes('lat="29.760400" lon="-95.369800"'));
  assert.ok(out.xml.includes('ce="9999999.0" le="9999999.0"'));
  assert.ok(out.xml.includes('stale="2026-12-26T02:45:00.000Z"'));
});

test("forSatellite emits b-m-p-s-m spot marker (never a-u-P) with hae in meters", () => {
  const out = COT.forSatellite({ norad: "25544", label: "ISS (ZARYA)", lat: -12.3456, lon: 45.6789, altKm: 420, now: NOW });
  assert.equal(out.type, "b-m-p-s-m");
  assert.equal(out.filename, "exopace-sat-25544.cot");
  assertAll12Fields(out.xml);
  assert.ok(out.xml.includes('type="b-m-p-s-m"'));
  assert.ok(out.xml.includes('hae="420000.0"'));
  assert.ok(out.xml.includes("NORAD 25544 subpoint"));
});

test("forAircraft emits a-u-A unknown air track", () => {
  const out = COT.forAircraft({ hex: "a1b2c3", callsign: "DAL2043", lat: 33.64, lon: -84.42, altM: 10668, now: NOW });
  assert.equal(out.type, "a-u-A");
  assert.equal(out.filename, "exopace-air-a1b2c3.cot");
  assertAll12Fields(out.xml);
  assert.ok(out.xml.includes('type="a-u-A"'));
  assert.ok(out.xml.includes('hae="10668.0"'));
});

test("forSpot emits b-m-p-s-m for hazards, alerts, and quakes (never b-a-o-can) with strict XML escaping", () => {
  const out = COT.forSpot({ kind: "HAZ", id: "EONET_1", title: "Wildfire <North> & 'East'", lat: 34.05, lon: -118.25, remarks: 'Size > 100 "acres"', now: NOW });
  assert.equal(out.type, "b-m-p-s-m");
  assert.equal(out.filename, "exopace-haz-eonet_1.cot");
  assertAll12Fields(out.xml);
  assert.ok(out.xml.includes('callsign="Wildfire &lt;North&gt; &amp; &apos;East&apos;"'));
  assert.ok(out.xml.includes('<remarks>Size &gt; 100 &quot;acres&quot;</remarks>'));
  assert.ok(out.xml.includes('hae="9999999.0" ce="9999999.0" le="9999999.0"'));
});

test("buildEvent strictly rejects forbidden type codes b-a-o-can and a-u-P", () => {
  assert.throws(() => COT.buildEvent({ uid: "X", type: "b-a-o-can", lat: 10, lon: 10, now: NOW }), /Forbidden/);
  assert.throws(() => COT.buildEvent({ uid: "X", type: "a-u-P", lat: 10, lon: 10, now: NOW }), /Forbidden/);
  assert.throws(() => COT.buildEvent({ uid: "X", type: "b-m-p-s-m", lat: 99, lon: 10, now: NOW }), /latitude/);
  assert.throws(() => COT.buildEvent({ uid: "X", type: "b-m-p-s-m", lat: 10, lon: 200, now: NOW }), /longitude/);
});

test("buildFromState prioritizes locked target, then alert/hazard/quake, then observer", () => {
  const sat = COT.buildFromState({
    target: { kind: "satellite", norad: "25544", label: "ISS", lat: 10, lon: 20 },
    hazard: { id: "H1", title: "Fire", lat: 30, lon: 40 },
    now: NOW,
  });
  assert.equal(sat.uid, "EXOPACE-SAT-25544");
  assert.equal(sat.type, "b-m-p-s-m");

  const haz = COT.buildFromState({
    target: null,
    hazard: { id: "H1", title: "Fire", lat: 30, lon: 40 },
    now: NOW,
  });
  assert.equal(haz.uid, "EXOPACE-HAZ-H1");
  assert.equal(haz.type, "b-m-p-s-m");

  const obs = COT.buildFromState({ target: null, now: NOW });
  assert.equal(obs.uid, "EXOPACE-OBS");
  assert.equal(obs.type, "a-f-G-U-C");
  assertAll12Fields(obs.xml);
});

test("Mission wires #exo-pill-cot and /assets/exo-cot.js cleanly", () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const mission = fs.readFileSync(path.join(root, "mission/index.html"), "utf8");
  assert.match(mission, /id="exo-pill-cot"/);
  assert.match(mission, /aria-label="CoT · Download ATAK Cursor on Target XML"/);
  assert.match(mission, /assets\/exo-cot\.js/);
});
