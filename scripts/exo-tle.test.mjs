import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { catalogFeed, feedLabel } from "../assets/exo-feed.js";

const require = createRequire(import.meta.url);
const EXO_TLE = require("../assets/exo-tle.js");
const stations = readFileSync(new URL("../tle/stations.txt", import.meta.url), "utf8");

function fetchMap(routes) {
  const log = [];
  const f = async (url, init) => {
    log.push(String(url));
    const r = routes[String(url)];
    if (typeof r === "function") return r(init);
    if (!r) return new Response("not found", { status: 404 });
    return r;
  };
  f.log = log;
  return f;
}

test("the API answer is used when it is orbit data", async () => {
  const f = fetchMap({ "/api/tle/stations": new Response(stations, { headers: { "x-tle-source": "celestrak", "x-tle-fetched-at": "2026-12-05T12:00:00.000Z" } }) });
  const got = await EXO_TLE.fetchGroup("stations", { fetch: f });
  assert.equal(got.source, "api");
  assert.equal(got.detail, "celestrak");
  assert.equal(got.fetchedAt, "2026-12-05T12:00:00.000Z");
  assert.deepEqual(f.log, ["/api/tle/stations"], "the snapshot is not even asked for");
});

test("an error, a timeout, a network failure or an HTML page falls back to the static file", async () => {
  const cases = {
    "HTTP 500": new Response("boom", { status: 500 }),
    "HTTP 503": new Response("down", { status: 503 }),
    "HTML 200": new Response("<html>Please sign in</html>", { status: 200 }),
    "empty 200": new Response("", { status: 200 }),
    "not the ISS": new Response(stations.split("\n").slice(3).join("\n"), { status: 200 }),
    "network": () => { throw new TypeError("Failed to fetch"); },
    "timeout": () => { throw new DOMException("The operation timed out", "TimeoutError"); },
  };
  for (const [name, api] of Object.entries(cases)) {
    const f = fetchMap({ "/api/tle/stations": api, "/tle/stations.txt": new Response(stations) });
    const got = await EXO_TLE.fetchGroup("stations", { fetch: f });
    assert.equal(got.source, "static", name);
    assert.equal(got.text, stations, name);
    assert.deepEqual(f.log, ["/api/tle/stations", "/tle/stations.txt"], name);
  }
});

test("it only throws when the function and the snapshot both fail", async () => {
  const f = fetchMap({ "/api/tle/stations": new Response("x", { status: 500 }), "/tle/stations.txt": new Response("x", { status: 500 }) });
  await assert.rejects(EXO_TLE.fetchGroup("stations", { fetch: f }), /static 500/);
  await assert.rejects(EXO_TLE.fetchGroup("starlink", { fetch: f }), /unknown/);
});

test("groupOf maps every URL form the pages use, and nothing else", () => {
  assert.equal(EXO_TLE.groupOf("/tle/visual.txt"), "visual");
  assert.equal(EXO_TLE.groupOf("/api/tle/weather"), "weather");
  assert.equal(EXO_TLE.groupOf("https://exopace.net/api/tle/stations?x=1"), "stations");
  assert.equal(EXO_TLE.groupOf("/tle/README.md"), null);
  assert.equal(EXO_TLE.groupOf("/api/tle/starlink"), null);
  assert.equal(EXO_TLE.groupOf("https://celestrak.org/NORAD/elements/gp.php?GROUP=stations&FORMAT=tle"), null);
});

test("fetchUrl is a drop-in for the Mission bundle: a Response with the text, falling back when the API fails", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fetchMap({ "/api/tle/stations": new Response("oops", { status: 502 }), "/tle/stations.txt": new Response(stations), "/other": new Response("other") });
  try {
    const res = await EXO_TLE.fetchUrl("/api/tle/stations", { cache: "no-cache" });
    assert.equal(res.ok, true);
    assert.equal(await res.text(), stations);
    assert.equal(await (await EXO_TLE.fetchUrl("/other")).text(), "other", "other URLs pass straight through");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the age UI reads the epoch inside whichever copy it got, so a stale fallback still reads as old", async () => {
  const issLine = stations.split("\n").find((l) => l.startsWith("1 25544"));
  const epoch = Date.UTC(2000 + Number(issLine.slice(18, 20)), 0, 1) + (Number(issLine.slice(20, 32)) - 1) * 86400000;
  const f = fetchMap({ "/api/tle/stations": new Response("x", { status: 500 }), "/tle/stations.txt": new Response(stations) });
  const got = await EXO_TLE.fetchGroup("stations", { fetch: f });
  const nowFresh = epoch + 3 * 3600000;
  const nowOld = epoch + 9 * 86400000;
  assert.equal(feedLabel(...Object.values(catalogFeed(got.text, nowFresh))), "ORBIT DATA 3 HOURS OLD");
  assert.match(feedLabel(...Object.values(catalogFeed(got.text, nowOld))), /^ORBIT DATA OUT OF DATE · 9 DAYS OLD$/);
});
