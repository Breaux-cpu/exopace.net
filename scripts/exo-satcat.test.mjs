import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/satcat.js";

const require = createRequire(import.meta.url);
const S = require("../assets/exo-satcat.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const NOW = Date.parse("2026-12-26T04:20:00Z");

const ISS_TEXT = JSON.stringify([{
  OBJECT_NAME: "ISS (ZARYA)",
  OBJECT_ID: "1998-067A",
  NORAD_CAT_ID: 25544,
  OBJECT_TYPE: "PAY",
  OPS_STATUS_CODE: "+",
  OWNER: "ISS",
  LAUNCH_DATE: "1998-11-20",
  LAUNCH_SITE: "TYMSC",
  DECAY_DATE: "",
  PERIOD: 92.9,
  INCLINATION: 51.63,
  APOGEE: 421,
  PERIGEE: 412,
  RCS: 399.0524,
  ORBIT_CENTER: "EA",
  ORBIT_TYPE: "ORB",
}]);

const SIX_DIGIT_RB_TEXT = JSON.stringify([{
  OBJECT_NAME: "CZ-2C R/B",
  OBJECT_ID: "2026-180B",
  NORAD_CAT_ID: 101783,
  OBJECT_TYPE: "R/B",
  OPS_STATUS_CODE: "",
  OWNER: "PRC",
  LAUNCH_DATE: "2026-12-23",
  LAUNCH_SITE: "XSC",
  DECAY_DATE: "",
  PERIOD: 95.1,
  INCLINATION: 35.0,
  APOGEE: 550,
  PERIGEE: 500,
  RCS: null,
  ORBIT_CENTER: "EA",
  ORBIT_TYPE: "ORB",
}]);

const DECAYED_TEXT = JSON.stringify([{
  OBJECT_NAME: "STARSHIP-16",
  OBJECT_ID: "2026-179A",
  NORAD_CAT_ID: 101777,
  OBJECT_TYPE: "PAY",
  OPS_STATUS_CODE: "D",
  OWNER: "US",
  LAUNCH_DATE: "2026-12-22",
  LAUNCH_SITE: "STARG",
  DECAY_DATE: "2026-12-22",
  PERIOD: null,
  INCLINATION: 26.5,
  APOGEE: 210,
  PERIGEE: 50,
  RCS: null,
  ORBIT_CENTER: "EA",
  ORBIT_TYPE: "LAN",
}]);

test("normalizeCatnr strips leading zeros, supports 6-digit CATNRs, rejects invalid inputs", () => {
  assert.equal(S.normalizeCatnr("25544"), "25544");
  assert.equal(S.normalizeCatnr("025544"), "25544");
  assert.equal(S.normalizeCatnr(101783), "101783");
  assert.equal(S.normalizeCatnr("000101783"), "101783");
  assert.equal(S.normalizeCatnr("0"), null);
  assert.equal(S.normalizeCatnr("-1"), null);
  assert.equal(S.normalizeCatnr("abc"), null);
  assert.equal(S.normalizeCatnr(""), null);
  assert.equal(S.normalizeCatnr(null), null);
});

test("parseSatcatText parses ISS, 6-digit null-RCS R/B, decayed object, and guards HTTP 200 plain-text not-found", () => {
  const iss = S.parseSatcatText(ISS_TEXT, "025544", NOW);
  assert.equal(iss.status, "live");
  assert.equal(iss.catnr, "25544");
  assert.equal(iss.record.norad, "25544");
  assert.equal(iss.record.objectTypeLabel, "Payload");
  assert.equal(iss.record.opsStatusLabel, "Operational");
  assert.equal(iss.record.rcsM2, 399.0524);
  assert.equal(iss.record.rcsClassDerived, "Large");
  const issRows = Object.fromEntries(S.formatDossierRows(iss));
  assert.equal(issRows["INTL DESIG"], "1998-067A");
  assert.equal(issRows.OWNER, "ISS");
  assert.equal(issRows["OPS STATUS"], "Operational (+)");
  assert.match(issRows.RCS, /399\.05 m² \(Large, derived\)/);

  const rb = S.parseSatcatText(SIX_DIGIT_RB_TEXT, "101783", NOW);
  assert.equal(rb.status, "live");
  assert.equal(rb.record.norad, "101783");
  assert.equal(rb.record.rcsM2, null);
  assert.equal(rb.record.opsStatusCode, null);
  const rbRows = Object.fromEntries(S.formatDossierRows(rb));
  assert.equal(rbRows.TYPE, "Rocket Body (R/B)");
  assert.equal(rbRows["OPS STATUS"], "Unknown");
  assert.equal(rbRows.RCS, "Unknown");

  const dec = S.parseSatcatText(DECAYED_TEXT, "101777", NOW);
  const decRows = Object.fromEntries(S.formatDossierRows(dec));
  assert.equal(decRows["OPS STATUS"], "Decayed (2026-12-22)");

  const nf = S.parseSatcatText("No SATCAT records found\r\n", "999999", NOW);
  assert.equal(nf.status, "not_found");
  assert.equal(nf.record, null);

  const empty = S.parseSatcatText("[]", "999999", NOW);
  assert.equal(empty.status, "not_found");
});

test("/api/satcat validates catnr, proxies live & not_found cleanly, supports KV stale fallback and HEAD", async () => {
  const origFetch = globalThis.fetch;
  const kvStore = new Map();
  const env = {
    TLE_KV: {
      get: async (k) => kvStore.get(k) || null,
      put: async (k, v) => { kvStore.set(k, v); },
    },
  };

  // Invalid catnr -> 400
  const bad = await onRequest({ request: new Request("https://exopace.net/api/satcat?catnr=abc"), env });
  assert.equal(bad.status, 400);

  // POST -> 405
  const post = await onRequest({ request: new Request("https://exopace.net/api/satcat?catnr=25544", { method: "POST" }), env });
  assert.equal(post.status, 405);

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("CATNR=25544")) return new Response(ISS_TEXT, { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("CATNR=999999")) return new Response("No SATCAT records found\r\n", { status: 200, headers: { "content-type": "text/plain" } });
    return new Response("upstream down", { status: 503 });
  };
  try {
    const waits = [];
    const liveRes = await onRequest({
      request: new Request("https://exopace.net/api/satcat?catnr=025544"),
      env,
      waitUntil: (p) => waits.push(p),
    });
    await Promise.all(waits);
    assert.equal(liveRes.status, 200);
    const liveBody = await liveRes.json();
    assert.equal(liveBody.status, "live");
    assert.equal(liveBody.catnr, "25544");

    const headRes = await onRequest({ request: new Request("https://exopace.net/api/satcat?catnr=25544", { method: "HEAD" }), env });
    assert.equal(headRes.status, 200);
    assert.equal(await headRes.text(), "");

    const nfRes = await onRequest({ request: new Request("https://exopace.net/api/satcat?catnr=999999"), env });
    assert.equal(nfRes.status, 200);
    const nfBody = await nfRes.json();
    assert.equal(nfBody.status, "not_found");

    // Upstream failure with KV stale copy -> status: "stale"
    globalThis.fetch = async () => new Response("err", { status: 503 });
    const staleRes = await onRequest({ request: new Request("https://exopace.net/api/satcat?catnr=25544"), env });
    assert.equal(staleRes.status, 200);
    const staleBody = await staleRes.json();
    assert.equal(staleBody.status, "stale");
    assert.equal(staleBody.record.norad, "25544");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("sw.js bypasses /api/satcat and mission/index.html wires exo-satcat.js", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(sw.includes('p.startsWith("/api/satcat")'));
  const html = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  assert.ok(html.includes("/assets/exo-satcat.js?v=1"));
});
