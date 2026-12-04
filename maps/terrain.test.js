const assert = require("assert");
const terrain = require("./terrain.js");

// A plane rising 1 m per 1 m cell eastward is 45 degrees everywhere, edges included.
const w = 8, h = 8;
const ramp = new Float32Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = x * 10;
const deg = terrain.slopeGrid(ramp, w, h, 10);
for (const d of deg) assert.ok(Math.abs(d - 45) < 1e-4, d);

// A plane rising 0.5 per cell north-south is atan(0.5) = 26.57 degrees: under 27, so clear.
const half = new Float32Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) half[y * w + x] = y * 5;
const halfDeg = terrain.slopeGrid(half, w, h, 10);
assert.ok(Math.abs(halfDeg[27] - 26.565) < 0.01, halfDeg[27]);
assert.strictEqual(terrain.slopeClass(halfDeg[27]), -1);
assert.strictEqual(terrain.slopeRgba(halfDeg, w, h)[27 * 4 + 3], 0, "under 27 degrees is transparent");

// Class edges.
assert.strictEqual(terrain.slopeClass(27), 0);
assert.strictEqual(terrain.slopeClass(29.99), 0);
assert.strictEqual(terrain.slopeClass(30), 1);
assert.strictEqual(terrain.slopeClass(35), 2);
assert.strictEqual(terrain.slopeClass(40), 3);
assert.strictEqual(terrain.slopeClass(45), 4);
assert.strictEqual(terrain.slopeClass(80), 4);
const rgba = terrain.slopeRgba(deg, w, h);
assert.deepStrictEqual(Array.from(rgba.slice(0, 4)), [24, 24, 24, 255], "45 degrees is the darkest class");

// Multi-directional shade: flat ground is uniform and opaque; a slope facing the light is brighter than one facing away.
const flat = terrain.multiShade(new Float32Array(w * h), w, h, 10);
assert.ok(flat.every((v, i) => i % 4 !== 3 || v === 255));
assert.strictEqual(flat[0], flat[4 * 20]);
const westUp = new Float32Array(w * h);
const eastUp = new Float32Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { westUp[y * w + x] = (w - x) * 4; eastUp[y * w + x] = x * 4; }
const facesWest = terrain.multiShade(eastUp, w, h, 10)[4 * 27];
const facesEast = terrain.multiShade(westUp, w, h, 10)[4 * 27];
assert.ok(facesWest > facesEast + 20, facesWest + " vs " + facesEast);
// A slope facing northeast is still not black: the north light reaches it.
const seUp = new Float32Array(w * h);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) seUp[y * w + x] = (x - y) * -3;
assert.ok(terrain.multiShade(seUp, w, h, 10)[4 * 27] > 60);
console.log("terrain ok");
