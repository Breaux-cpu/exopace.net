const assert = require("assert");
const zlib = require("zlib");
const tracks = require("./tracks.js");

const gpx = `<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
<!-- comment <trkpt lat="9" lon="9"/> -->
<wpt lat="40.0" lon="-105.25"><ele>1650.5</ele><name>Camp &amp; water</name></wpt>
<rte><name>R1</name><rtept lat="40.0" lon="-105.0"/><rtept lat="40.1" lon="-105.0"/></rte>
<trk><name><![CDATA[Ridge <loop>]]></name><trkseg>
<trkpt lat="40.0" lon="-105.2"><ele>1700</ele></trkpt><trkpt lat="40.01" lon="-105.2"></trkpt><trkpt lat="999" lon="0"/>
</trkseg><trkseg><trkpt lat="40.02" lon="-105.2"/><trkpt lat="40.03" lon="-105.2"/></trkseg></trk>
</gpx>`;
const g = tracks.fromText("walk.gpx", gpx);
assert.strictEqual(g.type, "gpx");
assert.strictEqual(g.fc.features.length, 4);
const wpt = g.fc.features[0];
assert.deepStrictEqual(wpt.geometry.coordinates, [-105.25, 40, 1650.5]);
assert.strictEqual(wpt.properties.name, "Camp & water");
assert.strictEqual(g.fc.features[1].properties.kind, "route");
assert.strictEqual(g.fc.features[2].properties.name, "Ridge <loop>");
assert.strictEqual(g.fc.features[2].geometry.coordinates.length, 2, "bad latitude dropped");
const s = tracks.summary(g.fc);
assert.strictEqual(s.points, 1);
assert.strictEqual(s.lines, 3);
assert.ok(Math.abs(s.lengthM - (11119.5 + 1111.9 + 1111.9)) < 20, s.lengthM);

const kml = `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><Folder>
<Placemark><name>Peak</name><Point><coordinates>-105.6,40.25,4345</coordinates></Point></Placemark>
<Placemark><name>Lake</name><Polygon><outerBoundaryIs><LinearRing><coordinates>
-105,40 -104.9,40 -104.9,40.1 -105,40
</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
<Placemark><name>Multi</name><MultiGeometry><LineString><coordinates>-105,40 -105,40.1</coordinates></LineString><Point><coordinates>-105,40</coordinates></Point></MultiGeometry></Placemark>
<Placemark><name>GX</name><gx:Track><gx:coord>-105 40 1600</gx:coord><gx:coord>-105.01 40 1601</gx:coord></gx:Track></Placemark>
</Folder></Document></kml>`;
const k = tracks.fromText("x.kml", kml);
assert.strictEqual(k.type, "kml");
assert.deepStrictEqual(k.fc.features.map((f) => f.properties.kind), ["point", "area", "track", "point", "track"]);
assert.deepStrictEqual(k.fc.features[0].geometry.coordinates, [-105.6, 40.25, 4345]);
assert.strictEqual(k.fc.features[1].geometry.coordinates[0].length, 4);
assert.deepStrictEqual(tracks.bounds(k.fc), [-105.6, 40, -104.9, 40.25]);

const gj = tracks.fromText("a.geojson", JSON.stringify({ type: "FeatureCollection", features: [
  { type: "Feature", properties: { NAME: "Gate" }, geometry: { type: "Point", coordinates: [-100, 35] } },
  { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[-100, 35], [500, 35]] } },
  { type: "Feature", properties: {}, geometry: { type: "GeometryCollection", geometries: [{ type: "MultiLineString", coordinates: [[[-100, 35], [-100, 36]]] }] } },
  { type: "Feature", properties: {}, geometry: null },
] }));
assert.strictEqual(gj.fc.features.length, 2, "bad line and null geometry dropped");
assert.strictEqual(gj.fc.features[0].properties.name, "Gate");
assert.strictEqual(gj.fc.features[1].geometry.type, "MultiLineString");

assert.throws(() => tracks.fromText("a.txt", "hello"), /GPX, KML, KMZ, or GeoJSON/);
assert.throws(() => tracks.fromText("a.json", "{bad"), /not valid JSON/);
assert.throws(() => tracks.fromText("a.gpx", "<gpx></gpx>"), /No points, lines, or areas/);
assert.throws(() => tracks.fromText("a.json", '{"foo":1}'), /not GeoJSON/);

// Route KML and feature KML/GPX round-trip.
const rk = tracks.routeKml([{ lat: 40, lon: -105, elev: 1600, name: "13T DE 1 2" }, { lat: 40.1, lon: -105, elev: null }], "My <route>");
assert.ok(rk.includes("My &lt;route&gt;"));
const rkBack = tracks.fromText("r.kml", rk);
assert.strictEqual(rkBack.fc.features[0].geometry.type, "LineString");
assert.deepStrictEqual(rkBack.fc.features[0].geometry.coordinates, [[-105, 40, 1600], [-105, 40.1]]);
assert.strictEqual(rkBack.fc.features.length, 3);

const kBack = tracks.fromText("k.kml", tracks.featuresKml(k.fc, "x"));
assert.deepStrictEqual(kBack.fc.features.map((f) => f.geometry.type), k.fc.features.map((f) => f.geometry.type));
assert.deepStrictEqual(kBack.fc.features[1].geometry.coordinates, k.fc.features[1].geometry.coordinates);
const gBack = tracks.fromText("g.gpx", tracks.featuresGpx(g.fc));
assert.strictEqual(gBack.fc.features.length, 4);
assert.strictEqual(gBack.fc.features[0].properties.name, "Camp & water");
assert.deepStrictEqual(gBack.fc.features[3].geometry.coordinates, g.fc.features[3].geometry.coordinates);

// KMZ: a stored zip and a deflated zip, both with doc.kml.
function zip(name, data, method) {
  const body = method === 8 ? zlib.deflateRawSync(data) : data;
  const nameB = Buffer.from(name);
  const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8);
  lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(method, 10);
  cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameB.length, 28); cd.writeUInt32LE(0, 42);
  const cdOff = 30 + nameB.length + body.length;
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + nameB.length, 12); end.writeUInt32LE(cdOff, 16);
  return new Uint8Array(Buffer.concat([lh, nameB, body, cd, nameB, end]));
}
(async () => {
  for (const method of [0, 8]) {
    const r = await tracks.fromBytes("pack.kmz", zip("doc.kml", Buffer.from(kml), method));
    assert.strictEqual(r.fc.features.length, 5, "kmz method " + method);
  }
  await assert.rejects(tracks.fromBytes("x.kmz", new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), /not a zip|no KML/);
  const plain = await tracks.fromBytes("walk.gpx", new TextEncoder().encode(gpx));
  assert.strictEqual(plain.fc.features.length, 4);
  console.log("tracks ok");
})().catch((err) => { console.error(err); process.exit(1); });
