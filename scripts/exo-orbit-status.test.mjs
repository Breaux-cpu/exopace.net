import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const OS = require("../assets/exo-orbit-status.js");

const NOW = Date.parse("2026-12-25T22:50:00.000Z");
const H = 3600;

function headers(map) {
  return new Headers(map);
}

test("fresh scheduled copy reads FRESH with plain source words and both ages", () => {
  const rec = OS.classify({
    group: "stations", ok: true, status: 200,
    headers: headers({
      "x-tle-source": "kv-cron", "x-tle-cache": "HIT",
      "x-tle-fetched-at": "2026-12-25T21:00:57.950Z", "x-tle-age-seconds": "6542",
      "x-tle-newest-epoch": "2026-12-25T05:04:02.343Z",
    }),
  }, NOW);
  assert.equal(rec.level, "fresh");
  assert.equal(rec.sourceWords, "Scheduled cache");
  const line = OS.groupLine(rec);
  assert.match(line, /^Stations · FRESH · Scheduled cache · copy 1 h 49 min old · newest orbit 17 h 45 min old$/);
});

test("source names are plain words", () => {
  assert.equal(OS.sourceWords("kv-cron"), "Scheduled cache");
  assert.equal(OS.sourceWords("edge-cache"), "Edge cache");
  assert.equal(OS.sourceWords("edge-cache-stale"), "Edge cache");
  assert.equal(OS.sourceWords("celestrak"), "Live CelesTrak");
  assert.equal(OS.sourceWords("static-snapshot"), "Bundled snapshot");
  assert.equal(OS.sourceWords("static-fallback"), "Bundled snapshot");
});

test("STALE cache with a back-off error is stale and raises the failing alert", () => {
  const rec = OS.classify({
    group: "visual", ok: true, status: 200,
    headers: headers({
      "x-tle-source": "edge-cache-stale", "x-tle-cache": "STALE",
      "x-tle-fetched-at": "2026-12-24T03:00:00.000Z", "x-tle-age-seconds": String(43 * H + 50 * 60),
      "x-tle-newest-epoch": "2026-12-24T01:00:00.000Z",
      "x-tle-error": "celestrak in back-off after an earlier failure",
    }),
  }, NOW);
  assert.equal(rec.level, "stale");
  assert.equal(rec.sourceWords, "Edge cache");
  const fresh = OS.classify({ group: "stations", ok: true, status: 200, headers: headers({ "x-tle-source": "kv-cron", "x-tle-cache": "HIT", "x-tle-age-seconds": "600" }) }, NOW);
  const out = OS.summarize([fresh, rec, fresh]);
  assert.equal(out.level, "stale");
  assert.match(out.summary, /^STALE · 1 stale, 2 fresh$/);
  assert.match(out.alert, /^Orbit refresh failing — showing the edge cache copy from 43 h 50 min ago\./);
});

test("bundled snapshot fallback is stale even without a copy age", () => {
  const rec = OS.classify({
    group: "weather", ok: true, status: 200,
    headers: headers({ "x-tle-source": "static-snapshot", "x-tle-cache": "FALLBACK", "x-tle-newest-epoch": "2026-12-20T00:00:00.000Z", "x-tle-error": "celestrak HTTP 503" }),
  }, NOW);
  assert.equal(rec.level, "stale");
  assert.equal(rec.copyAgeS, null);
  assert.match(OS.groupLine(rec), /Weather · STALE · Bundled snapshot · bundled snapshot, not a fresh download · copy date not recorded · newest orbit 5 days 22 h old/);
  assert.match(OS.summarize([rec]).alert, /showing the bundled snapshot/);
});

test("a HIT older than 24 h is stale", () => {
  const rec = OS.classify({ group: "stations", ok: true, status: 200, headers: headers({ "x-tle-source": "kv-cron", "x-tle-cache": "HIT", "x-tle-age-seconds": String(25 * H) }) }, NOW);
  assert.equal(rec.level, "stale");
  assert.equal(rec.detail, "copy older than 24 h");
  const edge = OS.classify({ group: "stations", ok: true, status: 200, headers: headers({ "x-tle-source": "kv-cron", "x-tle-cache": "HIT", "x-tle-age-seconds": String(24 * H) }) }, NOW);
  assert.equal(edge.level, "fresh");
});

test("copy age falls back to x-tle-fetched-at when age seconds is missing", () => {
  const rec = OS.classify({ group: "stations", ok: true, status: 200, headers: headers({ "x-tle-source": "celestrak", "x-tle-cache": "MISS", "x-tle-fetched-at": "2026-12-24T20:50:00.000Z" }) }, NOW);
  assert.equal(rec.copyAgeS, 26 * H);
  assert.equal(rec.level, "stale");
});

test("missing status headers are UNKNOWN, not FRESH", () => {
  const rec = OS.classify({ group: "stations", ok: true, status: 200, headers: headers({ "content-type": "text/plain" }) }, NOW);
  assert.equal(rec.level, "unknown");
  const out = OS.summarize([rec]);
  assert.match(out.summary, /^UNKNOWN/);
  assert.match(out.alert, /Orbit status unknown for Stations/);
});

test("network error and HTTP failure are NOT REACHABLE", () => {
  const net = OS.classify({ group: "weather", networkError: true }, NOW);
  assert.equal(net.level, "down");
  assert.equal(OS.groupLine(net), "Weather · NOT REACHABLE · orbit feed did not answer");
  const http = OS.classify({ group: "visual", ok: false, status: 503, headers: headers({}) }, NOW);
  assert.equal(http.level, "down");
  assert.match(OS.groupLine(http), /HTTP 503/);
  const out = OS.summarize([net, http, net]);
  assert.equal(out.level, "down");
  assert.match(out.alert, /Orbit status not reachable for Weather, Visual and Weather/);
});

test("all fresh gives a clean summary and no alert", () => {
  const recs = ["stations", "visual", "weather"].map((g) => OS.classify({ group: g, ok: true, status: 200, headers: headers({ "x-tle-source": "kv-cron", "x-tle-cache": "HIT", "x-tle-age-seconds": "3600" }) }, NOW));
  const out = OS.summarize(recs);
  assert.equal(out.level, "fresh");
  assert.equal(out.summary, "FRESH · all 3 orbit feeds are current");
  assert.equal(out.alert, "");
});

test("durations read plainly", () => {
  assert.equal(OS.duration(20), "under a minute");
  assert.equal(OS.duration(61), "1 min");
  assert.equal(OS.duration(3600 * 2), "2 h");
  assert.equal(OS.duration(86400 * 3), "3 days");
});
