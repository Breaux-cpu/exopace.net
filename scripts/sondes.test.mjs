import test from "node:test";
import assert from "node:assert/strict";
import { trimSondes } from "../functions/api/weather/sondes.js";

test("trimSondes keeps fresh balloons and drops receiver details", () => {
  const now = Date.parse("2026-12-13T14:00:00Z");
  const out = trimSondes({
    A1: { lat: 38.3, lon: -97.4, alt: 622.7, vel_v: -3.1, vel_h: 4.3, temp: 1.7, humidity: 49.7, datetime: "2026-12-13T13:54:30Z", subtype: "RS41-NG", manufacturer: "Vaisala", uploader_callsign: "N0XXX", uploader_position: "38,-98" },
    OLD: { lat: 1, lon: 1, datetime: "2026-12-13T11:00:00Z" },
    BAD: { lat: "x", lon: 2, datetime: "2026-12-13T13:59:00Z" },
  }, now);
  assert.equal(out.length, 1);
  assert.equal(out[0].serial, "A1");
  assert.equal(out[0].type, "RS41-NG");
  assert.ok(!("uploader_callsign" in out[0]) && !JSON.stringify(out).includes("N0XXX"));
});

test("trimSondes handles empty input", () => {
  assert.deepEqual(trimSondes({}, Date.now()), []);
  assert.deepEqual(trimSondes(null, Date.now()), []);
});
