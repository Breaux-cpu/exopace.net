import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { handleVolcanoes, _resetMemCacheForTest } from "../functions/api/volcanoes.js";

const require = createRequire(import.meta.url);
const V = require("../assets/exo-volcanoes.js");
const root = join(import.meta.dirname, "..");

const SAMPLE_VSC = [
  {
    vName: "Kilauea",
    vnum: "332010",
    lat: 19.421,
    long: -155.287,
    noticeSynopsis: "Summit eruption paused.",
    obs: "hvo",
    alertLevel: "ADVISORY",
    colorCode: "YELLOW",
    colorCodePrev: "ORANGE",
    sentUtc: "2026-12-25 19:05:13",
    noticeUrl: "https://volcanoes.usgs.gov/hans2/view/notice/HVO-1",
  },
  {
    vName: "Great Sitkin",
    vnum: "311120",
    lat: 52.0765,
    long: -176.1109,
    noticeSynopsis: "Slow lava eruption in summit crater.",
    obs: "avo",
    alertLevel: "WATCH",
    colorCode: "ORANGE",
    colorCodePrev: "YELLOW",
    sentUtc: "2026-12-25 19:49:56",
    noticeUrl: "https://volcanoes.usgs.gov/hans2/view/notice/AVO-1",
  },
  {
    vName: "Test Red Peak",
    vnum: "999001",
    lat: 60.5,
    long: -152.7,
    noticeSynopsis: "Major ash emission underway.",
    obs: "avo",
    alertLevel: "WARNING",
    colorCode: "RED",
    colorCodePrev: "ORANGE",
    sentUtc: "2026-12-25 20:00:00",
    noticeUrl: "https://volcanoes.usgs.gov/hans2/view/notice/AVO-2",
  },
];

test("normalize sorts USGS elevated volcanoes RED -> ORANGE -> YELLOW -> GREEN", () => {
  const out = V.normalize(SAMPLE_VSC, Date.parse("2026-12-25T21:00:00Z"));
  assert.equal(out.status, "live");
  assert.equal(out.count, 3);
  assert.deepEqual(out.volcanoes.map((v) => v.colorCode), ["RED", "ORANGE", "YELLOW"]);
  assert.deepEqual(out.volcanoes.map((v) => v.alertLevel), ["WARNING", "WATCH", "ADVISORY"]);
  assert.equal(out.volcanoes[1].name, "Great Sitkin");
  assert.equal(out.volcanoes[1].region, "Alaska (AVO)");
  assert.equal(out.volcanoes[1].prevColorCode, "YELLOW");
  assert.equal(out.volcanoes[2].region, "Hawaii (HVO)");
  assert.equal(out.volcanoes[2].sentUtc, "2026-12-25T19:05:13.000Z");
});

test("colorHex uses defense C2 alert palette with zero purple", () => {
  assert.equal(V.colorHex("RED"), "#EF4444");
  assert.equal(V.colorHex("ORANGE"), "#F97316");
  assert.equal(V.colorHex("YELLOW"), "#F59E0B");
  assert.equal(V.colorHex("GREEN"), "#22C55E");
});

test("/api/volcanoes parses text/html JSON body, caches 15m, and falls back to stale on error", async () => {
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

  const okFetch = async (url) => {
    assert.equal(url, "https://volcanoes.usgs.gov/vsc/api/volcanoApi/elevated");
    return new Response(JSON.stringify(SAMPLE_VSC), { status: 200, headers: { "content-type": "text/html" } });
  };

  const res1 = await handleVolcanoes(
    { request: new Request("https://exopace.net/api/volcanoes"), env: { TLE_KV: kv } },
    { fetch: okFetch, cache, now: () => Date.parse("2026-12-25T21:00:00Z") }
  );
  assert.equal(res1.status, 200);
  assert.match(res1.headers.get("cache-control"), /max-age=900/);
  assert.equal(res1.headers.get("x-exo-volcanoes"), "live");
  const body1 = await res1.json();
  assert.equal(body1.count, 3);
  assert.equal(body1.volcanoes[0].colorCode, "RED");

  edge.clear();
  _resetMemCacheForTest();
  const errFetch = async () => new Response("Service Unavailable", { status: 503 });
  const res2 = await handleVolcanoes(
    { request: new Request("https://exopace.net/api/volcanoes"), env: { TLE_KV: kv } },
    { fetch: errFetch, cache, now: () => Date.parse("2026-12-25T21:30:00Z") }
  );
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get("x-exo-volcanoes"), "stale");
  const body2 = await res2.json();
  assert.equal(body2.stale, true);
  assert.equal(body2.count, 3);
});

test("Mission wires VOLC cleanly", () => {
  const mission = readFileSync(join(root, "mission/index.html"), "utf8");
  assert.match(mission, /id="exo-volc"/);
  assert.match(mission, /id="exo-volc-panel"/);
  assert.match(mission, /\/assets\/exo-volcanoes\.js/);
  assert.match(mission, /\/assets\/exo-volcanoes-ui\.js/);
});
