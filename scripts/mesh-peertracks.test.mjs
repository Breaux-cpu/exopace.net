import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const T = createRequire(import.meta.url)("../mesh/peertracks.js");
const t0 = 2e9;

test("a peer track keeps moves of 15 m or more, or one point per 10 minutes", () => {
  const tr = {};
  assert.equal(T.add(tr, "a1", 35.0, -89.0, t0), true);
  assert.equal(T.add(tr, "a1", 35.00005, -89.0, t0 + 30), false); // ~5.6 m, 30 s
  assert.equal(T.add(tr, "a1", 35.0002, -89.0, t0 + 60), true); // ~22 m
  assert.equal(T.add(tr, "a1", 35.0002, -89.0, t0 + 700), true); // same place, 10+ min later
  assert.equal(T.add(tr, "a1", 0, 0, t0 + 800), false); // no-fix placeholder
  assert.equal(T.add(tr, "a1", 95, 0, t0 + 900), false);
  assert.equal(tr.a1.length, 3);
});

test("tracks are capped per peer", () => {
  const tr = {};
  for (let i = 0; i < T.MAX + 50; i++) T.add(tr, "b", 35 + i * 0.001, -89, t0 + i);
  assert.equal(tr.b.length, T.MAX);
  assert.deepEqual(T.count(tr), { peers: 1, points: T.MAX });
});

test("GPX has one named track per peer and escapes names", () => {
  const tr = {};
  T.add(tr, "c", 35, -89, t0); T.add(tr, "c", 35.01, -89, t0 + 60);
  T.add(tr, "d", 36, -90, t0); // single point: no track
  const x = T.gpx(tr, { c: "Ann & <Bo>" });
  assert.equal((x.match(/<trk>/g) || []).length, 1);
  assert.ok(x.includes("<name>Ann &amp; &lt;Bo&gt;</name>"));
  assert.ok(x.includes('<trkpt lat="35.01" lon="-89"><time>' + new Date((t0 + 60) * 1000).toISOString()));
});
