import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/hf-blackout.js";

const require = createRequire(import.meta.url);
const D = require("../assets/exo-drap.js");

const NOW = Date.parse("2026-12-26T02:30:00Z");

const SAMPLE_QUIET = [
  "# DRAP Tabular Values",
  "# Product: D-Region Absorption         /images/drap2_tab.txt",
  "# Product Valid At : 2026-12-26 02:23 UTC",
  "#",
  "      -178 -174 -170 -166 -162 -158 -154 -150 -146 -142",
  "----------------------------------------------------------",
  " 89 |  0.0  0.0  0.0  0.0  0.0  0.0  0.0  0.0  0.0  0.0",
  " 35 |  0.4  0.8  1.3  0.9  0.5  0.2  0.0  0.0  0.0  0.0",
  "-89 |  0.7  0.7  0.7  0.6  0.6  0.6  0.5  0.5  0.5  0.5",
].join("\n");

const SAMPLE_STORM = [
  "# DRAP Tabular Values",
  "# Product Valid At : 2026-12-26 02:25 UTC",
  "      -178 -174 -170 -166 -162 -158 -154 -150 -146 -142",
  "----------------------------------------------------------",
  " 25 |  1.2  5.0  8.4 16.2 27.6 15.0  6.1  2.0  0.5  0.0",
  " 15 |  0.0  4.9  5.2 12.0 18.5  7.0  1.1  0.0  0.0  0.0",
].join("\n");

test("bandStatusFor classifies NORMAL, MINOR HF, MODERATE HF, and SEVERE HF", () => {
  assert.equal(D.bandStatusFor(0), "NORMAL");
  assert.equal(D.bandStatusFor(1.3), "NORMAL");
  assert.equal(D.bandStatusFor(4.9), "NORMAL");
  assert.equal(D.bandStatusFor(5.0), "MINOR HF");
  assert.equal(D.bandStatusFor(14.9), "MINOR HF");
  assert.equal(D.bandStatusFor(15.0), "MODERATE HF");
  assert.equal(D.bandStatusFor(24.9), "MODERATE HF");
  assert.equal(D.bandStatusFor(25.0), "SEVERE HF");
  assert.equal(D.bandStatusFor(35.0), "SEVERE HF");
});

test("parseDrap parses quiet D-RAP grid with peak < 5 MHz and 0 affected cells", () => {
  const out = D.parseDrap(SAMPLE_QUIET, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.source, "NOAA SWPC D-RAP");
  assert.equal(out.validTime, "2026-12-26T02:23:00.000Z");
  assert.equal(out.peakMhz, 1.3);
  assert.equal(out.peakLat, 35);
  assert.equal(out.peakLon, -170);
  assert.equal(out.bandStatus, "NORMAL");
  assert.equal(out.affectedCellCount, 0);
  assert.deepEqual(out.cells, []);
});

test("parseDrap extracts affected cells >= 5.0 MHz sorted descending and detects SEVERE HF", () => {
  const out = D.parseDrap(SAMPLE_STORM, NOW);
  assert.equal(out.status, "live");
  assert.equal(out.peakMhz, 27.6);
  assert.equal(out.peakLat, 25);
  assert.equal(out.peakLon, -162);
  assert.equal(out.bandStatus, "SEVERE HF");
  assert.equal(out.affectedCellCount, 10);
  assert.equal(out.cells.length, 10);
  assert.deepEqual(out.cells[0], { lat: 25, lon: -162, mhz: 27.6 });
  assert.deepEqual(out.cells[1], { lat: 15, lon: -162, mhz: 18.5 });
});

test("parseDrap rejects empty or malformed input honestly", () => {
  const empty = D.parseDrap("", NOW);
  assert.equal(empty.status, "unavailable");
  assert.equal(empty.affectedCellCount, 0);
  const bad = D.parseDrap("# only comments\n# no grid", NOW);
  assert.equal(bad.status, "unavailable");
});

test("describe formats NORMAL, SEVERE, STALE, and UNAVAILABLE", () => {
  const quiet = D.describe(D.parseDrap(SAMPLE_QUIET, NOW), NOW);
  assert.equal(quiet.level, "live");
  assert.match(quiet.summary, /^NORMAL · Peak 1\.3 MHz · 0 cells >= 5 MHz · NOAA SWPC/);
  assert.equal(quiet.line, "LIVE · NORMAL · Peak 1.3 MHz · 0 cells >= 5 MHz · NOAA SWPC D-RAP");

  const storm = D.describe(D.parseDrap(SAMPLE_STORM, NOW), NOW);
  assert.equal(storm.level, "critical");
  assert.match(storm.line, /^LIVE · SEVERE HF · Peak 27\.6 MHz · 10 cells >= 5 MHz/);

  const stale = D.describe({
    status: "live",
    fetchedAt: "2026-12-26T00:00:00.000Z",
    validTime: "2026-12-26T00:00:00.000Z",
    peakMhz: 6.2,
    bandStatus: "MINOR HF",
    affectedCellCount: 2,
    cells: [],
  }, NOW);
  assert.equal(stale.level, "stale");
  assert.ok(stale.line.startsWith("STALE · MINOR HF · Peak 6.2 MHz"));

  const down = D.describe(D.unavailable(NOW, "NOAA SWPC answered HTTP 503"), NOW);
  assert.equal(down.level, "unavailable");
  assert.equal(down.line, "UNAVAILABLE · NOAA SWPC answered HTTP 503");
});

test("Pages Function /api/hf-blackout handles GET, HEAD, 405, and upstream failure", async () => {
  const origFetch = globalThis.fetch;
  try {
    const postRes = await onRequest({ request: new Request("https://exopace.net/api/hf-blackout", { method: "POST" }) });
    assert.equal(postRes.status, 405);
    assert.equal(postRes.headers.get("allow"), "GET, HEAD");
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    assert.equal(postRes.headers.get("access-control-allow-origin"), "*");

    globalThis.fetch = async () => new Response(SAMPLE_QUIET, { status: 200, headers: { "content-type": "text/plain" } });

    const getRes = await onRequest({ request: new Request("https://exopace.net/api/hf-blackout", { method: "GET" }) });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("access-control-allow-origin"), "*");
    const body = await getRes.json();
    assert.equal(body.status, "live");
    assert.equal(body.peakMhz, 1.3);
    assert.equal(body.bandStatus, "NORMAL");
    assert.equal(body.affectedCellCount, 0);

    const headRes = await onRequest({ request: new Request("https://exopace.net/api/hf-blackout", { method: "HEAD" }) });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    globalThis.fetch = async () => new Response("err", { status: 503 });
    const failRes = await onRequest({ request: new Request("https://exopace.net/api/hf-blackout", { method: "GET" }) });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.headers.get("cache-control"), "no-store");
    const failBody = await failRes.json();
    assert.equal(failBody.status, "unavailable");
    assert.equal(failBody.affectedCellCount, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Mission, System, and Service Worker wire D-RAP cleanly and bump cache to exopace-moc-v176", () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const mission = fs.readFileSync(path.join(root, "mission/index.html"), "utf8");
  const sys = fs.readFileSync(path.join(root, "system/index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");

  assert.match(mission, /id="exo-drap-sum"/);
  assert.match(mission, /id="exo-drap-toggle"/);
  assert.match(mission, /assets\/exo-drap\.js/);
  assert.match(mission, /assets\/exo-drap-ui\.js/);
  assert.match(sys, /id="sys-drap"/);
  assert.match(sys, /HF radio absorption/);
  assert.match(sw, /const CACHE = "exopace-moc-v176";/);
  assert.match(sw, /p\.startsWith\("\/api\/hf-blackout"\)/);
});
