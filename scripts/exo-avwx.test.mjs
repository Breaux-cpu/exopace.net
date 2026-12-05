import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBox, trim } from "../functions/api/weather/metar.js";

test("metar bbox is validated, ordered, rounded and capped", () => {
  assert.deepEqual(parseBox("36.04,-89.4,34.96,-91.06"), [35, -91.1, 36, -89.4]);
  assert.equal(parseBox("1,2,3"), null);
  assert.equal(parseBox("0,0,40,10"), null); // 40 degrees tall
  assert.equal(parseBox("0,-200,1,1"), null);
});

test("metar rows are trimmed to what the card shows", () => {
  const rows = [
    { icaoId: "KDYR", name: "Dyersburg Rgnl, TN, US", lat: 35.9957, lon: -89.4057, fltCat: "IFR", obsTime: 1796489760, wdir: 160, wspd: 4, visib: "10+", clouds: [{ cover: "OVC", base: 500 }], temp: 16.1, rawOb: "METAR KDYR 051656Z AUTO 16004KT 10SM OVC005 16/15 A3014" },
    { icaoId: "XXXX", lat: "nope", lon: 1 },
    { name: "no id", lat: 1, lon: 1 },
  ];
  const out = trim(rows);
  assert.equal(out.length, 1);
  assert.equal(out[0].cat, "IFR");
  assert.equal(out[0].clouds[0].base, 500);
  assert.ok(out[0].raw.startsWith("METAR KDYR"));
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
