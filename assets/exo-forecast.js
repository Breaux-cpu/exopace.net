/* 12-Hour Tactical Surface Forecast parser & formatter (NWS US primary + MET Norway global fallback).
   Shared between Cloudflare Pages Function (/api/forecast) and /mission/ STATION UI. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EXO_FORECAST = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var COMPASS = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
  ];

  var SYMBOL_LABELS = {
    clearsky: "Clear Sky",
    fair: "Fair",
    partlycloudy: "Partly Cloudy",
    cloudy: "Cloudy",
    fog: "Fog",
    lightrain: "Light Rain",
    rain: "Rain",
    heavyrain: "Heavy Rain",
    lightrainshowers: "Light Rain Showers",
    rainshowers: "Rain Showers",
    heavyrainshowers: "Heavy Rain Showers",
    lightsleet: "Light Sleet",
    sleet: "Sleet",
    heavysleet: "Heavy Sleet",
    lightsleetshowers: "Light Sleet Showers",
    sleetshowers: "Sleet Showers",
    heavysleetshowers: "Heavy Sleet Showers",
    lightsnow: "Light Snow",
    snow: "Snow",
    heavysnow: "Heavy Snow",
    lightsnowshowers: "Light Snow Showers",
    snowshowers: "Snow Showers",
    heavysnowshowers: "Heavy Snow Showers",
    lightrainandthunder: "Light Rain & Thunder",
    rainandthunder: "Rain & Thunder",
    heavyrainandthunder: "Heavy Rain & Thunder",
    lightsleetandthunder: "Light Sleet & Thunder",
    sleetandthunder: "Sleet & Thunder",
    lightsnowandthunder: "Light Snow & Thunder",
    snowandthunder: "Snow & Thunder",
  };

  function roundGridKey(lat, lon) {
    return Number(lat).toFixed(2) + "," + Number(lon).toFixed(2);
  }

  function parseWindSpeedMph(str) {
    if (typeof str === "number" && Number.isFinite(str)) return str;
    if (typeof str !== "string") return null;
    var nums = str.match(/\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) return null;
    var max = 0;
    for (var i = 0; i < nums.length; i++) {
      var v = Number(nums[i]);
      if (Number.isFinite(v) && v > max) max = v;
    }
    return max;
  }

  function fToC(f) {
    if (typeof f !== "number" || !Number.isFinite(f)) return null;
    return Math.round((((f - 32) * 5) / 9) * 10) / 10;
  }

  function cToF(c) {
    if (typeof c !== "number" || !Number.isFinite(c)) return null;
    return Math.round((c * 9) / 5 + 32);
  }

  function msToMph(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
    return Math.round(ms * 2.23694);
  }

  function msToKt(ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
    return Math.round(ms * 1.94384);
  }

  function degToCardinal(deg) {
    if (typeof deg !== "number" || !Number.isFinite(deg)) return "";
    var norm = ((deg % 360) + 360) % 360;
    return COMPASS[Math.round(norm / 22.5) % 16];
  }

  function humanizeSymbolCode(code) {
    if (typeof code !== "string" || !code.trim()) return "";
    var base = code.trim().toLowerCase().replace(/_(day|night|polartwilight)$/, "");
    if (SYMBOL_LABELS[base]) return SYMBOL_LABELS[base];
    return base.replace(/_/g, " ").replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }

  function extractPeriods(hourlyJson, limit) {
    var max = Number.isFinite(limit) && limit > 0 ? limit : 12;
    var raw = hourlyJson && hourlyJson.properties && Array.isArray(hourlyJson.properties.periods)
      ? hourlyJson.properties.periods
      : [];
    var out = [];
    for (var i = 0; i < raw.length && out.length < max; i++) {
      var p = raw[i];
      if (!p || !p.startTime) continue;
      var tempF = typeof p.temperature === "number" && Number.isFinite(p.temperature)
        ? (p.temperatureUnit === "C" ? Math.round((p.temperature * 9) / 5 + 32) : p.temperature)
        : null;
      var tempC = typeof p.temperature === "number" && Number.isFinite(p.temperature)
        ? (p.temperatureUnit === "C" ? p.temperature : fToC(p.temperature))
        : null;
      var precip = p.probabilityOfPrecipitation && typeof p.probabilityOfPrecipitation.value === "number"
        ? Math.round(p.probabilityOfPrecipitation.value)
        : 0;
      var windSpeed = typeof p.windSpeed === "string" ? p.windSpeed.trim() : "";
      var windMph = parseWindSpeedMph(windSpeed);
      out.push({
        startTime: p.startTime,
        endTime: p.endTime || null,
        isDaytime: !!p.isDaytime,
        tempF: tempF,
        tempC: tempC,
        windSpeed: windSpeed || "—",
        windMph: windMph,
        windDir: typeof p.windDirection === "string" ? p.windDirection.trim() : "",
        precipPct: precip,
        precipMm: null,
        shortForecast: typeof p.shortForecast === "string" ? p.shortForecast.trim() : "",
      });
    }
    return out;
  }

  /* MET Norway Locationforecast 2.0 compact parser.
     Never fabricates wind gusts (compact global payload omits wind_speed_of_gust).
     Never maps precipitation_amount (mm) into precipPct (%). */
  function extractMetNoPeriods(metNoJson, limit) {
    var max = Number.isFinite(limit) && limit > 0 ? limit : 12;
    var raw = metNoJson && metNoJson.properties && Array.isArray(metNoJson.properties.timeseries)
      ? metNoJson.properties.timeseries
      : [];
    var out = [];
    for (var i = 0; i < raw.length && out.length < max; i++) {
      var step = raw[i];
      if (!step || !step.time || !step.data || !step.data.instant || !step.data.instant.details) continue;
      var inst = step.data.instant.details;
      var n1 = step.data.next_1_hours || null;
      var n6 = step.data.next_6_hours || null;
      var symCode = (n1 && n1.summary && n1.summary.symbol_code) ||
        (n6 && n6.summary && n6.summary.symbol_code) || "";
      var tempC = typeof inst.air_temperature === "number" && Number.isFinite(inst.air_temperature)
        ? Math.round(inst.air_temperature * 10) / 10
        : null;
      var tempF = tempC != null ? cToF(tempC) : null;
      var windMs = typeof inst.wind_speed === "number" && Number.isFinite(inst.wind_speed)
        ? inst.wind_speed
        : null;
      var windMph = windMs != null ? msToMph(windMs) : null;
      var windKt = windMs != null ? msToKt(windMs) : null;
      var windDir = degToCardinal(inst.wind_from_direction);
      var precipMm = n1 && n1.details && typeof n1.details.precipitation_amount === "number" &&
        Number.isFinite(n1.details.precipitation_amount)
        ? Math.round(n1.details.precipitation_amount * 10) / 10
        : null;
      var cloudPct = typeof inst.cloud_area_fraction === "number" && Number.isFinite(inst.cloud_area_fraction)
        ? Math.round(inst.cloud_area_fraction)
        : null;
      var pressureHpa = typeof inst.air_pressure_at_sea_level === "number" && Number.isFinite(inst.air_pressure_at_sea_level)
        ? Math.round(inst.air_pressure_at_sea_level * 10) / 10
        : null;
      out.push({
        startTime: step.time,
        endTime: null,
        isDaytime: symCode ? (symCode.indexOf("_night") === -1 && symCode.indexOf("_polartwilight") === -1) : null,
        tempF: tempF,
        tempC: tempC,
        windSpeed: windMph != null ? windMph + " mph" : "—",
        windMph: windMph,
        windKt: windKt,
        windDir: windDir,
        precipPct: null,
        precipMm: precipMm,
        symbolCode: symCode,
        shortForecast: humanizeSymbolCode(symCode),
        cloudPct: cloudPct,
        pressureHpa: pressureHpa,
      });
    }
    return out;
  }

  function summarize12h(periods, provider) {
    if (!Array.isArray(periods) || !periods.length) return null;
    var isMetNo = provider === "metno" ||
      (periods.some(function (p) { return typeof p.precipMm === "number"; }) &&
       periods.every(function (p) { return p.precipPct == null; }));
    var tempMinF = Infinity;
    var tempMaxF = -Infinity;
    var tempMinC = Infinity;
    var tempMaxC = -Infinity;
    var peakWindMph = -1;
    var peakWindDir = "";
    var peakPrecipPct = 0;
    var totalPrecipMm = 0;
    var peakPrecipMm = 0;
    var hasPrecipMm = false;
    for (var i = 0; i < periods.length; i++) {
      var p = periods[i];
      if (typeof p.tempF === "number") {
        if (p.tempF < tempMinF) tempMinF = p.tempF;
        if (p.tempF > tempMaxF) tempMaxF = p.tempF;
      }
      if (typeof p.tempC === "number") {
        if (p.tempC < tempMinC) tempMinC = p.tempC;
        if (p.tempC > tempMaxC) tempMaxC = p.tempC;
      }
      if (typeof p.windMph === "number" && p.windMph > peakWindMph) {
        peakWindMph = p.windMph;
        peakWindDir = p.windDir || "";
      }
      if (typeof p.precipPct === "number" && p.precipPct > peakPrecipPct) {
        peakPrecipPct = p.precipPct;
      }
      if (typeof p.precipMm === "number" && Number.isFinite(p.precipMm)) {
        hasPrecipMm = true;
        totalPrecipMm += p.precipMm;
        if (p.precipMm > peakPrecipMm) peakPrecipMm = p.precipMm;
      }
    }
    var first = periods[0].shortForecast || "";
    var last = periods[periods.length - 1].shortForecast || "";
    var headline = first && last && first !== last ? first + " → " + last : (first || last || "");
    var minC = Number.isFinite(tempMinC) ? Math.round(tempMinC * 10) / 10 : (Number.isFinite(tempMinF) ? fToC(tempMinF) : null);
    var maxC = Number.isFinite(tempMaxC) ? Math.round(tempMaxC * 10) / 10 : (Number.isFinite(tempMaxF) ? fToC(tempMaxF) : null);
    return {
      tempMinF: Number.isFinite(tempMinF) ? tempMinF : null,
      tempMaxF: Number.isFinite(tempMaxF) ? tempMaxF : null,
      tempMinC: minC,
      tempMaxC: maxC,
      peakWindMph: peakWindMph >= 0 ? peakWindMph : null,
      peakWindDir: peakWindDir,
      peakPrecipPct: isMetNo ? null : peakPrecipPct,
      totalPrecipMm: isMetNo ? (hasPrecipMm ? Math.round(totalPrecipMm * 10) / 10 : 0) : null,
      peakPrecipMm: isMetNo ? (hasPrecipMm ? Math.round(peakPrecipMm * 10) / 10 : 0) : null,
      precipUnit: isMetNo ? "mm" : "%",
      headline: headline,
    };
  }

  function formatForecastLine(data) {
    if (!data) return "12h surface forecast unavailable.";
    if (data.status === "unsupported") {
      return "12h forecast: " + (data.note || "US & territories only") + ".";
    }
    var s = data.summary;
    if (!s || !Array.isArray(data.periods) || !data.periods.length) {
      return "12h surface forecast unavailable.";
    }
    var isMetNo = data.provider === "metno" || s.precipUnit === "mm";
    var parts = [];
    if (s.tempMinF != null && s.tempMaxF != null) {
      parts.push(s.tempMinF + "–" + s.tempMaxF + "°F (" + Math.round(s.tempMinC) + "–" + Math.round(s.tempMaxC) + "°C)");
    } else if (s.tempMinC != null && s.tempMaxC != null) {
      parts.push(Math.round(s.tempMinC) + "–" + Math.round(s.tempMaxC) + "°C");
    }
    if (s.peakWindMph != null) {
      parts.push("Wind peak " + s.peakWindMph + " mph" + (s.peakWindDir ? " " + s.peakWindDir : ""));
    }
    if (isMetNo) {
      var mm = typeof s.totalPrecipMm === "number" ? s.totalPrecipMm : 0;
      parts.push("Precip " + mm.toFixed(1) + " mm");
    } else {
      parts.push("Precip max " + (typeof s.peakPrecipPct === "number" ? s.peakPrecipPct : 0) + "%");
    }
    if (s.headline) parts.push(s.headline);
    if (isMetNo) {
      parts.push(data.attribution || "Data from MET Norway");
      return "MET Norway 12h · " + parts.join(" · ");
    }
    return (data.location ? data.location + " · " : "") + parts.join(" · ");
  }

  return {
    roundGridKey: roundGridKey,
    parseWindSpeedMph: parseWindSpeedMph,
    fToC: fToC,
    cToF: cToF,
    msToMph: msToMph,
    msToKt: msToKt,
    degToCardinal: degToCardinal,
    humanizeSymbolCode: humanizeSymbolCode,
    extractPeriods: extractPeriods,
    extractMetNoPeriods: extractMetNoPeriods,
    summarize12h: summarize12h,
    formatForecastLine: formatForecastLine,
  };
});
