import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/space-weather.js";

const require = createRequire(import.meta.url);
const WX = require("../assets/exo-space-weather.js");

const scales = (g, r, s) => ({
  0: { DateStamp: "2026-12-26", TimeStamp: "00:40:00", R: { Scale: String(r), Text: "none" }, S: { Scale: String(s), Text: "none" }, G: { Scale: String(g), Text: "none" } },
  1: { DateStamp: "2026-12-26", TimeStamp: "00:40:00", R: { Scale: null }, S: { Scale: null }, G: { Scale: "0" } },
});
const kpRows = (kp, tag = "2026-12-25T21:00:00") => ([
  { time_tag: "2026-12-25T18:00:00", Kp: 2.33, a_running: 9, station_count: 8 },
  { time_tag: tag, Kp: kp, a_running: 15, station_count: 8 },
]);
const NOW = Date.parse("2026-12-26T00:45:00Z");

test("parses current NOAA scales from key 0 and ignores forecast rows", () => {
  const sc = WX.parseScales(scales(2, 1, 0));
  assert.equal(sc.g, 2);
  assert.equal(sc.r, 1);
  assert.equal(sc.s, 0);
  assert.equal(sc.issuedAt, "2026-12-26T00:40:00.000Z");
  assert.equal(WX.parseScales(null), null);
  assert.equal(WX.parseScales([]), null);
  assert.equal(WX.parseScales({ 0: { G: { Scale: "x" } } }), null);
});

test("parses latest planetary Kp from object rows and legacy array rows", () => {
  assert.deepEqual(WX.parseKp(kpRows(3)), { kp: 3, kpTime: "2026-12-25T21:00:00.000Z" });
  assert.deepEqual(WX.parseKp([["time_tag", "Kp"], ["2026-12-25 21:00:00", "4.33"]]), { kp: 4.33, kpTime: "2026-12-25T21:00:00.000Z" });
  assert.equal(WX.parseKp([]), null);
  assert.equal(WX.parseKp([{ time_tag: "x" }]), null);
  assert.equal(WX.parseKp(kpRows(0)).kp, 0);
});

test("G/R/S classification spans 0 to 5 and Kp maps to G", () => {
  for (let n = 0; n <= 5; n++) assert.equal(WX.parseScales(scales(n, n, n)).g, n);
  assert.equal(WX.parseScales(scales(7, 0, 0)).g, null);
  assert.deepEqual([0, 4.67, 5, 6, 7, 8, 9].map(WX.gFromKp), [0, 0, 1, 2, 3, 4, 5]);
  assert.equal(WX.levelFor(0, 0, 0, 1.7), "QUIET");
  assert.equal(WX.levelFor(0, 0, 0, 4.3), "ACTIVE");
  assert.equal(WX.levelFor(2, 0, 0, 6), "STORM");
  assert.equal(WX.levelFor(0, 1, 0, 2), "STORM");
  assert.equal(WX.levelFor(0, 0, 3, 2), "STORM");
});

test("normalized payload matches the plain-language examples", () => {
  const quiet = WX.normalize(scales(0, 0, 0), kpRows(1.67), NOW);
  assert.equal(quiet.status, "live");
  assert.equal(quiet.source, "NOAA SWPC");
  assert.match(quiet.summary, /^QUIET · Kp 1\.7 · G0\/R0\/S0 — Nominal LEO drag/);
  const active = WX.normalize(scales(0, 0, 0), kpRows(4.33), NOW);
  assert.match(active.summary, /^ACTIVE · Kp 4\.3/);
  const storm = WX.normalize(scales(2, 0, 0), kpRows(6), NOW);
  assert.match(storm.summary, /^STORM · G2 \(Kp 6\.0\) · G2\/R0\/S0 — Elevated LEO drag and polar HF degradation/);
  assert.equal(storm.gScale, 2);
  const radio = WX.normalize(scales(0, 3, 0), kpRows(2), NOW);
  assert.match(radio.impact, /HF radio blackout/);
});

test("partial and unavailable upstreams degrade explicitly", () => {
  const noKp = WX.normalize(scales(1, 0, 0), null, NOW);
  assert.equal(noKp.status, "partial");
  assert.equal(noKp.kp, null);
  assert.equal(noKp.gScale, 1);
  const noScales = WX.normalize(null, kpRows(6.33), NOW);
  assert.equal(noScales.status, "partial");
  assert.equal(noScales.gScale, 2);
  const none = WX.normalize(null, null, NOW);
  assert.equal(none.status, "unavailable");
  assert.match(none.summary, /UNAVAILABLE/);
  const view = WX.describe(none, NOW);
  assert.equal(view.level, "unavailable");
  assert.match(view.line, /try again|Check again/);
  assert.equal(WX.describe(null, NOW).level, "unavailable");
});

test("client description shows Kp, scales, freshness and flags stale readings", () => {
  const live = WX.normalize(scales(0, 0, 0), kpRows(3, "2026-12-25T21:00:00"), NOW);
  const d = WX.describe(live, NOW + 12 * 60 * 1000);
  assert.equal(d.pill, "SWX QUIET · Kp 3.0");
  assert.match(d.line, /updated 12 min ago · NOAA SWPC$/);
  assert.match(d.detail.join(" "), /G0 · Radio blackout R0 · Solar radiation S0/);
  assert.equal(d.stale, false);
  const old = WX.describe(live, NOW + 8 * 3600 * 1000);
  assert.equal(old.stale, true);
  assert.match(old.line, /^STALE/);
  assert.equal(WX.ageWords(30), "just now");
  assert.equal(WX.ageWords(3 * 3600), "3 h ago");
});

function mockFetch(map) {
  return async (url) => {
    const v = map[url];
    if (v === "hang") return new Promise(() => {});
    if (v === "throw") throw new Error("network");
    if (!v) return new Response("nope", { status: 503 });
    return new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  };
}
const S = "https://services.swpc.noaa.gov/products/noaa-scales.json";
const K = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";

test("Pages Function returns normalized live JSON with cache headers, and HEAD has no body", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch({ [S]: scales(0, 0, 0), [K]: kpRows(3) });
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/space-weather"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("cache-control"), /max-age=300/);
    assert.match(res.headers.get("cache-control"), /stale-while-revalidate=600/);
    assert.equal(res.headers.get("x-swpc-source"), "noaa-swpc");
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.equal(body.kp, 3);
    assert.equal(body.gScale, 0);
    assert.equal(body.status, "live");
    const head = await onRequest({ request: new Request("https://exopace.net/api/space-weather", { method: "HEAD" }), waitUntil() {} });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("x-swpc-source"), "noaa-swpc");
    const post = await onRequest({ request: new Request("https://exopace.net/api/space-weather", { method: "POST" }), waitUntil() {} });
    assert.equal(post.status, 405);
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function answers 200 unavailable JSON when NOAA fails, without throwing", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch({ [S]: "throw", [K]: null });
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/space-weather"), waitUntil() {} });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.status, "unavailable");
    assert.equal(body.kp, null);
  } finally {
    globalThis.fetch = real;
  }
});

test("Pages Function serves the edge copy when present", async () => {
  const real = globalThis.fetch;
  const store = new Map();
  globalThis.caches = { default: {
    async match(k) { const v = store.get(k.url); return v ? v.clone() : undefined; },
    async put(k, v) { store.set(k.url, v); },
  } };
  let calls = 0;
  globalThis.fetch = async (url) => { calls++; return mockFetch({ [S]: scales(1, 0, 0), [K]: kpRows(5) })(url); };
  try {
    const waits = [];
    const first = await onRequest({ request: new Request("https://exopace.net/api/space-weather"), waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal((await first.json()).gScale, 1);
    const second = await onRequest({ request: new Request("https://exopace.net/api/space-weather"), waitUntil() {} });
    assert.equal(second.headers.get("x-swpc-source"), "edge-cache");
    assert.equal(calls, 8);
    assert.equal((await second.json()).kp, 5);
  } finally {
    globalThis.fetch = real;
    delete globalThis.caches;
  }
});

test("service worker is v170 and never stores /api/space-weather", async () => {
  const fs = await import("node:fs");
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /exopace-moc-v182/);
  assert.match(sw, /p\.startsWith\("\/api\/space-weather"\)\) return true/);
  for (const page of ["mission/index.html", "system/index.html"]) {
    const html = fs.readFileSync(new URL("../" + page, import.meta.url), "utf8");
    assert.match(html, /exo-space-weather\.js/);
    assert.doesNotMatch(html, /font-family:[^;]*Inter|purple/i);
  }
});

test("GOES X-ray flare parser extracts class, max, time, and severity tiers", () => {
  assert.equal(WX.flareTier("A9.9"), "QUIET");
  assert.equal(WX.flareTier("B5.1"), "QUIET");
  assert.equal(WX.flareTier("C2.4"), "MINOR");
  assert.equal(WX.flareTier("M1.8"), "MODERATE");
  assert.equal(WX.flareTier("X4.2"), "SEVERE");
  assert.equal(WX.flareTier("invalid"), null);

  const fl = WX.parseFlare([{
    time_tag: "2026-12-26T02:52:00Z",
    current_class: "B5.1",
    max_class: "B7.2",
    max_time: "2026-12-25T21:39:00Z",
  }]);
  assert.equal(fl.currentClass, "B5.1");
  assert.equal(fl.maxClass, "B7.2");
  assert.equal(fl.maxTime, "2026-12-25T21:39:00.000Z");
  assert.equal(fl.severity, "QUIET");
});

test("3-day planetary Kp forecast extracts 72h predicted/estimated peak and derives G-scale", () => {
  const now = Date.parse("2026-12-26T03:00:00Z");
  const rows = [
    { time_tag: "2026-12-24T00:00:00", kp: 6.0, observed: "observed", noaa_scale: "G2" },
    { time_tag: "2026-12-26T00:00:00", kp: 4.0, observed: "estimated", noaa_scale: null },
    { time_tag: "2026-12-27T06:00:00", kp: 5.33, observed: "predicted", noaa_scale: null },
    { time_tag: "2026-12-28T18:00:00", kp: 3.67, observed: "predicted", noaa_scale: null },
    { time_tag: "2026-12-30T12:00:00", kp: 8.0, observed: "predicted", noaa_scale: "G4" },
  ];
  const fc = WX.parseKpForecast(rows, now);
  assert.equal(fc.forecastPeakKp, 5.33);
  assert.equal(fc.forecastPeakTime, "2026-12-27T06:00:00.000Z");
  assert.equal(fc.forecastPeakG, "G1");
  assert.equal(fc.rows, 3);
});

test("normalize and describe include GOES X-ray flare and 72h Kp forecast in Mission detail and System line", () => {
  const now = Date.parse("2026-12-26T03:00:00Z");
  const norm = WX.normalize(
    scales(0, 0, 0),
    kpRows(3.0),
    now,
    [{ time_tag: "2026-12-26T02:52:00Z", current_class: "B5.1", max_class: "B7.2", max_time: "2026-12-25T21:39:00Z" }],
    [
      { time_tag: "2026-12-26T06:00:00", kp: 4.0, observed: "estimated", noaa_scale: null },
      { time_tag: "2026-12-27T00:00:00", kp: 3.67, observed: "predicted", noaa_scale: null },
    ]
  );
  assert.equal(norm.status, "live");
  assert.equal(norm.flare.currentClass, "B5.1");
  assert.equal(norm.forecast.forecastPeakKp, 4.0);
  assert.equal(norm.forecast.forecastPeakG, "G0");
  const view = WX.describe(norm, now);
  assert.ok(view.detail.some((d) => d.includes("GOES X-Ray: B5.1 (24h max B7.2)")));
  assert.ok(view.detail.some((d) => d.includes("72h Forecast: Peak Kp 4.0 (G0)")));
  assert.ok(view.line.includes("GOES X-Ray: B5.1 (24h max B7.2)"));
  assert.ok(view.line.includes("72h Forecast: Peak Kp 4.0 (G0)"));
});
