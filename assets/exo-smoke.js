/* EXOpace NOAA HMS Wildfire Smoke polygons for /mission/.
   Source: NOAA Hazard Mapping System ArcGIS GeoJSON mirror (public domain, CORS *).
   Pure functions, no DOM. Works in browser (window.EXO_SMOKE), Pages Functions, and node tests.
   Density palette: Heavy #EF4444, Medium #F97316, Light #94A3B8. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_SMOKE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var HMS_URL = "https://services2.arcgis.com/C8EMgrsFcRFL6LrL/arcgis/rest/services/NOAA_Satellite_Smoke_Detection_(v1)/FeatureServer/0/query?where=1%3D1&outFields=Satellite,Start,End_,Density&outSR=4326&f=geojson";
  var DENSITY_RANK = { Heavy: 0, Medium: 1, Light: 2 };
  var DENSITY_HEX = { Heavy: "#EF4444", Medium: "#F97316", Light: "#94A3B8" };

  function cleanDensity(raw) {
    if (!raw) return "Light";
    var s = String(raw).trim().toLowerCase();
    if (s === "heavy" || s.indexOf("heavy") === 0) return "Heavy";
    if (s === "medium" || s.indexOf("med") === 0) return "Medium";
    return "Light";
  }

  function colorHex(density) {
    return DENSITY_HEX[cleanDensity(density)] || "#94A3B8";
  }

  /* Parse NOAA HMS "YYYYDDD HHMM" (UTC year + 1-based day-of-year + HHMM) to ISO UTC string. */
  function parseHmsTimestamp(raw) {
    if (raw == null) return null;
    var s = String(raw).trim();
    var m = s.match(/^(\d{4})(\d{3})\s+(\d{2})(\d{2})$/);
    if (!m) {
      var ms = Date.parse(s);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }
    var year = parseInt(m[1], 10);
    var doy = parseInt(m[2], 10);
    var hh = parseInt(m[3], 10);
    var mm = parseInt(m[4], 10);
    if (doy < 1 || doy > 366 || hh > 23 || mm > 59) return null;
    var base = Date.UTC(year, 0, 1);
    var msVal = base + (doy - 1) * 86400000 + hh * 3600000 + mm * 60000;
    return Number.isFinite(msVal) ? new Date(msVal).toISOString() : null;
  }

  /* Antimeridian-safe circular-mean centroid for a GeoJSON ring [[lon, lat], ...]. */
  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var n = ring.length;
    if (n > 1 && ring[0][0] === ring[n - 1][0] && ring[0][1] === ring[n - 1][1]) n--;
    if (n <= 0) return null;
    var latSum = 0;
    var sinSum = 0;
    var cosSum = 0;
    var count = 0;
    for (var i = 0; i < n; i++) {
      var pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var lon = Number(pt[0]);
      var lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      var rad = lon * Math.PI / 180;
      latSum += lat;
      sinSum += Math.sin(rad);
      cosSum += Math.cos(rad);
      count++;
    }
    if (!count) return null;
    var meanLat = latSum / count;
    var meanLon = (sinSum === 0 && cosSum === 0) ? 0 : Math.atan2(sinSum, cosSum) * 180 / Math.PI;
    return {
      lat: Math.round(meanLat * 10000) / 10000,
      lon: Math.round(meanLon * 10000) / 10000,
    };
  }

  function compactRing(ring, maxPts) {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    var cap = maxPts || 96;
    var step = ring.length > cap ? Math.ceil(ring.length / cap) : 1;
    var out = [];
    for (var i = 0; i < ring.length; i += step) {
      var pt = ring[i];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      var lon = Number(pt[0]);
      var lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      out.push([Math.round(lon * 1000) / 1000, Math.round(lat * 1000) / 1000]);
    }
    return out.length >= 3 ? out : null;
  }

  function extractRings(geom) {
    if (!geom || typeof geom !== "object") return [];
    var rings = [];
    if (geom.type === "Polygon" && Array.isArray(geom.coordinates) && geom.coordinates.length) {
      var r = compactRing(geom.coordinates[0], 96);
      if (r) rings.push(r);
    } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
      for (var i = 0; i < geom.coordinates.length && rings.length < 8; i++) {
        var poly = geom.coordinates[i];
        if (Array.isArray(poly) && poly.length) {
          var mr = compactRing(poly[0], 64);
          if (mr) rings.push(mr);
        }
      }
    }
    return rings;
  }

  function normalize(geojson, nowMs) {
    var now = nowMs || Date.now();
    if (!geojson || typeof geojson !== "object" || !Array.isArray(geojson.features)) {
      return {
        status: "unavailable",
        plumes: [],
        counts: { heavy: 0, medium: 0, light: 0, total: 0 },
        updatedAt: new Date(now).toISOString(),
        source: "NOAA Hazard Mapping System",
      };
    }
    var plumes = [];
    var counts = { heavy: 0, medium: 0, light: 0, total: 0 };
    for (var i = 0; i < geojson.features.length; i++) {
      var f = geojson.features[i];
      if (!f || typeof f !== "object") continue;
      var p = f.properties || {};
      var rings = extractRings(f.geometry);
      if (!rings.length) continue;
      var centroid = ringCentroid(rings[0]);
      if (!centroid) continue;
      var density = cleanDensity(p.Density || p.density);
      var sat = p.Satellite || p.satellite ? String(p.Satellite || p.satellite).trim() : "NOAA HMS";
      var startAt = parseHmsTimestamp(p.Start || p.start);
      var endAt = parseHmsTimestamp(p.End_ || p.End || p.end);
      var id = p.FID != null ? "hms-" + p.FID : (f.id != null ? "hms-" + f.id : "hms-" + i);
      plumes.push({
        id: id,
        density: density,
        satellite: sat,
        startAt: startAt,
        endAt: endAt,
        lat: centroid.lat,
        lon: centroid.lon,
        rings: rings,
      });
      counts.total++;
      if (density === "Heavy") counts.heavy++;
      else if (density === "Medium") counts.medium++;
      else counts.light++;
    }
    plumes.sort(function (a, b) {
      var ra = DENSITY_RANK[a.density] != null ? DENSITY_RANK[a.density] : 9;
      var rb = DENSITY_RANK[b.density] != null ? DENSITY_RANK[b.density] : 9;
      if (ra !== rb) return ra - rb;
      var ta = a.endAt ? Date.parse(a.endAt) : 0;
      var tb = b.endAt ? Date.parse(b.endAt) : 0;
      return tb - ta;
    });
    return {
      status: "ok",
      plumes: plumes,
      counts: counts,
      updatedAt: new Date(now).toISOString(),
      source: "NOAA Hazard Mapping System",
    };
  }

  function fmtWindow(startAt, endAt) {
    function hm(iso) {
      if (!iso) return "—";
      var d = new Date(iso);
      if (!Number.isFinite(d.getTime())) return "—";
      return String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") + "Z";
    }
    if (!startAt && !endAt) return "UTC window —";
    return hm(startAt) + "–" + hm(endAt);
  }

  function describe(data, nowMs) {
    if (!data || data.status === "unavailable") {
      return {
        level: "unavailable",
        pill: "SMK —",
        shortPill: "SMK",
        summary: "NOAA HMS wildfire smoke feed is temporarily unavailable.",
        plumes: [],
        counts: { heavy: 0, medium: 0, light: 0, total: 0 },
      };
    }
    var plumes = Array.isArray(data.plumes) ? data.plumes : [];
    var c = data.counts || { heavy: 0, medium: 0, light: 0, total: plumes.length };
    var level = c.heavy > 0 ? "heavy" : c.medium > 0 ? "medium" : c.total > 0 ? "light" : "quiet";
    var parts = [];
    if (c.heavy) parts.push(c.heavy + " Heavy");
    if (c.medium) parts.push(c.medium + " Medium");
    if (c.light) parts.push(c.light + " Light");
    var summary = c.total
      ? c.total + " active NOAA HMS smoke plume" + (c.total === 1 ? "" : "s") + " (" + parts.join(" · ") + "). North America satellite analysis."
      : "No active NOAA HMS wildfire smoke plumes detected.";
    return {
      level: level,
      pill: "SMK " + c.total,
      shortPill: "SMK " + c.total,
      summary: summary,
      plumes: plumes,
      counts: c,
      updatedAt: data.updatedAt || new Date(nowMs || Date.now()).toISOString(),
    };
  }

  return {
    HMS_URL: HMS_URL,
    DENSITY_RANK: DENSITY_RANK,
    DENSITY_HEX: DENSITY_HEX,
    cleanDensity: cleanDensity,
    colorHex: colorHex,
    parseHmsTimestamp: parseHmsTimestamp,
    ringCentroid: ringCentroid,
    normalize: normalize,
    fmtWindow: fmtWindow,
    describe: describe,
  };
});
