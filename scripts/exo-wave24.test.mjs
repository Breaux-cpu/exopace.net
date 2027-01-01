import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { handleSpc, _resetMemoryForTests as resetSpc } from "../functions/api/spc.js";
import { handleSocial } from "../functions/api/social.js";
import { check } from "./check-precache.mjs";

const require = createRequire(import.meta.url);
const IMG = require("../assets/exo-image-finder.js");
const SOCIAL = require("../assets/exo-social-probe.js");
const CASE = require("../assets/exo-case-pins.js");
const SPC = require("../assets/exo-spc.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function le16(n) { return [n & 255, (n >> 8) & 255]; }
function le32(n) { return [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]; }
function be16(n) { return [(n >> 8) & 255, n & 255]; }
function ascii(s) {
  const out = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  out.push(0);
  return out;
}
function rats(pairs) {
  const out = [];
  for (const [num, den] of pairs) out.push(...le32(num), ...le32(den));
  return out;
}
function entry(tag, type, count, value) {
  return [...le16(tag), ...le16(type), ...le32(count), ...le32(value)];
}

/* Minimal JPEG with an Exif APP1: IFD0 + Exif IFD + GPS IFD. */
function exifJpeg(opts = {}) {
  const latRef = opts.latRef || "N";
  const lonRef = opts.lonRef || "W";
  const altRef = opts.altRef || 0;
  const make = ascii("ACME");
  const model = ascii("CAM-1");
  const when = ascii("2026:12:27 15:04:05");
  const lat = rats([[36, 1], [30, 1], [0, 1]]);
  const lon = rats([[89, 1], [54, 1], [0, 1]]);
  const alt = rats([[125, 10]]);
  const fnum = rats([[28, 10]]);
  const focal = rats([[350, 10]]);
  const lens = ascii("Kit Lens");
  const ifd0Count = 6;
  const exifCount = 5;
  const gpsCount = 6;
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const exifSize = 2 + exifCount * 12 + 4;
  const gpsSize = 2 + gpsCount * 12 + 4;
  const exifAt = 8 + ifd0Size;
  const gpsAt = exifAt + exifSize;
  const dataAt = gpsAt + gpsSize;
  const blob = [];
  function place(bytes) {
    const at = dataAt + blob.length;
    blob.push(...bytes);
    return at;
  }
  const makeAt = place(make);
  const modelAt = place(model);
  const whenAt = place(when);
  const latAt = place(lat);
  const lonAt = place(lon);
  const altAt = place(alt);
  const fAt = place(fnum);
  const focalAt = place(focal);
  const lensAt = place(lens);
  const ifd0 = [
    ...le16(ifd0Count),
    ...entry(0x010f, 2, make.length, makeAt),
    ...entry(0x0110, 2, model.length, modelAt),
    ...entry(0x0112, 3, 1, 6),
    ...entry(0x0132, 2, when.length, whenAt),
    ...entry(0x8769, 4, 1, exifAt),
    ...entry(0x8825, 4, 1, gpsAt),
    ...le32(0),
  ];
  const exif = [
    ...le16(exifCount),
    ...entry(0x829d, 5, 1, fAt),
    ...entry(0x8827, 3, 1, 200),
    ...entry(0x9003, 2, when.length, whenAt),
    ...entry(0x920a, 5, 1, focalAt),
    ...entry(0xa434, 2, lens.length, lensAt),
    ...le32(0),
  ];
  const gps = [
    ...le16(gpsCount),
    ...entry(1, 2, 2, latRef.charCodeAt(0)),
    ...entry(2, 5, 3, latAt),
    ...entry(3, 2, 2, lonRef.charCodeAt(0)),
    ...entry(4, 5, 3, lonAt),
    ...entry(5, 1, 1, altRef),
    ...entry(6, 5, 1, altAt),
    ...le32(0),
  ];
  const tiff = [0x49, 0x49, 0x2a, 0x00, ...le32(8), ...ifd0, ...exif, ...gps, ...blob];
  const head = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  const body = [...head, ...tiff];
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, ...be16(len), ...body, 0xff, 0xd9]);
}

function xmpJpeg() {
  const packet = '<?xpacket?><x:xmpmeta xmlns:exif="http://ns.adobe.com/exif/1.0/">exif:GPSLatitude="36,30,0N" exif:GPSLongitude="89,54,0W"</x:xmpmeta>';
  const body = [];
  const prefix = "http://ns.adobe.com/xap/1.0/\0" + packet;
  for (let i = 0; i < prefix.length; i++) body.push(prefix.charCodeAt(i));
  const len = body.length + 2;
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, ...be16(len), ...body, 0xff, 0xd9]);
}

function ctx(url, method = "GET") {
  return { request: new Request(url, { method }), waits: [], waitUntil(p) { this.waits.push(p); } };
}
function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("image finder reads JPEG EXIF GPS, camera time, and lens without uploading", () => {
  const rec = IMG.parse(exifJpeg());
  assert.equal(rec.ok, true);
  assert.equal(rec.format, "jpeg");
  assert.equal(rec.make, "ACME");
  assert.equal(rec.model, "CAM-1");
  assert.equal(rec.orientation, 6);
  assert.equal(rec.takenAtLocal, "2026-12-27T15:04:05");
  assert.equal(rec.iso, 200);
  assert.equal(rec.fNumber, 2.8);
  assert.equal(rec.focalLength, 35);
  assert.equal(rec.lens, "Kit Lens");
  assert.deepEqual(rec.gps.lat, 36.5);
  assert.deepEqual(rec.gps.lon, -89.9);
  assert.equal(rec.gps.alt, 12.5);
  assert.equal(rec.gps.altRef, "above");
  assert.match(IMG.summary(rec), /36\.50000, -89\.90000/);
  assert.equal(read("assets/exo-image-finder.js").includes("FormData"), false);
  assert.equal(/fetch\s*\(/.test(read("assets/exo-image-finder.js")), false);
});

test("image finder applies south/west and below-sea altitude, and reads XMP GPS when EXIF has none", () => {
  const south = IMG.parse(exifJpeg({ latRef: "S", lonRef: "E", altRef: 1 }));
  assert.equal(south.gps.lat, -36.5);
  assert.equal(south.gps.lon, 89.9);
  assert.equal(south.gps.alt, -12.5);
  assert.equal(south.gps.altRef, "below");
  const xmp = IMG.parse(xmpJpeg());
  assert.equal(xmp.ok, true);
  assert.equal(xmp.gps.from, "xmp");
  assert.equal(xmp.gps.lat, 36.5);
  assert.equal(xmp.gps.lon, -89.9);
  const bad = IMG.parse(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]));
  assert.equal(bad.ok, false);
  assert.equal(bad.gps, null);
});

test("public-name check rejects email, phone, and lists before a path is built", () => {
  for (const bad of ["", "a@b.com", "5551234567", "one,two", "a/b", "-ab", "ab-", "has space"]) {
    assert.equal(SOCIAL.username(bad).ok, false, bad);
  }
  assert.equal(SOCIAL.username("octocat").username, "octocat");
  assert.equal(SOCIAL.path("octocat").path, "/api/social?u=octocat");
  assert.deepEqual(SOCIAL.SERVICES, ["github", "wikimedia"]);
});

test("case GeoJSON keeps image GPS and never invents a location for a public name", () => {
  const pins = CASE.create(CASE.memoryStore());
  pins.add({ kind: "image", title: "door.jpg", lat: 36.5, lon: -89.9, props: { source: "exif" } });
  pins.add({ kind: "social", title: "octocat · github", props: { username: "octocat", service: "github", status: "public", url: "https://github.com/octocat" } });
  pins.add({ kind: "view", title: "Map view", lat: 35.3, lon: -89.9, props: { placed: "map-view" } });
  const fc = pins.toGeoJSON();
  assert.equal(fc.type, "FeatureCollection");
  assert.deepEqual(fc.features[0].geometry.coordinates, [-89.9, 36.5]);
  assert.equal(fc.features[0].properties.subjectLocated, true);
  assert.equal(fc.features[1].geometry, null);
  assert.equal(fc.features[1].properties.subjectLocated, false);
  assert.equal(fc.features[1].properties.username, "octocat");
  assert.deepEqual(fc.features[2].geometry.coordinates, [-89.9, 35.3]);
  assert.equal(fc.features[2].properties.subjectLocated, false);
  assert.match(fc.features[2].properties.note, /not a location for a person/i);
  pins.add({ kind: "social", title: "forced", lat: 1, lon: 2, props: { username: "octocat" } });
  const forced = pins.toGeoJSON().features[3];
  assert.equal(forced.geometry, null);
  assert.equal(forced.properties.subjectLocated, false);
  assert.equal(pins.list()[3].lat, null);
  const note = pins.toSitrep();
  assert.match(note, /KIND: image/);
  assert.match(note, /36\.50000 -89\.90000/);
  assert.match(note, /KIND: social[\s\S]*NO POINT/);
});

test("SPC normalizer keeps categorical labels, drops empty rings, and splits the antimeridian", () => {
  assert.equal(SPC.parseDay(""), 1);
  assert.equal(SPC.parseDay("4"), null);
  assert.equal(SPC.parseProduct("TORN"), "torn");
  assert.equal(SPC.parseProduct("snow"), null);
  assert.equal(SPC.upstreamUrl(1, "cat"), "https://www.spc.noaa.gov/products/outlook/day1otlk_cat.lyr.geojson");
  const out = SPC.normalize({
    type: "FeatureCollection",
    features: [
      { type: "Feature", properties: { DN: 8, LABEL2: "High Risk", fill: "#ff7ad9", stroke: "#ff7ad9" }, geometry: { type: "Polygon", coordinates: [[[-100, 30], [-90, 30], [-90, 35], [-100, 30]]] } },
      { type: "Feature", properties: { LABEL: "SLGT", LABEL2: "Slight" }, geometry: { type: "Polygon", coordinates: [[[170, 0], [175, 1], [179, 1], [-179, 1], [-175, 1], [-170, 0], [170, 0]]] } },
      { type: "Feature", properties: { LABEL: "TSTM" }, geometry: { type: "Polygon", coordinates: [[]] } },
    ],
  }, 1, "cat");
  assert.equal(out.status, "active");
  assert.equal(out.items.length, 2);
  assert.equal(out.items[0].label, "HIGH");
  assert.equal(out.items[1].rings.length, 2);
  assert.equal(out.counts.TSTM, undefined);
});

test("/api/spc proxies public outlook GeoJSON, treats 404 as quiet, and does not invent shapes", async () => {
  resetSpc();
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url).includes("day2")) return new Response("", { status: 404 });
    return jsonRes({
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: { LABEL: "TSTM", LABEL2: "General Thunderstorms Risk", fill: "#C1E9C1", stroke: "#55BB55" }, geometry: { type: "MultiPolygon", coordinates: [[[[-102, 30], [-96, 30], [-96, 36], [-102, 30]]]] } }],
    });
  };
  const live = await handleSpc(ctx("https://exopace.net/api/spc?day=1&product=cat"), { fetch: fetchFn, cache: null });
  const body = await live.json();
  assert.equal(live.status, 200);
  assert.equal(body.status, "active");
  assert.equal(body.count, 1);
  assert.equal(body.items[0].name, "General Thunderstorms Risk");
  assert.equal(calls[0], SPC.upstreamUrl(1, "cat"));
  const quiet = await handleSpc(ctx("https://exopace.net/api/spc?day=2&product=torn"), { fetch: fetchFn, cache: null });
  const q = await quiet.json();
  assert.equal(q.status, "quiet");
  assert.equal(q.count, 0);
  assert.equal((await handleSpc(ctx("https://exopace.net/api/spc?day=9"), { fetch: fetchFn, cache: null })).status, 400);
  assert.equal((await handleSpc(ctx("https://exopace.net/api/spc", "POST"), { fetch: fetchFn, cache: null })).status, 405);
  const down = await handleSpc(ctx("https://exopace.net/api/spc?day=3"), { fetch: async () => { throw new Error("down"); }, cache: null });
  const missed = await down.json();
  assert.equal(missed.status, "unavailable");
  assert.equal(missed.count, 0);
});

test("/api/social checks only GitHub and Wikimedia and returns no profile fields", async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url).includes("api.github.com")) {
      return jsonRes({ login: "octocat", email: "hidden@example.com", location: "somewhere", bio: "secret" });
    }
    return jsonRes({ query: { users: [{ name: "octocat", missing: "" }] } });
  };
  const denied = await handleSocial(ctx("https://exopace.net/api/social?u=a@b.com"), { fetch: fetchFn });
  assert.equal(denied.status, 400);
  assert.equal(calls.length, 0);
  const res = await handleSocial(ctx("https://exopace.net/api/social?u=Octocat"), { fetch: fetchFn, now: () => Date.parse("2026-12-27T00:00:00Z") });
  const body = await res.json();
  assert.equal(body.username, "Octocat");
  assert.deepEqual(body.results.map((r) => r.status), ["public", "absent"]);
  assert.equal(body.results[0].url, "https://github.com/octocat");
  assert.equal(JSON.stringify(body).includes("hidden@example.com"), false);
  assert.equal(JSON.stringify(body).includes("somewhere"), false);
  assert.equal(calls[0], "https://api.github.com/users/Octocat");
  assert.match(calls[1], /^https:\/\/en\.wikipedia\.org\/w\/api\.php\?action=query&list=users&ususers=Octocat&format=json$/);
  assert.equal((await handleSocial(ctx("https://exopace.net/api/social", "POST"), { fetch: fetchFn })).status, 405);
});

test("wave24 wiring: investigate sheet, SPC button, precache, and public-only copy", () => {
  const sw = read("sw.js");
  const html = read("mission/index.html");
  const mission = read("mission/mission.js");
  const css = read("mission/mission.css");
  const traffic = read("exo-traffic.js");
  assert.match(sw, /const CACHE = "exopace-moc-v190";/);
  assert.match(sw, /\/api\/spc/);
  assert.match(sw, /\/api\/social/);
  assert.match(html, /mission\.js\?v=15/);
  assert.match(html, /exo-image-finder\.js/);
  assert.match(html, /exo-social-probe\.js/);
  assert.match(html, /exo-case-pins\.js/);
  assert.match(html, /exo-investigate\.js/);
  assert.match(mission, /data-mi="investigate"/);
  assert.match(mission, /mi-pane-investigate/);
  assert.match(css, /repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(traffic, /button\("SPC"/);
  assert.match(traffic, /button\("CASE"/);
  assert.match(traffic, /exo-spc-ui\.js/);
  const precache = check();
  assert.deepEqual(precache.problems, []);
  const files = [
    "assets/exo-image-finder.js",
    "assets/exo-social-probe.js",
    "assets/exo-case-pins.js",
    "assets/exo-spc.js",
    "assets/exo-spc-ui.js",
    "assets/exo-investigate.js",
    "functions/api/spc.js",
    "functions/api/social.js",
  ];
  for (const f of files) {
    const src = read(f);
    if (f.startsWith("functions/")) execFileSync(process.execPath, ["--check", path.join(ROOT, f)]);
    else new vm.Script(src, { filename: f });
  }
  const brand = files.map(read).join("\n");
  assert.equal(/purple/i.test(brand), false);
  assert.equal(/\bInter\b/.test(brand), false);
  assert.equal(/star/i.test(brand.replace(/start\w*/gi, "")), false);
});

test("case SITREP keeps manually placed map coordinates without locating public names", () => {
  const storage = CASE.memoryStore();
  const pins = CASE.create(storage);
  pins.add({ kind: "view", title: "Map view", lat: 35.3, lon: -89.9 });
  pins.add({ kind: "view", title: "Zero", lat: 0, lon: 0 });
  pins.add({ kind: "image", title: "door.jpg", lat: 36.5, lon: -89.9 });
  pins.add({ kind: "social", title: "public account", lat: 1, lon: 2 });
  pins.add({ kind: "view", title: "Missing" });
  const rows = CASE.create(storage).toSitrep().split("\n\n");
  assert.match(rows[0], /WHERE: 35\.30000 -89\.90000 \(map view, not a location for a person\)/);
  assert.match(rows[1], /WHERE: 0\.00000 0\.00000 \(map view, not a location for a person\)/);
  assert.match(rows[2], /WHERE: 36\.50000 -89\.90000\n/);
  assert.match(rows[3], /WHERE: NO POINT\n/);
  assert.match(rows[4], /WHERE: NO POINT\n/);
});
