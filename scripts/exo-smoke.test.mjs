import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Smoke from "../assets/exo-smoke.js";
import { onRequest } from "../functions/api/smoke.js";

const { parseHmsTimestamp, ringCentroid, normalize, colorHex, describe } = Smoke;

test("parseHmsTimestamp converts YYYYDDD HHMM cleanly including leap years", () => {
  assert.equal(parseHmsTimestamp("2026359 1300"), "2026-12-25T13:00:00.000Z");
  assert.equal(parseHmsTimestamp("2026360 0000"), "2026-12-26T00:00:00.000Z");
  assert.equal(parseHmsTimestamp("2024060 0630"), "2024-02-29T06:30:00.000Z");
  assert.equal(parseHmsTimestamp("invalid"), null);
});

test("ringCentroid is antimeridian-safe using circular mean longitude", () => {
  const ring = [[179.0, 50.0], [-179.0, 50.0], [-179.0, 52.0], [179.0, 52.0], [179.0, 50.0]];
  const c = ringCentroid(ring);
  assert.ok(c);
  assert.equal(c.lat, 51);
  assert.ok(Math.abs(Math.abs(c.lon) - 180) < 0.01, "expected centroid near +-180, got " + c.lon);
});

test("normalize sorts Heavy -> Medium -> Light and uses zero-purple palette", () => {
  const geo = {
    type: "FeatureCollection",
    features: [
      { properties: { FID: 1, Satellite: "GOES-EAST", Start: "2026359 1300", End_: "2026359 1600", Density: "Light" }, geometry: { type: "Polygon", coordinates: [[[-100, 30], [-99, 30], [-99, 31], [-100, 31], [-100, 30]]] } },
      { properties: { FID: 2, Satellite: "GOES-WEST", Start: "2026359 1400", End_: "2026359 1800", Density: "Heavy" }, geometry: { type: "Polygon", coordinates: [[[-120, 38], [-119, 38], [-119, 39], [-120, 39], [-120, 38]]] } },
      { properties: { FID: 3, Satellite: "GOES-EAST", Start: "2026359 1500", End_: "2026359 1700", Density: "Medium" }, geometry: { type: "Polygon", coordinates: [[[-105, 35], [-104, 35], [-104, 36], [-105, 36], [-105, 35]]] } },
    ],
  };
  const out = normalize(geo, Date.parse("2026-12-26T00:00:00Z"));
  assert.equal(out.status, "ok");
  assert.deepEqual(out.plumes.map(p => p.density), ["Heavy", "Medium", "Light"]);
  assert.deepEqual(out.counts, { heavy: 1, medium: 1, light: 1, total: 3 });
  assert.equal(colorHex("Heavy"), "#EF4444");
  assert.equal(colorHex("Medium"), "#F97316");
  assert.equal(colorHex("Light"), "#94A3B8");
  const ui = describe(out);
  assert.equal(ui.pill, "SMK 3");
  assert.equal(ui.level, "heavy");
});

test("/api/smoke serves live GeoJSON and falls back to TLE_KV stale on upstream failure", async () => {
  const sampleGeo = {
    type: "FeatureCollection",
    features: [
      { properties: { FID: 10, Satellite: "GOES-EAST", Start: "2026359 1300", End_: "2026359 1600", Density: "Medium" }, geometry: { type: "Polygon", coordinates: [[[-95, 29], [-94, 29], [-94, 30], [-95, 30], [-95, 29]]] } },
    ],
  };
  const kvStore = new Map();
  const kv = {
    async get(k, type) { const v = kvStore.get(k); return v ? (type === "json" ? JSON.parse(v) : v) : null; },
    async put(k, v) { kvStore.set(k, v); },
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(sampleGeo), { status: 200 });
  try {
    const waits = [];
    const res1 = await onRequest({ request: new Request("https://exopace.net/api/smoke"), env: { TLE_KV: kv }, waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-smoke-source"), "live");
    const j1 = await res1.json();
    assert.equal(j1.counts.medium, 1);

    globalThis.fetch = async () => new Response("err", { status: 502 });
    const res2 = await onRequest({ request: new Request("https://exopace.net/api/smoke"), env: { TLE_KV: kv }, waitUntil() {} });
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get("x-smoke-source"), "kv-stale");
    const j2 = await res2.json();
    assert.equal(j2.stale, true);
    assert.equal(j2.counts.medium, 1);
  } finally {
    globalThis.fetch = origFetch;
  }

  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v177";/);
  assert.ok(sw.includes("/api/smoke"));
});
