import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { onRequest } from "../functions/api/space-weather.js";

const require = createRequire(import.meta.url);
const WX = require("../assets/exo-space-weather.js");

const NOW = Date.parse("2026-12-26T04:15:00Z");

function makeProtonSeries(flux10Values, flux100Values, sat = 18, endIso = "2026-12-26T04:10:00Z") {
  const endMs = Date.parse(endIso);
  const rows = [];
  const n = flux10Values.length;
  for (let i = 0; i < n; i++) {
    const t = new Date(endMs - (n - 1 - i) * 5 * 60 * 1000).toISOString();
    rows.push({ time_tag: t, satellite: sat, flux: flux10Values[i], energy: ">=10 MeV" });
    if (flux100Values && flux100Values[i] !== undefined) {
      rows.push({ time_tag: t, satellite: sat, flux: flux100Values[i], energy: ">=100 MeV" });
    }
    rows.push({ time_tag: t, satellite: sat, flux: 0.1, energy: ">=50 MeV" });
  }
  return rows;
}

test("sScaleFromProtonFlux maps NOAA S-scale thresholds accurately", () => {
  assert.equal(WX.sScaleFromProtonFlux(0.27), 0);
  assert.equal(WX.sScaleFromProtonFlux(9.99), 0);
  assert.equal(WX.sScaleFromProtonFlux(10), 1);
  assert.equal(WX.sScaleFromProtonFlux(100), 2);
  assert.equal(WX.sScaleFromProtonFlux(1000), 3);
  assert.equal(WX.sScaleFromProtonFlux(10000), 4);
  assert.equal(WX.sScaleFromProtonFlux(100000), 5);
  assert.equal(WX.sScaleFromProtonFlux(-1), null);
  assert.equal(WX.sScaleFromProtonFlux(null), null);
});

test("parseProtons extracts >=10 & >=100 MeV, computes 6h FALLING/RISING/STEADY trend, drops negative sentinels", () => {
  // Falling: first 12 samples 0.40, last 12 samples 0.25 -> ratio 0.625 < 0.8 => FALLING
  const falling10 = [...Array(12).fill(0.40), ...Array(12).fill(0.25)];
  const falling100 = [...Array(12).fill(0.24), ...Array(12).fill(0.23)];
  const series = makeProtonSeries(falling10, falling100, 18);
  // Inject a negative missing-data sentinel and reverse order to prove sorting & filtering
  series.push({ time_tag: "2026-12-26T04:12:00Z", satellite: 18, flux: -999, energy: ">=10 MeV" });
  series.reverse();

  const p = WX.parseProtons(series, NOW);
  assert.ok(p);
  assert.equal(p.flux10, 0.25);
  assert.equal(p.flux100, 0.23);
  assert.equal(p.peak10, 0.4);
  assert.equal(p.trend, "FALLING");
  assert.equal(p.sScaleDerived, 0);
  assert.equal(p.satellite, "GOES-18");
  assert.equal(p.stale, false);

  const line = WX.protonsLine(p);
  assert.match(line, /^Protons >=10 MeV 0.25 pfu · >=100 MeV 0.23 pfu · 6h FALLING · GOES-18$/);
  assert.ok(!/S0/.test(line), "does not show S0 badge");

  // Rising S2 event
  const rising10 = [...Array(12).fill(20), ...Array(12).fill(150)];
  const pRise = WX.parseProtons(makeProtonSeries(rising10, Array(24).fill(5), 19), NOW);
  assert.equal(pRise.trend, "RISING");
  assert.equal(pRise.sScaleDerived, 2);
  assert.match(WX.protonsLine(pRise), /150.0 pfu.*6h RISING · S2 · GOES-19/);

  // Steady & stale (> 30 min old)
  const steady10 = Array(24).fill(0.30);
  const pStale = WX.parseProtons(makeProtonSeries(steady10, null, 18, "2026-12-26T03:00:00Z"), NOW);
  assert.equal(pStale.trend, "STEADY");
  assert.equal(pStale.stale, true);
  assert.match(WX.protonsLine(pStale), /\(stale\)$/);
});

test("describe() places protonsLine directly beneath the S-scale line", () => {
  const scales = { "0": { G: { Scale: "0", Text: "none" }, R: { Scale: "0", Text: "none" }, S: { Scale: "0", Text: "none" }, DateStamp: "2026-12-26", TimeStamp: "04:00:00" } };
  const kp = [["time_tag", "Kp"], ["2026-12-26 03:00:00.000", "1.67"]];
  const protons = makeProtonSeries([...Array(12).fill(0.40), ...Array(12).fill(0.27)], Array(24).fill(0.23), 18);
  const norm = WX.normalize(scales, kp, NOW, null, null, null, protons);
  assert.ok(norm.protons);
  const desc = WX.describe(norm, NOW);
  assert.match(desc.detail[1], /Solar radiation S0/);
  assert.match(desc.detail[2], /^Protons >=10 MeV 0.27 pfu · >=100 MeV 0.23 pfu · 6h FALLING · GOES-18$/);
});

test("/api/space-weather falls back to GOES secondary protons when primary fails or is stale", async () => {
  const origFetch = globalThis.fetch;
  const seen = [];
  const scales = { "0": { G: { Scale: "0", Text: "none" }, R: { Scale: "0", Text: "none" }, S: { Scale: "0", Text: "none" }, DateStamp: "2026-12-26", TimeStamp: "04:00:00" } };
  const kp = [["time_tag", "Kp"], ["2026-12-26 03:00:00.000", "2.00"]];
  const freshSecondary = makeProtonSeries(Array(24).fill(0.31), Array(24).fill(0.22), 19, new Date(Date.now() - 5 * 60 * 1000).toISOString());

  globalThis.fetch = async (url) => {
    const u = String(url);
    seen.push(u);
    if (u.includes("noaa-scales.json")) return new Response(JSON.stringify(scales), { status: 200 });
    if (u.includes("noaa-planetary-k-index.json")) return new Response(JSON.stringify(kp), { status: 200 });
    if (u.includes("goes/primary/integral-protons-plot-6-hour.json")) return new Response("err", { status: 503 });
    if (u.includes("goes/secondary/integral-protons-plot-6-hour.json")) return new Response(JSON.stringify(freshSecondary), { status: 200 });
    return new Response("[]", { status: 200 });
  };
  try {
    const res = await onRequest({ request: new Request("https://exopace.net/api/space-weather") });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "live");
    assert.ok(body.protons);
    assert.equal(body.protons.satellite, "GOES-19");
    assert.equal(body.protons.flux10, 0.31);
    assert.ok(seen.some((u) => u.includes("goes/secondary/integral-protons-plot-6-hour.json")));
  } finally {
    globalThis.fetch = origFetch;
  }
});
