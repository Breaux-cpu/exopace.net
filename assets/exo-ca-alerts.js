/* Environment and Climate Change Canada (ECCC) MSC GeoMet Weather Alerts parser & normalizer.
   Pure functions, no DOM. Works in the browser (window.EXO_CA_ALERTS), Pages Functions, and Node tests.
   Source: https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=10000
   Licence: ECCC End-use Licence v2.1 (commercial use allowed with attribution; do not alter alert content or intent). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_CA_ALERTS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var UPSTREAM_URL = "https://api.weather.gc.ca/collections/weather-alerts/items?f=json&limit=10000";
  var ATTRIBUTION = "Environment and Climate Change Canada";
  var STALE_AFTER_S = 60 * 60;

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function round(n, d) {
    var f = Math.pow(10, d);
    return Math.round(n * f) / f;
  }

  function parseTime(s) {
    if (s == null || s === "") return null;
    var t = Date.parse(String(s).trim());
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }

  function roundCoords(coords) {
    if (!Array.isArray(coords)) return coords;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      return [round(coords[0], 3), round(coords[1], 3)];
    }
    return coords.map(roundCoords);
  }

  function ringCentroid(ring) {
    if (!Array.isArray(ring) || !ring.length) return null;
    var pts = [];
    for (var i = 0; i < ring.length; i++) {
      var p = ring[i];
      if (!Array.isArray(p)) continue;
      var lon = num(p[0]), lat = num(p[1]);
      if (lon == null || lat == null) continue;
      pts.push([lon, lat]);
    }
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (!pts.length) return null;
    var sx = 0, sy = 0;
    for (var j = 0; j < pts.length; j++) { sx += pts[j][0]; sy += pts[j][1]; }
    return { lat: round(sy / pts.length, 4), lon: round(sx / pts.length, 4) };
  }

  function geomCentroid(g) {
    if (!g || typeof g !== "object" || !Array.isArray(g.coordinates)) return null;
    if (g.type === "Point") {
      var lon = num(g.coordinates[0]), lat = num(g.coordinates[1]);
      return lat != null && lon != null ? { lat: round(lat, 4), lon: round(lon, 4) } : null;
    }
    if (g.type === "Polygon") return ringCentroid(g.coordinates[0]);
    if (g.type === "MultiPolygon") return Array.isArray(g.coordinates[0]) ? ringCentroid(g.coordinates[0][0]) : null;
    return null;
  }

  function severityFor(alertType, riskColour) {
    var rc = String(riskColour || "").trim().toLowerCase();
    var at = String(alertType || "").trim().toLowerCase();
    if (rc === "red") return { severity: "RED", severityLabel: "Red Warning" };
    if (at === "warning") return { severity: "RED", severityLabel: "Warning" };
    if (at === "watch") return { severity: "ORANGE", severityLabel: "Watch" };
    if (at === "advisory") return { severity: "ORANGE", severityLabel: "Advisory" };
    return { severity: "ORANGE", severityLabel: "Statement" };
  }

  /* Normalize ECCC GeoJSON FeatureCollection:
     - Drops alerts with status_en === "ended" (case-insensitive)
     - Keys/deduplicates by GeoJSON feature id (never feature_id which is the region ID and repeats)
     - Preserves original alert_name_en and alert_text_en verbatim (ECCC licence requirement)
     - Rounds polygon coordinates to 3 decimals for compact payload */
  function normalize(feed, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.features)) {
      return unavailable(now, "Environment Canada alerts feed did not answer");
    }

    var byId = {};
    var endedDropped = 0;

    for (var i = 0; i < feed.features.length; i++) {
      var f = feed.features[i];
      if (!f || typeof f !== "object" || !f.properties || typeof f.properties !== "object") continue;
      var p = f.properties;
      var statusEn = String(p.status_en || "").trim().toLowerCase();
      if (statusEn === "ended") {
        endedDropped++;
        continue;
      }
      /* Key strictly by feature.id, never feature_id (region ID repeats across multiple alerts) */
      var featId = f.id != null ? String(f.id).trim() : "";
      if (!featId) continue;

      var alertNameEn = p.alert_name_en != null ? String(p.alert_name_en) : "Weather Alert";
      var alertTextEn = p.alert_text_en != null ? String(p.alert_text_en) : "";
      var alertType = String(p.alert_type || "statement").trim().toLowerCase();
      var regionName = p.feature_name_en != null ? String(p.feature_name_en).trim() : "";
      var province = p.province != null ? String(p.province).trim().toUpperCase() : "";
      var area = [regionName, province].filter(Boolean).join(", ");
      var sev = severityFor(alertType, p.risk_colour_en);
      var geom = f.geometry && f.geometry.type && Array.isArray(f.geometry.coordinates)
        ? { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates) }
        : null;
      var pt = geomCentroid(geom);
      var updated = parseTime(p.publication_datetime) || parseTime(p.validity_datetime);
      var expires = parseTime(p.expiration_datetime) || parseTime(p.event_end_datetime);

      var item = {
        id: "eccc:" + featId,
        featureId: p.feature_id != null ? String(p.feature_id) : null,
        alertCode: p.alert_code != null ? String(p.alert_code) : null,
        alertType: alertType,
        title: alertNameEn,
        eventType: alertNameEn,
        alertTextEn: alertTextEn,
        severity: sev.severity,
        severityLabel: sev.severityLabel,
        statusEn: statusEn || "issued",
        area: area,
        province: province || null,
        lat: pt ? pt.lat : null,
        lon: pt ? pt.lon : null,
        geometry: geom,
        updated: updated,
        expires: expires,
        source: "ECCC",
        url: "https://weather.gc.ca/warnings/index_e.html",
      };

      var prev = byId[item.id];
      if (!prev || (Date.parse(item.updated || "") || 0) >= (Date.parse(prev.updated || "") || 0)) {
        byId[item.id] = item;
      }
    }

    var alerts = Object.keys(byId).map(function (k) { return byId[k]; });
    var typeRank = { warning: 0, watch: 1, advisory: 2, statement: 3 };
    alerts.sort(function (a, b) {
      var ra = typeRank[a.alertType] != null ? typeRank[a.alertType] : 4;
      var rb = typeRank[b.alertType] != null ? typeRank[b.alertType] : 4;
      if (ra !== rb) return ra - rb;
      var ta = a.updated ? Date.parse(a.updated) : 0;
      var tb = b.updated ? Date.parse(b.updated) : 0;
      return tb - ta;
    });

    var countsByType = { warning: 0, watch: 0, advisory: 0, statement: 0 };
    var provinces = {};
    for (var j = 0; j < alerts.length; j++) {
      var al = alerts[j];
      countsByType[al.alertType] = (countsByType[al.alertType] || 0) + 1;
      if (al.province) provinces[al.province] = (provinces[al.province] || 0) + 1;
    }

    return {
      status: alerts.length === 0 ? "quiet" : "live",
      source: "ECCC",
      attribution: ATTRIBUTION,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      count: alerts.length,
      endedDropped: endedDropped,
      countsByType: countsByType,
      provinces: provinces,
      alerts: alerts,
    };
  }

  function unavailable(nowMs, error) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    return {
      status: "unavailable",
      source: "ECCC",
      attribution: ATTRIBUTION,
      fetchedAt: new Date(now).toISOString(),
      stale: false,
      count: 0,
      endedDropped: 0,
      countsByType: { warning: 0, watch: 0, advisory: 0, statement: 0 },
      provinces: {},
      alerts: [],
      error: error || "Environment Canada alerts feed did not answer",
    };
  }

  return {
    UPSTREAM_URL: UPSTREAM_URL,
    ATTRIBUTION: ATTRIBUTION,
    STALE_AFTER_S: STALE_AFTER_S,
    roundCoords: roundCoords,
    geomCentroid: geomCentroid,
    normalize: normalize,
    unavailable: unavailable,
  };
});
