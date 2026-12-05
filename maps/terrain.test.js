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

// Contour lines: the one-pass version draws exactly the segments the per-level scan drew.
{
  const fs = require("fs");
  const src = fs.readFileSync(__dirname + "/terrain.js", "utf8");
  const oldSrc = fs.readFileSync(__dirname + "/terrain.contours.reference.js", "utf8");
  const ref = new Function(oldSrc + "; return drawContours;")();
  function record() {
    const calls = [];
    const ctx = new Proxy({}, { get: (_, k) => (...a) => { calls.push([k, ...a]); }, set: (_, k, v) => { calls.push(["set", k, v]); return true; } });
    return { ctx, calls };
  }
  function lines(calls) {
    // Group segments by the stroke that ends them, so level order and style are compared too.
    const strokes = []; let cur = []; let style = [];
    for (const c of calls) {
      if (c[0] === "stroke") { strokes.push({ style: style.join("|"), segs: cur.join(";") }); cur = []; style = []; }
      else if (c[0] === "moveTo" || c[0] === "lineTo") cur.push(c[0][0] + c[1].toFixed(6) + "," + c[2].toFixed(6));
      else if (c[0] === "set") style.push(c[1] + c[2]);
    }
    return strokes.filter((s) => s.segs.length);
  }
  let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  for (const [w, h, interval, voids] of [[16, 16, 20, false], [33, 20, 40, true], [64, 64, 200, true], [17, 17, 5, false]]) {
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = 1500 + 400 * Math.sin(x / 5) * Math.cos(y / 7) + rnd() * 30 - (x === 3 && y === 4 && voids ? 99999 : 0);
    const a = record(), b = record();
    ref(a.ctx, g, w, h, interval);
    terrain.drawContours(b.ctx, g, w, h, interval);
    const la = lines(a.calls), lb = lines(b.calls);
    assert.ok(la.length > 0);
    assert.deepStrictEqual(lb, la);
  }
  const flat = record(); terrain.drawContours(flat.ctx, new Float32Array(16).fill(100), 4, 4, 20);
  assert.strictEqual(lines(flat.calls).length, 0);

  // The yielding version, which hands back the thread between slices, draws the same lines.
  (async () => {
    const w = 96, h = 96, g = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g[y * w + x] = 1500 + 400 * Math.sin(x / 9) * Math.cos(y / 11);
    const a = record(), b = record();
    ref(a.ctx, g, w, h, 20);
    await terrain.drawContoursYielding(b.ctx, g, w, h, 20);
    assert.ok(lines(a.calls).length > 3);
    assert.deepStrictEqual(lines(b.calls), lines(a.calls));
  })().then(() => console.log("contours yielding ok"));
}
