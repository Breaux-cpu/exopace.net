import test from "node:test";
import assert from "node:assert/strict";
import SpaceWeather from "../assets/exo-space-weather.js";
import { onRequest } from "../functions/api/space-weather.js";

const { parseSolarWind, normalize, describe } = SpaceWeather;

function makeWindRows(entries) {
  const header = ["time_tag","speed","density","temperature","bx","by","bz","bt","vx","vy","vz","propagated_time_tag"];
  return [header, ...entries.map(e => [
    e.t, e.speed, e.density ?? 2.1, 85000, 0.5, 1.2, e.bz, e.bt ?? 6.5, -500, 0, 0, e.prop ?? "2026-12-26T04:00:00Z"
  ])];
}

test("parseSolarWind parses propagated 1-hour header-indexed rows and computes arrival lead + QUIET", () => {
  const rows = makeWindRows([
    { t: "2026-12-26T03:05:00Z", speed: 500.1, bz: 0.4, bt: 1.8, prop: "2026-12-26T03:43:00Z" },
    { t: "2026-12-26T03:21:00Z", speed: 502.9, density: 1.15, bz: 0.32, bt: 1.79, prop: "2026-12-26T03:59:31Z" },
  ]);
  const sw = parseSolarWind(rows, Date.parse("2026-12-26T03:26:00Z"));
  assert.ok(sw);
  assert.equal(sw.speed, 502.9);
  assert.equal(sw.density, 1.15);
  assert.equal(sw.bt, 1.79);
  assert.equal(sw.bz, 0.32);
  assert.equal(sw.bzDir, "N");
  assert.equal(sw.arrivalLeadMin, 39);
  assert.equal(sw.stale, false);
  assert.equal(sw.drivingWatch, "QUIET");
});

test("parseSolarWind NEVER triggers driving watch on high speed alone when Bz is northward/weak", () => {
  const rows = makeWindRows([
    { t: "2026-12-26T03:00:00Z", speed: 780, bz: 1.2 },
    { t: "2026-12-26T03:05:00Z", speed: 810, bz: -1.5 },
    { t: "2026-12-26T03:10:00Z", speed: 825, bz: 0.8 },
    { t: "2026-12-26T03:15:00Z", speed: 840, bz: -2.0 },
  ]);
  const sw = parseSolarWind(rows, Date.parse("2026-12-26T03:18:00Z"));
  assert.equal(sw.drivingWatch, "QUIET");
});

test("parseSolarWind triggers MODERATE on sustained Bz <= -5 nT and STRONG on sustained Bz <= -10 nT", () => {
  const modRows = makeWindRows([
    { t: "2026-12-26T03:00:00Z", speed: 460, bz: -5.4 },
    { t: "2026-12-26T03:05:00Z", speed: 470, bz: -6.1 },
    { t: "2026-12-26T03:10:00Z", speed: 465, bz: -5.8 },
    { t: "2026-12-26T03:15:00Z", speed: 480, bz: -6.5 },
  ]);
  const mod = parseSolarWind(modRows, Date.parse("2026-12-26T03:17:00Z"));
  assert.equal(mod.drivingWatch, "MODERATE");
  assert.equal(mod.bzDir, "S");

  const strongRows = makeWindRows([
    { t: "2026-12-26T03:00:00Z", speed: 520, bz: -11.2 },
    { t: "2026-12-26T03:05:00Z", speed: 540, bz: -12.0 },
    { t: "2026-12-26T03:10:00Z", speed: 550, bz: -10.5 },
    { t: "2026-12-26T03:15:00Z", speed: 560, bz: -13.1 },
  ]);
  const strong = parseSolarWind(strongRows, Date.parse("2026-12-26T03:17:00Z"));
  assert.equal(strong.drivingWatch, "STRONG");
});

test("parseSolarWind marks stale > 30 min and handles null cells and missing Z", () => {
  const rows = [
    ["propagated_time_tag", "bz", "speed", "time_tag", "density", "bt"],
    ["2026-12-26 02:39:00", null, null, "2026-12-26 02:00:00", null, null],
    ["2026-12-26 02:40:00", -3.2, 490, "2026-12-26 02:01:00", 2.4, 5.1],
  ];
  const sw = parseSolarWind(rows, Date.parse("2026-12-26T03:15:00Z"));
  assert.ok(sw);
  assert.equal(sw.stale, true);
  assert.equal(sw.bz, -3.2);
  assert.equal(sw.arrivalLeadMin, 39);
});

test("normalize & describe surface DRIVING WATCH and keep Kp/scales live when solar wind fails", async () => {
  const scales = { "0": { DateStamp: "2026-12-26", TimeStamp: "03:00:00", G: { Scale: "0", Text: "none" }, R: { Scale: "0", Text: "none" }, S: { Scale: "0", Text: "none" } } };
  const kp = [{ time_tag: "2026-12-26T03:00:00Z", Kp: "1.67" }];
  const wind = makeWindRows([
    { t: "2026-12-26T03:00:00Z", speed: 510, bz: -6.0 },
    { t: "2026-12-26T03:15:00Z", speed: 515, bz: -6.2 },
  ]);
  const body = normalize(scales, kp, Date.parse("2026-12-26T03:20:00Z"), null, null, wind);
  assert.equal(body.status, "live");
  assert.equal(body.solarWind.drivingWatch, "MODERATE");
  const ui = describe(body, Date.parse("2026-12-26T03:20:00Z"));
  assert.ok(ui.detail.some(d => d.includes("DRIVING WATCH: MODERATE")));

  // Upstream solar-wind failure never breaks /api/space-weather
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("propagated-solar-wind")) return new Response("fail", { status: 503 });
    if (u.includes("noaa-scales")) return new Response(JSON.stringify(scales), { status: 200 });
    if (u.includes("planetary-k-index.json")) return new Response(JSON.stringify(kp), { status: 200 });
    return new Response("[]", { status: 200 });
  };
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/space-weather"), waitUntil() {} });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "live");
    assert.equal(json.solarWind, null);
    assert.equal(json.kp, 1.67);
  } finally {
    globalThis.fetch = origFetch;
  }
});
