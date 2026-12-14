import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { catalogFeed, feedLabel, paintFeed, ageWords, orbitNote, staleAt } from "../assets/exo-feed.js";

const stations = readFileSync(new URL("../tle/stations.txt", import.meta.url), "utf8");
// One day after the committed ISS epoch, so the test does not depend on when it runs or when tle/ was refreshed.
const issLine = stations.split("\n").find((l) => l.startsWith("1 25544"));
const issEpoch = Date.UTC(2000 + Number(issLine.slice(18, 20)), 0, 1) + (Number(issLine.slice(20, 32)) - 1) * 86400000;
const now = issEpoch + 86400000;

function node(text, className) {
  const classes = new Set(String(className || "").split(/\s+/).filter(Boolean));
  return {
    textContent: text,
    className,
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      has(name) { return classes.has(name); },
    },
  };
}

function root(chips, passes) {
  return {
    querySelectorAll(selector) {
      if (selector === "span.chip") return chips;
      if (selector === "[data-exo-orbit]") return [];
      return passes;
    },
  };
}

test("the current ISS catalog is LIVE and shows its age", () => {
  const feed = catalogFeed(stations, now);
  assert.equal(feed.state, "LIVE");
  assert.ok(feed.age > 0 && feed.age <= 7);
  assert.equal(feedLabel(feed.state, feed.age), "ORBIT DATA 24 HOURS OLD");
  assert.match(orbitNote(feed.state, feed.age, now), /^24 hours old · good until /);
  // Within a millisecond: the epoch is a fraction of a day, so which way it rounds depends on the data.
  assert.ok(Math.abs(staleAt(feed.age, now).getTime() - (issEpoch + 7 * 86400000)) <= 1);
});

test("an aged catalog is STALE and the pass is not exact", () => {
  const old = "OLD BIRD\n1 25544U 98067A   26245.46626010  .00004070  00000+0  82080-4 0  9996\n2 25544  51.6313 277.6073 0005029  99.7358 260.4199 15.48970443583732\n";
  const feed = catalogFeed(old, now);
  assert.equal(feed.state, "STALE");
  assert.ok(feed.age > 7);
  const pass = node("AOS T-02:10", "pt");
  const next = node("AOS 2026-11-25T01:54:45Z AZ 12° · EXOPACE GS");
  paintFeed(root([node("FEED CELESTRAK CACHED", "chip")], [pass, next]), feed);
  assert.equal(pass.textContent, "AOS T-02:10 · NOT EXACT");
  assert.match(next.textContent, / · NOT EXACT$/);
  assert.match(feedLabel(feed.state, feed.age), /^ORBIT DATA OUT OF DATE · \d+ DAYS OLD$/);
  assert.match(orbitNote(feed.state, feed.age, now), /^out of date: \d+ days old · pass times and positions may be off by minutes$/);
});

test("a missing or invalid catalog is ERROR", () => {
  assert.equal(catalogFeed("", now).state, "ERROR");
  assert.equal(catalogFeed("1 25544U 98067A   not-epoch\n", now).state, "ERROR");
  assert.equal(feedLabel("ERROR", null), "ORBIT DATA DID NOT LOAD");
  assert.match(orbitNote("ERROR", null), /^did not load/);
  const pass = node("LOS T-00:40", "pt");
  paintFeed(root([node("FEED CELESTRAK CACHED", "chip")], [pass]), { state: "ERROR", age: null });
  assert.equal(pass.textContent, "LOS T-00:40 · NOT EXACT");
});

test("ages read in whole plain units", () => {
  assert.equal(ageWords(0.01), "under 1 hour old");
  assert.equal(ageWords(1 / 24), "1 hour old");
  assert.equal(ageWords(14 / 24), "14 hours old");
  assert.equal(ageWords(1.1), "26 hours old");
  assert.equal(ageWords(3.4), "3 days old");
  assert.equal(ageWords(null), "of unknown age");
});

test("the selection card note is painted and flagged when out of date", () => {
  const note = node("checking…");
  const r = { querySelectorAll(sel) { return sel === "[data-exo-orbit]" ? [note] : []; } };
  paintFeed(r, { state: "STALE", age: 8.2 });
  assert.match(note.textContent, /^out of date: 8 days old/);
  assert.ok(note.classList.has("orbit-bad"));
  paintFeed(r, { state: "LIVE", age: 2 });
  assert.match(note.textContent, /^2 days old · good until /);
  assert.ok(!note.classList.has("orbit-bad"));
});
