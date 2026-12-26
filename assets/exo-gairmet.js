/* NOAA Aviation Weather Center G-AIRMET (CONUS) normalizer.
   Upstream: https://aviationweather.gov/api/data/gairmet?format=geojson&fore=0|3|6|9|12
   Traps handled here:
   - fore= selects the snapshot (0/3/6/9/12 h). type= is ignored upstream, so hazards are filtered here.
   - Freezing-level contours (FZLVL) arrive as LineStrings: kept as lines, never turned into polygons.
   - Some dueTo strings arrive with the first letter missing ("USTAINED SFC WINDS ..."): shown as received,
     never repaired, and labels come from the hazard code.
   - Longitudes are normalized to [-180, 180]; lines/rings that cross the antimeridian are split there.
   Works in the browser (window.EXO_GAIRMET) and in Node/Workers (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_GAIRMET = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var FORES = [0, 3, 6, 9, 12];
  var SOURCE = "Source: NOAA Aviation Weather Center (aviationweather.gov)";
  /* Palette on #1a212a: every text color below is >= 4.5:1. */
  var HAZARDS = {
    IFR: { label: "IFR", name: "Low ceilings or poor visibility", color: "#ff8a80" },
    MT_OBSC: { label: "MT OBSC", name: "Mountain obscuration", color: "#ffb74d" },
    TURB_LO: { label: "TURB-LO", name: "Low-level turbulence", color: "#ffe082" },
    TURB_HI: { label: "TURB-HI", name: "High-level turbulence", color: "#fff59d" },
    ICE: { label: "ICE", name: "Icing", color: "#80d8ff" },
    FZLVL: { label: "FRZ LVL", name: "Freezing level contour", color: "#84ffff" },
    M_FZLVL: { label: "MULTI FRZ", name: "Multiple freezing levels", color: "#b2ebf2" },
    SFC_WND: { label: "SFC WIND", name: "Strong surface winds", color: "#ffcc80" },
    LLWS: { label: "LLWS", name: "Low-level wind shear", color: "#f48fb1" },
  };
  var OTHER = { label: "OTHER", name: "Other hazard", color: "#cfd8dc" };

  function hazardKey(h) {
    return String(h || "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  }
  function hazardInfo(h) {
    var k = hazardKey(h);
    return HAZARDS[k] || OTHER;
  }
  function parseFore(raw) {
    if (raw == null || raw === "") return 3;
    var s = String(raw).trim();
    if (!/^[0-9]{1,2}$/.test(s)) return null;
    var n = Number(s);
    return FORES.indexOf(n) === -1 ? null : n;
  }
  function normLon(lon) {
    var x = lon;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }
  function cleanPoint(p) {
    if (!Array.isArray(p)) return null;
    var lon = Number(p[0]), lat = Number(p[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 540) return null;
    return [Math.round(normLon(lon) * 1e4) / 1e4, Math.round(lat * 1e4) / 1e4];
  }
  function cleanLine(coords) {
    var out = [];
    (Array.isArray(coords) ? coords : []).forEach(function (p) {
      var c = cleanPoint(p);
      if (!c) return;
      var prev = out[out.length - 1];
      if (prev && prev[0] === c[0] && prev[1] === c[1]) return;
      out.push(c);
    });
    return out;
  }
  /* Split a vertex list wherever consecutive points jump across the antimeridian.
     Returns pieces plus, for each cut, the latitude where the line meets +/-180. */
  function splitAtAntimeridian(pts, closed) {
    var pieces = [];
    var cur = [];
    var list = pts.slice();
    if (closed && list.length > 1) {
      var a = list[0], b = list[list.length - 1];
      if (a[0] === b[0] && a[1] === b[1]) list.pop();
    }
    var n = list.length;
    var cuts = [];
    for (var i = 0; i < n; i++) {
      var p = list[i];
      cur.push(p);
      var next = i + 1 < n ? list[i + 1] : (closed ? list[0] : null);
      if (!next) break;
      if (Math.abs(next[0] - p[0]) > 180) {
        // Unwrap so the segment is continuous, then find where it meets the edge.
        var pLon = p[0], nLon = next[0];
        if (nLon - pLon > 180) nLon -= 360; else if (pLon - nLon > 180) nLon += 360;
        var edge = pLon > 0 || nLon > 180 ? 180 : -180;
        var t = (edge - pLon) / (nLon - pLon);
        var lat = Math.round((p[1] + t * (next[1] - p[1])) * 1e4) / 1e4;
        var side = pLon >= 0 ? 180 : -180;
        cur.push([side, lat]);
        cuts.push({ lat: lat, from: side });
        pieces.push(cur);
        cur = [[-side, lat]];
      }
    }
    if (cur.length) pieces.push(cur);
    if (closed && cuts.length && pieces.length > 1) {
      // Re-join the tail to the head: both touch the same edge run.
      var first = pieces.shift();
      pieces[pieces.length - 1] = pieces[pieces.length - 1].concat(first);
    }
    return pieces;
  }
  /* Close a polygon piece that was cut at the antimeridian by walking along the edge. */
  function closeAlongEdge(piece) {
    var out = piece.slice();
    var a = out[out.length - 1], b = out[0];
    if (a[0] !== b[0] || a[1] !== b[1]) {
      if (Math.abs(a[0]) === 180 && Math.abs(b[0]) === 180 && a[0] === b[0]) out.push([b[0], b[1]]);
      else out.push([b[0], b[1]]);
    }
    return out;
  }
  function altText(v) {
    if (v == null || v === "") return "";
    var s = String(v).trim().toUpperCase();
    if (s === "SFC") return "SFC";
    if (s === "FZL") return "freezing level";
    if (/^[0-9]+$/.test(s)) return (Number(s) * 100).toLocaleString("en-US") + " ft";
    return s;
  }
  function levelText(p) {
    var hz = hazardKey(p.hazard);
    if (hz === "FZLVL") {
      var lv = p.level == null ? "" : String(p.level).toUpperCase();
      return lv === "SFC" ? "SFC" : altText(lv);
    }
    var base = altText(p.base), top = altText(p.top);
    var txt = base && top ? base + " to " + top : (top ? "tops " + top : base);
    if (p.fzlbase != null || p.fzltop != null) {
      var fb = altText(p.fzlbase), ft = altText(p.fzltop);
      if (fb || ft) txt += (txt ? " · " : "") + "freezing level " + (fb && ft ? fb + " to " + ft : (fb || ft));
    }
    return txt;
  }
  function isoMs(v) {
    if (v == null || v === "") return 0;
    if (typeof v === "number") return v > 1e11 ? v : v * 1000;
    var t = Date.parse(String(v));
    return Number.isFinite(t) ? t : 0;
  }

  function normalizeFeature(f, idx) {
    if (!f || !f.geometry || !f.properties) return [];
    var p = f.properties;
    var g = f.geometry;
    var hz = hazardKey(p.hazard);
    var info = hazardInfo(hz);
    var parts = [];
    if (g.type === "LineString") parts = [{ kind: "line", coords: [g.coordinates] }];
    else if (g.type === "MultiLineString") parts = [{ kind: "line", coords: g.coordinates }];
    else if (g.type === "Polygon") parts = [{ kind: "area", coords: g.coordinates }];
    else if (g.type === "MultiPolygon") parts = (g.coordinates || []).map(function (poly) { return { kind: "area", coords: poly }; });
    else return [];
    var out = [];
    parts.forEach(function (part, pi) {
      var lines = [];
      var rings = [];
      if (part.kind === "line") {
        (part.coords || []).forEach(function (ln) {
          var c = cleanLine(ln);
          if (c.length < 2) return;
          splitAtAntimeridian(c, false).forEach(function (piece) { if (piece.length >= 2) lines.push(piece); });
        });
        if (!lines.length) return;
      } else {
        var outer = cleanLine((part.coords || [])[0]);
        if (outer.length < 3) return;
        splitAtAntimeridian(outer, true).forEach(function (piece) {
          if (piece.length >= 3) rings.push(closeAlongEdge(piece));
        });
        if (!rings.length) return;
      }
      var due = p.dueTo == null ? (p.due_to == null ? "" : String(p.due_to)) : String(p.dueTo);
      out.push({
        id: [hz || "UNK", p.tag || "", p.forecast == null ? "" : p.forecast, idx, pi].join(":"),
        hazard: hz,
        label: info.label,
        name: info.name,
        color: info.color,
        product: p.product ? String(p.product) : "",
        tag: p.tag ? String(p.tag) : "",
        kind: part.kind,
        lines: lines,
        rings: rings,
        forecast: p.forecast == null ? (p.forecastHour == null ? null : Number(p.forecastHour)) : Number(p.forecast),
        validTime: p.validTime ? String(p.validTime) : "",
        validMs: isoMs(p.validTime),
        issueTime: p.issueTime ? String(p.issueTime) : "",
        severity: p.severity ? String(p.severity) : "",
        levels: levelText(p),
        dueTo: due.trim().slice(0, 160),
      });
    });
    return out;
  }

  function normalize(fc, fore) {
    var feats = fc && Array.isArray(fc.features) ? fc.features : [];
    var items = [];
    feats.forEach(function (f, i) { normalizeFeature(f, i).forEach(function (x) { items.push(x); }); });
    var counts = {};
    items.forEach(function (x) { counts[x.hazard] = (counts[x.hazard] || 0) + 1; });
    var valid = "";
    for (var i = 0; i < items.length; i++) { if (items[i].validTime) { valid = items[i].validTime; break; } }
    return {
      ok: true,
      source: SOURCE,
      coverage: "CONUS",
      fore: fore,
      validTime: valid,
      count: items.length,
      areas: items.filter(function (x) { return x.kind === "area"; }).length,
      lines: items.filter(function (x) { return x.kind === "line"; }).length,
      counts: counts,
      items: items,
    };
  }

  function describe(data) {
    if (!data || data.ok === false || data.status === "unavailable") {
      return { level: "unavailable", line: "G-AIRMET unavailable", summary: "NOAA Aviation Weather Center G-AIRMET did not load." };
    }
    var n = Number(data.count) || 0;
    var when = data.fore === 0 ? "now" : "+" + data.fore + " h";
    return {
      level: data.stale ? "stale" : (n ? "active" : "quiet"),
      line: n + " G-AIRMET" + (n === 1 ? "" : "s") + " · " + when,
      summary: n ? n + " CONUS G-AIRMET shapes for the " + when + " snapshot (" + (data.areas || 0) + " areas, " + (data.lines || 0) + " freezing-level lines)."
        : "No CONUS G-AIRMETs for the " + when + " snapshot.",
    };
  }

  return {
    FORES: FORES,
    SOURCE: SOURCE,
    HAZARDS: HAZARDS,
    hazardKey: hazardKey,
    hazardInfo: hazardInfo,
    parseFore: parseFore,
    normLon: normLon,
    splitAtAntimeridian: splitAtAntimeridian,
    normalize: normalize,
    describe: describe,
    altText: altText,
  };
});
