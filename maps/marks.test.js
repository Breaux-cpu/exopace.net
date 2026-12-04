const assert = require("assert");
const marks = require("./marks.js");
const tracks = require("./tracks.js");

const pt = marks.make(" Camp ", { type: "Point", coordinates: [-105.2, 40.01, 1700] }, 1700000000000);
assert.strictEqual(pt.name, "Camp");
assert.strictEqual(pt.kind, "point");
assert.deepStrictEqual(pt.geometry.coordinates, [-105.2, 40.01, 1700]);
assert.ok(/^m/.test(pt.id));
assert.strictEqual(marks.make("", { type: "Point", coordinates: [500, 0] }), null);
assert.strictEqual(marks.make("x", { type: "LineString", coordinates: [[-105, 40]] }), null);
assert.strictEqual(marks.make("", { type: "LineString", coordinates: [[-105, 40], [-105, 40.1]] }).name, "Line");

// A 0.01 x 0.01 degree square at the equator is about 1,113 m on a side: about 1.239 km².
const ring = marks.closeRing([[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]]);
assert.strictEqual(ring.length, 5);
const area = marks.polygonArea([ring]);
assert.ok(Math.abs(area - 1.2364e6) / 1.2364e6 < 0.01, area);
assert.strictEqual(marks.closeRing([[0, 0], [1, 1]]), null);
const poly = marks.make("Field", { type: "Polygon", coordinates: [ring] });
assert.strictEqual(poly.kind, "area");

// GPX and KML round-trip through the file reader keeps names and coordinates.
const line = marks.make("Ridge", { type: "LineString", coordinates: [[-105, 40, 1600], [-105, 40.1, 1650]] });
const fc = marks.collection([pt, line, poly]);
assert.deepStrictEqual(fc.features.map((f) => f.properties.kind), ["point", "track", "area"]);
const backK = tracks.fromText("s.kml", tracks.featuresKml(fc, "Saved"));
assert.deepStrictEqual(backK.fc.features.map((f) => [f.properties.name, f.geometry.type]), [["Camp", "Point"], ["Ridge", "LineString"], ["Field", "Polygon"]]);
assert.deepStrictEqual(backK.fc.features[2].geometry.coordinates, poly.geometry.coordinates);
const backG = tracks.fromText("s.gpx", tracks.featuresGpx(fc));
assert.deepStrictEqual(backG.fc.features.map((f) => f.properties.name), ["Camp", "Ridge", "Field"]);
assert.deepStrictEqual(backG.fc.features[1].geometry.coordinates, line.geometry.coordinates);
const remade = backK.fc.features.map((f) => marks.make(f.properties.name, f.geometry));
assert.ok(remade.every(Boolean));

// Without IndexedDB the store falls back to memory and says so.
(async () => {
  assert.deepStrictEqual(await marks.all(), []);
  assert.strictEqual(marks.persistent, false);
  await marks.add([pt, line]);
  assert.strictEqual((await marks.all()).length, 2);
  await marks.remove(pt.id);
  assert.deepStrictEqual((await marks.all()).map((m) => m.name), ["Ridge"]);
  await marks.clear();
  assert.strictEqual((await marks.all()).length, 0);
  console.log("marks ok");
})().catch((e) => { console.error(e); process.exit(1); });
