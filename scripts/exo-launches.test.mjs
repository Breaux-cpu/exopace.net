import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { handleLaunches, _resetMemCacheForTest } from "../functions/api/launches.js";

const require = createRequire(import.meta.url);
const L = require("../assets/exo-launches.js");
const root = join(import.meta.dirname, "..");

const SAMPLE_LL2 = {
  count: 3,
  results: [
    {
      id: "l-month",
      name: "Soyuz 2.1b | Glonass-K2",
      status: { id: 2, name: "To Be Determined", abbrev: "TBD" },
      net: "2026-12-31T00:00:00Z",
      net_precision: { id: 7, name: "Month", abbrev: "M" },
      webcast_live: false,
      launch_service_provider: { name: "Roscosmos" },
      rocket: { configuration: { name: "Soyuz 2.1b" } },
      mission: { name: "Glonass-K2", orbit: { abbrev: "MEO" } },
      pad: { name: "Unknown Pad", latitude: "62.92883", longitude: "40.457098", location: { name: "Plesetsk, RU" } },
    },
    {
      id: "l-sec",
      name: "Falcon 9 Block 5 | Starlink 15-21",
      status: { id: 1, name: "Go for Launch", abbrev: "Go" },
      net: "2026-12-26T20:00:00Z",
      net_precision: { id: 0, name: "Second", abbrev: "SEC" },
      webcast_live: true,
      launch_service_provider: { name: "SpaceX" },
      rocket: { configuration: { name: "Falcon 9" } },
      mission: { name: "Starlink 15-21", orbit: { abbrev: "LEO" } },
      pad: { name: "SLC-4E", latitude: 34.632, longitude: -120.611, location: { name: "Vandenberg SFB, CA, USA" } },
    },
    {
      id: "l-day",
      name: "Electron | BlackSky",
      status: { id: 8, name: "To Be Confirmed", abbrev: "TBC" },
      net: "2026-12-28T00:00:00Z",
      net_precision: { id: 5, name: "Day", abbrev: "DAY" },
      webcast_live: false,
      launch_service_provider: { name: "Rocket Lab" },
      rocket: { configuration: { name: "Electron" } },
      mission: { name: "BlackSky", orbit: { abbrev: "LEO" } },
      pad: { name: "LC-1A", latitude: -39.26088, longitude: 177.86583, location: { name: "Mahia, NZ" } },
    },
  ],
};

test("normalize extracts compact fields and sorts chronologically by NET", () => {
  const now = Date.parse("2026-12-26T00:00:00Z");
  const out = L.normalize(SAMPLE_LL2, now);
  assert.equal(out.status, "live");
  assert.equal(out.stale, false);
  assert.equal(out.count, 3);
  assert.deepEqual(out.launches.map((x) => x.id), ["l-sec", "l-day", "l-month"]);
  assert.equal(out.launches[0].provider, "SpaceX");
  assert.equal(out.launches[0].rocket, "Falcon 9");
  assert.equal(out.launches[0].orbit, "LEO");
  assert.equal(out.launches[0].padName, "SLC-4E");
  assert.equal(out.launches[0].lat, 34.632);
  assert.equal(out.launches[0].lon, -120.611);
  assert.equal(out.launches[0].netPrecision, "SEC");
  assert.equal(out.launches[0].webcastLive, true);
  assert.equal(out.launches[2].netPrecision, "MONTH");
});

test("precision-aware countdown never fakes HH:MM for DAY, MONTH, or TBD", () => {
  const now = Date.parse("2026-12-26T03:00:00Z");
  assert.equal(
    L.formatCountdown({ net: "2026-12-26T20:00:00Z", netPrecision: "SEC", statusAbbrev: "Go" }, now),
    "T-17h 00m"
  );
  assert.equal(
    L.formatCountdown({ net: "2026-12-27T05:30:00Z", netPrecision: "MIN", statusAbbrev: "Go" }, now),
    "T-1d 02h 30m"
  );
  assert.equal(
    L.formatCountdown({ net: "2026-12-26T11:40:00Z", netPrecision: "HR", statusAbbrev: "Go" }, now),
    "T-8h 40m"
  );
  const dayStr = L.formatCountdown({ net: "2026-12-28T00:00:00Z", netPrecision: "DAY", statusAbbrev: "TBC" }, now);
  assert.equal(dayStr, "NET DEC 28 · DAY");
  assert.doesNotMatch(dayStr, /^T-/);

  const monthStr = L.formatCountdown({ net: "2026-12-31T00:00:00Z", netPrecision: "M", statusAbbrev: "TBD" }, now);
  assert.equal(monthStr, "NET DEC 2026 · MONTH");
  assert.doesNotMatch(monthStr, /^T-/);

  const tbdStr = L.formatCountdown({ net: "2026-12-31T00:00:00Z", netPrecision: "TBD", statusAbbrev: "TBD" }, now);
  assert.equal(tbdStr, "NET DEC 31 · TBD");
  assert.doesNotMatch(tbdStr, /^T-/);
});

test("/api/launches caches 45m, persists to TLE_KV, and serves stale snapshot on HTTP 429", async () => {
  _resetMemCacheForTest();
  const edge = new Map();
  const kvStore = new Map();
  const cache = {
    async match(req) { return edge.get(req.url) ? edge.get(req.url).clone() : undefined; },
    async put(req, res) { edge.set(req.url, res.clone()); },
  };
  const kv = {
    async get(k, type) {
      const v = kvStore.get(k);
      if (!v) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
    async put(k, v) { kvStore.set(k, v); },
  };

  let fetchCalls = 0;
  const okFetch = async (url, init) => {
    fetchCalls++;
    assert.match(url, /ll\.thespacedevs\.com\/2\.3\.0\/launches\/upcoming\/\?limit=10/);
    assert.match(init.headers["user-agent"], /EXOpace\/1\.0/);
    return new Response(JSON.stringify(SAMPLE_LL2), { status: 200, headers: { "content-type": "application/json" } });
  };

  const res1 = await handleLaunches(
    { request: new Request("https://exopace.net/api/launches"), env: { TLE_KV: kv } },
    { fetch: okFetch, cache, now: () => Date.parse("2026-12-26T00:00:00Z") }
  );
  assert.equal(res1.status, 200);
  assert.match(res1.headers.get("cache-control"), /max-age=2700/);
  assert.match(res1.headers.get("cache-control"), /s-maxage=2700/);
  assert.equal(res1.headers.get("x-exo-launches"), "live");
  assert.equal(kvStore.has("launches:v1:latest"), true);

  const res2 = await handleLaunches(
    { request: new Request("https://exopace.net/api/launches"), env: { TLE_KV: kv } },
    { fetch: okFetch, cache, now: () => Date.parse("2026-12-26T00:10:00Z") }
  );
  assert.equal(fetchCalls, 1);
  assert.equal(res2.headers.get("x-exo-launches"), "cache");

  edge.clear();
  _resetMemCacheForTest();
  const rateLimitedFetch = async () => new Response("Too Many Requests", { status: 429 });
  const res3 = await handleLaunches(
    { request: new Request("https://exopace.net/api/launches"), env: { TLE_KV: kv } },
    { fetch: rateLimitedFetch, cache, now: () => Date.parse("2026-12-26T01:00:00Z") }
  );
  assert.equal(res3.status, 200);
  assert.equal(res3.headers.get("x-exo-launches"), "stale");
  const body3 = await res3.json();
  assert.equal(body3.stale, true);
  assert.equal(body3.status, "stale");
  assert.equal(body3.count, 3);
});

test("Mission and Service Worker wire LNCH cleanly and bump cache to exopace-moc-v178", () => {
  const mission = readFileSync(join(root, "mission/index.html"), "utf8");
  const sw = readFileSync(join(root, "sw.js"), "utf8");
  assert.match(mission, /id="exo-lnch"/);
  assert.match(mission, /id="exo-lnch-panel"/);
  assert.match(mission, /\/assets\/exo-launches\.js/);
  assert.match(mission, /\/assets\/exo-launches-ui\.js/);
  assert.match(sw, /const CACHE = "exopace-moc-v178";/);
});

test("/api/launches falls back to lldev mirror on cold-start HTTP 429 when cache and KV are empty", async () => {
  _resetMemCacheForTest();
  const edge = new Map();
  const cache = {
    async match(req) { return edge.get(req.url) ? edge.get(req.url).clone() : undefined; },
    async put(req, res) { edge.set(req.url, res.clone()); },
  };
  const mirrorFetch = async (url) => {
    if (url.includes("ll.thespacedevs.com")) return new Response("Too Many Requests", { status: 429 });
    assert.match(url, /lldev\.thespacedevs\.com\/2\.3\.0\/launches\/upcoming\/\?limit=10/);
    return new Response(JSON.stringify(SAMPLE_LL2), { status: 200, headers: { "content-type": "application/json" } });
  };
  const res = await handleLaunches(
    { request: new Request("https://exopace.net/api/launches"), env: {} },
    { fetch: mirrorFetch, cache, now: () => Date.parse("2026-12-26T02:00:00Z") }
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-exo-launches"), "mirror");
  assert.match(res.headers.get("cache-control"), /max-age=2700/);
  const body = await res.json();
  assert.equal(body.count, 3);
  assert.equal(body.mirror, true);
});
