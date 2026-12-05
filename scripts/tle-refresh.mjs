#!/usr/bin/env node
// Refresh tle/{stations,visual,weather}.txt from Celestrak, refusing anything that does not check out.
// usage: node scripts/tle-refresh.mjs                 (fetch from celestrak.org)
//        node scripts/tle-refresh.mjs --from DIR      (use DIR/<group>.txt already downloaded)
// Exits 0 with "unchanged" when the epochs did not move, 1 on any validation failure. Never writes a partial set.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

export const GROUPS = ["stations", "visual", "weather"];

export function checksumOk(line) {
  let sum = 0;
  for (const ch of line.slice(0, 68)) {
    if (ch >= "0" && ch <= "9") sum += Number(ch);
    else if (ch === "-") sum += 1;
  }
  return String(sum % 10) === line[68];
}

// Parse Celestrak 3-line TLE text into [{name, l1, l2}], throwing on any malformed record.
export function parseTle(text) {
  const lines = String(text).replace(/\r/g, "").split("\n").map((l) => l.trimEnd()).filter((l) => l.length);
  if (lines.length % 3 !== 0) throw new Error("line count is not a multiple of 3");
  const out = [];
  for (let i = 0; i < lines.length; i += 3) {
    const [name, l1, l2] = [lines[i], lines[i + 1], lines[i + 2]];
    if (!l1.startsWith("1 ") || !l2.startsWith("2 ")) throw new Error("bad record near " + name);
    if (l1.length !== 69 || l2.length !== 69) throw new Error("bad line length near " + name);
    if (!checksumOk(l1) || !checksumOk(l2)) throw new Error("checksum failed near " + name);
    if (l1.slice(2, 7) !== l2.slice(2, 7)) throw new Error("catalog number mismatch near " + name);
    out.push({ name, l1, l2 });
  }
  return out;
}

export function validateGroup(group, text, previousText) {
  const rows = parseTle(text);
  if (!rows.length) throw new Error(group + ": empty");
  if (group === "stations" && !rows.some((r) => r.l1.slice(2, 7) === "25544")) throw new Error("stations: ISS missing");
  if (previousText) {
    const before = parseTle(previousText).length;
    if (rows.length < Math.floor(before * 0.8)) throw new Error(`${group}: ${rows.length} objects, was ${before}`);
  }
  // Same layout as the committed files: Celestrak's padded names, LF endings.
  return rows.map((r) => `${r.name.padEnd(24)}\n${r.l1}\n${r.l2}`).join("\n") + "\n";
}

async function fetchGroup(group) {
  const url = `https://celestrak.org/NORAD/elements/gp.php?GROUP=${group}&FORMAT=tle`;
  const res = await fetch(url, { headers: { "user-agent": "exopace.net weekly TLE refresh (github.com/Breaux-cpu/exopace.net)" } });
  if (!res.ok) throw new Error(`${group}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const root = new URL("..", import.meta.url).pathname;
  const fromIdx = process.argv.indexOf("--from");
  const from = fromIdx > 0 ? process.argv[fromIdx + 1] : null;
  const next = {};
  for (const g of GROUPS) {
    const file = join(root, "tle", g + ".txt");
    const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
    const raw = from ? readFileSync(join(from, g + ".txt"), "utf8") : await fetchGroup(g);
    next[g] = validateGroup(g, raw, previous);
  }
  let changed = 0;
  for (const g of GROUPS) {
    const file = join(root, "tle", g + ".txt");
    if (existsSync(file) && readFileSync(file, "utf8") === next[g]) continue;
    writeFileSync(file, next[g]);
    changed++;
  }
  const iss = parseTle(next.stations).find((r) => r.l1.slice(2, 7) === "25544");
  console.log(changed ? `updated ${changed} file(s); ISS epoch ${iss.l1.slice(18, 32)}` : "unchanged");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error("TLE refresh refused:", err.message); process.exit(1); });
}
