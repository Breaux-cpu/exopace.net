import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import Pireps from "../assets/exo-pireps.js";
import { onRequest } from "../functions/api/pireps.js";

const { parseCsv, formatAltitude, colorHex, describe } = Pireps;

const HEADER = "receipt_time,observation_time,mid_point_assumed,no_time_stamp,flt_lvl_range,above_ground_level_indicated,no_flt_lvl,bad_location,aircraft_ref,latitude,longitude,altitude_ft_msl,sky_cover,cloud_base_ft_msl,cloud_top_ft_msl,sky_cover,cloud_base_ft_msl,cloud_top_ft_msl,turbulence_type,turbulence_intensity,turbulence_base_ft_msl,turbulence_top_ft_msl,turbulence_freq,turbulence_type,turbulence_intensity,turbulence_base_ft_msl,turbulence_top_ft_msl,turbulence_freq,icing_type,icing_intensity,icing_base_ft_msl,icing_top_ft_msl,icing_type,icing_intensity,icing_base_ft_msl,icing_top_ft_msl,visibility_statute_mi,wx_string,temp_c,wind_dir_degrees,wind_speed_kt,vert_gust_kt,report_type,raw_text";

function makeRow(overrides) {
  const cols = new Array(44).fill("");
  cols[0] = "2026-12-26T03:40:00Z";
  cols[1] = "2026-12-26T03:35:00Z";
  Object.entries(overrides).forEach(([idx, val]) => { cols[Number(idx)] = val; });
  return cols.map(v => (String(v).includes(",") ? '"' + String(v).replace(/"/g, '""') + '"' : String(v))).join(",");
}

test("formatAltitude formats FL180+, feet below 18000, and SFC", () => {
  assert.equal(formatAltitude(38000), "FL380");
  assert.equal(formatAltitude(18000), "FL180");
  assert.equal(formatAltitude(4500), "4,500 ft");
  assert.equal(formatAltitude(0), "SFC");
  assert.equal(formatAltitude(null), "");
});

test("parseCsv reads repeated turbulence/icing columns by index and prioritizes UUA first", () => {
  const csv = [
    HEADER,
    // Automated AIREP -> filtered out & counted
    makeRow({ 8: "UAL16", 9: "52.98", 10: "-30.48", 11: "31000", 42: "AIREP", 43: "ARP UAL16 5259N03029W" }),
    // Routine PIREP with turbulence in FIRST group [18..22], SECOND group [23..27] empty!
    makeRow({ 8: "B738", 9: "40.4916", 10: "-121.6130", 11: "38000", 18: "CHOP", 19: "LGT", 22: "CONT", 42: "PIREP", 43: "LMT UA /OV LMT/TM 0333/FL380/TP B738/TB CONS LGT CHOP" }),
    // Routine PIREP with icing in FIRST group [28..31] and MOD turbulence in SECOND group [23..27]
    makeRow({ 8: "CRJ7", 9: "45.7226", 10: "-87.0896", 11: "4500", 24: "MOD", 28: "RIME", 29: "MOD", 42: "PIREP", 43: "ESC UA /OV ESC/TM 0324/FL045/TP CRJ7/IC MOD RIME" }),
    // Urgent PIREP (LLWS)
    makeRow({ 8: "C700", 9: "42.1143", 10: "-87.9015", 11: "0", 18: "LLWS", 42: "Urgent PIREP", 43: "PWK UUA /OV PWK/TM 0319/FLDURD/TP C700/RM LLWS +/-20 KT" }),
    // Urgent PIREP (Volcanic Ash) -> highest priority
    makeRow({ 8: "B772", 9: "57.15", 10: "-170.22", 11: "32000", 19: "MOD-SEV", 37: "VA", 42: "Urgent PIREP", 43: "SNP UUA /OV SNP/TM 0318/FL320/TP B772/RM POSSIBLE VA OBSERVED" }),
    // Bad location row -> excluded
    makeRow({ 7: "TRUE", 8: "B737", 9: "40.0", 10: "-100.0", 11: "20000", 42: "Urgent PIREP", 43: "BAD UUA /OV BAD" }),
  ].join("\n");

  const out = parseCsv(csv, Date.parse("2026-12-26T03:45:00Z"));
  assert.equal(out.status, "ok");
  assert.deepEqual(out.counts, { urgent: 2, routine: 2, total: 4, aireps: 1 });
  // UUA VA first, then UUA LLWS, then UA MOD icing+turb, then UA LGT chop
  assert.equal(out.reports[0].code, "UUA");
  assert.equal(out.reports[0].ash, true);
  assert.equal(out.reports[0].turbIntensity, "MOD-SEV");
  assert.equal(out.reports[1].code, "UUA");
  assert.equal(out.reports[1].windshear, true);
  assert.equal(out.reports[1].altitudeLabel, "SFC");
  assert.equal(out.reports[2].code, "UA");
  assert.equal(out.reports[2].iceIntensity, "MOD");
  assert.equal(out.reports[2].turbIntensity, "MOD");
  assert.equal(out.reports[2].altitudeLabel, "4,500 ft");
  assert.equal(out.reports[3].code, "UA");
  assert.equal(out.reports[3].turbIntensity, "LGT");
  assert.equal(out.reports[3].turbType, "CHOP");
  assert.equal(out.reports[3].altitudeLabel, "FL380");

  assert.equal(colorHex("UUA"), "#EF4444");
  assert.equal(colorHex("UA"), "#F59E0B");
  const ui = describe(out);
  assert.equal(ui.level, "urgent");
  assert.equal(ui.pill, "PRP 2U/4");
});

test("/api/pireps gunzips AWC cache CSV and falls back to TLE_KV stale on failure", async () => {
  const sampleCsv = [
    HEADER,
    makeRow({ 8: "C700", 9: "42.1143", 10: "-87.9015", 11: "0", 18: "LLWS", 42: "Urgent PIREP", 43: "PWK UUA /OV PWK/RM LLWS" }),
  ].join("\n");
  const gz = gzipSync(Buffer.from(sampleCsv, "utf8"));
  const kvStore = new Map();
  const kv = {
    async get(k, type) { const v = kvStore.get(k); return v ? (type === "json" ? JSON.parse(v) : v) : null; },
    async put(k, v) { kvStore.set(k, v); },
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(gz, { status: 200, headers: { "content-type": "application/gzip" } });
  try {
    const waits = [];
    const res1 = await onRequest({ request: new Request("https://exopace.net/api/pireps"), env: { TLE_KV: kv }, waitUntil(p) { waits.push(p); } });
    await Promise.all(waits);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-pireps-source"), "live");
    const j1 = await res1.json();
    assert.equal(j1.counts.urgent, 1);

    globalThis.fetch = async () => new Response("err", { status: 503 });
    const res2 = await onRequest({ request: new Request("https://exopace.net/api/pireps"), env: { TLE_KV: kv }, waitUntil() {} });
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get("x-pireps-source"), "kv-stale");
    const j2 = await res2.json();
    assert.equal(j2.stale, true);
    assert.equal(j2.counts.urgent, 1);
  } finally {
    globalThis.fetch = origFetch;
  }

  const sw = readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  assert.match(sw, /const CACHE = "exopace-moc-v179";/);
  assert.ok(sw.includes("/api/pireps"));
});
