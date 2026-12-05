#!/usr/bin/env node
// Refresh tle/{stations,visual,weather}.txt from Celestrak, refusing anything that does not check out.
// usage: node scripts/tle-refresh.mjs                 (fetch from celestrak.org)
//        node scripts/tle-refresh.mjs --from DIR      (use DIR/<group>.txt already downloaded)
// Exits 0 with "unchanged" when the epochs did not move, 1 on any validation failure. Never writes a partial set.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

// The checksum, parse and validation rules live in functions/_lib/tle.js so the /api/tle Pages Function applies the same ones.
import { GROUPS, checksumOk, parseTle, validateGroup } from "../functions/_lib/tle.js";
export { GROUPS, checksumOk, parseTle, validateGroup };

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
