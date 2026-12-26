import test from "node:test";
import assert from "node:assert/strict";
import { parseUsgsOgc, extractUsgsSiteName, onRequest } from "../functions/api/hydro.js";

test("parseUsgsOgc parses OGC GeoJSON, allows negative tidal stage, drops sentinels & stale >6h readings", () => {
  const now = Date.parse("2026-12-26T04:00:00Z");
  const payload = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [-95.4085, 29.7602] },
        properties: {
          monitoring_location_id: "USGS-08074000",
          parameter_code: "00065",
          value: "-0.85",
          time: "2026-12-26T03:15:00+00:00",
        },
      },
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [-95.4085, 29.7602] },
        properties: {
          monitoring_location_id: "USGS-08074000",
          parameter_code: "00060",
          value: "889",
          time: "2026-12-26T03:15:00+00:00",
        },
      },
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [-95.1, 29.5] },
        properties: {
          monitoring_location_id: "USGS-08074001",
          parameter_code: "00065",
          value: "4.2",
          time: "2026-12-25T18:00:00+00:00", // 10h old -> stale
        },
      },
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: [-95.2, 29.6] },
        properties: {
          monitoring_location_id: "USGS-08074002",
          parameter_code: "00065",
          value: "-999999",
          time: "2026-12-26T03:30:00+00:00",
        },
      },
    ],
  };

  const gauges = parseUsgsOgc(payload, "Buffalo Bayou at Houston, TX", now);
  assert.equal(gauges.length, 1);
  assert.equal(gauges[0].site, "08074000");
  assert.equal(gauges[0].name, "Buffalo Bayou at Houston, TX");
  assert.equal(gauges[0].stageFt, -0.85);
  assert.equal(gauges[0].flowCfs, 889);
  assert.equal(gauges[0].lat, 29.7602);
  assert.equal(gauges[0].lon, -95.4085);
});

test("extractUsgsSiteName reads monitoring_location_name", () => {
  assert.equal(
    extractUsgsSiteName({
      features: [{ properties: { monitoring_location_name: "Buffalo Bayou at Houston, TX" } }],
    }),
    "Buffalo Bayou at Houston, TX"
  );
  assert.equal(extractUsgsSiteName(null), null);
});

test("/api/hydro calls USGS OGC API (never waterservices.usgs.gov) and falls back to KV stale", async () => {
  const seenUrls = [];
  const store = new Map();
  const mockKv = {
    async get(k) { return store.has(k) ? JSON.parse(store.get(k)) : null; },
    async put(k, v) { store.set(k, v); },
  };
  const recentIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();

  const res = await onRequest({
    request: new Request("https://exopace.net/api/hydro?site=08074000"),
    env: { TLE_KV: mockKv },
    waitUntil: (p) => p,
    fetchImpl: async (url) => {
      seenUrls.push(url);
      if (url.includes("latest-continuous")) {
        return new Response(JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              geometry: { type: "Point", coordinates: [-95.4085, 29.7602] },
              properties: { monitoring_location_id: "USGS-08074000", parameter_code: "00065", value: "4.49", time: recentIso },
            },
            {
              geometry: { type: "Point", coordinates: [-95.4085, 29.7602] },
              properties: { monitoring_location_id: "USGS-08074000", parameter_code: "00060", value: "889", time: recentIso },
            },
          ],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        type: "FeatureCollection",
        features: [{ properties: { monitoring_location_name: "Buffalo Bayou at Houston, TX" } }],
      }), { status: 200 });
    },
  });

  assert.equal(res.status, 200);
  assert.ok(seenUrls.some((u) => u.includes("api.waterdata.usgs.gov/ogcapi/v0/collections/latest-continuous/items")));
  assert.ok(seenUrls.some((u) => u.includes("api.waterdata.usgs.gov/ogcapi/v0/collections/monitoring-locations/items")));
  assert.ok(seenUrls.every((u) => !u.includes("waterservices.usgs.gov")));

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, "LIVE");
  assert.equal(body.gauges.length, 1);
  assert.equal(body.gauges[0].name, "Buffalo Bayou at Houston, TX");
  assert.equal(body.gauges[0].stageFt, 4.49);
  assert.equal(body.gauges[0].flowCfs, 889);

  // Upstream failure -> kv-stale
  const resStale = await onRequest({
    request: new Request("https://exopace.net/api/hydro?site=08074000"),
    env: { TLE_KV: mockKv },
    fetchImpl: async () => new Response("err", { status: 503 }),
  });
  const staleBody = await resStale.json();
  assert.equal(staleBody.ok, true);
  assert.equal(staleBody.source, "kv-stale");

  // Method not allowed -> 405
  const r405 = await onRequest({
    request: new Request("https://exopace.net/api/hydro?site=08074000", { method: "POST" }),
  });
  assert.equal(r405.status, 405);
});
