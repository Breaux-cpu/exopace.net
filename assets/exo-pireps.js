/* AviationWeather PIREPs / Urgent PIREPs (UUA / UA) parser and UI descriptor.
   Source: https://aviationweather.gov/data/cache/aircraftreports.cache.csv.gz
   Parses strictly by 0-based column index because sky_cover, turbulence_*, and icing_* repeat.
   Palette: UUA #EF4444, UA #F59E0B.
   Works in browser (window.EXO_PIREPS) and Node/Workers (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_PIREPS = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var PIREP_CSV_URL = "https://aviationweather.gov/data/cache/aircraftreports.cache.csv.gz";

  // Verified 0-based column indices in aircraftreports.cache.csv.gz (44 columns):
  // [0] receipt_time, [1] observation_time, [7] bad_location, [8] aircraft_ref,
  // [9] latitude, [10] longitude, [11] altitude_ft_msl,
  // [18..22] tb1 (type, intensity, base, top, freq),
  // [23..27] tb2 (type, intensity, base, top, freq),
  // [28..31] ic1 (type, intensity, base, top),
  // [32..35] ic2 (type, intensity, base, top),
  // [37] wx_string, [38] temp_c, [39] wind_dir_degrees, [40] wind_speed_kt,
  // [41] vert_gust_kt, [42] report_type, [43] raw_text
  var COL = {
    RECEIPT_TIME: 0,
    OBS_TIME: 1,
    BAD_LOCATION: 7,
    AIRCRAFT_REF: 8,
    LAT: 9,
    LON: 10,
    ALT_FT: 11,
    TB1_TYPE: 18,
    TB1_INT: 19,
    TB1_BASE: 20,
    TB1_TOP: 21,
    TB1_FREQ: 22,
    TB2_TYPE: 23,
    TB2_INT: 24,
    TB2_BASE: 25,
    TB2_TOP: 26,
    TB2_FREQ: 27,
    IC1_TYPE: 28,
    IC1_INT: 29,
    IC1_BASE: 30,
    IC1_TOP: 31,
    IC2_TYPE: 32,
    IC2_INT: 33,
    IC2_BASE: 34,
    IC2_TOP: 35,
    WX_STRING: 37,
    TEMP_C: 38,
    WIND_DIR: 39,
    WIND_SPD: 40,
    VERT_GUST: 41,
    REPORT_TYPE: 42,
    RAW_TEXT: 43,
  };

  function parseCsvLine(line) {
    var out = [];
    var cur = "";
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < line.length && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ",") {
          out.push(cur);
          cur = "";
        } else {
          cur += ch;
        }
      }
    }
    out.push(cur);
    return out;
  }

  function numOrNull(s) {
    if (s == null) return null;
    var t = String(s).trim();
    if (!t) return null;
    var n = Number(t);
    return Number.isFinite(n) ? n : null;
  }

  function cleanStr(s) {
    return s == null ? "" : String(s).trim();
  }

  function formatAltitude(ft) {
    if (ft == null || !Number.isFinite(ft)) return "";
    var v = Math.round(ft);
    if (v <= 0) return "SFC";
    if (v >= 18000) {
      var fl = Math.round(v / 100);
      var s = String(fl);
      while (s.length < 3) s = "0" + s;
      return "FL" + s;
    }
    return v.toLocaleString("en-US") + " ft";
  }

  function intensityRank(str) {
    var u = cleanStr(str).toUpperCase();
    if (!u || u === "NEG" || u === "NONE" || u === "SMTH" || u === "SMOOTH") return 0;
    if (u.indexOf("EXTM") !== -1 || u.indexOf("EXTREME") !== -1) return 5;
    if (u.indexOf("SEV") !== -1) return 4;
    if (u.indexOf("MOD") !== -1) return 3;
    if (u.indexOf("LGT") !== -1) return 2;
    if (u.indexOf("TRC") !== -1 || u.indexOf("TRACE") !== -1) return 1;
    return 1;
  }

  function pickStronger(aInt, aType, aFreq, bInt, bType, bFreq) {
    var ra = intensityRank(aInt);
    var rb = intensityRank(bInt);
    if (rb > ra || (!aInt && !aType && (bInt || bType))) {
      return { intensity: bInt, type: bType, freq: bFreq || "" };
    }
    return { intensity: aInt, type: aType, freq: aFreq || "" };
  }

  function hasVolcanicAsh(wx, raw) {
    var s = (wx + " " + raw).toUpperCase();
    return /\bVA\b|VOLCANIC\s+ASH|POSSIBLE\s+VA/.test(s);
  }

  function hasWindshear(tb1Type, tb2Type, raw) {
    var s = (tb1Type + " " + tb2Type + " " + raw).toUpperCase();
    return /\bLLWS\b|WIND\s*SHEAR|\bWS\b/.test(s);
  }

  function hazardScore(r) {
    var score = r.urgent ? 1000 : 0;
    if (r.ash) score += 200;
    if (r.windshear) score += 160;
    var tbR = intensityRank(r.turbIntensity);
    var icR = intensityRank(r.iceIntensity);
    score += tbR * 25 + icR * 22;
    return score;
  }

  function hazardLabel(r) {
    var parts = [];
    if (r.ash) parts.push("VOLCANIC ASH");
    if (r.windshear) parts.push("LLWS");
    if (r.turbIntensity || r.turbType) {
      var tb = [r.turbFreq, r.turbIntensity, r.turbType].filter(Boolean).join(" ");
      if (tb && tb !== "LLWS") parts.push("TB " + tb);
    }
    if (r.iceIntensity || r.iceType) {
      var ic = [r.iceIntensity, r.iceType].filter(Boolean).join(" ");
      if (ic) parts.push("IC " + ic);
    }
    if (!parts.length && r.wx) parts.push(r.wx);
    return parts.join(" · ") || "PILOT REPORT";
  }

  function stationFromRaw(raw) {
    var m = cleanStr(raw).match(/^([A-Z0-9]{3,4})\s+(?:UUA|UA)\b/i);
    return m ? m[1].toUpperCase() : "";
  }

  function parseCsv(csvText, nowMs) {
    var now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (typeof csvText !== "string" || !csvText.trim()) {
      return {
        status: "empty",
        fetchedAt: new Date(now).toISOString(),
        counts: { urgent: 0, routine: 0, total: 0, aireps: 0 },
        reports: [],
      };
    }
    var lines = csvText.split(/\r?\n/);
    var startIdx = 0;
    for (var i = 0; i < Math.min(10, lines.length); i++) {
      if (lines[i].indexOf("receipt_time,") === 0) {
        startIdx = i + 1;
        break;
      }
    }

    var reports = [];
    var urgentCount = 0;
    var routineCount = 0;
    var airepCount = 0;

    for (var r = startIdx; r < lines.length; r++) {
      var line = lines[r];
      if (!line || line.indexOf(",") === -1) continue;
      var cols = parseCsvLine(line);
      if (cols.length < 44) continue;

      var reportType = cleanStr(cols[COL.REPORT_TYPE]);
      if (reportType === "AIREP") {
        airepCount++;
        continue;
      }
      var isUrgent = reportType === "Urgent PIREP";
      var isRoutine = reportType === "PIREP";
      if (!isUrgent && !isRoutine) continue;

      var badLoc = cleanStr(cols[COL.BAD_LOCATION]).toUpperCase();
      if (badLoc === "TRUE" || badLoc === "1") continue;

      var lat = numOrNull(cols[COL.LAT]);
      var lon = numOrNull(cols[COL.LON]);
      if (lat == null || lon == null || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

      var altFt = numOrNull(cols[COL.ALT_FT]);
      var tb1Type = cleanStr(cols[COL.TB1_TYPE]);
      var tb1Int = cleanStr(cols[COL.TB1_INT]);
      var tb1Freq = cleanStr(cols[COL.TB1_FREQ]);
      var tb2Type = cleanStr(cols[COL.TB2_TYPE]);
      var tb2Int = cleanStr(cols[COL.TB2_INT]);
      var tb2Freq = cleanStr(cols[COL.TB2_FREQ]);
      var tb = pickStronger(tb1Int, tb1Type, tb1Freq, tb2Int, tb2Type, tb2Freq);

      var ic1Type = cleanStr(cols[COL.IC1_TYPE]);
      var ic1Int = cleanStr(cols[COL.IC1_INT]);
      var ic2Type = cleanStr(cols[COL.IC2_TYPE]);
      var ic2Int = cleanStr(cols[COL.IC2_INT]);
      var ic = pickStronger(ic1Int, ic1Type, "", ic2Int, ic2Type, "");

      var wx = cleanStr(cols[COL.WX_STRING]);
      var raw = cleanStr(cols[COL.RAW_TEXT]);
      var obsTime = cleanStr(cols[COL.OBS_TIME]) || cleanStr(cols[COL.RECEIPT_TIME]);
      var aircraft = cleanStr(cols[COL.AIRCRAFT_REF]);
      var station = stationFromRaw(raw);
      var ash = hasVolcanicAsh(wx, raw);
      var windshear = hasWindshear(tb1Type, tb2Type, raw);

      var item = {
        id: (isUrgent ? "UUA" : "UA") + "-" + (station || "AWC") + "-" + reports.length,
        code: isUrgent ? "UUA" : "UA",
        urgent: isUrgent,
        reportType: reportType,
        station: station,
        aircraft: aircraft,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        altitudeFt: altFt != null ? Math.round(altFt) : null,
        altitudeLabel: formatAltitude(altFt),
        turbIntensity: tb.intensity,
        turbType: tb.type,
        turbFreq: tb.freq,
        iceIntensity: ic.intensity,
        iceType: ic.type,
        wx: wx,
        ash: ash,
        windshear: windshear,
        tempC: numOrNull(cols[COL.TEMP_C]),
        windDir: numOrNull(cols[COL.WIND_DIR]),
        windSpdKt: numOrNull(cols[COL.WIND_SPD]),
        obsTime: obsTime,
        raw: raw,
      };
      item.hazard = hazardLabel(item);
      item.score = hazardScore(item);

      if (isUrgent) urgentCount++;
      else routineCount++;
      reports.push(item);
    }

    reports.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.obsTime || "").localeCompare(String(a.obsTime || ""));
    });

    return {
      status: "ok",
      fetchedAt: new Date(now).toISOString(),
      counts: {
        urgent: urgentCount,
        routine: routineCount,
        total: reports.length,
        aireps: airepCount,
      },
      reports: reports.slice(0, 80),
    };
  }

  function colorHex(code) {
    return code === "UUA" ? "#EF4444" : "#F59E0B";
  }

  function describe(data) {
    if (!data || data.status === "unavailable" || !Array.isArray(data.reports)) {
      return {
        level: "unavailable",
        pill: "PRP —",
        line: "unavailable",
        summary: "AviationWeather PIREPs unavailable right now.",
        reports: [],
        counts: { urgent: 0, routine: 0, total: 0, aireps: 0 },
      };
    }
    var counts = data.counts || { urgent: 0, routine: 0, total: data.reports.length, aireps: 0 };
    var urgent = counts.urgent || 0;
    var total = counts.total != null ? counts.total : data.reports.length;
    var level = urgent > 0 ? "urgent" : total > 0 ? "active" : "quiet";
    var pill = urgent > 0 ? ("PRP " + urgent + "U/" + total) : ("PRP " + total);
    var line = total === 0
      ? "no active pilot reports"
      : (urgent > 0 ? (urgent + " urgent UUA, " + counts.routine + " routine UA") : (total + " routine UA"));
    var summary = total === 0
      ? "No active pilot reports (PIREPs) in AviationWeather cache."
      : (urgent + " urgent (UUA) · " + counts.routine + " routine (UA)" + (counts.aireps ? (" · " + counts.aireps + " automated AIREPs filtered") : "") + (data.stale ? " · cached" : ""));
    return {
      level: level,
      pill: pill,
      line: line,
      summary: summary,
      reports: data.reports,
      counts: counts,
    };
  }

  return {
    PIREP_CSV_URL: PIREP_CSV_URL,
    COL: COL,
    parseCsvLine: parseCsvLine,
    formatAltitude: formatAltitude,
    parseCsv: parseCsv,
    colorHex: colorHex,
    describe: describe,
  };
});
