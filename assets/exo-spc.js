/* NOAA Storm Prediction Center convective outlook normalizer.
   Upstream files are public GeoJSON, no key, for example
   https://www.spc.noaa.gov/products/outlook/day1otlk_cat.lyr.geojson
   Drops empty rings, caps point counts, and splits a ring that jumps the
   antimeridian so it is not drawn across the globe. Never invents a polygon.
   Works in the browser (window.EXO_SPC) and in Node tests (module.exports). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_SPC = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "Source: NOAA Storm Prediction Center (spc.noaa.gov)";
  var PRODUCTS = ["cat", "torn", "wind", "hail", "prob"];
  var DN_CAT = { 2: "TSTM", 3: "MRGL", 4: "SLGT", 5: "ENH", 6: "MDT", 8: "HIGH" };
  var TEXT = {
    TSTM: "#b7e3b7",
    MRGL: "#9dceb0",
    SLGT: "#ffe08a",
    ENH: "#ffb74d",
    MDT: "#ff8a80",
    HIGH: "#ff7ad9",
  };
  var MAX_ITEMS = 80;
  var MAX_PTS = 480;

  function parseDay(raw) {
    if (raw == null || raw === "") return 1;
    var s = String(raw).trim();
    return /^[123]$/.test(s) ? Number(s) : null;
  }
  function parseProduct(raw) {
    if (raw == null || raw === "") return "cat";
    var s = String(raw).trim().toLowerCase();
    return PRODUCTS.indexOf(s) === -1 ? null : s;
  }
  function upstreamUrl(day, product) {
    return "https://www.spc.noaa.gov/products/outlook/day" + day + "otlk_" + product + ".lyr.geojson";
  }
  function normLon(lon) {
    var x = lon;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }
  function cleanPoint(p) {
    if (!Array.isArray(p) || p.length < 2) return null;
    var lon = Number(p[0]);
    var lat = Number(p[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 540) return null;
    return [Math.round(normLon(lon) * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4];
  }
  function thin(pts) {
    if (pts.length <= MAX_PTS) return pts;
    var step = Math.ceil(pts.length / MAX_PTS);
    var out = [];
    for (var i = 0; i < pts.length; i += step) out.push(pts[i]);
    var last = pts[pts.length - 1];
    var end = out[out.length - 1];
    if (!end || end[0] !== last[0] || end[1] !== last[1]) out.push(last);
    return out;
  }
  function close(pts) {
    if (pts.length < 3) return null;
    var a = pts[0];
    var b = pts[pts.length - 1];
    if (a[0] !== b[0] || a[1] !== b[1]) pts = pts.concat([a]);
    return pts.length >= 4 ? pts : null;
  }
  /* A jump of more than 180 degrees is the antimeridian, not a real edge. */
  function splitRing(pts) {
    var parts = [[]];
    for (var i = 0; i < pts.length; i++) {
      if (i > 0) {
        var d = pts[i][0] - pts[i - 1][0];
        if (d > 180 || d < -180) parts.push([]);
      }
      parts[parts.length - 1].push(pts[i]);
    }
    var rings = [];
    parts.forEach(function (part) {
      var ring = close(part);
      if (ring) rings.push(ring);
    });
    return rings;
  }
  function ringFrom(coords) {
    var pts = [];
    (Array.isArray(coords) ? coords : []).forEach(function (p) {
      var c = cleanPoint(p);
      if (!c) return;
      var prev = pts[pts.length - 1];
      if (prev && prev[0] === c[0] && prev[1] === c[1]) return;
      pts.push(c);
    });
    if (pts.length > 1) {
      var a = pts[0];
      var b = pts[pts.length - 1];
      if (a[0] === b[0] && a[1] === b[1]) pts.pop();
    }
    return splitRing(thin(pts));
  }
  function exteriors(geom) {
    if (!geom || !geom.type) return [];
    var c = geom.coordinates;
    if (geom.type === "Polygon") return ringFrom(c && c[0]);
    if (geom.type === "MultiPolygon") {
      var rings = [];
      (Array.isArray(c) ? c : []).forEach(function (poly) {
        ringFrom(poly && poly[0]).forEach(function (ring) { rings.push(ring); });
      });
      return rings;
    }
    return [];
  }
  function hex(v) {
    return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : null;
  }
  function labelOf(props, product) {
    var label = props && props.LABEL != null ? String(props.LABEL).trim() : "";
    if (!label && props && product === "cat" && DN_CAT[props.DN]) label = DN_CAT[props.DN];
    return label;
  }

  function normalize(fc, day, product) {
    var items = [];
    var counts = {};
    var features = fc && Array.isArray(fc.features) ? fc.features : [];
    features.forEach(function (f) {
      if (items.length >= MAX_ITEMS) return;
      var props = (f && f.properties) || {};
      var label = labelOf(props, product);
      if (!label) return;
      var rings = exteriors(f.geometry);
      if (!rings.length) return;
      var name = props.LABEL2 ? String(props.LABEL2) : label;
      var text = TEXT[label] || "#9fd3ee";
      items.push({
        id: "spc-" + day + "-" + product + "-" + items.length,
        day: day,
        product: product,
        label: label,
        name: name,
        dn: props.DN == null ? null : Number(props.DN),
        color: text,
        fill: hex(props.fill) || text,
        stroke: hex(props.stroke) || text,
        valid: props.VALID_ISO || null,
        expire: props.EXPIRE_ISO || null,
        issue: props.ISSUE_ISO || null,
        rings: rings,
      });
      counts[label] = (counts[label] || 0) + 1;
    });
    return {
      ok: true,
      status: items.length ? "active" : "quiet",
      source: SOURCE,
      coverage: "SPC outlook",
      day: day,
      product: product,
      count: items.length,
      counts: counts,
      items: items,
    };
  }

  function describe(data) {
    if (data && (data.product === "watch" || data.product === "md")) {
      var noun = data.product === "watch" ? "SPC watch" : "SPC mesoscale discussion";
      var plural = data.product === "watch" ? "SPC watches" : "SPC mesoscale discussions";
      if (data.status === "unavailable") return plural + " unavailable.";
      var text = data.count ? data.count + " " + (data.count === 1 ? noun : plural) : "No active " + plural + " in the received data";
      if (!data.count && data.status === "quiet") text = "No active " + plural;
      if (data.partial) text += " · partial data, some areas are unavailable";
      if (data.stale) text += " · last good copy";
      return text + ".";
    }
    if (!data || data.status === "unavailable") return "SPC outlook is unavailable.";
    if (!data.count) return "No SPC " + (data.product || "cat") + " outlook shapes for day " + (data.day || 1) + ".";
    return data.count + " SPC day " + data.day + " " + data.product + " shape" + (data.count === 1 ? "" : "s") + ".";
  }

  return {
    SOURCE: SOURCE,
    PRODUCTS: PRODUCTS,
    parseDay: parseDay,
    parseProduct: parseProduct,
    upstreamUrl: upstreamUrl,
    normalize: normalize,
    describe: describe,
  };
});
