/* NOAA NWPS Nearest River & Flood Gauges parser & formatter.
   Uses https://api.water.noaa.gov/nwps/v1/gauges (never deprecated waterservices.usgs.gov).
   Shared between Cloudflare Pages Function (/api/flood) and /mission/ STATION UI. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EXO_FLOOD = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var NWPS_BASE = "https://api.water.noaa.gov/nwps/v1/gauges";
  var STALE_MS = 24 * 3600 * 1000;
  var FLOOD_RANK = {
    major: 5,
    moderate: 4,
    minor: 3,
    action: 2,
    no_flooding: 1,
    low_threshold: 1,
    not_defined: 0,
    obs_not_current: 0,
    out_of_service: 0,
  };

  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLon = (lon2 - lon1) * toRad;
    var a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function buildNwpsBboxUrl(lat, lon, deltaDeg) {
    var dLat = Number.isFinite(deltaDeg) && deltaDeg > 0 ? deltaDeg : 0.6;
    var dLon = dLat / Math.max(0.25, Math.cos((lat * Math.PI) / 180));
    var xmin = clamp(lon - dLon, -180, 180).toFixed(4);
    var xmax = clamp(lon + dLon, -180, 180).toFixed(4);
    var ymin = clamp(lat - dLat, -85, 85).toFixed(4);
    var ymax = clamp(lat + dLat, -85, 85).toFixed(4);
    return (
      NWPS_BASE +
      "?bbox.xmin=" + encodeURIComponent(xmin) +
      "&bbox.ymin=" + encodeURIComponent(ymin) +
      "&bbox.xmax=" + encodeURIComponent(xmax) +
      "&bbox.ymax=" + encodeURIComponent(ymax) +
      "&srid=EPSG_4326"
    );
  }

  function floodRank(cat) {
    if (!cat || typeof cat !== "string") return 0;
    var k = cat.toLowerCase().trim();
    return Object.prototype.hasOwnProperty.call(FLOOD_RANK, k) ? FLOOD_RANK[k] : 0;
  }

  function parseNwpsGauges(nwpsJson, lat, lon, opts) {
    var options = opts || {};
    var maxCount = Number.isFinite(options.maxCount) ? options.maxCount : 5;
    var nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    var raw = nwpsJson && Array.isArray(nwpsJson.gauges) ? nwpsJson.gauges : [];
    var active = [];
    for (var i = 0; i < raw.length; i++) {
      var g = raw[i];
      if (!g) continue;
      var glat = Number(g.latitude);
      var glon = Number(g.longitude);
      if (!Number.isFinite(glat) || !Number.isFinite(glon)) continue;
      var obs = g.status && g.status.observed ? g.status.observed : null;
      if (!obs || typeof obs.primary !== "number" || !Number.isFinite(obs.primary) || obs.primary <= -999) continue;
      var validMs = obs.validTime ? Date.parse(obs.validTime) : NaN;
      if (Number.isFinite(validMs) && nowMs - validMs > STALE_MS) continue;
      var cat = typeof obs.floodCategory === "string" && obs.floodCategory.trim()
        ? obs.floodCategory.trim().toLowerCase()
        : "not_defined";
      var fc = g.status && g.status.forecast && typeof g.status.forecast.floodCategory === "string"
        ? g.status.forecast.floodCategory.trim().toLowerCase()
        : null;
      var distKm = Number(haversineKm(lat, lon, glat, glon).toFixed(1));
      active.push({
        lid: g.lid ? String(g.lid).trim() : "",
        name: g.name ? String(g.name).trim() : (g.lid || "Gauge"),
        state: g.state && g.state.abbreviation ? String(g.state.abbreviation).trim() : (typeof g.state === "string" ? g.state.trim() : ""),
        lat: Number(glat.toFixed(4)),
        lon: Number(glon.toFixed(4)),
        stage: Number(obs.primary.toFixed(2)),
        unit: obs.primaryUnit ? String(obs.primaryUnit).trim() : "ft",
        secondary: typeof obs.secondary === "number" && obs.secondary > -999 ? Number(obs.secondary.toFixed(2)) : null,
        secondaryUnit: obs.secondaryUnit ? String(obs.secondaryUnit).trim() : "",
        floodCategory: cat,
        forecastCategory: fc,
        validTime: obs.validTime || null,
        distanceKm: distKm,
      });
    }
    active.sort(function (a, b) {
      var rDiff = floodRank(b.floodCategory) - floodRank(a.floodCategory);
      if (rDiff !== 0) return rDiff;
      return a.distanceKm - b.distanceKm;
    });
    return {
      totalActive: active.length,
      gauges: active.slice(0, maxCount),
    };
  }

  function prettyCategory(cat) {
    if (!cat) return "UNKNOWN";
    return String(cat).replace(/_/g, " ").toUpperCase();
  }

  function formatFloodLine(data) {
    if (!data) return "Nearest NOAA NWPS flood gauge unavailable.";
    if (data.status === "none" || !Array.isArray(data.gauges) || !data.gauges.length) {
      return "No active US NWPS river/flood gauges within ~65 km.";
    }
    var g = data.gauges[0];
    var parts = [
      (g.lid ? g.lid + " " : "") + g.name,
      g.stage + " " + (g.unit || "ft"),
      prettyCategory(g.floodCategory),
      g.distanceKm + " km",
    ];
    if (data.count > 1) parts.push(data.count + " nearby");
    return parts.join(" · ");
  }

  return {
    NWPS_BASE: NWPS_BASE,
    FLOOD_RANK: FLOOD_RANK,
    floodRank: floodRank,
    buildNwpsBboxUrl: buildNwpsBboxUrl,
    parseNwpsGauges: parseNwpsGauges,
    prettyCategory: prettyCategory,
    formatFloodLine: formatFloodLine,
  };
});
