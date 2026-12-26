import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import flood from "../assets/exo-flood.js";
import { onRequest } from "../functions/api/flood.js";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

test("buildNwpsBboxUrl uses NOAA NWPS v1 gauges and never deprecated waterservices.usgs.gov", () => {
  const url = flood.buildNwpsBboxUrl(29.7604, -95.3698, 0.6);
  assert.ok(url.startsWith("https://api.water.noaa.gov/nwps/v1/gauges?"));
  assert.ok(url.includes("srid=EPSG_4326"));
  assert.ok(!url.includes("waterservices.usgs.gov"));
});

test("parseNwpsGauges sorts by flood severity then distance, keeps negative tidal values, drops stale", () => {
  const nowMs = Date.parse("2026-12-26T04:00:00Z");
  const sample = {
    gauges: [
      {
        lid: "NEAR1",
        name: "Buffalo Bayou Normal",
        state: { abbreviation: "TX" },
        latitude: 29.761,
        longitude: -95.37,
        status: { observed: { primary: -0.32, primaryUnit: "ft", floodCategory: "no_flooding", validTime: "2026-12-26T03:45:00Z" } },
      },
      {
        lid: "MIN1",
        name: "Brays Bayou Minor",
        state: { abbreviation: "TX" },
        latitude: 29.7,
        longitude: -95.4,
        status: { observed: { primary: 18.2, primaryUnit: "ft", floodCategory: "minor", validTime: "2026-12-26T03:50:00Z" } },
      },
      {
        lid: "MAJ1",
        name: "San Jacinto Major",
        state: { abbreviation: "TX" },
        latitude: 29.9,
        longitude: -95.1,
        status: { observed: { primary: 42.5, primaryUnit: "ft", floodCategory: "major", validTime: "2026-12-26T03:55:00Z" } },
      },
      {
        lid: "STALE1",
        name: "Old Stale Gauge",
        state: { abbreviation: "TX" },
        latitude: 29.76,
        longitude: -95.36,
        status: { observed: { primary: 10.0, primaryUnit: "ft", floodCategory: "major", validTime: "2026-12-20T00:00:00Z" } },
      },
      {
        lid: "SENT1",
        name: "Missing Sentinel",
        state: { abbreviation: "TX" },
        latitude: 29.76,
        longitude: -95.36,
        status: { observed: { primary: -999, primaryUnit: "ft", floodCategory: "no_flooding", validTime: "2026-12-26T03:55:00Z" } },
      },
    ],
  };
  const res = flood.parseNwpsGauges(sample, 29.7604, -95.3698, { nowMs });
  assert.equal(res.totalActive, 3);
  assert.deepEqual(res.gauges.map((g) => g.lid), ["MAJ1", "MIN1", "NEAR1"]);
  assert.equal(res.gauges[2].stage, -0.32);

  const line = flood.formatFloodLine({ status: "ok", count: 3, gauges: res.gauges });
  assert.match(line, /MAJ1 San Jacinto Major · 42.5 ft · MAJOR/);
});

test("/api/flood returns ok with active gauges and none when empty", async () => {
  const nowIso = new Date().toISOString();
  const rOk = await onRequest({
    request: new Request("https://exopace.net/api/flood?lat=29.7604&lon=-95.3698"),
    fetchImpl: async () => new Response(JSON.stringify({
      gauges: [{
        lid: "BBST2",
        name: "Buffalo Bayou at Shepherd Dr",
        state: { abbreviation: "TX" },
        latitude: 29.76,
        longitude: -95.41,
        status: { observed: { primary: 4.45, primaryUnit: "ft", floodCategory: "no_flooding", validTime: nowIso } },
      }],
    }), { status: 200 }),
  });
  assert.equal(rOk.status, 200);
  const jOk = await rOk.json();
  assert.equal(jOk.status, "ok");
  assert.equal(jOk.gauges[0].lid, "BBST2");

  const rNone = await onRequest({
    request: new Request("https://exopace.net/api/flood?lat=51.5074&lon=-0.1278"),
    fetchImpl: async () => new Response(JSON.stringify({ gauges: [] }), { status: 200 }),
  });
  assert.equal(rNone.status, 200);
  assert.equal((await rNone.json()).status, "none");
});

test("Service Worker bumped to exopace-moc-v185, bypasses /api/forecast & /api/flood, and ? help overlay wired", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v185";/);
  assert.match(sw, /\/api\/forecast/);
  assert.match(sw, /\/api\/flood/);

  const html = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  assert.match(html, /id="exo-pill-help"/);
  assert.match(html, /id="exo-help-dialog"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /\/assets\/exo-ephemeris\.js/);
  assert.match(html, /\/assets\/exo-forecast\.js/);
  assert.match(html, /\/assets\/exo-flood\.js/);
  assert.match(html, /\/assets\/exo-shortcuts\.js/);
});
