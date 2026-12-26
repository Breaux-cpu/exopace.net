/* EXOpace observer-to-target great-circle bearing (°T) and range (km / NM).
   Pure functions, no DOM. Works in the browser (window.EXO_BEARING) and in node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_BEARING = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var EARTH_R_KM = 6371.0088;
  var KM_PER_NM = 1.852;
  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  function validCoord(lat, lon) {
    return typeof lat === "number" && typeof lon === "number" &&
      Number.isFinite(lat) && Number.isFinite(lon) &&
      lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  /* Great-circle haversine distance in kilometers. */
  function distanceKm(lat1, lon1, lat2, lon2) {
    if (!validCoord(lat1, lon1) || !validCoord(lat2, lon2)) return null;
    var p1 = lat1 * DEG2RAD;
    var p2 = lat2 * DEG2RAD;
    var dp = (lat2 - lat1) * DEG2RAD;
    var dl = (lon2 - lon1) * DEG2RAD;
    var s1 = Math.sin(dp / 2);
    var s2 = Math.sin(dl / 2);
    var a = s1 * s1 + Math.cos(p1) * Math.cos(p2) * s2 * s2;
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
    return EARTH_R_KM * c;
  }

  /* Initial great-circle forward azimuth in degrees true [0, 360). */
  function bearingDeg(lat1, lon1, lat2, lon2) {
    if (!validCoord(lat1, lon1) || !validCoord(lat2, lon2)) return null;
    var p1 = lat1 * DEG2RAD;
    var p2 = lat2 * DEG2RAD;
    var dl = (lon2 - lon1) * DEG2RAD;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    if (x === 0 && y === 0) return 0;
    var brg = Math.atan2(y, x) * RAD2DEG;
    return ((brg % 360) + 360) % 360;
  }

  function formatBearing(deg) {
    if (typeof deg !== "number" || !Number.isFinite(deg)) return "—";
    var rounded = Math.round(((deg % 360) + 360) % 360) % 360;
    var s = String(rounded);
    while (s.length < 3) s = "0" + s;
    return s + "°T";
  }

  function formatRange(km) {
    if (typeof km !== "number" || !Number.isFinite(km)) return "—";
    var nm = km / KM_PER_NM;
    var kmStr = km < 10 ? km.toFixed(1) : String(Math.round(km));
    var nmStr = nm < 10 ? nm.toFixed(1) : String(Math.round(nm));
    return kmStr + " km (" + nmStr + " NM)";
  }

  function bearingRange(obsLat, obsLon, tgtLat, tgtLon) {
    var km = distanceKm(obsLat, obsLon, tgtLat, tgtLon);
    var deg = bearingDeg(obsLat, obsLon, tgtLat, tgtLon);
    if (km == null || deg == null) return null;
    var nm = km / KM_PER_NM;
    var bearingText = formatBearing(deg);
    var rangeText = formatRange(km);
    return {
      bearingDeg: deg,
      bearingText: bearingText,
      km: km,
      nm: nm,
      rangeText: rangeText,
      text: bearingText + " · " + rangeText,
    };
  }

  function formatForObserver(tgtLat, tgtLon, obs) {
    var o = obs || (typeof globalThis !== "undefined" && globalThis.EXO_OBSERVER) || null;
    if (!o || typeof o.lat !== "number" || typeof o.lon !== "number") return null;
    return bearingRange(o.lat, o.lon, tgtLat, tgtLon);
  }

  return {
    EARTH_R_KM: EARTH_R_KM,
    KM_PER_NM: KM_PER_NM,
    validCoord: validCoord,
    distanceKm: distanceKm,
    bearingDeg: bearingDeg,
    formatBearing: formatBearing,
    formatRange: formatRange,
    bearingRange: bearingRange,
    formatForObserver: formatForObserver,
  };
});
