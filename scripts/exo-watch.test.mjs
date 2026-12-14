import { readFileSync } from "node:fs";
import { catalogNote, epochAgeDays, haversineMeters, insideFence, validWatch } from "../assets/exo-watch.js";
import { parseTle } from "../assets/exo-orbit.js";

let failed = 0;
function check(name, ok) {
  if (!ok) { failed += 1; console.log("FAIL " + name); }
  else console.log("PASS " + name);
}

const text = readFileSync(new URL("../tle/stations.txt", import.meta.url), "utf8");
const birds = parseTle(text);
const iss = birds.find((row) => row.norad === "25544");
// One day after the committed ISS epoch, so the test does not depend on when tle/ was last refreshed.
const issEpoch = Date.UTC(2000 + Number(iss.l1.slice(18, 20)), 0, 1) + (Number(iss.l1.slice(20, 32)) - 1) * 86400000;
const NOW = Math.round(issEpoch + 86400000);
check("iss live or stale", (catalogNote(birds, "25544", NOW) === "LIVE" || catalogNote(birds, "25544", NOW) === "STALE") && iss && iss.l1.startsWith("1 25544"));
check("unknown norad", catalogNote(birds, "99999") === "ERROR");
const age = epochAgeDays(iss.l1, NOW);
check("epoch age", age >= 0 && age < 14);

const a = { lat: 47.6, lon: -122.3 };
const near = { lat: 47.601, lon: -122.3 };
const far = { lat: 40.7, lon: -74.0 };
const fence = { lat: a.lat, lon: a.lon, radiusM: 5000 };
check("near inside", insideFence(fence, near) && haversineMeters(a, near) < 5000);
check("far outside", !insideFence(fence, far));
check("watch shapes", validWatch("norad", "25544") && validWatch("icao", "a1b2c3") && !validWatch("icao", "zz") && !validWatch("norad", "ISS"));

if (failed) process.exit(1);
