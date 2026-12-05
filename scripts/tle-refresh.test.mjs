import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checksumOk, parseTle, validateGroup } from "./tle-refresh.mjs";

const stations = readFileSync(new URL("../tle/stations.txt", import.meta.url), "utf8");

test("the committed snapshot passes its own checks", () => {
  for (const g of ["stations", "visual", "weather"]) {
    const text = readFileSync(new URL(`../tle/${g}.txt`, import.meta.url), "utf8");
    assert.equal(validateGroup(g, text, text), text);
  }
});

test("a corrupted digit fails the checksum and the whole refresh", () => {
  const line = stations.split("\n")[1];
  assert.ok(checksumOk(line));
  const bad = line.slice(0, 30) + (line[30] === "9" ? "8" : "9") + line.slice(31);
  assert.ok(!checksumOk(bad));
  assert.throws(() => parseTle(stations.replace(line, bad)), /checksum/);
});

test("a short or ISS-less catalog is refused", () => {
  const rows = stations.trim().split("\n");
  const withoutIss = rows.slice(3).join("\n") + "\n";
  assert.throws(() => validateGroup("stations", withoutIss, stations), /ISS missing|objects/);
  assert.throws(() => validateGroup("stations", "", stations), /empty|multiple/);
  assert.throws(() => validateGroup("stations", "<html>403 Forbidden</html>\n", stations));
});
