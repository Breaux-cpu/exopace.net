const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("./areas.js");
const box = [-105.35, 39.95, -105.2, 40.05];

test("tile counts grow with detail and match the ranges", () => {
  const o = A.count(box, "overview"), t = A.count(box, "trail"), f = A.count(box, "full");
  assert.ok(o < t && t < f);
  assert.equal(A.urls(box, "trail").length, t);
  assert.match(A.urls(box, "overview")[0], /^\/api\/terrain\/8\/\d+\/\d+$/);
  const z15 = A.ranges(box, "full").pop();
  assert.equal(z15.z, 15);
});

test("estimate uses the nearest measured zoom", () => {
  const rs = [{ z: 8, n: 1 }, { z: 12, n: 10 }, { z: 14, n: 100 }];
  assert.equal(A.estimateFrom(rs, { 8: 1000, 14: 50000 }), 1000 + 10 * 50000 + 100 * 50000);
  assert.equal(A.estimateFrom(rs, {}), 0);
});

test("limits follow the OpenFreeMap-style caps: 3,000 tiles and 50 MB", () => {
  assert.equal(A.check(100, 1e6), "");
  assert.match(A.check(3001, 0), /Too big: 3,001 tiles/);
  assert.match(A.check(10, 51 * 1048576), /50 MB/);
  assert.equal(A.PARALLEL, 4);
});

test("small view nudges do not void the estimate", () => {
  assert.equal(A.moved(box, [-105.351, 39.951, -105.201, 40.049]), false);
  assert.equal(A.moved(box, [-105.25, 39.95, -105.1, 40.05]), true);
});
