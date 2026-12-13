const assert = require("assert");
const rc = require("./routecams.js");

// A 1° east-west line at the equator is about 111 km.
const line = [[0, 0], [1, 0]];
assert.ok(Math.abs(rc.lengthKm(line) - 111.2) < 0.5);
const mid = rc.nearest(line, [0.5, 0.01]);
assert.ok(Math.abs(mid.offKm - 1.11) < 0.05, "off " + mid.offKm);
assert.ok(Math.abs(mid.alongKm - 55.6) < 0.5, "along " + mid.alongKm);

const f = (id, lon, lat, extra) => ({ type: "Feature", id, geometry: { type: "Point", coordinates: [lon, lat] }, properties: Object.assign({ id, name: id }, extra || {}) });
const got = rc.along([f("far", 0.5, 0.2), f("b", 0.8, -0.005), f("a", 0.1, 0.01), f("a", 0.1, 0.01), f("nan", NaN, 0)], line, 3);
assert.deepStrictEqual(got.map((c) => c.id), ["a", "b"]);
assert.strictEqual(got[0].feed, "image");

const plan = rc.boxes(line, 2);
assert.strictEqual(plan.cut, false);
assert.ok(plan.boxes.length >= 2 && plan.boxes.length <= 4);
plan.boxes.forEach((b) => assert.ok(b[0] < b[2] && b[1] < b[3]));
assert.ok(plan.boxes[0][1] < -0.017 && plan.boxes[0][3] > 0.017, "padded by the buffer");

const long = rc.boxes([[0, 0], [10, 0]], 2);
assert.strictEqual(long.cut, true);
assert.strictEqual(long.boxes.length, rc.MAX_CHUNKS);
assert.ok(long.coveredKm < long.totalKm);

assert.strictEqual(rc.healthText("ok"), "working at the catalogue's last check");
assert.strictEqual(rc.healthText(""), "not checked yet");

(async () => {
  let calls = 0;
  const res = await rc.find(line, 3, async (url) => {
    calls++;
    assert.ok(url.startsWith("/api/cameras.geojson?bbox="));
    if (calls === 2) return { ok: false, status: 502 };
    return { ok: true, json: async () => ({ features: [f("a", 0.1, 0.01), f("b", 0.8, -0.005)] }) };
  });
  assert.strictEqual(res.failed, 1);
  assert.deepStrictEqual(res.cams.map((c) => c.id), ["a", "b"]);
  console.log("routecams ok", calls, "boxes");
})();
