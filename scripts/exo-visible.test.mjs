import test from "node:test";
import assert from "node:assert/strict";
import * as V from "../assets/exo-visible.js";

// Fixture: the Celestrak ISS TLE shipped on Dec 4, 2026 (epoch 26338.55). Expected passes were
// cross-checked against Heavens-Above for 35.3418 N, 89.897 W: Dec 10 05:47:25–05:52:20 CST, max 19°, S to E.
const ISS = { name: "ISS (ZARYA)", norad: "25544", l1: "1 25544U 98067A   26338.55351771  .00007806  00000+0  14599-3 0  9997", l2: "2 25544  51.6304 176.9557 0007358  94.4444 265.7385 15.49715844598166" };
const GS = { lat: 35.3418, lon: -89.897, heightKm: 0.09 };

test("sun is up at local noon and down at midnight", () => {
  assert.ok(V.sunElevation(new Date("2026-12-05T18:00:00Z"), GS) > 25);
  assert.ok(V.sunElevation(new Date("2026-12-05T06:00:00Z"), GS) < -60);
});

test("visible ISS passes match an independent predictor", () => {
  const ps = V.visiblePasses(ISS, GS, Date.parse("2026-12-05T04:30:00Z"), 7);
  const dec10 = ps.find((p) => new Date(p.start).toISOString().startsWith("2026-12-10T11:4"));
  assert.ok(dec10, "Dec 10 morning pass found");
  assert.ok(Math.abs(dec10.start - Date.parse("2026-12-10T11:47:25Z")) <= 40000);
  assert.ok(Math.abs(dec10.maxEl - 19) <= 1.5);
  assert.equal(V.compass(dec10.startAz) + V.compass(dec10.endAz), "SE");
  ps.forEach((p) => assert.ok(V.sunElevation(new Date(p.start), GS) <= V.SUN_MAX));
});

test("calendar file is valid RFC 5545 with a reminder", () => {
  const ics = V.buildIcs([{ start: Date.parse("2026-12-10T11:47:40Z"), end: Date.parse("2026-12-10T11:52:20Z"), startAz: 180, startEl: 11, maxEl: 19, maxAz: 135, endAz: 90, endEl: 10 }],
    { name: "ISS (ZARYA)", norad: "25544", place: "EXOpace GS, Millington, TN", lat: 35.3418, lon: -89.897, source: "Celestrak TLE.", now: Date.parse("2026-12-05T04:00:00Z") });
  assert.match(ics, /^BEGIN:VCALENDAR\r\nVERSION:2.0\r\n/);
  assert.match(ics, /DTSTART:20261210T114740Z\r\n/);
  assert.match(ics, /TRIGGER:-PT10M/);
  assert.match(ics, /UID:25544-20261210T114740Z@exopace.net/);
  assert.ok(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75));
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
});
