const assert = require("assert");
const measure = require("./measure.js");

// 0.01 degrees of latitude is about 1,112 m. Samples land evenly, ends included, across a bend.
const line = [[-105, 40], [-105, 40.01], [-104.99, 40.01]];
const s = measure.profileSamples(line, 5);
assert.strictEqual(s.length, 5);
assert.deepStrictEqual([s[0].lon, s[0].lat], [-105, 40]);
assert.ok(Math.abs(s[4].lon + 104.99) < 1e-9 && Math.abs(s[4].lat - 40.01) < 1e-9);
const total = s[4].d;
assert.ok(Math.abs(total - (1111.95 + 851.8)) < 5, total);
for (let i = 1; i < 5; i++) assert.ok(Math.abs(s[i].d - s[i - 1].d - total / 4) < 1e-6);
assert.ok(s[2].lon === -105 && Math.abs(s[2].lat - (40 + s[2].d / 1111.95 * 0.01)) < 1e-5, "middle sample is on the first leg");
assert.deepStrictEqual(measure.profileSamples([[-105, 40]], 5), []);
assert.deepStrictEqual(measure.profileSamples([[-105, 40], [-105, 40]], 5), []);

// Stats: 2 m wiggles are ignored, real climbs and drops are counted; missing heights are skipped.
const pts = [0, 2, 0, 2, 0, 10, 20, null, 30, 25, 20].map((e, i) => ({ d: i * 100, elev: e == null ? null : 1000 + e }));
const st = measure.profileStats(pts, 3);
assert.strictEqual(st.min, 1000);
assert.strictEqual(st.max, 1030);
assert.strictEqual(st.gain, 30);
assert.strictEqual(st.loss, 10);
assert.strictEqual(st.known, 10);
assert.strictEqual(st.total, 11);
assert.strictEqual(st.start, 1000);
assert.strictEqual(st.end, 1020);
assert.strictEqual(st.distanceM, 1000);
// Over 100 m windows the steepest stretch is 10 m up in 100 m (10%), not a pixel-to-pixel spike.
assert.ok(Math.abs(st.steepestPct - 10) < 1e-9, st.steepestPct);
assert.strictEqual(st.steepWindowM, 100);
const spike = [0, 0, 50, 0, 0, 0].map((e, i) => ({ d: i * 10, elev: e }));
assert.ok(measure.profileStats(spike).steepestPct <= 50, "a one-sample spike over 100 m reads at most 50%");
assert.strictEqual(measure.profileStats([{ d: 0, elev: null }, { d: 1, elev: 5 }]), null);
console.log("profile ok");

const test = require("node:test");

test("steepest grade uses a 100 m window even on a long line, not length/20", () => {
  // 5,511 m at a steady 10%: the old window was 276 m; this must stay 10% over ~100 m.
  const pts = [];
  for (let d = 0; d <= 5511; d += 46.3) pts.push({ d, elev: 2800 + 0.10 * d });
  const st = measure.profileStats(pts, 3);
  assert.ok(Math.abs(st.steepestPct - 10) < 0.2, st.steepestPct);
  assert.ok(st.steepWindowM >= 100 && st.steepWindowM < 150, st.steepWindowM);
});

test("a 40% ramp is read as about 40%", () => {
  const ramp = [];
  for (let d = 0; d <= 400; d += 20) ramp.push({ d, elev: 1000 + (d < 100 ? 0 : d < 300 ? 0.40 * (d - 100) : 80) });
  const st = measure.profileStats(ramp, 3);
  assert.ok(Math.abs(st.steepestPct - 40) < 2, st.steepestPct);
});

test("a one-sample 15 m DEM spike is damped below the two-point grade", () => {
  const spike = Array.from({ length: 16 }, (_, i) => ({ d: i * 20, elev: i === 5 ? 15 : 0 }));
  const st = measure.profileStats(spike, 3);
  let two = 0;
  for (let i = 0; i < spike.length; i++) {
    for (let j = i + 1; j < spike.length; j++) {
      const run = spike[j].d - spike[i].d;
      if (run >= 100) two = Math.max(two, Math.abs(spike[j].elev - spike[i].elev) / run * 100);
    }
  }
  assert.ok(two >= 15, two);
  assert.ok(st.steepestPct < two && st.steepestPct < 12, st.steepestPct);
});

test("a line shorter than 100 m still reports a grade over its full length", () => {
  const pts = [0, 8, 16, 24].map((e, i) => ({ d: i * 20, elev: e })); // 40% over 60 m
  const st = measure.profileStats(pts, 3);
  assert.ok(Math.abs(st.steepestPct - 40) < 0.1, st.steepestPct);
  assert.ok(st.steepWindowM >= 59 && st.steepWindowM <= 61, st.steepWindowM);
});

test("a straight line up the Longs Peak east face stays steeper than a hiking trail", () => {
  // USGS 3DEP 10 m samples (z11, as Field Maps uses) on the last 370 m of the 4-point
  // Field Maps test line, which cuts the east face rather than following the Keyhole.
  const eastFace = [
    { d: 5140.5, elev: 3738.7 }, { d: 5186.8, elev: 3756.6 }, { d: 5233.2, elev: 3802.7 },
    { d: 5279.5, elev: 3802.7 }, { d: 5325.8, elev: 4004.6 }, { d: 5372.1, elev: 4165.2 },
    { d: 5418.4, elev: 4323.5 }, { d: 5464.7, elev: 4340.3 }, { d: 5511.0, elev: 4342.2 },
  ];
  const st = measure.profileStats(eastFace, 3);
  assert.ok(st.steepestPct > 200, "east-face chord stays a cliff, not a 40% trail: " + st.steepestPct);
  assert.ok(st.steepWindowM < 200, st.steepWindowM);
});
