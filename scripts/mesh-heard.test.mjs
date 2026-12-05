import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const H = createRequire(import.meta.url)("../mesh/heard.js");
const now = 2e9;

test("tiers follow the last-heard time", () => {
  assert.equal(H.state(now - 30, now), "live");
  assert.equal(H.state(now - 301, now), "stale");
  assert.equal(H.state(now - 1801, now), "lost");
  assert.equal(H.state(now - 86401, now), "gone");
  assert.equal(H.state(null, now), "gone");
});

test("plain words for last heard", () => {
  assert.equal(H.words(now - 3, now), "heard just now");
  assert.equal(H.words(now - 45, now), "heard 45 s ago");
  assert.equal(H.words(now - 720, now), "last heard 12 min ago");
  assert.equal(H.words(now - 3 * 3600, now), "last heard 3 h ago");
  assert.equal(H.words(now - 4 * 86400, now), "last heard 4 days ago");
  assert.equal(H.words(undefined, now), "never heard");
});

test("census splits on-map, no-position and gone nodes", () => {
  const c = H.census({
    a: { last: now - 10, lat: 1, lon: 1 },
    b: { last: now - 600, lat: 1, lon: 1 },
    c: { last: now - 5000, lat: 1, lon: 1 },
    d: { last: now - 20, name: "NOFIX" },
    e: { last: now - 200000, name: "OLD", lat: 1, lon: 1 },
  }, now);
  assert.deepEqual([c.live, c.stale, c.lost], [1, 1, 1]);
  assert.deepEqual(c.noPos, ["NOFIX"]);
  assert.deepEqual(c.gone, ["OLD"]);
  assert.ok(H.dim("live") > H.dim("stale") && H.dim("stale") > H.dim("lost"));
});
