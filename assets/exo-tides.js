/* Nearest NOAA CO-OPS coastal tide station & next High/Low predictions.
   Sources:
   - https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=waterlevels
   - https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?product=predictions&datum=MLLW&time_zone=gmt&units=metric&interval=hilo&format=json&station=<id>&begin_date=<YYYYMMDD>&range=48
   Excludes Great Lakes stations (HTTP 400 on predictions) and uses begin_date+range=48 (never date=today).
   Works in browser (window.EXO_TIDES) and Node/Workers (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_TIDES = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var STATIONS_URL = "https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=waterlevels";
  var PREDICTIONS_BASE = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter";
  var MAX_RANGE_KM = 250;
  var METERS_TO_FEET = 3.280839895;

  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371.0088;
    var toRad = Math.PI / 180;
    var dLat = (lat2 - lat1) * toRad;
    var dLon = (lon2 - lon1) * toRad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function filterCoastalTidalStations(stationsJson) {
    var raw = stationsJson && Array.isArray(stationsJson.stations) ? stationsJson.stations : [];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i];
      if (!s || !s.id) continue;
      // Exclude Great Lakes stations (they return HTTP 400 for tide predictions) and non-tidal stations.
      if (s.greatlakes === true) continue;
      if (s.tidal !== true) continue;
      var lat = Number(s.lat);
      var lon = Number(s.lng != null ? s.lng : s.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      out.push({
        id: String(s.id).trim(),
        name: String(s.name || s.id).trim(),
        state: s.state ? String(s.state).trim() : "",
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        tideType: s.tideType ? String(s.tideType).trim() : "",
      });
    }
    return out;
  }

  function findNearestTideStation(stations, lat, lon, maxRangeKm) {
    var limit = Number.isFinite(maxRangeKm) ? maxRangeKm : MAX_RANGE_KM;
    if (!Array.isArray(stations) || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    var best = null;
    var bestKm = Infinity;
    for (var i = 0; i < stations.length; i++) {
      var s = stations[i];
      if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
      var km = haversineKm(lat, lon, s.lat, s.lon);
      if (km < bestKm) {
        bestKm = km;
        best = s;
      }
    }
    if (!best || bestKm > limit) return null;
    return {
      station: Object.assign({}, best, { distanceKm: Number(bestKm.toFixed(1)) }),
      distanceKm: Number(bestKm.toFixed(1)),
    };
  }

  function formatUtcYmd(nowMs) {
    var d = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    var y = String(d.getUTCFullYear());
    var m = String(d.getUTCMonth() + 1);
    var day = String(d.getUTCDate());
    if (m.length < 2) m = "0" + m;
    if (day.length < 2) day = "0" + day;
    return y + m + day;
  }

  function buildPredictionsUrl(stationId, nowMs) {
    var beginDate = formatUtcYmd(nowMs);
    return PREDICTIONS_BASE +
      "?product=predictions&datum=MLLW&time_zone=gmt&units=metric&interval=hilo&format=json" +
      "&station=" + encodeURIComponent(String(stationId)) +
      "&begin_date=" + beginDate +
      "&range=48";
  }

  function parseCoopsTime(tStr) {
    if (typeof tStr !== "string") return null;
    var m = tStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})$/);
    if (!m) return null;
    var iso = m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":00.000Z";
    var ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return { iso: iso, ms: ms, hhmmZ: m[4] + ":" + m[5] + "Z" };
  }

  function parsePredictions(predJson, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (!predJson || predJson.error || !Array.isArray(predJson.predictions)) {
      return { ok: false, error: predJson && predJson.error && predJson.error.message ? String(predJson.error.message).trim() : "No predictions", nextHigh: null, nextLow: null, upcoming: [] };
    }
    var events = [];
    for (var i = 0; i < predJson.predictions.length; i++) {
      var p = predJson.predictions[i];
      if (!p) continue;
      var type = String(p.type || "").trim().toUpperCase();
      if (type !== "H" && type !== "L") continue;
      var heightM = Number(p.v);
      if (!Number.isFinite(heightM)) continue;
      var tm = parseCoopsTime(p.t);
      if (!tm) continue;
      events.push({
        type: type,
        label: type === "H" ? "HIGH" : "LOW",
        timeUtc: tm.iso,
        hhmmZ: tm.hhmmZ,
        epochMs: tm.ms,
        heightM: Number(heightM.toFixed(2)),
        heightFt: Number((heightM * METERS_TO_FEET).toFixed(1)),
      });
    }
    events.sort(function (a, b) { return a.epochMs - b.epochMs; });
    var upcoming = events.filter(function (e) { return e.epochMs >= now - 60000; });
    var nextHigh = null;
    var nextLow = null;
    for (var u = 0; u < upcoming.length; u++) {
      if (!nextHigh && upcoming[u].type === "H") nextHigh = upcoming[u];
      if (!nextLow && upcoming[u].type === "L") nextLow = upcoming[u];
      if (nextHigh && nextLow) break;
    }
    return {
      ok: true,
      nextHigh: nextHigh,
      nextLow: nextLow,
      upcoming: upcoming.slice(0, 4),
    };
  }

  function formatCountdown(epochMs, nowMs) {
    var diffMin = Math.round((epochMs - (Number.isFinite(nowMs) ? nowMs : Date.now())) / 60000);
    if (diffMin <= 0) return "now";
    var h = Math.floor(diffMin / 60);
    var m = diffMin % 60;
    return h > 0 ? ("in " + h + "h " + (m < 10 ? "0" + m : m) + "m") : ("in " + m + "m");
  }

  function formatTidesLine(payload, nowMs) {
    if (!payload) return "Nearest NOAA CO-OPS tide station unavailable.";
    if (payload.status === "inland") {
      return "Inland — no NOAA CO-OPS coastal tide station within " + (payload.maxRangeKm || MAX_RANGE_KM) + " km.";
    }
    if (payload.status !== "ok" || !payload.station) {
      return "Nearest NOAA CO-OPS tide station unavailable.";
    }
    var st = payload.station;
    var head = st.name + (st.state ? (", " + st.state) : "") + " (" + st.id + ") · " + st.distanceKm + " km";
    var parts = [head];
    if (payload.nextHigh) {
      var hi = payload.nextHigh;
      parts.push("Next HIGH " + hi.heightM.toFixed(2) + " m (" + hi.heightFt.toFixed(1) + " ft) at " + hi.hhmmZ + " (" + formatCountdown(hi.epochMs, nowMs) + ")");
    }
    if (payload.nextLow) {
      var lo = payload.nextLow;
      parts.push("Next LOW " + lo.heightM.toFixed(2) + " m (" + lo.heightFt.toFixed(1) + " ft) at " + lo.hhmmZ + " (" + formatCountdown(lo.epochMs, nowMs) + ")");
    }
    if (!payload.nextHigh && !payload.nextLow) {
      parts.push("No upcoming high/low predictions in next 48 h");
    }
    return parts.join(" · ");
  }

  return {
    STATIONS_URL: STATIONS_URL,
    PREDICTIONS_BASE: PREDICTIONS_BASE,
    MAX_RANGE_KM: MAX_RANGE_KM,
    haversineKm: haversineKm,
    filterCoastalTidalStations: filterCoastalTidalStations,
    findNearestTideStation: findNearestTideStation,
    formatUtcYmd: formatUtcYmd,
    buildPredictionsUrl: buildPredictionsUrl,
    parsePredictions: parsePredictions,
    formatTidesLine: formatTidesLine,
  };
});
