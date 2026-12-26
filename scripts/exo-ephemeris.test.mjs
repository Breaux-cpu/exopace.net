import test from "node:test";
import assert from "node:assert/strict";
import ephem from "../assets/exo-ephemeris.js";
import missionExport from "../assets/exo-mission-export.js";

function toMin(hhmm) {
  assert.ok(hhmm && /^\d{2}:\d{2}$/.test(hhmm), "Expected HH:MM, got " + hhmm);
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function assertWithinMin(actual, expected, tolMin, label) {
  const diff = Math.abs(toMin(actual) - toMin(expected));
  assert.ok(diff <= tolMin, label + ": expected " + expected + " (±" + tolMin + "m), got " + actual + " (diff=" + diff + "m)");
}

test("USNO-matched solar ephemeris across 5 latitudes on Dec 25, 2026", () => {
  // Houston (29.7604, -95.3698, UTC-6): USNO civil 06:48/17:55, sunrise 07:14, sunset 17:29
  const hou = ephem.computeDayEphemeris(29.7604, -95.3698, new Date("2026-12-25T18:00:00Z"), -6);
  assert.equal(hou.sunState, "normal");
  assertWithinMin(hou.civilTwilight.bmntStr, "06:48", 1, "Houston Dec 25 BMNT civil");
  assertWithinMin(hou.sunriseStr, "07:14", 1, "Houston Dec 25 sunrise");
  assertWithinMin(hou.sunsetStr, "17:29", 1, "Houston Dec 25 sunset");
  assertWithinMin(hou.civilTwilight.eentStr, "17:55", 1, "Houston Dec 25 EENT civil");
  assert.equal(hou.nvgWindow.status, "window");

  // Anchorage (61.2181, -149.9003, UTC-9): USNO civil 09:13/16:46, sunrise 10:15, sunset 15:44
  const anc = ephem.computeDayEphemeris(61.2181, -149.9003, new Date("2026-12-25T21:00:00Z"), -9);
  assert.equal(anc.sunState, "normal");
  assertWithinMin(anc.civilTwilight.bmntStr, "09:13", 1, "Anchorage Dec 25 BMNT civil");
  assertWithinMin(anc.sunriseStr, "10:15", 1, "Anchorage Dec 25 sunrise");
  assertWithinMin(anc.sunsetStr, "15:44", 1, "Anchorage Dec 25 sunset");
  assertWithinMin(anc.civilTwilight.eentStr, "16:46", 1, "Anchorage Dec 25 EENT civil");

  // Tromso (69.6492, 18.9553, UTC+1): polar night, civil 09:32/13:56
  const tro = ephem.computeDayEphemeris(69.6492, 18.9553, new Date("2026-12-25T11:00:00Z"), 1);
  assert.equal(tro.sunState, "polar_night");
  assert.equal(tro.sunrise, null);
  assert.equal(tro.sunset, null);
  assertWithinMin(tro.civilTwilight.bmntStr, "09:32", 1, "Tromso Dec 25 BMNT civil");
  assertWithinMin(tro.civilTwilight.eentStr, "13:56", 1, "Tromso Dec 25 EENT civil");

  // Quito (-0.1807, -78.4678, UTC-5): USNO civil 05:47/18:41, sunrise 06:10, sunset 18:18
  const qui = ephem.computeDayEphemeris(-0.1807, -78.4678, new Date("2026-12-25T17:00:00Z"), -5);
  assertWithinMin(qui.civilTwilight.bmntStr, "05:47", 1, "Quito Dec 25 BMNT civil");
  assertWithinMin(qui.sunriseStr, "06:10", 1, "Quito Dec 25 sunrise");
  assertWithinMin(qui.sunsetStr, "18:18", 1, "Quito Dec 25 sunset");
  assertWithinMin(qui.civilTwilight.eentStr, "18:41", 1, "Quito Dec 25 EENT civil");

  // Sydney (-33.8688, 151.2093, UTC+11): USNO civil 05:14/20:36, sunrise 05:43, sunset 20:07
  const syd = ephem.computeDayEphemeris(-33.8688, 151.2093, new Date("2026-12-25T02:00:00Z"), 11);
  assertWithinMin(syd.civilTwilight.bmntStr, "05:14", 1, "Sydney Dec 25 BMNT civil");
  assertWithinMin(syd.sunriseStr, "05:43", 1, "Sydney Dec 25 sunrise");
  assertWithinMin(syd.sunsetStr, "20:07", 1, "Sydney Dec 25 sunset");
  assertWithinMin(syd.civilTwilight.eentStr, "20:36", 1, "Sydney Dec 25 EENT civil");
});

test("USNO-matched June 21, 2026 solstice + polar midnight sun & no-twilight edge cases", () => {
  // Houston Jun 21 (UTC-6 standard): USNO civil 04:54/19:53, sunrise 05:22, sunset 19:25
  const hou = ephem.computeDayEphemeris(29.7604, -95.3698, new Date("2026-06-21T18:00:00Z"), -6);
  assertWithinMin(hou.civilTwilight.bmntStr, "04:54", 1, "Houston Jun 21 BMNT civil");
  assertWithinMin(hou.sunriseStr, "05:22", 1, "Houston Jun 21 sunrise");
  assertWithinMin(hou.sunsetStr, "19:25", 1, "Houston Jun 21 sunset");
  assertWithinMin(hou.civilTwilight.eentStr, "19:53", 1, "Houston Jun 21 EENT civil");

  // Anchorage Jun 21 (UTC-9): sunrise 03:20, sunset 22:43, no civil twilight (sun stays above -6)
  const anc = ephem.computeDayEphemeris(61.2181, -149.9003, new Date("2026-06-21T21:00:00Z"), -9);
  assertWithinMin(anc.sunriseStr, "03:20", 1, "Anchorage Jun 21 sunrise");
  assertWithinMin(anc.sunsetStr, "22:43", 1, "Anchorage Jun 21 sunset");
  assert.equal(anc.civilTwilight.state, "always_above");
  assert.equal(anc.civilTwilight.bmnt, null);
  assert.equal(anc.nvgWindow.status, "no_nvg_dark");

  // Tromso Jun 21: midnight sun
  const tro = ephem.computeDayEphemeris(69.6492, 18.9553, new Date("2026-06-21T11:00:00Z"), 1);
  assert.equal(tro.sunState, "midnight_sun");
  assert.equal(tro.sunrise, null);
});

test("Lunar phase, illumination, approx moonrise/moonset labels, and printable SITREP integration", () => {
  const full = ephem.moonPhase(new Date("2026-12-24T01:28:00Z"));
  assert.ok(full.illumPct >= 99.0, "Expected full moon >= 99%, got " + full.illumPct);
  assert.equal(full.name, "Full Moon");

  const newM = ephem.moonPhase(new Date("2026-12-09T00:52:00Z"));
  assert.ok(newM.illumPct <= 1.0, "Expected new moon <= 1%, got " + newM.illumPct);
  assert.equal(newM.name, "New Moon");

  const hou = ephem.computeDayEphemeris(29.7604, -95.3698, new Date("2026-12-25T18:00:00Z"), -6);
  assert.equal(hou.moon.name, "Waning Gibbous");
  assert.ok(hou.moon.illumPct >= 94 && hou.moon.illumPct <= 97);

  const lines = ephem.formatEphemerisLines(hou);
  assert.equal(lines.length, 4);
  assert.match(lines[1], /BMNT\/EENT \(Civil -6°\)/);
  assert.match(lines[1], /\(Nautical -12°\)/);
  assert.match(lines[2], /~\d{2}:\d{2}/);
  assert.match(lines[2], /\(approx\)/);
  assert.match(lines[3], /NVG Darkness Window/);

  // Printable SITREP includes offline ephemeris lines
  const brief = missionExport.buildPrintBriefing({
    observer: { lat: 29.7604, lon: -95.3698, label: "Houston" },
    now: Date.parse("2026-12-25T18:00:00Z"),
    tzOffsetHours: -6,
  });
  assert.ok(Array.isArray(brief.ephemerisLines) && brief.ephemerisLines.length === 4);
  assert.match(brief.ephemerisLines[1], /BMNT\/EENT/);
});
