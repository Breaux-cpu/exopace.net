import test from "node:test";
import assert from "node:assert/strict";

import TfrDetail from "../assets/exo-tfr-detail.js";
import SpaceWeather from "../assets/exo-space-weather.js";
import { onRequest as tfrDetailHandler } from "../functions/api/tfr-detail.js";
import { trimTfrs, trimTextOnlyTfrs } from "../functions/api/weather/airspace.js";
import {
  NHC_BIN_LAYERS,
  mapServerLayersForBin,
  normalizeStormFeatures,
  normalizeConeFeatures,
  normalizeTrackFeatures,
  buildStormsPayload,
  onRequest as stormsHandler,
} from "../functions/api/weather/storms.js";

const SAMPLE_PERMANENT_VIP_XML = `<XNOTAM-Update xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="0.1">
  <Group><Add><Not>
    <NotUid>
      <dateIssued>2015-10-08T05:55:00</dateIssued>
      <txtLocalName>9/2934</txtLocalName>
    </NotUid>
    <codeTimeZone>UTC</codeTimeZone>
    <codeExpirationTimeZone>UTC</codeExpirationTimeZone>
    <AffLocGroup><txtNameCity>DALLAS</txtNameCity><txtNameUSState>TEXAS</txtNameUSState></AffLocGroup>
    <codeFacility>ZFW</codeFacility>
    <TfrNot>
      <codeType>91.141</codeType>
      <TFRAreaGroup>
        <aseTFRArea>
          <txtName> Area</txtName>
          <codeDistVerUpper>HEI</codeDistVerUpper>
          <valDistVerUpper>1500</valDistVerUpper>
          <uomDistVerUpper>FT</uomDistVerUpper>
          <codeDistVerLower>HEI</codeDistVerLower>
          <valDistVerLower>0</valDistVerLower>
          <uomDistVerLower>FT</uomDistVerLower>
        </aseTFRArea>
      </TFRAreaGroup>
      <txtDescrUSNS>PERMANENT VIP TFR DALLAS TX SFC TO 1500FT AGL.</txtDescrUSNS>
    </TfrNot>
  </Not></Add></Group>
</XNOTAM-Update>`;

const SAMPLE_MULTI_AREA_LOCAL_TZ_XML = `<XNOTAM-Update version="0.1">
  <Group><Add><Not>
    <NotUid><dateIssued>2026-10-30T22:07:26</dateIssued></NotUid>
    <dateEffective>2026-12-27T07:00:00</dateEffective>
    <dateExpire>2027-03-14T06:59:00</dateExpire>
    <codeTimeZone>CST</codeTimeZone>
    <codeExpirationTimeZone>CDT</codeExpirationTimeZone>
    <AffLocGroup><txtNameCity>GRAND FORKS AFB</txtNameCity><txtNameUSState>NORTH DAKOTA</txtNameUSState></AffLocGroup>
    <codeFacility>ZMP</codeFacility>
    <TfrNot>
      <codeType>99.7</codeType>
      <TFRAreaGroup>
        <aseTFRArea>
          <txtName>Area A</txtName>
          <codeDistVerUpper>ALT</codeDistVerUpper>
          <valDistVerUpper>2400</valDistVerUpper>
          <uomDistVerUpper>FT</uomDistVerUpper>
          <codeDistVerLower>HEI</codeDistVerLower>
          <valDistVerLower>0</valDistVerLower>
          <uomDistVerLower>FT</uomDistVerLower>
        </aseTFRArea>
        <aseTFRArea>
          <txtName>Area B</txtName>
          <codeDistVerUpper>STD</codeDistVerUpper>
          <valDistVerUpper>180</valDistVerUpper>
          <uomDistVerUpper>FL</uomDistVerUpper>
          <codeDistVerLower>ALT</codeDistVerLower>
          <valDistVerLower>2400</valDistVerLower>
          <uomDistVerLower>FT</uomDistVerLower>
        </aseTFRArea>
      </TFRAreaGroup>
      <txtDescrUSNS>RESTRICTED AIRSPACE &amp; SECURITY NOTICE.</txtDescrUSNS>
    </TfrNot>
  </Not></Add></Group>
</XNOTAM-Update>`;

test("TFR NOTAM validation strictly enforces ^\\d+/\\d+$ and blocks SSRF/traversal", () => {
  assert.equal(TfrDetail.normalizeNotam("9/2934"), "9/2934");
  assert.equal(TfrDetail.normalizeNotam(" 6/4116 "), "6/4116");
  assert.equal(TfrDetail.notamXmlUrl("9/2934"), "https://tfr.faa.gov/download/detail_9_2934.xml");

  const bad = [
    "",
    null,
    undefined,
    "../../etc/passwd",
    "9/2934/../secret",
    "9/2934?x=1",
    "9/2934#frag",
    "https://evil.example/9/2934",
    "9_2934",
    "abc/1234",
    "9/",
    "/2934",
    "9/2934/1",
  ];
  for (const input of bad) {
    assert.equal(TfrDetail.normalizeNotam(input), null, "should reject: " + String(input));
    assert.equal(TfrDetail.notamXmlUrl(input), null);
  }
});

test("/api/tfr-detail returns HTTP 400 for path traversal and invalid NOTAMs", async () => {
  const res = await tfrDetailHandler({
    request: new Request("https://exopace.net/api/tfr-detail?notam=../../etc/passwd"),
    env: {},
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.status, "invalid");
});

test("TFR detail XML parser handles permanent VIP TFR with UFN and AGL altitudes", () => {
  const now = Date.parse("2026-12-26T04:00:00Z");
  const d = TfrDetail.parseTfrDetailXml(SAMPLE_PERMANENT_VIP_XML, "9/2934", now);
  assert.equal(d.status, "live");
  assert.equal(d.notam, "9/2934");
  assert.equal(d.issued, "2015-10-08T05:55:00");
  assert.equal(d.untilFurtherNotice, true);
  assert.equal(d.expire.label, "Until further notice");
  assert.equal(d.upcoming, false);
  assert.equal(d.areas.length, 1);
  assert.equal(d.areas[0].lower.ref, "AGL");
  assert.equal(d.areas[0].upper.ref, "AGL");
  assert.equal(d.areas[0].altitudeLabel, "SFC to 1,500 ft AGL");
  assert.equal(d.summaryAltitude, "SFC to 1,500 ft AGL");
  assert.match(d.text, /PERMANENT VIP TFR/);
});

test("TFR detail XML parser preserves local time zones, mixed AGL/MSL/FL, and upcoming flag", () => {
  const now = Date.parse("2026-12-26T04:00:00Z");
  const d = TfrDetail.parseTfrDetailXml(SAMPLE_MULTI_AREA_LOCAL_TZ_XML, "6/4116", now);
  assert.equal(d.status, "live");
  assert.equal(d.timeZone, "CST");
  assert.equal(d.expirationTimeZone, "CDT");
  assert.equal(d.effective.label, "2026-12-27 07:00 CST");
  assert.equal(d.expire.label, "2027-03-14 06:59 CDT");
  assert.equal(d.untilFurtherNotice, false);
  assert.equal(d.upcoming, true);
  assert.equal(d.areas.length, 2);
  assert.equal(d.areas[0].altitudeLabel, "SFC to 2,400 ft MSL");
  assert.equal(d.areas[1].altitudeLabel, "2,400 ft MSL to FL180");
  assert.equal(d.areas[1].upper.uom, "FL");
  assert.equal(d.areas[1].upper.ref, "FL");
  assert.equal(d.text, "RESTRICTED AIRSPACE & SECURITY NOTICE.");

  /* Local CST (UTC-6) 07:00 must convert to 13:00 UTC, never 07:00 UTC. */
  assert.equal(
    TfrDetail.notamTimeToEpochMs("2026-12-27T07:00:00", "CST"),
    Date.UTC(2026, 11, 27, 13, 0, 0)
  );
  /* Unknown zone must return null rather than assuming UTC. */
  assert.equal(TfrDetail.notamTimeToEpochMs("2026-12-27T07:00:00", "LOCAL"), null);
});

test("TFR detail XML parser guards against FAA HTML app shell returned with HTTP 200", () => {
  const d = TfrDetail.parseTfrDetailXml("<!doctype html><html><body>TFR app shell</body></html>", "6/9999");
  assert.equal(d.status, "not_found");
  assert.deepEqual(d.areas, []);
});

test("airspace trimTfrs + trimTextOnlyTfrs keeps permanent old TFRs and surfaces text-only TFRs", () => {
  const list = [
    { notam_id: "9/2934", type: "VIP", facility: "ZFW", state: "TX", description: "Dallas permanent VIP", creation_date: "2015-10-08" },
    { notam_id: "6/1205", type: "SECURITY", facility: "ZAB", state: "TX", description: "US-Mexico border UAS TFR", creation_date: "2026-06-01" },
    { notam_id: "5/7224", type: "SECURITY", facility: "DCA", state: "DC", description: "Washington DC text notice", creation_date: "2025-11-12" },
  ];
  const shapes = {
    features: [
      {
        properties: { NOTAM_KEY: "9/2934-1-FDC-F", TITLE: "Dallas VIP", STATE: "TX", LEGAL: "VIP" },
        geometry: { type: "Polygon", coordinates: [[[-96.9, 32.8], [-96.7, 32.8], [-96.7, 32.9], [-96.9, 32.8]]] },
      },
    ],
  };
  const mapped = trimTfrs(list, shapes);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].notam, "9/2934");

  const textOnly = trimTextOnlyTfrs(list, mapped);
  assert.equal(textOnly.length, 2);
  assert.deepEqual(textOnly.map((t) => t.notam), ["6/1205", "5/7224"]);
});

test("NHC storms MapServer mapping and active-season cone/track FeatureCollection", () => {
  assert.deepEqual(mapServerLayersForBin("AT1"), { track: 7, cone: 8 });
  assert.deepEqual(mapServerLayersForBin("ep3"), { track: 189, cone: 190 });
  assert.deepEqual(mapServerLayersForBin("CP5"), { track: 371, cone: 372 });
  assert.equal(mapServerLayersForBin("XX9"), null);
  assert.equal(Object.keys(NHC_BIN_LAYERS).length, 15);

  const activeStorms = [
    {
      id: "ep182026",
      binNumber: "EP3",
      name: "Rachel",
      classification: "HU",
      intensity: "70",
      pressure: "977",
      latitudeNumeric: 19.8,
      longitudeNumeric: -112.5,
      lastUpdate: "2026-10-03T21:00:00.000Z",
    },
  ];
  const shapesByBin = {
    EP3: {
      cone: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Polygon", coordinates: [[[-112.5, 19.8], [-114, 21], [-111, 21.5], [-112.5, 19.8]]] },
            properties: {},
          },
        ],
      },
      track: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "LineString", coordinates: [[-112.5, 19.8], [-113.2, 20.9]] },
            properties: {},
          },
        ],
      },
    },
  };

  const payload = buildStormsPayload(activeStorms, shapesByBin, Date.parse("2026-10-03T22:00:00Z"));
  assert.equal(payload.status, "active");
  assert.equal(payload.count, 1);
  assert.equal(payload.features.length, 3);
  assert.deepEqual(payload.features.map((f) => f.properties.kind), ["storm", "cone", "forecast-track"]);
  assert.equal(payload.features[1].properties.id, "ep182026");
  assert.equal(payload.features[1].properties.name, "Rachel");
  assert.equal(payload.features[2].properties.name, "Rachel");
});

test("NHC /api/weather/storms distinguishes quiet (0 storms) from unavailable (NHC failure)", async () => {
  const origFetch = globalThis.fetch;
  try {
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount++;
      return new Response(JSON.stringify({ activeStorms: [] }), { status: 200 });
    };
    const quietRes = await stormsHandler({ request: new Request("https://exopace.net/api/weather/storms") });
    assert.equal(quietRes.status, 200);
    const quietBody = await quietRes.json();
    assert.equal(quietBody.status, "quiet");
    assert.equal(quietBody.count, 0);
    assert.deepEqual(quietBody.features, []);
    assert.equal(fetchCount, 1, "must skip MapServer cone requests when 0 active storms");

    globalThis.fetch = async () => new Response("upstream error", { status: 503 });
    const errRes = await stormsHandler({ request: new Request("https://exopace.net/api/weather/storms") });
    assert.equal(errRes.status, 200);
    const errBody = await errRes.json();
    assert.equal(errBody.status, "unavailable");
    assert.equal(errBody.count, 0);
    assert.equal(errRes.headers.get("cache-control"), "no-store");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Kyoto Dst parsing, storm level classification, and Space Weather integration", () => {
  assert.equal(SpaceWeather.dstStormLevel(5), "QUIET");
  assert.equal(SpaceWeather.dstStormLevel(-19), "QUIET");
  assert.equal(SpaceWeather.dstStormLevel(-20), "MODERATE");
  assert.equal(SpaceWeather.dstStormLevel(-49), "MODERATE");
  assert.equal(SpaceWeather.dstStormLevel(-50), "STORM");
  assert.equal(SpaceWeather.dstStormLevel(-100), "STORM");
  assert.equal(SpaceWeather.dstStormLevel(-101), "SEVERE");

  const sample = [
    { time_tag: "2026-12-26T00:00:00", dst: -10 },
    { time_tag: "2026-12-26T01:00:00", dst: -12 },
    { time_tag: "2026-12-26T02:00:00", dst: -11 },
    { time_tag: "2026-12-26T03:00:00", dst: -11 },
    { time_tag: "2026-12-26T04:00:00", dst: -22 },
  ];
  const now = Date.parse("2026-12-26T04:30:00Z");
  const parsed = SpaceWeather.parseDst(sample, now);
  assert.equal(parsed.valueNt, -22);
  assert.equal(parsed.timeTag, "2026-12-26T04:00:00.000Z");
  assert.equal(parsed.stormLevel, "MODERATE");
  assert.equal(parsed.change3hNt, -10);
  assert.equal(parsed.stale, false);

  const line = SpaceWeather.dstLine(parsed);
  assert.equal(line, "Kyoto Dst -22 nT (MODERATE · 3h -10 nT)");

  const norm = SpaceWeather.normalize(
    { "0": { G: { Scale: "0", Text: "none" }, R: { Scale: "0", Text: "none" }, S: { Scale: "0", Text: "none" } } },
    [["time_tag", "Kp"], ["2026-12-26 03:00:00.000", "1.33"]],
    now,
    null,
    null,
    null,
    null,
    sample
  );
  assert.equal(norm.dst.valueNt, -22);
  assert.equal(norm.dst.stormLevel, "MODERATE");
  const desc = SpaceWeather.describe(norm, now);
  assert.ok(desc.line.includes("Kyoto Dst -22 nT"), "describe.line should include Kyoto Dst");
  assert.ok(desc.detail.some((l) => l.includes("Kyoto Dst -22 nT")), "describe.detail should include Kyoto Dst");
});

import fs from "node:fs";
import path from "node:path";

test("Wave 14 wiring: sw.js exopace-moc-v185 bypasses /api/tfr-detail & /api/weather/storms, mission/index.html uses 1.5s idle cadence", () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v185";/);
  assert.ok(sw.includes('p.startsWith("/api/tfr-detail")'), "sw.js should bypass /api/tfr-detail");
  assert.ok(sw.includes('p.startsWith("/api/weather/storms")'), "sw.js should bypass /api/weather/storms");

  const mission = fs.readFileSync(path.join(root, "mission/index.html"), "utf8");
  assert.ok(mission.includes("maximumRenderTimeChange: 1.5"), "mission/index.html options should use 1.5");
  assert.ok(mission.includes("v.scene.maximumRenderTimeChange = 1.5;"), "mission/index.html scene property should use 1.5");
  assert.ok(!mission.includes("maximumRenderTimeChange: 0.25"), "old 0.25 option should be removed");
  assert.ok(!mission.includes("v.scene.maximumRenderTimeChange = 0.25"), "old 0.25 scene property should be removed");
  const mjs = fs.readFileSync(path.join(root, "mission/mission.js"), "utf8");
  assert.ok(mjs.includes("scene.maximumRenderTimeChange = 1.5;"), "mission/mission.js should use 1.5");
  assert.ok(!mjs.includes("maximumRenderTimeChange = 0.25"), "mission/mission.js should not reset cadence to 0.25");
});
