/* EXOpace aurora: NOAA SWPC OVATION global aurora forecast downsampler for /mission/ and /system/.
   Pure functions, no DOM. Works in the browser (window.EXO_AURORA), in the Pages Function, and in node tests.
   Source: https://services.swpc.noaa.gov/json/ovation_aurora_latest.json (NOAA SWPC, no key). */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_AURORA = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "NOAA SWPC OVATION";
  var MIN_PROB = 10;
  var LAT_STEP = 2;
  var LON_STEP = 4;
  var STALE_AFTER_S = 60 * 60;

  function num(v) {
    if (v == null || v === "" || typeof v === "boolean") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function iso(v) {
    if (v == null || v === "") return null;
    var ms = typeof v === "number" ? v : Date.parse(String(v));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  /* Normalize longitude from 0..360 (or any degree value) into [-180, 180). */
  function normLon(lon) {
    var n = num(lon);
    if (n == null) return null;
    var l = ((n % 360) + 360) % 360;
    if (l >= 180) l -= 360;
    return l;
  }

  function clampLatBin(lat) {
    var b = Math.floor(lat / LAT_STEP) * LAT_STEP + 1;
    if (b < -89) return -89;
    if (b > 89) return 89;
    return b;
  }

  function clampLonBin(lon) {
    var b = Math.floor(lon / LON_STEP) * LON_STEP + 2;
    if (b < -178) return -178;
    if (b > 178) return 178;
    return b;
  }

  /* Emerald for 10-49%, amber for >= 50%. Strictly no purple. */
  function colorFor(p) {
    var n = num(p);
    if (n == null || n < MIN_PROB) return "#10B981";
    if (n >= 50) return "#F59E0B";
    if (n >= 25) return "#34D399";
    return "#10B981";
  }

  function unavailable(nowMs, error) {
    var fetchedAt = iso(nowMs != null ? nowMs : Date.now()) || new Date().toISOString();
    return {
      status: "unavailable",
      source: SOURCE,
      fetchedAt: fetchedAt,
      observationTime: null,
      forecastTime: null,
      peakProbability: 0,
      northPeak: 0,
      southPeak: 0,
      cellCount: 0,
      cells: [],
      error: String(error || "NOAA SWPC OVATION could not be reached"),
    };
  }

  function normalize(feed, nowMs) {
    var fetchedAt = iso(nowMs != null ? nowMs : Date.now()) || new Date().toISOString();
    if (!feed || typeof feed !== "object" || !Array.isArray(feed.coordinates)) {
      return unavailable(nowMs, "NOAA SWPC OVATION returned an unexpected format");
    }
    var coords = feed.coordinates;
    var bins = new Map();
    var peak = 0;
    var northPeak = 0;
    var southPeak = 0;
    var validPoints = 0;

    for (var i = 0; i < coords.length; i++) {
      var row = coords[i];
      if (!Array.isArray(row) || row.length < 3) continue;
      var rawLon = normLon(row[0]);
      var rawLat = num(row[1]);
      var rawP = num(row[2]);
      if (rawLon == null || rawLat == null || rawP == null) continue;
      if (rawLat < -90 || rawLat > 90) continue;
      var p = Math.max(0, Math.min(100, Math.round(rawP)));
      validPoints++;
      if (p > peak) peak = p;
      if (rawLat >= 0) {
        if (p > northPeak) northPeak = p;
      } else {
        if (p > southPeak) southPeak = p;
      }
      if (p < MIN_PROB) continue;
      var latB = clampLatBin(rawLat);
      var lonB = clampLonBin(rawLon);
      var key = latB + "," + lonB;
      var prev = bins.get(key);
      if (!prev || p > prev.p) {
        bins.set(key, { lat: latB, lon: lonB, p: p });
      }
    }

    if (coords.length > 0 && validPoints === 0) {
      return unavailable(nowMs, "NOAA SWPC OVATION contained no valid coordinates");
    }

    var cells = Array.from(bins.values()).sort(function (a, b) {
      if (b.p !== a.p) return b.p - a.p;
      if (b.lat !== a.lat) return b.lat - a.lat;
      return a.lon - b.lon;
    });

    return {
      status: "live",
      source: SOURCE,
      fetchedAt: fetchedAt,
      observationTime: iso(feed["Observation Time"] || feed.observationTime),
      forecastTime: iso(feed["Forecast Time"] || feed.forecastTime),
      peakProbability: peak,
      northPeak: northPeak,
      southPeak: southPeak,
      cellCount: cells.length,
      cells: cells,
    };
  }

  function ageText(isoStr, nowMs) {
    var ms = isoStr ? Date.parse(isoStr) : NaN;
    if (!Number.isFinite(ms)) return "";
    var diffS = Math.max(0, Math.round(((nowMs != null ? nowMs : Date.now()) - ms) / 1000));
    if (diffS < 60) return "just now";
    if (diffS < 3600) return Math.round(diffS / 60) + "m ago";
    return Math.round(diffS / 3600) + "h ago";
  }

  function describe(data, nowMs) {
    var now = nowMs != null ? nowMs : Date.now();
    if (!data || data.status !== "live") {
      var err = (data && data.error) || "NOAA SWPC OVATION unavailable";
      return {
        level: "unavailable",
        summary: "Aurora unavailable · " + err,
        line: "UNAVAILABLE · " + err,
        peakProbability: 0,
        northPeak: 0,
        southPeak: 0,
        cellCount: 0,
        cells: [],
      };
    }
    var refMs = Date.parse(data.fetchedAt || data.observationTime || "");
    var stale = Number.isFinite(refMs) && (now - refMs) / 1000 > STALE_AFTER_S;
    var peak = num(data.peakProbability) || 0;
    var nPeak = num(data.northPeak) || 0;
    var sPeak = num(data.southPeak) || 0;
    var cells = Array.isArray(data.cells) ? data.cells : [];
    var count = num(data.cellCount);
    if (count == null) count = cells.length;
    var level = stale ? "stale" : (peak >= 50 ? "warn" : "live");
    var tag = stale ? "STALE" : "LIVE";
    var age = ageText(data.observationTime || data.fetchedAt, now);
    var summary = "Peak " + peak + "% (N " + nPeak + "% / S " + sPeak + "%) · " + count + (count === 1 ? " cell" : " cells") + (age ? " · " + age : "");
    var line = tag + " · Peak " + peak + "% (N " + nPeak + "% / S " + sPeak + "%) · " + count + (count === 1 ? " cell" : " cells") + " · NOAA OVATION";
    return {
      level: level,
      summary: summary,
      line: line,
      peakProbability: peak,
      northPeak: nPeak,
      southPeak: sPeak,
      cellCount: count,
      cells: cells,
    };
  }

  return {
    SOURCE: SOURCE,
    MIN_PROB: MIN_PROB,
    LAT_STEP: LAT_STEP,
    LON_STEP: LON_STEP,
    normLon: normLon,
    colorFor: colorFor,
    normalize: normalize,
    unavailable: unavailable,
    describe: describe,
  };
});
