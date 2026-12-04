/* GPX, KML, KMZ, and GeoJSON import, and KML/GPX writers. Runs only in this browser; nothing is uploaded. */
(function (root) {
  var MAX_COORDS = 200000;
  var MAX_FEATURES = 5000;

  function decode(s) {
    return s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, function (m, e) {
      var k = e.toLowerCase();
      if (k === "amp") return "&";
      if (k === "lt") return "<";
      if (k === "gt") return ">";
      if (k === "quot") return '"';
      if (k === "apos") return "'";
      var n = k[1] === "x" ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
    });
  }

  /* Small XML reader: elements, attributes, text, CDATA. Enough for GPX and KML. */
  function parseXml(text) {
    var top = { name: "#root", attrs: {}, children: [], text: "" };
    var stack = [top];
    var i = 0;
    var n = text.length;
    while (i < n) {
      var lt = text.indexOf("<", i);
      if (lt < 0) lt = n;
      if (lt > i) stack[stack.length - 1].text += decode(text.slice(i, lt));
      if (lt >= n) break;
      if (text.startsWith("<!--", lt)) { var c = text.indexOf("-->", lt + 4); i = c < 0 ? n : c + 3; continue; }
      if (text.startsWith("<![CDATA[", lt)) { var d = text.indexOf("]]>", lt + 9); stack[stack.length - 1].text += text.slice(lt + 9, d < 0 ? n : d); i = d < 0 ? n : d + 3; continue; }
      if (text[lt + 1] === "?" || text[lt + 1] === "!") { var q = text.indexOf(">", lt); i = q < 0 ? n : q + 1; continue; }
      var gt = text.indexOf(">", lt);
      if (gt < 0) throw new Error("The file is not complete XML.");
      var tag = text.slice(lt + 1, gt);
      i = gt + 1;
      if (tag[0] === "/") {
        var close = tag.slice(1).trim();
        while (stack.length > 1) {
          var top2 = stack.pop();
          if (top2.name === close) break;
        }
        continue;
      }
      var self = tag[tag.length - 1] === "/";
      if (self) tag = tag.slice(0, -1);
      var m = /^([^\s]+)/.exec(tag);
      if (!m) continue;
      var el = { name: m[1], attrs: {}, children: [], text: "" };
      var re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      var a;
      while ((a = re.exec(tag.slice(m[1].length)))) el.attrs[a[1]] = decode(a[3] != null ? a[3] : a[4]);
      stack[stack.length - 1].children.push(el);
      if (!self) stack.push(el);
    }
    return top;
  }

  function local(name) { var k = name.indexOf(":"); return (k < 0 ? name : name.slice(k + 1)).toLowerCase(); }
  function kids(el, name) { return el.children.filter(function (c) { return local(c.name) === name; }); }
  function kid(el, name) { return kids(el, name)[0] || null; }
  function all(el, name, out) {
    out = out || [];
    el.children.forEach(function (c) { if (local(c.name) === name) out.push(c); all(c, name, out); });
    return out;
  }
  function textOf(el) {
    if (!el) return "";
    var s = el.text;
    el.children.forEach(function (c) { s += textOf(c); });
    return s.trim();
  }

  function okLonLat(lon, lat) {
    return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
  }

  function counter() {
    return { coords: 0, cut: false };
  }

  function take(count, list) {
    if (count.coords + list.length > MAX_COORDS) {
      count.cut = true;
      list = list.slice(0, Math.max(0, MAX_COORDS - count.coords));
    }
    count.coords += list.length;
    return list;
  }

  function feature(kind, name, geometry, extra) {
    var props = { kind: kind, name: String(name || "").slice(0, 120) };
    if (extra) Object.keys(extra).forEach(function (k) { props[k] = extra[k]; });
    return { type: "Feature", properties: props, geometry: geometry };
  }

  function gpxPoint(el) {
    var lat = Number(el.attrs.lat);
    var lon = Number(el.attrs.lon);
    if (!okLonLat(lon, lat)) return null;
    var ele = Number(textOf(kid(el, "ele")));
    return Number.isFinite(ele) && textOf(kid(el, "ele")) !== "" ? [lon, lat, ele] : [lon, lat];
  }

  function fromGpx(doc, count) {
    var out = [];
    all(doc, "wpt").forEach(function (w) {
      var p = gpxPoint(w);
      if (p) out.push(feature("point", textOf(kid(w, "name")), { type: "Point", coordinates: take(count, [p])[0] || p }));
    });
    all(doc, "rte").forEach(function (r) {
      var line = take(count, kids(r, "rtept").map(gpxPoint).filter(Boolean));
      if (line.length >= 2) out.push(feature("route", textOf(kid(r, "name")), { type: "LineString", coordinates: line }));
    });
    all(doc, "trk").forEach(function (t) {
      var name = textOf(kid(t, "name"));
      kids(t, "trkseg").forEach(function (seg) {
        var line = take(count, kids(seg, "trkpt").map(gpxPoint).filter(Boolean));
        if (line.length >= 2) out.push(feature("track", name, { type: "LineString", coordinates: line }));
      });
    });
    return out;
  }

  function kmlCoords(s) {
    return String(s || "").trim().split(/\s+/).map(function (tuple) {
      var p = tuple.split(",").map(Number);
      if (p.length < 2 || !okLonLat(p[0], p[1])) return null;
      return Number.isFinite(p[2]) && p.length > 2 ? [p[0], p[1], p[2]] : [p[0], p[1]];
    }).filter(Boolean);
  }

  function kmlGeoms(el, count) {
    var out = [];
    el.children.forEach(function (g) {
      var k = local(g.name);
      if (k === "point") {
        var pt = take(count, kmlCoords(textOf(kid(g, "coordinates"))).slice(0, 1));
        if (pt.length) out.push({ type: "Point", coordinates: pt[0] });
      } else if (k === "linestring") {
        var line = take(count, kmlCoords(textOf(kid(g, "coordinates"))));
        if (line.length >= 2) out.push({ type: "LineString", coordinates: line });
      } else if (k === "polygon") {
        var rings = [];
        ["outerboundaryis", "innerboundaryis"].forEach(function (b) {
          kids(g, b).forEach(function (bound) {
            var ring = kid(bound, "linearring");
            var c = ring ? take(count, kmlCoords(textOf(kid(ring, "coordinates")))) : [];
            if (c.length >= 4) rings.push(c);
          });
        });
        if (rings.length) out.push({ type: "Polygon", coordinates: rings });
      } else if (k === "track") {
        var coords = take(count, kids(g, "coord").map(function (c) {
          var p = textOf(c).split(/\s+/).map(Number);
          return okLonLat(p[0], p[1]) ? (Number.isFinite(p[2]) ? [p[0], p[1], p[2]] : [p[0], p[1]]) : null;
        }).filter(Boolean));
        if (coords.length >= 2) out.push({ type: "LineString", coordinates: coords });
      } else if (k === "multigeometry" || k === "multitrack") {
        out = out.concat(kmlGeoms(g, count));
      }
    });
    return out;
  }

  function kindOf(geometry) {
    if (geometry.type === "Point" || geometry.type === "MultiPoint") return "point";
    if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") return "area";
    return "track";
  }

  function fromKml(doc, count) {
    var out = [];
    all(doc, "placemark").forEach(function (pm) {
      var name = textOf(kid(pm, "name"));
      kmlGeoms(pm, count).forEach(function (g) { out.push(feature(kindOf(g), name, g)); });
    });
    return out;
  }

  function cleanPositions(c, depth, count) {
    if (!Array.isArray(c)) return null;
    if (depth === 0) {
      var lon = Number(c[0]);
      var lat = Number(c[1]);
      if (!okLonLat(lon, lat)) return null;
      return Number.isFinite(Number(c[2])) && c.length > 2 ? [lon, lat, Number(c[2])] : [lon, lat];
    }
    var list = c.map(function (x) { return cleanPositions(x, depth - 1, count); }).filter(Boolean);
    if (depth === 1) list = take(count, list);
    return list;
  }

  var DEPTH = { Point: 0, MultiPoint: 1, LineString: 1, MultiLineString: 2, Polygon: 2, MultiPolygon: 3 };

  function cleanGeometry(g, count, out, name) {
    if (!g || typeof g !== "object") return;
    if (g.type === "GeometryCollection") {
      (g.geometries || []).forEach(function (x) { cleanGeometry(x, count, out, name); });
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(DEPTH, g.type)) return;
    var c = cleanPositions(g.coordinates, DEPTH[g.type], count);
    if (!c) return;
    if (g.type === "LineString" && c.length < 2) return;
    if ((g.type === "MultiPoint" || g.type === "MultiLineString" || g.type === "Polygon" || g.type === "MultiPolygon") && !c.length) return;
    var geom = { type: g.type, coordinates: c };
    out.push(feature(kindOf(geom), name, geom));
  }

  function nameFrom(props) {
    if (!props || typeof props !== "object") return "";
    var keys = ["name", "Name", "NAME", "title", "label"];
    for (var i = 0; i < keys.length; i++) if (props[keys[i]] != null) return String(props[keys[i]]);
    return "";
  }

  function fromGeoJson(obj, count) {
    var out = [];
    var list = [];
    if (obj && obj.type === "FeatureCollection") list = obj.features || [];
    else if (obj && obj.type === "Feature") list = [obj];
    else if (obj && obj.type) list = [{ type: "Feature", properties: {}, geometry: obj }];
    else throw new Error("That JSON is not GeoJSON.");
    list.forEach(function (f) {
      if (f && f.geometry) cleanGeometry(f.geometry, count, out, nameFrom(f.properties));
    });
    return out;
  }

  function sniff(name, text) {
    var lower = String(name || "").toLowerCase();
    var head = text.slice(0, 2000).replace(/^\uFEFF/, "").trimStart();
    if (/\.gpx$/.test(lower) || /<gpx[\s>]/i.test(head)) return "gpx";
    if (/\.kml$/.test(lower) || /<kml[\s>]/i.test(head)) return "kml";
    if (/\.(geo)?json$/.test(lower) || head[0] === "{") return "geojson";
    return "";
  }

  function fromText(name, text) {
    var type = sniff(name, text);
    var count = counter();
    var feats;
    if (type === "gpx") feats = fromGpx(parseXml(text), count);
    else if (type === "kml") feats = fromKml(parseXml(text), count);
    else if (type === "geojson") {
      var obj;
      try { obj = JSON.parse(text.replace(/^\uFEFF/, "")); }
      catch (err) { throw new Error("That file is not valid JSON."); }
      feats = fromGeoJson(obj, count);
    } else throw new Error("Use a GPX, KML, KMZ, or GeoJSON file.");
    var cut = count.cut;
    if (feats.length > MAX_FEATURES) { feats = feats.slice(0, MAX_FEATURES); cut = true; }
    if (!feats.length) throw new Error("No points, lines, or areas were found in that file.");
    return { type: type, fc: { type: "FeatureCollection", features: feats }, truncated: cut };
  }

  /* KMZ is a zip. Read the first .kml entry with the browser's own inflate. */
  async function unzipKml(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var eocd = -1;
    for (var i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("That KMZ is not a zip file.");
    var entries = view.getUint16(eocd + 10, true);
    var off = view.getUint32(eocd + 16, true);
    var pick = null;
    for (var e = 0; e < entries; e++) {
      if (view.getUint32(off, true) !== 0x02014b50) break;
      var method = view.getUint16(off + 10, true);
      var csize = view.getUint32(off + 20, true);
      var nlen = view.getUint16(off + 28, true);
      var xlen = view.getUint16(off + 30, true);
      var clen = view.getUint16(off + 32, true);
      var lho = view.getUint32(off + 42, true);
      var fname = new TextDecoder().decode(bytes.subarray(off + 46, off + 46 + nlen));
      if (/\.kml$/i.test(fname) && (!pick || /(^|\/)doc\.kml$/i.test(fname))) pick = { method: method, csize: csize, lho: lho };
      off += 46 + nlen + xlen + clen;
    }
    if (!pick) throw new Error("That KMZ has no KML inside.");
    var start = pick.lho + 30 + view.getUint16(pick.lho + 26, true) + view.getUint16(pick.lho + 28, true);
    var data = bytes.subarray(start, start + pick.csize);
    if (pick.method === 0) return new TextDecoder().decode(data);
    if (pick.method !== 8) throw new Error("That KMZ uses a zip method this page cannot read.");
    if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot unzip KMZ. Unzip it and import the doc.kml file.");
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return await new Response(stream).text();
  }

  async function fromBytes(name, bytes) {
    var isZip = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (/\.kmz$/i.test(name) || isZip) return fromText(String(name).replace(/\.kmz$/i, ".kml"), await unzipKml(bytes));
    return fromText(name, new TextDecoder().decode(bytes));
  }

  function hav(a, b) {
    var r = 6371008.8;
    var p1 = a[1] * Math.PI / 180;
    var p2 = b[1] * Math.PI / 180;
    var dp = p2 - p1;
    var dl = (b[0] - a[0]) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function lineLength(coords) {
    var m = 0;
    for (var i = 1; i < coords.length; i++) m += hav(coords[i - 1], coords[i]);
    return m;
  }

  function lines(g) {
    if (g.type === "LineString") return [g.coordinates];
    if (g.type === "MultiLineString") return g.coordinates;
    return [];
  }

  function summary(fc) {
    var s = { points: 0, lines: 0, areas: 0, lengthM: 0 };
    fc.features.forEach(function (f) {
      var k = f.properties.kind;
      if (k === "point") s.points += f.geometry.type === "MultiPoint" ? f.geometry.coordinates.length : 1;
      else if (k === "area") s.areas += 1;
      else {
        s.lines += 1;
        lines(f.geometry).forEach(function (c) { s.lengthM += lineLength(c); });
      }
    });
    return s;
  }

  function bounds(fc) {
    var b = [Infinity, Infinity, -Infinity, -Infinity];
    function walk(c) {
      if (typeof c[0] === "number") {
        if (c[0] < b[0]) b[0] = c[0];
        if (c[1] < b[1]) b[1] = c[1];
        if (c[0] > b[2]) b[2] = c[0];
        if (c[1] > b[3]) b[3] = c[1];
        return;
      }
      c.forEach(walk);
    }
    fc.features.forEach(function (f) { walk(f.geometry.coordinates); });
    return Number.isFinite(b[0]) ? b : null;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[<>&"']/g, function (c) {
      return { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c];
    });
  }

  function fix(n, d) { return Number(n).toFixed(d); }

  function kmlPos(p) {
    return fix(p[0], 6) + "," + fix(p[1], 6) + (Number.isFinite(p[2]) ? "," + fix(p[2], 1) : "");
  }

  /* points: [{lat, lon, elev, name}] -> KML with one line and one placemark per point. */
  function routeKml(points, title) {
    var pts = (points || []).filter(function (p) { return p && okLonLat(p.lon, p.lat); });
    var coords = pts.map(function (p) { return kmlPos([p.lon, p.lat, Number.isFinite(p.elev) ? p.elev : NaN]); });
    var marks = pts.map(function (p, i) {
      return "<Placemark><name>" + esc(String(i + 1) + (p.name ? " " + p.name : "")) + "</name><Point><coordinates>"
        + kmlPos([p.lon, p.lat]) + "</coordinates></Point></Placemark>";
    }).join("\n");
    return '<?xml version="1.0" encoding="UTF-8"?>\n'
      + '<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>' + esc(title || "EXOpace route") + "</name>\n"
      + "<Placemark><name>" + esc(title || "EXOpace route") + "</name><Style><LineStyle><color>ff12349a</color><width>3</width></LineStyle></Style>"
      + "<LineString><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><coordinates>" + coords.join(" ") + "</coordinates></LineString></Placemark>\n"
      + marks + "\n</Document>\n</kml>\n";
  }

  function kmlGeometry(g) {
    if (g.type === "Point") return "<Point><coordinates>" + kmlPos(g.coordinates) + "</coordinates></Point>";
    if (g.type === "LineString") return "<LineString><tessellate>1</tessellate><coordinates>" + g.coordinates.map(kmlPos).join(" ") + "</coordinates></LineString>";
    if (g.type === "Polygon") {
      return "<Polygon>" + g.coordinates.map(function (ring, i) {
        var tag = i === 0 ? "outerBoundaryIs" : "innerBoundaryIs";
        return "<" + tag + "><LinearRing><coordinates>" + ring.map(kmlPos).join(" ") + "</coordinates></LinearRing></" + tag + ">";
      }).join("") + "</Polygon>";
    }
    var parts = g.type === "MultiPoint" ? g.coordinates.map(function (c) { return { type: "Point", coordinates: c }; })
      : g.type === "MultiLineString" ? g.coordinates.map(function (c) { return { type: "LineString", coordinates: c }; })
      : g.type === "MultiPolygon" ? g.coordinates.map(function (c) { return { type: "Polygon", coordinates: c }; }) : [];
    return "<MultiGeometry>" + parts.map(kmlGeometry).join("") + "</MultiGeometry>";
  }

  function featuresKml(fc, title) {
    var body = fc.features.map(function (f) {
      return "<Placemark><name>" + esc(f.properties && f.properties.name) + "</name>" + kmlGeometry(f.geometry) + "</Placemark>";
    }).join("\n");
    return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document><name>'
      + esc(title || "EXOpace") + "</name>\n" + body + "\n</Document>\n</kml>\n";
  }

  function gpxPos(tag, p, name) {
    return "<" + tag + ' lat="' + fix(p[1], 6) + '" lon="' + fix(p[0], 6) + '">'
      + (Number.isFinite(p[2]) ? "<ele>" + fix(p[2], 1) + "</ele>" : "")
      + (name ? "<name>" + esc(name) + "</name>" : "") + "</" + tag + ">";
  }

  /* GPX keeps points and lines. Areas are written as closed tracks, because GPX has no polygon. */
  function featuresGpx(fc) {
    var wpts = [];
    var trks = [];
    fc.features.forEach(function (f) {
      var g = f.geometry;
      var name = f.properties && f.properties.name;
      if (g.type === "Point") wpts.push(gpxPos("wpt", g.coordinates, name));
      else if (g.type === "MultiPoint") g.coordinates.forEach(function (c) { wpts.push(gpxPos("wpt", c, name)); });
      else {
        var segs = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates
          : g.type === "Polygon" ? [g.coordinates[0]] : g.type === "MultiPolygon" ? g.coordinates.map(function (p) { return p[0]; }) : [];
        trks.push("<trk>" + (name ? "<name>" + esc(name) + "</name>" : "") + segs.map(function (s) {
          return "<trkseg>" + s.map(function (p) { return gpxPos("trkpt", p); }).join("") + "</trkseg>";
        }).join("") + "</trk>");
      }
    });
    return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="EXOpace" xmlns="http://www.topografix.com/GPX/1/1">\n'
      + wpts.concat(trks).join("\n") + "\n</gpx>\n";
  }

  var api = {
    parseXml: parseXml, fromText: fromText, fromBytes: fromBytes, summary: summary, bounds: bounds,
    routeKml: routeKml, featuresKml: featuresKml, featuresGpx: featuresGpx, lineLength: lineLength,
    MAX_COORDS: MAX_COORDS, MAX_FEATURES: MAX_FEATURES,
  };
  root.EXO = root.EXO || {};
  root.EXO.tracks = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
