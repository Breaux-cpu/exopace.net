// NOAA SWPC D-RAP HF radio absorption parser, classifier, and formatter.
// Used by functions/api/hf-blackout.js (Cloudflare Pages Function) and browser UI (assets/exo-drap-ui.js).
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.EXO_DRAP = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var SOURCE = "NOAA SWPC D-RAP";
  var THRESHOLD_MHZ = 5.0;
  var MAX_CELLS = 600;
  var STALE_AFTER_S = 1800;

  function round1(n) {
    return Math.round(n * 10) / 10;
  }

  function num(v) {
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function parseValidTime(text) {
    var m = String(text || "").match(/Product\s+Valid\s+At\s*:\s*(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?::(\d{2}))?\s*UTC/i);
    if (!m) return null;
    var iso = m[1] + "T" + m[2] + ":" + (m[3] || "00") + "Z";
    var ms = Date.parse(iso);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }

  function bandStatusFor(peakMhz) {
    var p = num(peakMhz);
    if (p == null) return "UNAVAILABLE";
    if (p >= 25) return "SEVERE HF";
    if (p >= 15) return "MODERATE HF";
    if (p >= 5) return "MINOR HF";
    return "NORMAL";
  }

  function colorFor(mhz) {
    var v = num(mhz) || 0;
    if (v >= 25) return "#EF4444";
    if (v >= 15) return "#F97316";
    if (v >= 5) return "#F59E0B";
    return "#34D399";
  }

  function unavailable(nowMs, error) {
    var now = nowMs != null ? nowMs : Date.now();
    return {
      status: "unavailable",
      source: SOURCE,
      fetchedAt: new Date(now).toISOString(),
      validTime: null,
      peakMhz: 0,
      peakLat: null,
      peakLon: null,
      bandStatus: "UNAVAILABLE",
      affectedCellCount: 0,
      cells: [],
      error: error || "NOAA SWPC D-RAP unavailable",
    };
  }

  function parseDrap(text, nowMs) {
    var now = nowMs != null ? nowMs : Date.now();
    if (typeof text !== "string" || !text.trim()) {
      return unavailable(now, "NOAA SWPC D-RAP returned empty text");
    }
    var lines = text.split(/\r?\n/);
    var validTime = parseValidTime(text);
    var lons = null;
    var peakMhz = -1;
    var peakLat = null;
    var peakLon = null;
    var affectedCellCount = 0;
    var affected = [];
    var rowCount = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed || trimmed.charAt(0) === "#") continue;
      if (/^[-=\s]+$/.test(trimmed)) continue;

      if (!lons && trimmed.indexOf("|") === -1) {
        var parts = trimmed.split(/\s+/);
        if (parts.length >= 10) {
          var parsedLons = [];
          var ok = true;
          for (var j = 0; j < parts.length; j++) {
            var lv = Number(parts[j]);
            if (!Number.isFinite(lv) || lv < -180 || lv > 180) { ok = false; break; }
            parsedLons.push(lv);
          }
          if (ok) {
            lons = parsedLons;
            continue;
          }
        }
      }

      var pipe = line.indexOf("|");
      if (pipe === -1 || !lons) continue;
      var lat = Number(line.slice(0, pipe).trim());
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) continue;
      var vals = line.slice(pipe + 1).trim().split(/\s+/);
      var colCount = Math.min(lons.length, vals.length);
      if (colCount === 0) continue;
      rowCount++;

      for (var c = 0; c < colCount; c++) {
        var mhz = Number(vals[c]);
        if (!Number.isFinite(mhz) || mhz < 0) continue;
        if (mhz > peakMhz) {
          peakMhz = mhz;
          peakLat = lat;
          peakLon = lons[c];
        }
        if (mhz >= THRESHOLD_MHZ) {
          affectedCellCount++;
          affected.push({ lat: lat, lon: lons[c], mhz: round1(mhz) });
        }
      }
    }

    if (!lons || rowCount === 0 || peakMhz < 0) {
      return unavailable(now, "NOAA SWPC D-RAP grid could not be parsed");
    }

    affected.sort(function (a, b) {
      return (b.mhz - a.mhz) || (b.lat - a.lat) || (a.lon - b.lon);
    });
    if (affected.length > MAX_CELLS) affected = affected.slice(0, MAX_CELLS);

    var peak = round1(peakMhz);
    return {
      status: "live",
      source: SOURCE,
      fetchedAt: new Date(now).toISOString(),
      validTime: validTime,
      peakMhz: peak,
      peakLat: peakLat,
      peakLon: peakLon,
      bandStatus: bandStatusFor(peak),
      affectedCellCount: affectedCellCount,
      cells: affected,
    };
  }

  function ageText(iso, nowMs) {
    if (!iso) return "";
    var ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    var diffS = Math.max(0, Math.round((nowMs - ms) / 1000));
    if (diffS < 60) return "just now";
    if (diffS < 3600) return Math.round(diffS / 60) + "m ago";
    return Math.round(diffS / 3600) + "h ago";
  }

  function describe(data, nowMs) {
    var now = nowMs != null ? nowMs : Date.now();
    if (!data || data.status !== "live") {
      var err = (data && data.error) || "NOAA SWPC D-RAP unavailable";
      return {
        level: "unavailable",
        bandStatus: "UNAVAILABLE",
        summary: "UNAVAILABLE · " + err,
        line: "UNAVAILABLE · " + err,
        peakMhz: 0,
        affectedCellCount: 0,
        cells: [],
      };
    }
    var refMs = Date.parse(data.fetchedAt || data.validTime || "");
    var stale = Number.isFinite(refMs) && (now - refMs) / 1000 > STALE_AFTER_S;
    var peak = num(data.peakMhz) || 0;
    var peakStr = peak.toFixed(1);
    var band = data.bandStatus || bandStatusFor(peak);
    var cells = Array.isArray(data.cells) ? data.cells : [];
    var count = num(data.affectedCellCount);
    if (count == null) count = cells.length;
    var level = stale ? "stale" : (peak >= 25 ? "critical" : (peak >= 5 ? "warn" : "live"));
    var tag = stale ? "STALE" : "LIVE";
    var age = ageText(data.validTime || data.fetchedAt, now);
    var cellWord = count === 1 ? "cell" : "cells";
    var summary = band + " · Peak " + peakStr + " MHz · " + count + " " + cellWord + " >= 5 MHz · NOAA SWPC" + (age ? " · " + age : "");
    var line = tag + " · " + band + " · Peak " + peakStr + " MHz · " + count + " " + cellWord + " >= 5 MHz · NOAA SWPC D-RAP";
    return {
      level: level,
      bandStatus: band,
      summary: summary,
      line: line,
      peakMhz: peak,
      affectedCellCount: count,
      cells: cells,
    };
  }

  return {
    SOURCE: SOURCE,
    THRESHOLD_MHZ: THRESHOLD_MHZ,
    MAX_CELLS: MAX_CELLS,
    parseValidTime: parseValidTime,
    bandStatusFor: bandStatusFor,
    colorFor: colorFor,
    parseDrap: parseDrap,
    unavailable: unavailable,
    describe: describe,
  };
});
