// Nearest-airport METAR helpers for the /mission/ Station / Observer panel.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EXO_METAR_OBS = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var DEG2RAD = Math.PI / 180;

  function haversineKm(lat1, lon1, lat2, lon2) {
    var dLat = (lat2 - lat1) * DEG2RAD;
    var dLon = (lon2 - lon1) * DEG2RAD;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function bboxForObserver(lat, lon, padDeg) {
    var pad = Number.isFinite(padDeg) ? padDeg : 0.75;
    var minLat = Math.max(-89.9, lat - pad);
    var maxLat = Math.min(89.9, lat + pad);
    var minLon = Math.max(-179.9, lon - pad);
    var maxLon = Math.min(179.9, lon + pad);
    return [minLat, minLon, maxLat, maxLon].map(function (n) { return n.toFixed(2); }).join(",");
  }

  function pickNearestMetar(stations, lat, lon) {
    if (!Array.isArray(stations) || !stations.length) return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    var best = null;
    var bestKm = Infinity;
    for (var i = 0; i < stations.length; i++) {
      var s = stations[i];
      if (!s || !s.id || !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lon))) continue;
      var km = haversineKm(lat, lon, Number(s.lat), Number(s.lon));
      if (km < bestKm) {
        bestKm = km;
        best = Object.assign({}, s, { distanceKm: Math.round(km * 10) / 10 });
      }
    }
    return best;
  }

  function ageLabel(obsSec, nowMs) {
    if (!obsSec || !Number.isFinite(obsSec)) return "";
    var now = nowMs != null ? nowMs : Date.now();
    var min = Math.max(0, Math.round((now / 1000 - obsSec) / 60));
    if (min < 1) return "just now";
    if (min < 90) return min + "m ago";
    return Math.round(min / 60) + "h ago";
  }

  function windLabel(s) {
    if (s.wspd == null) return "";
    if (Number(s.wspd) === 0) return "CALM";
    var dir = s.wdir === "VRB" ? "VRB" : (s.wdir != null ? String(s.wdir) + "°" : "");
    var base = (dir ? dir + " " : "") + s.wspd + " kt";
    return s.wgst ? base + " G" + s.wgst : base;
  }

  function visLabel(v) {
    if (v == null || v === "") return "";
    return "Vis " + String(v) + " SM";
  }

  function formatMetarLine(station, nowMs) {
    if (!station || !station.id) return "No recent METAR nearby.";
    var parts = [];
    var dist = Number.isFinite(station.distanceKm) ? " (" + Math.round(station.distanceKm) + " km)" : "";
    parts.push(station.id + dist);
    if (station.cat) parts.push(station.cat);
    var w = windLabel(station);
    if (w) parts.push(w);
    var v = visLabel(station.visib);
    if (v) parts.push(v);
    if (station.ceilingFt != null && Number.isFinite(Number(station.ceilingFt))) {
      parts.push("CIG " + Math.round(Number(station.ceilingFt)).toLocaleString("en-US") + " ft");
    }
    if (station.altim != null && Number.isFinite(Number(station.altim))) {
      parts.push(Number(station.altim).toFixed(1) + " hPa");
    }
    var age = ageLabel(station.obs, nowMs);
    if (age) parts.push(age);
    return parts.join(" · ");
  }

  return {
    haversineKm: haversineKm,
    bboxForObserver: bboxForObserver,
    pickNearestMetar: pickNearestMetar,
    formatMetarLine: formatMetarLine,
  };
});
