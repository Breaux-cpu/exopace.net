#!/usr/bin/env node
/* Wave 18 regression: the service workers must precache every boot file that /mission/ and /mesh/
   reference, so a first online visit is enough for an offline reload (even with the HTTP cache cleared).
   Usage: node scripts/check-precache.mjs   (exit 1 on any missing entry) */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

export function bootList(swSource) {
  const m = swSource.match(/const BOOT = \[([\s\S]*?)\];/);
  if (!m) return null;
  return vm.runInNewContext("[" + m[1] + "]");
}

export function pageRefs(html, base) {
  const out = new Set();
  const re = /<(script|link)\b[^>]*?(?:src|href)\s*=\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(html))) {
    const raw = m[2];
    if (/^(https?:|data:|#|mailto:)/.test(raw)) continue;
    let p = raw.split("?")[0].split("#")[0];
    if (!p.startsWith("/")) p = base + p;
    if (p.endsWith("/")) continue; // links to other pages, not boot files
    out.add(p);
  }
  return [...out];
}

export function check() {
  const problems = [];
  const moc = read("sw.js");
  const mesh = read("mesh/sw.js");
  const mocBoot = bootList(moc);
  const meshBoot = bootList(mesh);
  if (!mocBoot) problems.push("sw.js has no BOOT precache list");
  if (!meshBoot) problems.push("mesh/sw.js has no BOOT precache list");
  const need = {
    mission: pageRefs(read("mission/index.html"), "/mission/").concat([
      "/cesium/Cesium.js",
      "/cesium/Widgets/widgets.css",
      "/cesium/Assets/approximateTerrainHeights.json",
      "/assets/sat-CIpmmEb5.js",
    ]),
    mesh: pageRefs(read("mesh/index.html"), "/mesh/"),
  };
  for (const p of need.mission) {
    if (mocBoot && !mocBoot.includes(p)) problems.push("sw.js BOOT missing " + p);
    if (!fs.existsSync(path.join(ROOT, p))) problems.push("mission boot file does not exist: " + p);
  }
  for (const p of need.mesh) {
    if (meshBoot && !meshBoot.includes(p)) problems.push("mesh/sw.js BOOT missing " + p);
    if (!fs.existsSync(path.join(ROOT, p))) problems.push("mesh boot file does not exist: " + p);
  }
  for (const [name, list] of [["sw.js", mocBoot || []], ["mesh/sw.js", meshBoot || []]]) {
    for (const p of list) {
      if (p.startsWith("/api/")) problems.push(name + " BOOT must not precache API " + p);
      if (!fs.existsSync(path.join(ROOT, p))) problems.push(name + " BOOT lists missing file " + p);
    }
  }
  if (!/precacheBoot\(/.test(moc) || !/install[\s\S]*precacheBoot\(c\)/.test(moc)) problems.push("sw.js install does not precache BOOT");
  if (!/install[\s\S]*precacheBoot\(c\)/.test(mesh)) problems.push("mesh/sw.js install does not precache BOOT");
  if (/p\.startsWith\("\/cesium\/"\)\) return true/.test(moc)) problems.push("sw.js still skips /cesium/");
  if (!/p\.startsWith\("\/api\/gairmet"\)/.test(moc) || !/\/api\/taf/.test(moc)) problems.push("sw.js does not bypass /api/gairmet and /api/taf");
  return { problems, missionRefs: need.mission.length, meshRefs: need.mesh.length, mocBoot: (mocBoot || []).length, meshBoot: (meshBoot || []).length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = check();
  if (r.problems.length) {
    console.error("PRECACHE CHECK FAIL\n" + r.problems.map((p) => " - " + p).join("\n"));
    process.exit(1);
  }
  console.log("PRECACHE CHECK PASS: mission refs " + r.missionRefs + " covered by " + r.mocBoot + " BOOT entries; mesh refs " + r.meshRefs + " covered by " + r.meshBoot + " BOOT entries");
}
