import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseBox, trim, extractAltim, extractCeilingFt } from "../functions/api/weather/metar.js";

const require = createRequire(import.meta.url);
const MO = require("../assets/exo-metar-obs.js");

test("metar bbox is validated, ordered, rounded and capped", () => {
  assert.deepEqual(parseBox("36.04,-89.4,34.96,-91.06"), [35, -91.1, 36, -89.4]);
  assert.equal(parseBox("1,2,3"), null);
  assert.equal(parseBox("0,0,40,10"), null); // 40 degrees tall
  assert.equal(parseBox("0,-200,1,1"), null);
});

test("metar rows preserve existing fields and add altim + ceilingFt", () => {
  const rows = [
    { icaoId: "KDYR", name: "Dyersburg Rgnl, TN, US", lat: 35.9957, lon: -89.4057, fltCat: "IFR", obsTime: 1796489760, wdir: 160, wspd: 4, visib: "10+", altim: 1020.7, clouds: [{ cover: "SCT", base: 300 }, { cover: "OVC", base: 500 }, { cover: "BKN", base: 1200 }], temp: 16.1, rawOb: "METAR KDYR 051656Z AUTO 16004KT 10SM OVC005 16/15 A3014" },
    { icaoId: "KIAH", name: "Houston Intercontinental", lat: 29.98, lon: -95.34, fltCat: "VFR", obsTime: 1796489760, wdir: 140, wspd: 6, visib: "10+", clouds: [{ cover: "FEW", base: 4000 }], temp: 10.6, rawOb: "METAR KIAH 260200Z 14006KT 10SM FEW040 11/03 A3032" },
    { icaoId: "XXXX", lat: "nope", lon: 1 },
    { name: "no id", lat: 1, lon: 1 },
  ];
  const out = trim(rows);
  assert.equal(out.length, 2);
  assert.equal(out[0].cat, "IFR");
  assert.equal(out[0].clouds[1].base, 500);
  assert.equal(out[0].altim, 1020.7);
  assert.equal(out[0].ceilingFt, 500);
  assert.ok(out[0].raw.startsWith("METAR KDYR"));
  assert.equal(out[1].altim, 1026.8);
  assert.equal(out[1].ceilingFt, null);
});

test("extractAltim and extractCeilingFt handle edge cases", () => {
  assert.equal(extractAltim({ altim: 1013.25 }), 1013.3);
  assert.equal(extractAltim({ rawOb: "METAR EGLL 260200Z 25008KT 9999 FEW030 07/04 Q1022" }), 1022);
  assert.equal(extractAltim({ rawOb: "METAR KMEM 260200Z 18005KT 10SM CLR 10/03 A3032" }), 1026.8);
  assert.equal(extractAltim({}), null);
  assert.equal(extractCeilingFt([{ cover: "FEW", base: 1200 }, { cover: "SCT", base: 2000 }]), null);
  assert.equal(extractCeilingFt([{ cover: "BKN", base: 3900 }, { cover: "OVC", base: 2400 }]), 2400);
  assert.equal(extractCeilingFt([{ cover: "VV", base: 200 }]), 200);
  assert.equal(extractCeilingFt([]), null);
});

test("nearest-airport METAR helper picks closest station and formats readout", () => {
  const nowMs = 1796490660 * 1000; // 15 min after obsTime 1796489760
  const stations = [
    { id: "KMEM", lat: 35.0424, lon: -89.9767, cat: "VFR", obs: 1796489760, wdir: 140, wspd: 6, visib: "10+", altim: 1026.8, ceilingFt: null },
    { id: "KNQA", lat: 35.3567, lon: -89.8703, cat: "MVFR", obs: 1796489760, wdir: 160, wspd: 8, wgst: 14, visib: 5, altim: 1021.4, ceilingFt: 2500 },
  ];
  const nearest = MO.pickNearestMetar(stations, 35.3418, -89.897);
  assert.equal(nearest.id, "KNQA");
  assert.ok(nearest.distanceKm < 5);
  const line = MO.formatMetarLine(nearest, nowMs);
  assert.match(line, /^KNQA \(3 km\) · MVFR · 160° 8 kt G14 · Vis 5 SM · CIG 2,500 ft · 1021\.4 hPa · 15m ago$/);
  const vfrLine = MO.formatMetarLine(Object.assign({}, stations[0], { distanceKm: 34.2 }), nowMs);
  assert.equal(vfrLine, "KMEM (34 km) · VFR · 140° 6 kt · Vis 10+ SM · 1026.8 hPa · 15m ago");
  assert.equal(MO.bboxForObserver(35.34, -89.9, 0.75), "34.59,-90.65,36.09,-89.15");
});

test("card text is plain language", () => {
  const src = readFileSync(new URL("../assets/exo-avwx.js", import.meta.url), "utf8");
  const win = {};
  new Function("window", "document", src)(win, {});
  const t = win.EXO_AVWX._test;
  assert.equal(t.cloudText([{ cover: "OVC", base: 500 }]), "overcast at 500 ft");
  assert.equal(t.cloudText([{ cover: "CLR", base: null }]), "clear");
  assert.equal(t.windText({ wdir: 160, wspd: 4 }), "from 160° at 4 kt");
  assert.equal(t.windText({ wdir: "VRB", wspd: 3, wgst: 15 }), "variable at 3 kt, gusts 15 kt");
  assert.equal(t.windText({ wdir: 0, wspd: 0 }), "calm");
  assert.equal(t.visText("10+"), "10 miles or more");
  assert.deepEqual(Object.keys(t.CAT), ["VFR", "MVFR", "IFR", "LIFR"]);
});
