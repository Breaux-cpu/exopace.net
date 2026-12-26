import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

const zones = require(path.join(ROOT, "assets/exo-marine-zones.js"));
const marineWarnings = require(path.join(ROOT, "assets/exo-marine-warnings.js"));
const vaac = require(path.join(ROOT, "assets/exo-vaac.js"));
const { handleMarineWarnings } = await import("../functions/api/marine-warnings.js");
const { handleVaac } = await import("../functions/api/vaac.js");

test("marine-zones: bundles all 699 NWS coastal + offshore zones with valid coordinates", () => {
  assert.equal(zones.COUNT, 699);
  for (const [id, row] of Object.entries(zones.ZONES)) {
    assert.match(id, /^[A-Z]{2}Z\d{3}$/);
    assert.equal(row.length, 3);
    assert.ok(Number.isFinite(row[0]) && row[0] >= -90 && row[0] <= 90, id + " lat");
    assert.ok(Number.isFinite(row[1]) && row[1] >= -180 && row[1] <= 180, id + " lon");
    assert.ok(typeof row[2] === "string" && row[2].length > 0, id + " name");
  }
  assert.equal(zones.extractId("https://api.weather.gov/zones/forecast/PZZ450"), "PZZ450");
  assert.equal(zones.extractId("lmz844"), "LMZ844");
  assert.equal(zones.extractId("invalid"), "");

  const pac = zones.lookup("https://api.weather.gov/zones/forecast/PZZ450");
  assert.ok(pac && !pac.isGreatLakes);
  const gl = zones.lookup("LMZ844");
  assert.ok(gl && gl.isGreatLakes === true);
});

test("marine-warnings: keeps Gale & Small Craft, drops Updates, plots via centroids and antimeridian-safe mean", () => {
  const sample = {
    features: [
      {
        id: "https://api.weather.gov/alerts/a1",
        geometry: null,
        properties: {
          id: "urn:oid:1",
          status: "Actual",
          messageType: "Alert",
          event: "Gale Warning",
          severity: "Moderate",
          urgency: "Expected",
          headline: "Gale Warning issued",
          areaDesc: "Coastal Waters from Pt. St. George to Cape Mendocino",
          description: "* WHAT...South winds 25 to 35 kt.\n* WHERE...PZZ450.\n* WHEN...Until 12Z.",
          affectedZones: ["https://api.weather.gov/zones/forecast/PZZ450"],
          ends: "2026-12-26T12:00:00Z",
        },
      },
      {
        id: "https://api.weather.gov/alerts/a2",
        geometry: null,
        properties: {
          id: "urn:oid:2",
          status: "Actual",
          messageType: "Update",
          event: "Gale Warning",
          severity: "Moderate",
          affectedZones: ["https://api.weather.gov/zones/forecast/PZZ450"],
        },
      },
      {
        id: "https://api.weather.gov/alerts/a3",
        geometry: null,
        properties: {
          id: "urn:oid:3",
          status: "Actual",
          messageType: "Alert",
          event: "Small Craft Advisory",
          severity: "Minor",
          areaDesc: "Lake Michigan",
          geocode: { UGC: ["LMZ844"] },
          ends: "2026-12-26T18:00:00Z",
        },
      },
      {
        id: "https://api.weather.gov/alerts/a4",
        geometry: null,
        properties: {
          id: "urn:oid:4",
          status: "Actual",
          messageType: "Alert",
          event: "Storm Warning",
          severity: "Severe",
          areaDesc: "Western Aleutians",
          affectedZones: ["https://api.weather.gov/zones/forecast/PKZ011"],
          ends: "2026-12-26T09:00:00Z",
        },
      },
      {
        id: "https://api.weather.gov/alerts/a5",
        geometry: { type: "Point", coordinates: [-70.5, 42.1] },
        properties: {
          id: "urn:oid:5",
          status: "Actual",
          messageType: "Alert",
          event: "Special Marine Warning",
          severity: "Severe",
          areaDesc: "Fallback geometry test",
          affectedZones: ["https://api.weather.gov/zones/forecast/ZZZ999"],
        },
      },
    ],
  };

  const out = marineWarnings.normalize(sample, Date.UTC(2026, 11, 26, 4, 0, 0), zones);
  assert.equal(out.count, 4);
  assert.equal(out.skippedUpdates, 1);
  assert.equal(out.plottedCount, 4);
  assert.equal(out.unmappedCount, 0);
  assert.equal(out.greatLakesCount, 1);
  assert.equal(out.warnings[0].event, "Storm Warning");
  assert.equal(out.warnings[1].event, "Special Marine Warning");
  assert.equal(out.warnings[1].geomSource, "geometry");
  assert.equal(out.warnings[2].event, "Gale Warning");
  assert.equal(out.warnings[2].geomSource, "zone-centroid");
  assert.match(out.warnings[2].what, /South winds 25 to 35 kt/);
  assert.equal(out.warnings[3].event, "Small Craft Advisory");
  assert.equal(out.warnings[3].isGreatLakes, true);

  // Antimeridian mean check: +179 and -179 should average near ±180, NOT 0
  const anti = marineWarnings.circularCentroid([[52, 179], [52, -179]]);
  assert.ok(Math.abs(anti.lon) > 178, "antimeridian lon should stay near 180, got " + anti.lon);
});

test("marine-warnings: describe reports quiet, stale, and unavailable honestly", () => {
  const now = Date.UTC(2026, 11, 26, 5, 0, 0);
  assert.equal(marineWarnings.describe(null, now).level, "unavailable");
  assert.equal(marineWarnings.describe({ ok: false, warnings: [] }, now).level, "unavailable");

  const quiet = marineWarnings.describe({
    ok: true,
    fetchedAt: new Date(now - 60000).toISOString(),
    stale: false,
    warnings: [],
    bySeverity: { severe: 0, moderate: 0, minor: 0, other: 0 },
  }, now);
  assert.equal(quiet.level, "quiet");
  assert.equal(quiet.stale, false);
  assert.match(quiet.summary, /Quiet/);

  const stale = marineWarnings.describe({
    ok: true,
    fetchedAt: new Date(now - 45 * 60 * 1000).toISOString(),
    stale: false,
    warnings: [{ id: "1", event: "Gale Warning", severity: "Moderate" }],
    bySeverity: { severe: 0, moderate: 1, minor: 0, other: 0 },
  }, now);
  assert.equal(stale.stale, true);
  assert.equal(stale.level, "moderate");
  assert.match(stale.freshness, /Stale/);
});

test("api/marine-warnings: live fetch, KV stale fallback, and method guard", async () => {
  const kvStore = new Map();
  const env = {
    TLE_KV: {
      async get(k) { return kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null; },
      async put(k, v) { kvStore.set(k, v); },
    },
  };
  const fakeNws = {
    features: [{
      id: "urn:1",
      geometry: null,
      properties: {
        status: "Actual",
        messageType: "Alert",
        event: "Gale Warning",
        severity: "Moderate",
        affectedZones: ["https://api.weather.gov/zones/forecast/PZZ450"],
      },
    }],
  };

  const r405 = await handleMarineWarnings({ request: new Request("https://exopace.net/api/marine-warnings", { method: "POST" }), env }, { cache: null });
  assert.equal(r405.status, 405);

  const rLive = await handleMarineWarnings(
    { request: new Request("https://exopace.net/api/marine-warnings"), env },
    { cache: null, fetch: async () => new Response(JSON.stringify(fakeNws), { status: 200 }) }
  );
  assert.equal(rLive.status, 200);
  const bLive = await rLive.json();
  assert.equal(bLive.count, 1);
  assert.equal(bLive.stale, false);

  const rStale = await handleMarineWarnings(
    { request: new Request("https://exopace.net/api/marine-warnings"), env },
    { cache: null, fetch: async () => { throw new Error("timeout"); } }
  );
  assert.equal(rStale.status, 200);
  assert.equal(rStale.headers.get("x-exopace-cache"), "STALE");
  const bStale = await rStale.json();
  assert.equal(bStale.stale, true);
  assert.equal(bStale.count, 1);
});

test("vaac: parseIndex restricts strictly to past 24 hours block and keeps newest per volcano", () => {
  const html = `
    <dt>Advisories from the past 24 hours</dt>
    <div class="row">
      <div class="column">
        <a href="volcanoes/REVENTADOR.html">REVENTADOR ECUADOR</a><BR>
        <a href="volcanoes/REVENTADOR.html">REVENTADOR ECUADOR</a><BR>
        <a href="volcanoes/POPOCATEPETL.html">POPOCATEPETL MEXICO</a><BR>
      </div>
      <div class="column">
        <a href="/VAAC/ARCH26/REVE/2026L260349.html">0349 UTC</a> <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX21_20261226_0349.xml">(XML)</a> <a href="/products/atmosphere/vaac/volcanoes/kml_files/REVENTADOR_ASH_202612260349.kml">(KML)</a><br />
        <a href="/VAAC/ARCH26/REVE/2026L260345.html">0345 UTC</a> <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX21_20261226_0345.xml">(XML)</a><br />
        <a href="/VAAC/ARCH26/POPO/2026L260130.html">0130 UTC</a> <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX22_20261226_0130.xml">(XML)</a><br />
      </div>
    </div>
    <dt>Archive of old advisories</dt>
    <a href="volcanoes/KILAUEA.html">KILAUEA HAWAII</a>
    <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX20_20261214_1200.xml">(XML)</a>
  `;
  const list = vaac.parseIndex(html);
  assert.equal(list.length, 2);
  assert.equal(list[0].volcanoLabel, "REVENTADOR ECUADOR");
  assert.match(list[0].xmlUrl, /FVXX21_20261226_0349\.xml$/);
  assert.equal(list[1].volcanoLabel, "POPOCATEPETL MEXICO");
  assert.ok(!list.some((x) => /KILAUEA/i.test(x.volcanoLabel)));
});

test("vaac: parseIwxxm extracts obs +6/+12/+18h polygons, drops ended advisories, and handles malformed XML", () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <MeteorologicalBulletin><meteorologicalInformation><VolcanicAshAdvisory>
    <issueTime><gml:TimeInstant><gml:timePosition>2026-12-26T03:49:00Z</gml:timePosition></gml:TimeInstant></issueTime>
    <issuingVolcanicAshAdvisoryCentre><Unit><timeSlice><UnitTimeSlice><name>WASHINGTON</name></UnitTimeSlice></timeSlice></Unit></issuingVolcanicAshAdvisoryCentre>
    <volcano><EruptingVolcano><name>REVENTADOR 352010</name><position><gml:Point><gml:pos>-0.083 -77.650</gml:pos></gml:Point></position></EruptingVolcano></volcano>
    <stateOrRegion>ECUADOR</stateOrRegion>
    <summitElevation uom="[ft_i]">11686</summitElevation>
    <advisoryNumber>2026/1375</advisoryNumber>
    <eruptionDetails>ONGOING VA EMS</eruptionDetails>
    <observation><VolcanicAshObservedOrEstimatedConditions status="IDENTIFIABLE">
      <phenomenonTime><gml:TimeInstant><gml:timePosition>2026-12-26T03:20:00Z</gml:timePosition></gml:TimeInstant></phenomenonTime>
      <ashCloud><VolcanicAshCloudObservedOrEstimated><ashCloudExtent><aixm:AirspaceVolume>
        <aixm:upperLimit uom="FL">150</aixm:upperLimit><aixm:lowerLimit>GND</aixm:lowerLimit>
        <gml:posList>0.017 -77.867 -0.117 -77.867 -0.083 -77.650 0.017 -77.867</gml:posList>
      </aixm:AirspaceVolume></ashCloudExtent><directionOfMotion>270</directionOfMotion><speedOfMotion>5</speedOfMotion></VolcanicAshCloudObservedOrEstimated></ashCloud>
    </VolcanicAshObservedOrEstimatedConditions></observation>
    <forecast><VolcanicAshForecastConditions status="PROVIDED">
      <phenomenonTime><gml:TimeInstant><gml:timePosition>2026-12-26T09:30:00Z</gml:timePosition></gml:TimeInstant></phenomenonTime>
      <ashCloud><VolcanicAshCloudForecast><ashCloudExtent><aixm:AirspaceVolume>
        <aixm:upperLimit uom="FL">150</aixm:upperLimit><aixm:lowerLimit>GND</aixm:lowerLimit>
        <gml:posList>0.100 -77.817 -0.033 -77.900 -0.083 -77.650 0.100 -77.817</gml:posList>
      </aixm:AirspaceVolume></ashCloudExtent></VolcanicAshCloudForecast></ashCloud>
    </VolcanicAshForecastConditions></forecast>
    <forecast><VolcanicAshForecastConditions status="PROVIDED">
      <phenomenonTime><gml:TimeInstant><gml:timePosition>2026-12-26T15:30:00Z</gml:timePosition></gml:TimeInstant></phenomenonTime>
      <ashCloud><VolcanicAshCloudForecast><ashCloudExtent><aixm:AirspaceVolume>
        <aixm:upperLimit uom="FL">150</aixm:upperLimit><aixm:lowerLimit>GND</aixm:lowerLimit>
        <gml:posList>0.050 -77.717 -0.083 -77.667 -0.067 -77.650 0.050 -77.717</gml:posList>
      </aixm:AirspaceVolume></ashCloudExtent></VolcanicAshCloudForecast></ashCloud>
    </VolcanicAshForecastConditions></forecast>
    <forecast><VolcanicAshForecastConditions status="PROVIDED">
      <phenomenonTime><gml:TimeInstant><gml:timePosition>2026-12-26T21:30:00Z</gml:timePosition></gml:TimeInstant></phenomenonTime>
      <ashCloud><VolcanicAshCloudForecast><ashCloudExtent><aixm:AirspaceVolume>
        <aixm:upperLimit uom="FL">150</aixm:upperLimit><aixm:lowerLimit>GND</aixm:lowerLimit>
        <gml:posList>0.117 -77.633 -0.083 -77.667 -0.083 -77.650 0.117 -77.633</gml:posList>
      </aixm:AirspaceVolume></ashCloudExtent></VolcanicAshCloudForecast></ashCloud>
    </VolcanicAshForecastConditions></forecast>
    <remarks>VA DETECTED ON STLT.</remarks>
  </VolcanicAshAdvisory></meteorologicalInformation></MeteorologicalBulletin>`;

  const parsed = vaac.parseIwxxm(sampleXml, { xmlUrl: "https://www.ospo.noaa.gov/x.xml" });
  assert.ok(parsed);
  assert.equal(parsed.volcanoName, "REVENTADOR");
  assert.equal(parsed.volcanoNumber, "352010");
  assert.equal(parsed.issuingCentre, "WASHINGTON");
  assert.equal(parsed.maxFl, "FL150");
  assert.equal(parsed.ended, false);
  assert.equal(parsed.observed.clouds[0].directionDeg, 270);
  assert.equal(parsed.observed.clouds[0].speedKt, 5);
  assert.deepEqual(parsed.forecasts.map((f) => f.leadHours), [6, 12, 18]);
  assert.equal(parsed.polygonCount, 4);

  const endedXml = `<VolcanicAshAdvisory>
    <volcano><EruptingVolcano><name>SANTA MARIA 342030</name><position><gml:Point><gml:pos>14.750 -91.550</gml:pos></gml:Point></position></EruptingVolcano></volcano>
    <eruptionDetails>VA EMS ENDED</eruptionDetails>
    <observation><VolcanicAshObservedOrEstimatedConditions status="NOT_IDENTIFIABLE"></VolcanicAshObservedOrEstimatedConditions></observation>
  </VolcanicAshAdvisory>`;
  const ended = vaac.parseIwxxm(endedXml);
  assert.ok(ended && ended.ended === true);

  assert.equal(vaac.parseIwxxm(""), null);
  assert.equal(vaac.parseIwxxm("<html>not xml</html>"), null);
  assert.equal(vaac.matchSigmet(parsed, [{ rawSigmet: "VA REVENTADOR FL150" }]), true);
  assert.equal(vaac.matchSigmet(parsed, [{ rawSigmet: "VA SHEVELUCH FL200", lat: 56.65, lon: 161.36 }]), false);
});

test("api/vaac: labels Americas coverage, drops ended advisories, and serves KV stale fallback", async () => {
  const kvStore = new Map();
  const env = {
    TLE_KV: {
      async get(k) { return kvStore.has(k) ? JSON.parse(kvStore.get(k)) : null; },
      async put(k, v) { kvStore.set(k, v); },
    },
  };
  const indexHtml = `<dt>Advisories from the past 24 hours</dt>
    <a href="volcanoes/POPOCATEPETL.html">POPOCATEPETL MEXICO</a>
    <a href="volcanoes/SANTAMARIA.html">SANTA MARIA GUATEMALA</a>
    <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX22_20261226_0130.xml">(XML)</a>
    <a href="/products/atmosphere/vaac/volcanoes/xml_files/FVXX20_20261225_0513.xml">(XML)</a>`;
  const popoXml = `<VolcanicAshAdvisory><issueTime><gml:TimeInstant><gml:timePosition>2026-12-26T01:30:00Z</gml:timePosition></gml:TimeInstant></issueTime>
    <volcano><EruptingVolcano><name>POPOCATEPETL 341090</name><position><gml:Point><gml:pos>19.017 -98.617</gml:pos></gml:Point></position></EruptingVolcano></volcano>
    <eruptionDetails>PSBL VA EMS</eruptionDetails></VolcanicAshAdvisory>`;
  const smXml = `<VolcanicAshAdvisory><issueTime><gml:TimeInstant><gml:timePosition>2026-12-25T05:13:00Z</gml:timePosition></gml:TimeInstant></issueTime>
    <volcano><EruptingVolcano><name>SANTA MARIA 342030</name><position><gml:Point><gml:pos>14.750 -91.550</gml:pos></gml:Point></position></EruptingVolcano></volcano>
    <eruptionDetails>VA EMS ENDED</eruptionDetails></VolcanicAshAdvisory>`;

  const mockFetch = async (url) => {
    if (url.includes("messages.html")) return new Response(indexHtml, { status: 200 });
    if (url.includes("FVXX22")) return new Response(popoXml, { status: 200 });
    if (url.includes("FVXX20")) return new Response(smXml, { status: 200 });
    return new Response("not found", { status: 404 });
  };

  const rLive = await handleVaac(
    { request: new Request("https://exopace.net/api/vaac"), env },
    { cache: null, fetch: mockFetch }
  );
  assert.equal(rLive.status, 200);
  const bLive = await rLive.json();
  assert.equal(bLive.coverage, "Americas (Washington VAAC)");
  assert.equal(bLive.count, 1);
  assert.equal(bLive.endedDropped, 1);
  assert.equal(bLive.advisories[0].volcanoName, "POPOCATEPETL");

  const rStale = await handleVaac(
    { request: new Request("https://exopace.net/api/vaac"), env },
    { cache: null, fetch: async () => { throw new Error("ospo down"); } }
  );
  assert.equal(rStale.status, 200);
  assert.equal(rStale.headers.get("x-exopace-cache"), "STALE");
  const bStale = await rStale.json();
  assert.equal(bStale.stale, true);
  assert.equal(bStale.count, 1);
});

test("wave15: sw.js, mission/index.html wiring, and zero purple/Inter/stars brand compliance", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v184"/);
  assert.ok(sw.includes('p.startsWith("/api/marine-warnings")'));
  assert.ok(sw.includes('p.startsWith("/api/vaac")'));

  const html = fs.readFileSync(path.join(ROOT, "mission/index.html"), "utf8");
  assert.ok(html.includes('id="exo-mar"'));
  assert.ok(html.includes('id="exo-mar-panel"'));
  assert.ok(html.includes('exo-vaac-list'));
  assert.ok(html.includes("AMERICAS (WASHINGTON VAAC)"));

  const wave15Files = [
    "assets/exo-marine-zones.js",
    "assets/exo-marine-warnings.js",
    "assets/exo-marine-warnings-ui.js",
    "assets/exo-vaac.js",
    "assets/exo-volcanoes-ui.js",
    "functions/api/marine-warnings.js",
    "functions/api/vaac.js",
  ];
  for (const rel of wave15Files) {
    const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.ok(!/purple|#8b5cf6|#a855f7|#9333ea|#7c3aed/i.test(txt), rel + " must not contain purple");
    assert.ok(!/font-family:[^;]*Inter\b/i.test(txt), rel + " must not use Inter font");
    assert.ok(!/\bstarfield\b|\bstars\b/i.test(txt), rel + " must not reference stars");
  }
});

import vm from "node:vm";
test("wave15: every browser asset parses cleanly without syntax errors", () => {
  const browserAssets = [
    "assets/exo-marine-zones.js",
    "assets/exo-marine-warnings.js",
    "assets/exo-marine-warnings-ui.js",
    "assets/exo-vaac.js",
    "assets/exo-volcanoes-ui.js",
  ];
  for (const rel of browserAssets) {
    const code = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.doesNotThrow(() => new vm.Script(code, { filename: rel }), rel + " must parse cleanly");
  }
});
