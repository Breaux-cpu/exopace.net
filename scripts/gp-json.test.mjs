import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import {
  parseGpJson,
  validateGpJson,
  newestGpEpochMs,
  gpEpochMs,
} from "../functions/_lib/tle.js";
import { handle, KV_MAX_AGE_SECONDS } from "../functions/api/tle/[group].js";
import { loadCatalog, findSatellite, parseGpCatalog } from "../functions/v1/_lib/catalog.js";
import { epochAgeDays, catalogNote, validWatch } from "../assets/exo-watch.js";
import { json2satrec } from "../assets/satellite/io.js";
import * as sat5 from "../assets/sat-CIpmmEb5.js";

const require = createRequire(import.meta.url);
const EXO_TLE = require("../assets/exo-tle.js");

const SAMPLE_STATIONS = [
  {
    OBJECT_NAME: "ISS (ZARYA)",
    OBJECT_ID: "1998-067A",
    EPOCH: "2026-12-25T16:51:43.133184",
    MEAN_MOTION: 15.4999616,
    ECCENTRICITY: 0.0006647,
    INCLINATION: 51.6324,
    RA_OF_ASC_NODE: 72.1812,
    ARG_OF_PERICENTER: 167.1757,
    MEAN_ANOMALY: 192.9402,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 25544,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 60144,
    BSTAR: 0.00011918,
    MEAN_MOTION_DOT: 0.00006352,
    MEAN_MOTION_DDOT: 0,
  },
  {
    OBJECT_NAME: "CSS (TIANHE)",
    OBJECT_ID: "2021-035A",
    EPOCH: "2026-12-25T15:10:00.000000",
    MEAN_MOTION: 15.61,
    ECCENTRICITY: 0.0005,
    INCLINATION: 41.47,
    RA_OF_ASC_NODE: 120.4,
    ARG_OF_PERICENTER: 40.1,
    MEAN_ANOMALY: 120.0,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 48274,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 30000,
    BSTAR: 0.0001,
    MEAN_MOTION_DOT: 0.00005,
    MEAN_MOTION_DDOT: 0,
  },
  {
    OBJECT_NAME: "SOYUZ-MS 29",
    OBJECT_ID: "2026-162A",
    EPOCH: "2026-12-25T04:28:58.967040",
    MEAN_MOTION: 15.499865,
    ECCENTRICITY: 0.0006737,
    INCLINATION: 51.6324,
    RA_OF_ASC_NODE: 74.7365,
    ARG_OF_PERICENTER: 165.0456,
    MEAN_ANOMALY: 195.0733,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 100057,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 60275,
    BSTAR: 0.00011495376,
    MEAN_MOTION_DOT: 0.00006108,
    MEAN_MOTION_DDOT: 0,
  },
  {
    OBJECT_NAME: "CREW DRAGON 13",
    OBJECT_ID: "2026-200A",
    EPOCH: "2026-12-25T16:50:00.000000",
    MEAN_MOTION: 15.4999,
    ECCENTRICITY: 0.00066,
    INCLINATION: 51.6324,
    RA_OF_ASC_NODE: 72.18,
    ARG_OF_PERICENTER: 167.1,
    MEAN_ANOMALY: 192.9,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: "U",
    NORAD_CAT_ID: 100882,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 1000,
    BSTAR: 0.00011,
    MEAN_MOTION_DOT: 0.00006,
    MEAN_MOTION_DDOT: 0,
  },
];

const SAMPLE_STATIONS_JSON = JSON.stringify(SAMPLE_STATIONS);
const STATIC_STATIONS_TLE = readFileSync(new URL("../tle/stations.txt", import.meta.url), "utf8");
const NOW = Date.parse("2026-12-25T20:00:00.000Z");

function fakeCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const hit = store.get(typeof req === "string" ? req : req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      store.set(typeof req === "string" ? req : req.url, res.clone());
    },
  };
}

function fakeKv(entries = {}) {
  const m = new Map(Object.entries(entries));
  return {
    async get(k, type) {
      const v = m.get(k);
      if (v == null) return null;
      return type === "json" ? JSON.parse(v) : v;
    },
  };
}

test("parseGpJson and validateGpJson accept 6-digit spacecraft and reject malformed or shrunk catalogs", () => {
  const clean = validateGpJson("stations", SAMPLE_STATIONS_JSON, null);
  const rows = parseGpJson(clean);
  assert.equal(rows.length, 4);
  assert.ok(rows.some((r) => r.NORAD_CAT_ID === 100882));
  assert.equal(newestGpEpochMs(clean), gpEpochMs("2026-12-25T16:51:43.133184"));

  assert.throws(() => validateGpJson("stations", "[]", null), /empty gp json/);
  assert.throws(() => validateGpJson("stations", "not json", null), /invalid gp json/);
  assert.throws(() => validateGpJson("stations", JSON.stringify(SAMPLE_STATIONS.slice(1)), null), /ISS missing/);
  assert.throws(
    () => validateGpJson("stations", JSON.stringify([{ ...SAMPLE_STATIONS[0], BSTAR: "nope" }]), null),
    /bad BSTAR/,
  );
  // Shrink > 20%
  assert.throws(
    () => validateGpJson("stations", JSON.stringify(SAMPLE_STATIONS.slice(0, 2)), SAMPLE_STATIONS_JSON),
    /2 gp objects, was 4/,
  );
  // Missing TLE ID cross-check
  const onlyIss = JSON.stringify([SAMPLE_STATIONS[0]]);
  assert.throws(
    () => validateGpJson("stations", onlyIss, null, STATIC_STATIONS_TLE),
    /missing TLE object/,
  );
});

test("/api/tle/stations?format=json serves fresh KV copy for GET and HEAD", async () => {
  const kv = fakeKv({
    "gp:stations": SAMPLE_STATIONS_JSON,
    "gp:stations:meta": JSON.stringify({ fetchedAt: new Date(NOW - 300_000).toISOString(), count: 4 }),
  });
  const res = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json"),
    env: { TLE_KV: kv },
    cache: fakeCache(),
    fetchImpl: async () => { throw new Error("should not call upstream"); },
    now: NOW,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("x-tle-format"), "omm-json");
  assert.equal(res.headers.get("x-tle-source"), "kv-cron");
  assert.equal(res.headers.get("x-tle-cache"), "HIT");
  assert.equal(res.headers.get("x-tle-count"), "4");
  assert.equal(res.headers.get("x-tle-age-seconds"), "300");
  assert.ok(res.headers.get("x-tle-newest-epoch"));
  const body = await res.json();
  assert.equal(body.length, 4);
  assert.equal(body[3].NORAD_CAT_ID, 100882);

  const head = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json", { method: "HEAD" }),
    env: { TLE_KV: kv },
    cache: fakeCache(),
    fetchImpl: async () => { throw new Error("should not call upstream"); },
    now: NOW,
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("x-tle-count"), "4");
  assert.equal(await head.text(), "");
});

test("/api/tle/stations?format=json falls back to upstream, caches at edge, and returns 404 JSON when unavailable", async () => {
  const cache = fakeCache();
  let calls = 0;
  const miss = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json"),
    env: {},
    cache,
    fetchImpl: async (url) => {
      calls++;
      assert.match(String(url), /GROUP=stations&FORMAT=json/);
      return new Response(SAMPLE_STATIONS_JSON, { status: 200 });
    },
    now: NOW,
  });
  assert.equal(miss.status, 200);
  assert.equal(miss.headers.get("x-tle-cache"), "MISS");
  assert.equal(miss.headers.get("x-tle-source"), "celestrak");
  assert.equal(calls, 1);

  const hit = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json"),
    env: {},
    cache,
    fetchImpl: async () => { throw new Error("should hit edge cache"); },
    now: NOW + 60_000,
  });
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get("x-tle-cache"), "HIT");

  // When no KV and upstream fails, returns 404 JSON (never TLE under application/json)
  const unavail = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json"),
    env: {},
    cache: fakeCache(),
    fetchImpl: async () => new Response("down", { status: 503 }),
    now: NOW,
  });
  assert.equal(unavail.status, 404);
  assert.equal(unavail.headers.get("content-type"), "application/json; charset=utf-8");
  const errBody = await unavail.json();
  assert.equal(errBody.error, "json copy unavailable");

  // Stale KV copy wins when upstream is down
  const staleKv = fakeKv({
    "gp:stations": SAMPLE_STATIONS_JSON,
    "gp:stations:meta": JSON.stringify({ fetchedAt: new Date(NOW - (KV_MAX_AGE_SECONDS + 3600) * 1000).toISOString() }),
  });
  const staleRes = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=json"),
    env: { TLE_KV: staleKv },
    cache: fakeCache(),
    fetchImpl: async () => new Response("down", { status: 503 }),
    now: NOW,
  });
  assert.equal(staleRes.status, 200);
  assert.equal(staleRes.headers.get("x-tle-cache"), "STALE");
  assert.equal(staleRes.headers.get("x-tle-source"), "kv-cron-stale");

  // Unsupported format returns 400
  const badFmt = await handle({
    request: new Request("https://exopace.net/api/tle/stations?format=xml"),
    env: {},
    cache: fakeCache(),
    fetchImpl: async () => new Response(""),
    now: NOW,
  });
  assert.equal(badFmt.status, 400);
});

test("default /api/tle/stations without ?format stays plain-text TLE", async () => {
  const kv = fakeKv({
    "tle:stations": STATIC_STATIONS_TLE,
    "tle:stations:meta": JSON.stringify({ fetchedAt: new Date(NOW - 60_000).toISOString() }),
  });
  const res = await handle({
    request: new Request("https://exopace.net/api/tle/stations"),
    env: { TLE_KV: kv },
    cache: fakeCache(),
    fetchImpl: async () => { throw new Error("should not call upstream"); },
    now: NOW,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(res.headers.get("x-tle-format"), null);
  assert.ok((await res.text()).includes("1 25544U"));
});

test("EXO_TLE.fetchGroupJson and rowsFromGpJson parse 6-digit GP JSON and reject bad payloads", async () => {
  assert.equal(EXO_TLE.looksLikeGpJson(SAMPLE_STATIONS, "stations"), true);
  assert.equal(EXO_TLE.looksLikeGpJson(SAMPLE_STATIONS.slice(1), "stations"), false);
  const norm = EXO_TLE.rowsFromGpJson(SAMPLE_STATIONS);
  assert.equal(norm.length, 4);
  assert.deepEqual(norm[3].norad, "100882");
  assert.equal(norm[3].name, "CREW DRAGON 13");

  const got = await EXO_TLE.fetchGroupJson("stations", {
    fetch: async (url) => {
      assert.equal(url, "/api/tle/stations?format=json");
      return new Response(SAMPLE_STATIONS_JSON, {
        status: 200,
        headers: { "x-tle-source": "kv-cron", "x-tle-fetched-at": "2026-12-25T19:00:00Z" },
      });
    },
  });
  assert.equal(got.rows.length, 4);
  assert.equal(got.detail, "kv-cron");

  await assert.rejects(
    () => EXO_TLE.fetchGroupJson("stations", { fetch: async () => new Response("{}", { status: 404 }) }),
    /api json 404/,
  );
});

test("6-digit OMM rows propagate cleanly with json2satrec + Mission satellite-js v5 propagate", () => {
  const when = new Date("2026-12-25T17:00:00Z");
  for (const row of SAMPLE_STATIONS) {
    const rec = json2satrec(row);
    const pv = sat5.p(rec, when);
    assert.ok(pv && typeof pv.position === "object");
    const geo = sat5.e(pv.position, sat5.g(when));
    assert.ok(Number.isFinite(sat5.d(geo.latitude)));
    assert.ok(Number.isFinite(sat5.a(geo.longitude)));
    assert.ok(geo.height > 200 && geo.height < 600);
  }
});

test("exo-watch handles OMM EPOCH strings and 6-digit NORAD watches", () => {
  assert.equal(validWatch("norad", "100882"), true);
  const age = epochAgeDays("2026-12-25T16:51:43.133184", NOW);
  assert.ok(age > 0.1 && age < 0.2);
  const birds = EXO_TLE.rowsFromGpJson(SAMPLE_STATIONS);
  assert.equal(catalogNote(birds, "100882", NOW), "LIVE");
});

test("/v1 catalog loads 6-digit spacecraft from KV GP JSON", async () => {
  const kv = fakeKv({ "gp:stations": SAMPLE_STATIONS_JSON });
  const rows = await loadCatalog({ env: { TLE_KV: kv } });
  const dragon = findSatellite(rows, 100882);
  assert.ok(dragon);
  assert.equal(dragon.name, "CREW DRAGON 13");
  assert.equal(dragon.noradId, 100882);
  assert.equal(dragon.id, "sat-100882");
  assert.equal(parseGpCatalog(SAMPLE_STATIONS).length, 4);
});
