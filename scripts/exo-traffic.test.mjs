import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const traffic = fs.readFileSync(new URL("../exo-traffic.js", import.meta.url), "utf8");
const missionJs = fs.readFileSync(new URL("../mission/mission.js", import.meta.url), "utf8");
const layoutJs = fs.readFileSync(new URL("../assets/exo-layout.js", import.meta.url), "utf8");
const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");

test("exo-traffic renders aircraft with PointPrimitiveCollection instead of BillboardCollection/planeMark", () => {
  assert.doesNotMatch(traffic, /new Cesium\.BillboardCollection/);
  assert.doesNotMatch(traffic, /function planeMark\(/);
  assert.match(traffic, /if \(!airPlanes\) airPlanes = points\(viewer\)/);
  assert.match(traffic, /function classifyAir\(track\)/);
  assert.match(traffic, /sq === "7500" \|\| sq === "7600" \|\| sq === "7700"/);
  assert.match(traffic, /Promise\.allSettled\(\[airJob, seaJob, radarJob, stormJob\]\)/);
  assert.match(traffic, /if \(!window\.EXOPACE_VIEWER \|\| !window\.Cesium\) return false;/);
});

test("exo-traffic preserves RainViewer radar alpha and clean toggle/clear", () => {
  assert.match(traffic, /radarLayer\.alpha = 0\.55;/);
  assert.match(traffic, /function clearRadar\(viewer\)/);
  assert.match(traffic, /button\("RADAR"/);
  assert.match(traffic, /button\("AIRCRAFT"/);
});

test("mission.js and exo-layout.js avoid startup forced-layout resize stalls", () => {
  assert.match(missionJs, /var padDirty = globe\.style\.padding && globe\.style\.padding !== "0px"/);
  assert.match(missionJs, /insetFrame = requestAnimationFrame/);
  assert.match(layoutJs, /requestAnimationFrame\(centre\)/);
});

test("service worker cache is bumped to exopace-moc-v180", () => {
  assert.match(sw, /const CACHE = "exopace-moc-v180";/);
});

test("exo-traffic defers RainViewer radar layer reveal until idle or user interaction", () => {
  assert.match(traffic, /let radarRevealed = false;/);
  assert.match(traffic, /radarLayer\.show = radarRevealed;/);
  assert.match(traffic, /function scheduleRadarReveal\(viewer\)/);
  assert.match(traffic, /function revealRadar\(viewer\)/);
  assert.match(traffic, /if \(radarOn\) revealRadar\(window\.EXOPACE_VIEWER\);/);
  assert.match(traffic, /function startRadarPlay\(\) \{\s*revealRadar\(window\.EXOPACE_VIEWER\);/);
});
