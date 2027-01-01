import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { deflateRawSync } from "node:zlib";
import { onRequest as hazards } from "../functions/api/hazards.js";
import { onRequest as airspace } from "../functions/api/weather/airspace.js";
import { handleSpc } from "../functions/api/spc.js";
import { resetActiveSpcMemory } from "../functions/_shared/spc-active.js";

const require = createRequire(import.meta.url);
const H = require("../assets/exo-hazards.js");
const S = require("../assets/exo-spc.js");
const EXP = require("../assets/exo-mission-export.js");
const MIN = 60000;

function cacheStore() {
  const m = new Map();
  return {
    m,
    async match(k) { const v = m.get(typeof k === "string" ? k : k.url); return v ? v.clone() : undefined; },
    async put(k, v) { m.set(typeof k === "string" ? k : k.url, v.clone()); }
  };
}
const json = (v, status = 200, headers = {}) => new Response(JSON.stringify(v), { status, headers });
const eonet = {
  events: [{
    id: "EONET_1", title: "Wildfire A", closed: null,
    categories: [{ id: "wildfires", title: "Wildfires" }],
    geometry: [{ date: "2026-12-31T00:00:00Z", type: "Point", coordinates: [-90, 35] }]
  }]
};

async function hazardEnv(run) {
  const realFetch = globalThis.fetch, realNow = Date.now, realCaches = globalThis.caches;
  const e = {
    now: Date.parse("2027-01-01T14:00:00Z"), calls: 0, mode: "ok", retry: null,
    cache: cacheStore(), kvData: new Map(), broken: false
  };
  Date.now = () => e.now;
  globalThis.caches = { default: e.cache };
  globalThis.fetch = async url => {
    e.calls++;
    assert.equal(url, "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=100");
    if (e.mode === "ok") return json(eonet);
    if (e.mode === "throw") throw new Error("network");
    if (e.mode === "badjson") return new Response("{");
    return new Response("failed", { status: e.mode, headers: e.retry ? { "retry-after": e.retry } : {} });
  };
  const kv = {
    async get(k) { if (e.broken) throw new Error("kv"); const v = e.kvData.get(k); return v === undefined ? null : JSON.parse(v); },
    async put(k, v) { if (e.broken) throw new Error("kv"); e.kvData.set(k, v); }
  };
  e.call = async (method = "GET") => {
    const waits = [];
    const res = await hazards({ request: new Request("https://exopace.net/api/hazards", { method }), env: { TLE_KV: kv }, waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    const text = await res.text();
    return { res, body: text ? JSON.parse(text) : null };
  };
  try { await run(e); }
  finally {
    globalThis.fetch = realFetch;
    Date.now = realNow;
    if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches;
  }
}

test("EONET 429 serves labelled KV stale data and blocks upstream for 30 minutes", async () => hazardEnv(async e => {
  const live = await e.call();
  assert.equal(live.body.status, "live");
  assert.equal(live.body.count, 1);
  e.cache.m.clear();
  const shared = await e.call();
  assert.equal(shared.res.headers.get("x-hazards-source"), "kv-fresh");
  assert.equal(e.calls, 1);

  e.now += 6 * MIN;
  e.mode = 429;
  e.cache.m.clear();
  const stale = await e.call();
  assert.equal(stale.res.status, 200);
  assert.equal(stale.body.status, "stale");
  assert.equal(stale.body.fetchedAt, live.body.fetchedAt);
  assert.deepEqual(stale.body.events, live.body.events);
  assert.equal(stale.res.headers.get("x-hazards-source"), "kv-stale");
  assert.equal(stale.res.headers.get("retry-after"), "1800");
  assert.match(H.describe(stale.body, e.now).line, /^STALE/);
  assert.equal(H.describe(stale.body, e.now).events.length, 1);

  e.cache.m.clear();
  e.now += 29 * MIN;
  assert.equal((await e.call()).body.status, "stale");
  assert.equal((await e.call("HEAD")).body, null);
  assert.equal(e.calls, 2);

  e.now += MIN;
  e.mode = "ok";
  const recovered = await e.call();
  assert.equal(recovered.body.status, "live");
  assert.equal(e.calls, 3);
}));

test("EONET other failures cool down for 10 minutes without inventing data", async () => {
  for (const mode of [503, "throw", "badjson"]) {
    await hazardEnv(async e => {
      e.mode = mode;
      const a = await e.call();
      assert.equal(a.body.status, "unavailable");
      assert.deepEqual(a.body.events, []);
      assert.equal(a.res.headers.get("retry-after"), "600");
      e.now += 9 * MIN;
      await e.call();
      assert.equal(e.calls, 1);
      e.mode = "ok";
      e.now += MIN;
      assert.equal((await e.call()).body.status, "live");
      assert.equal(e.calls, 2);
    });
  }
});

test("EONET honors longer Retry-After, expires old copies, and survives KV failure", async () => {
  await hazardEnv(async e => {
    await e.call();
    e.now += 6 * 60 * MIN;
    e.cache.m.clear();
    e.mode = 429;
    e.retry = "3600";
    const a = await e.call();
    assert.equal(a.res.headers.get("retry-after"), "3600");
    assert.equal(a.body.status, "stale");
    e.now += 2 * MIN;
    assert.equal((await e.call()).body.status, "unavailable");
  });
  await hazardEnv(async e => {
    e.broken = true;
    assert.equal((await e.call()).body.status, "live");
    e.now += 6 * MIN;
    e.mode = 429;
    const a = await e.call();
    assert.equal(a.body.status, "unavailable");
    await e.call();
    assert.equal(e.calls, 2, "local edge cooldown still applies");
  });
});

test("TFR shape failures report partial data without calling listed TFRs text-only", async () => {
  const realFetch = globalThis.fetch, realCaches = globalThis.caches;
  const cache = cacheStore();
  globalThis.caches = { default: cache };
  let shapes = "fail", listFail = false;
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes("airsigmet")) return json([]);
    if (u.includes("isigmet")) return json({ type: "FeatureCollection", features: [] });
    if (u.includes("exportTfrList")) return listFail ? new Response("", { status: 503 }) : json([
      { notam_id: "6/1000", description: "Mapped" }, { notam_id: "6/1001", description: "Nationwide" }
    ]);
    if (shapes === "fail") return new Response("", { status: 503 });
    if (shapes === "bad") return json({ unexpected: true });
    return json({ features: [{ properties: { NOTAM_KEY: "6/1000-1" }, geometry: { type: "Polygon", coordinates: [[[-80, 26], [-79, 26], [-79, 27], [-80, 26]]] } }] });
  };
  const call = async () => {
    const waits = [];
    const r = await airspace({ request: new Request("https://exopace.net/api/weather/airspace"), waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    return r.json();
  };
  try {
    for (const mode of ["fail", "bad"]) {
      shapes = mode;
      const b = await call();
      assert.equal(b.tfrStatus, "partial");
      assert.equal(b.tfrShapesUnavailable, true);
      assert.equal(b.tfrListed, 2);
      assert.deepEqual(b.textOnlyTfrs, []);
      assert.equal(b.unknownShapeTfrs.length, 2);
      assert.match(b.errors.tfr, /shapes unavailable/);
      assert.equal(cache.m.size, 0);
    }
    listFail = true;
    assert.equal((await call()).tfrStatus, "unavailable");
    listFail = false;
    shapes = "ok";
    const ok = await call();
    assert.equal(ok.tfrStatus, "ok");
    assert.equal(ok.tfrCount, 1);
    assert.deepEqual(ok.textOnlyTfrs.map(t => t.notam), ["6/1001"]);
    assert.deepEqual(ok.unknownShapeTfrs, []);
    assert.equal(cache.m.size, 1);
  } finally {
    globalThis.fetch = realFetch;
    if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches;
  }
});

function kmz(kml, compressed = true) {
  const name = Buffer.from("doc.kml");
  const raw = Buffer.from(kml);
  const data = compressed ? deflateRawSync(raw) : raw;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(compressed ? 8 : 0, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(compressed ? 8 : 0, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return new Response(Buffer.concat([local, name, data, central, name, end]));
}
const link = (name, href) => "<kml><Folder>" +
  (name ? "<NetworkLink><name>" + name + "</name><Link><href>" + href + "</href></Link></NetworkLink>" : "<name>No Active Watches</name>") +
  "</Folder></kml>";
const polygon = (name, desc) => "<kml><Placemark><name>" + name + "</name><description><![CDATA[" + desc +
  "]]></description><Polygon><outerBoundaryIs><LinearRing><coordinates>-97,35,0 -96,35,0 -96,36,0 -97,35,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>";

test("SPC active watches and mesoscale discussions preserve existing outlook API", async () => {
  resetActiveSpcMemory();
  const cache = cacheStore();
  let now = Date.parse("2027-01-01T14:00:00Z");
  let mode = "active";
  const seen = [];
  const fetchFn = async url => {
    seen.push(url);
    if (url.endsWith(".geojson")) return json({ type: "FeatureCollection", features: [{
      properties: { LABEL: "0.05", LABEL2: "5% Any Severe Risk" },
      geometry: { type: "Polygon", coordinates: [[[-97,35],[-96,35],[-96,36],[-97,35]]] }
    }] });
    if (mode === "down") return new Response("", { status: 503 });
    if (url.endsWith("ActiveWW.kmz")) return kmz(mode === "quiet" ? link("", "") :
      link("Tornado Watch 1 Active Till 20270101/2000UTC", "https://www.spc.noaa.gov/products/watch/WW0001_SAW.kmz"), false);
    if (url.endsWith("WW0001_SAW.kmz")) return mode === "detail-down" ? new Response("", { status: 404 }) :
      kmz(polygon("WW 1 TORNADO OK", ""));
    if (url.endsWith("ActiveMD.kmz")) return kmz(link("MD 0004 Active Till 1600 UTC",
      mode === "foreign" ? "https://example.org/products/md/MD0004.kmz" : "http://www.spc.noaa.gov/products/md/MD0004.kmz"));
    if (url === "https://www.spc.noaa.gov/products/md/MD0004.kmz") return kmz(polygon("MD 0004", "Concerning...Tornado Watch 1...<br />Valid 011344Z - 011600Z"));
    throw new Error("Unexpected upstream " + url);
  };
  const call = async (query, method = "GET", useCache = cache) => {
    const waits = [];
    const r = await handleSpc({ request: new Request("https://exopace.net/api/spc?" + query, { method }), waitUntil(p) { waits.push(p); } },
      { fetch: fetchFn, cache: useCache, now: () => now });
    await Promise.all(waits);
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  };
  try {
    const w = await call("product=watch");
    assert.equal(w.body.status, "active");
    assert.equal(w.body.items[0].label, "TOR WATCH");
    assert.equal(w.body.items[0].expire, "2027-01-01T20:00:00.000Z");
    const md = await call("product=md");
    assert.equal(md.body.items[0].name, "MD 4 · Tornado Watch 1...");
    assert.equal(md.body.items[0].sourceUrl, "https://www.spc.noaa.gov/products/md/md0004.html");
    const before = seen.length;
    assert.equal((await call("product=watch", "HEAD")).body, null);
    assert.equal(seen.length, before, "cached HEAD does not fetch upstream");

    mode = "down";
    now += 6 * MIN;
    const stale = await call("product=watch");
    assert.equal(stale.body.status, "stale");
    assert.equal(stale.body.items.length, 1);
    now = Date.parse("2027-01-01T20:01:00Z");
    const expired = await call("product=watch");
    assert.equal(expired.body.items.length, 0);

    mode = "detail-down";
    now = Date.parse("2027-01-01T15:00:00Z");
    const partial = await call("product=watch", "GET", null);
    assert.equal(partial.body.status, "partial");
    assert.equal(partial.body.items[0].shapesUnavailable, true);
    assert.deepEqual(partial.body.items[0].rings, []);

    mode = "foreign";
    const foreign = await call("product=md", "GET", null);
    assert.equal(foreign.body.count, 0);
    assert.ok(seen.every(u => new URL(u).hostname === "www.spc.noaa.gov"));

    mode = "quiet";
    const quiet = await call("product=watch", "GET", null);
    assert.equal(quiet.body.status, "quiet");
    assert.match(S.describe(quiet.body), /No active SPC watches/);

    resetActiveSpcMemory();
    mode = "down";
    assert.equal((await call("product=md", "GET", null)).body.status, "unavailable");

    for (const q of ["day=1&product=cat", "day=2&product=torn", "day=3&product=cat", "day=3&product=prob"]) {
      const out = await call(q);
      assert.equal(out.status, 200);
      assert.equal(out.body.status, "active");
    }
    assert.ok(seen.includes("https://www.spc.noaa.gov/products/outlook/day3otlk_prob.lyr.geojson"));
    assert.equal((await call("day=1&product=prob")).status, 400);
    assert.equal((await call("product=watch", "POST")).status, 405);

    const state = { spcItems: w.body.items.concat(md.body.items, (await call("day=3&product=prob")).body.items) };
    const geo = EXP.buildGeoJson(state);
    const features = JSON.parse(geo.text).features;
    assert.deepEqual(features.map(f => f.properties.kind), ["SPC_WATCH", "SPC_MD", "SPC_OUTLOOK"]);
    assert.ok(features.every(f => f.geometry.type === "Polygon"));
    const kml = EXP.buildKml(state);
    assert.match(typeof kml === "string" ? kml : JSON.stringify(kml), /SPC_WATCH|Tornado|TORNADO/);
    const brief = EXP.buildPrintBriefing(state);
    assert.ok(brief.sections.some(s => s.kind === "SPC_MD"));
  } finally {
    resetActiveSpcMemory();
  }
});
