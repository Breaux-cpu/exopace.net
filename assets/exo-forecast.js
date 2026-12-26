/* NWS 12-Hour Tactical Surface Forecast parser & formatter.
   Shared between Cloudflare Pages Function (/api/forecast) and /mission/ STATION UI. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EXO_FORECAST = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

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
        shortForecast: typeof p.shortForecast === "string" ? p.shortForecast.trim() : "",
      });
    }
    return out;
  }

  function summarize12h(periods) {
    if (!Array.isArray(periods) || !periods.length) return null;
    var tempMinF = Infinity;
    var tempMaxF = -Infinity;
    var peakWindMph = -1;
    var peakWindDir = "";
    var peakPrecipPct = 0;
    for (var i = 0; i < periods.length; i++) {
      var p = periods[i];
      if (typeof p.tempF === "number") {
        if (p.tempF < tempMinF) tempMinF = p.tempF;
        if (p.tempF > tempMaxF) tempMaxF = p.tempF;
      }
      if (typeof p.windMph === "number" && p.windMph > peakWindMph) {
        peakWindMph = p.windMph;
        peakWindDir = p.windDir || "";
      }
      if (typeof p.precipPct === "number" && p.precipPct > peakPrecipPct) {
        peakPrecipPct = p.precipPct;
      }
    }
    var first = periods[0].shortForecast || "";
    var last = periods[periods.length - 1].shortForecast || "";
    var headline = first && last && first !== last ? first + " → " + last : (first || last || "");
    return {
      tempMinF: Number.isFinite(tempMinF) ? tempMinF : null,
      tempMaxF: Number.isFinite(tempMaxF) ? tempMaxF : null,
      tempMinC: Number.isFinite(tempMinF) ? fToC(tempMinF) : null,
      tempMaxC: Number.isFinite(tempMaxF) ? fToC(tempMaxF) : null,
      peakWindMph: peakWindMph >= 0 ? peakWindMph : null,
      peakWindDir: peakWindDir,
      peakPrecipPct: peakPrecipPct,
      headline: headline,
    };
  }

  function formatForecastLine(data) {
    if (!data) return "NWS 12h surface forecast unavailable.";
    if (data.status === "unsupported") {
      return "NWS 12h forecast: " + (data.note || "US & territories only") + ".";
    }
    var s = data.summary;
    if (!s || !Array.isArray(data.periods) || !data.periods.length) {
      return "NWS 12h surface forecast unavailable.";
    }
    var parts = [];
    if (s.tempMinF != null && s.tempMaxF != null) {
      parts.push(s.tempMinF + "–" + s.tempMaxF + "°F (" + Math.round(s.tempMinC) + "–" + Math.round(s.tempMaxC) + "°C)");
    }
    if (s.peakWindMph != null) {
      parts.push("Wind peak " + s.peakWindMph + " mph" + (s.peakWindDir ? " " + s.peakWindDir : ""));
    }
    parts.push("Precip max " + s.peakPrecipPct + "%");
    if (s.headline) parts.push(s.headline);
    return (data.location ? data.location + " · " : "") + parts.join(" · ");
  }

  return {
    roundGridKey: roundGridKey,
    parseWindSpeedMph: parseWindSpeedMph,
    fToC: fToC,
    extractPeriods: extractPeriods,
    summarize12h: summarize12h,
    formatForecastLine: formatForecastLine,
  };
});
