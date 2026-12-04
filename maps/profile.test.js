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
