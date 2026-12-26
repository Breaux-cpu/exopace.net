/* EXOpace nearest NDBC marine buoy parser & lookup for /mission/.
   Source: https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt (public domain, 22-column whitespace text).
   Pure functions, no DOM. Works in browser (window.EXO_MARINE), Pages Functions, and node tests. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.EXO_MARINE = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var NDBC_URL = "https://www.ndbc.noaa.gov/data/latest_obs/latest_obs.txt";
  var MAX_RANGE_KM = 500;
  var MS_TO_KT = 1.94384;
  var EARTH_R_KM = 6371.0088;
  var DEG2RAD = Math.PI / 180;
  var RAD2DEG = 180 / Math.PI;

  function num(tok) {
    if (tok == null) return null;
    var s = String(tok).trim();
    if (!s || s === "MM") return null;
    var v = Number(s);
    return Number.isFinite(v) ? v : null;
  }

  function round1(v) {
    return v == null ? null : Math.round(v * 10) / 10;
  }

  function distKm(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * DEG2RAD, p2 = lat2 * DEG2RAD;
    var dp = (lat2 - lat1) * DEG2RAD, dl = (lon2 - lon1) * DEG2RAD;
    var s1 = Math.sin(dp / 2), s2 = Math.sin(dl / 2);
    var a = s1 * s1 + Math.cos(p1) * Math.cos(p2) * s2 * s2;
    return EARTH_R_KM * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  function brgDeg(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * DEG2RAD, p2 = lat2 * DEG2RAD, dl = (lon2 - lon1) * DEG2RAD;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    if (x === 0 && y === 0) return 0;
    return ((Math.atan2(y, x) * RAD2DEG) % 360 + 360) % 360;
  }

  function fmtBrg(deg) {
    var r = Math.round(((deg % 360) + 360) % 360) % 360;
    return String(r).padStart(3, "0") + "°T";
  }

  /* Parse NDBC latest_obs.txt 22-column whitespace format:
     0:STN 1:LAT 2:LON 3:YYYY 4:MM 5:DD 6:hh 7:mm 8:WDIR 9:WSPD 10:GST
     11:WVHT 12:DPD 13:APD 14:MWD 15:PRES 16:PTDY 17:ATMP 18:WTMP 19:DEWP 20:VIS 21:TIDE */
  function parseLatestObs(text) {
    if (typeof text !== "string" || !text.trim()) return [];
    var lines = text.split(/\r?\n/);
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line || line.charAt(0) === "#") continue;
      var cols = line.split(/\s+/);
      if (cols.length < 19) continue;
      var stn = cols[0];
      var lat = num(cols[1]);
      var lon = num(cols[2]);
      if (!stn || lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
      var yr = num(cols[3]), mo = num(cols[4]), dy = num(cols[5]), hr = num(cols[6]), mn = num(cols[7]);
      var obsIso = null;
      if (yr != null && mo != null && dy != null && hr != null && mn != null) {
        var ms = Date.UTC(yr, mo - 1, dy, hr, mn, 0);
        if (Number.isFinite(ms)) obsIso = new Date(ms).toISOString();
      }
      var wdir = num(cols[8]);
      var wspdMs = num(cols[9]);
      var gstMs = num(cols[10]);
      var wvhtM = num(cols[11]);
      var dpdSec = num(cols[12]);
      var mwd = num(cols[14]);
      var presHpa = num(cols[15]);
      var atmpC = num(cols[17]);
      var wtmpC = num(cols[18]);
      if (wdir == null && wspdMs == null && gstMs == null && wvhtM == null && presHpa == null && atmpC == null && wtmpC == null) {
        continue;
      }
      out.push({
        station: stn,
        lat: lat,
        lon: lon,
        observedAt: obsIso,
        wdir: wdir,
        wspdMs: wspdMs,
        wspdKt: wspdMs != null ? round1(wspdMs * MS_TO_KT) : null,
        gstMs: gstMs,
        gstKt: gstMs != null ? round1(gstMs * MS_TO_KT) : null,
        wvhtM: wvhtM,
        dpdSec: dpdSec,
        mwd: mwd,
        presHpa: presHpa,
        atmpC: atmpC,
        wtmpC: wtmpC,
      });
    }
    return out;
  }

  function decorate(stn, dKm, obsLat, obsLon) {
    var b = brgDeg(obsLat, obsLon, stn.lat, stn.lon);
    return Object.assign({}, stn, {
      distanceKm: round1(dKm),
      distanceNm: round1(dKm / 1.852),
      bearingDeg: Math.round(b),
      bearingText: fmtBrg(b),
    });
  }

  /* Find nearest active station AND (when it lacks WVHT) nearest active wave-reporting station within maxKm. */
  function findNearest(stations, lat, lon, maxKm, nowMs) {
    var limit = typeof maxKm === "number" && maxKm > 0 ? maxKm : MAX_RANGE_KM;
    var now = nowMs || Date.now();
    if (!Array.isArray(stations) || !stations.length ||
        typeof lat !== "number" || typeof lon !== "number" ||
        !Number.isFinite(lat) || !Number.isFinite(lon)) {
      return {
        status: "unavailable",
        inland: false,
        maxRangeKm: limit,
        observer: { lat: lat, lon: lon },
        nearest: null,
        nearestWave: null,
        stationCount: 0,
        updatedAt: new Date(now).toISOString(),
        source: "NOAA NDBC",
      };
    }
    var best = null;
    var bestDist = Infinity;
    var bestWave = null;
    var bestWaveDist = Infinity;
    for (var i = 0; i < stations.length; i++) {
      var s = stations[i];
      var d = distKm(lat, lon, s.lat, s.lon);
      if (d <= limit && d < bestDist) {
        best = s;
        bestDist = d;
      }
      if (s.wvhtM != null && d <= limit && d < bestWaveDist) {
        bestWave = s;
        bestWaveDist = d;
      }
    }
    if (!best) {
      return {
        status: "inland",
        inland: true,
        maxRangeKm: limit,
        observer: { lat: lat, lon: lon },
        nearest: null,
        nearestWave: null,
        stationCount: stations.length,
        updatedAt: new Date(now).toISOString(),
        source: "NOAA NDBC",
      };
    }
    var nearestDec = decorate(best, bestDist, lat, lon);
    var waveDec = (best.wvhtM == null && bestWave) ? decorate(bestWave, bestWaveDist, lat, lon) : null;
    return {
      status: "ok",
      inland: false,
      maxRangeKm: limit,
      observer: { lat: lat, lon: lon },
      nearest: nearestDec,
      nearestWave: waveDec,
      stationCount: stations.length,
      updatedAt: new Date(now).toISOString(),
      source: "NOAA NDBC",
    };
  }

  function fmtStationBrief(s) {
    if (!s) return "";
    var parts = [s.station + " (" + s.distanceKm + " km · " + (s.bearingText || "—") + ")"];
    if (s.wspdKt != null) {
      var w = (s.wdir != null ? String(Math.round(s.wdir)).padStart(3, "0") + "° " : "") + s.wspdKt + " kt";
      if (s.gstKt != null) w += " G" + s.gstKt;
      parts.push("Wind " + w);
    }
    if (s.wvhtM != null) {
      parts.push("Waves " + s.wvhtM + " m" + (s.dpdSec != null ? " @ " + s.dpdSec + "s" : ""));
    }
    if (s.wtmpC != null) parts.push("WTMP " + s.wtmpC + "°C");
    if (s.presHpa != null) parts.push(s.presHpa + " hPa");
    return parts.join(" · ");
  }

  function formatMarineLine(data) {
    if (!data || data.status === "unavailable") return "Nearest NDBC marine buoy unavailable.";
    if (data.status === "inland" || !data.nearest) {
      return "Inland — no active NDBC marine station within " + (data.maxRangeKm || MAX_RANGE_KM) + " km.";
    }
    var line = fmtStationBrief(data.nearest);
    if (data.nearestWave) {
      line += " | Wave buoy: " + fmtStationBrief(data.nearestWave);
    }
    return line;
  }

  return {
    NDBC_URL: NDBC_URL,
    MAX_RANGE_KM: MAX_RANGE_KM,
    MS_TO_KT: MS_TO_KT,
    parseLatestObs: parseLatestObs,
    findNearest: findNearest,
    fmtStationBrief: fmtStationBrief,
    formatMarineLine: formatMarineLine,
  };
});
