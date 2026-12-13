/* Weather along a route: the US National Weather Service hourly forecast at the start, middle and end.
   Public NWS API (api.weather.gov), no key. Outside the United States NWS has no forecast, and we say so. */
(function (root) {
  var API = "https://api.weather.gov";

  /* "10 mph" -> 10, "5 to 15 mph" -> 15; null when unreadable. */
  function windMph(text) {
    var nums = String(text || "").match(/\d+(\.\d+)?/g);
    if (!nums) return null;
    return Math.max.apply(null, nums.map(Number));
  }

  /* The next `hours` hourly periods from nowMs: low/high temperature (F), strongest wind (mph),
     highest precipitation chance (%), and the first period's words. null when no period is left. */
  function summarize(periods, hours, nowMs) {
    var list = (periods || []).filter(function (p) {
      var end = Date.parse(p && p.endTime);
      return Number.isFinite(p && p.temperature) && (!Number.isFinite(end) || end > nowMs);
    }).slice(0, hours || 12);
    if (!list.length) return null;
    var temps = list.map(function (p) { return p.temperatureUnit === "C" ? p.temperature * 9 / 5 + 32 : p.temperature; });
    var winds = list.map(function (p) { return windMph(p.windSpeed); }).filter(function (n) { return n != null; });
    var pops = list.map(function (p) { return p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value; }).filter(function (n) { return Number.isFinite(n); });
    return {
      lo: Math.min.apply(null, temps),
      hi: Math.max.apply(null, temps),
      wind: winds.length ? Math.max.apply(null, winds) : null,
      pop: pops.length ? Math.max.apply(null, pops) : null,
      words: String(list[0].shortForecast || ""),
      from: list[0].startTime,
      to: list[list.length - 1].endTime,
      hours: list.length,
    };
  }

  function format(sum, units) {
    var metric = units !== "imperial";
    var t = function (f) { return metric ? Math.round((f - 32) * 5 / 9) + "°C" : Math.round(f) + "°F"; };
    var parts = [sum.lo === sum.hi ? t(sum.lo) : t(sum.lo) + " to " + t(sum.hi)];
    if (sum.wind != null) parts.push("wind up to " + (metric ? Math.round(sum.wind * 1.609) + " km/h" : Math.round(sum.wind) + " mph"));
    if (sum.pop != null) parts.push("rain or snow chance up to " + Math.round(sum.pop) + "%");
    if (sum.words) parts.push("first hour " + sum.words.toLowerCase());
    return parts.join(" · ");
  }

  /* Rough boxes for where NWS forecasts (the 50 states, Puerto Rico and the Virgin Islands, Guam and the
     Northern Marianas, American Samoa). Outside them we do not ask, so the browser logs no 404. */
  var COVER = [
    [24, 49.5, -125, -66.5], [51, 72, -180, -129], [51, 55, 172, 180], [18.5, 22.5, -161, -154.5],
    [17.5, 18.8, -68, -64.3], [13, 21, 144, 146.5], [-14.7, -14, -171.2, -168],
  ];
  function covered(lat, lon) {
    return COVER.some(function (b) { return lat >= b[0] && lat <= b[1] && lon >= b[2] && lon <= b[3]; });
  }

  async function forecastAt(lat, lon, fetchImpl, nowMs) {
    if (!covered(lat, lon)) return { kind: "outside" };
    var get = fetchImpl || root.fetch.bind(root);
    var key = lat.toFixed(4) + "," + lon.toFixed(4);
    var pt = await get(API + "/points/" + key, { headers: { Accept: "application/geo+json" } });
    if (pt.status === 404) return { kind: "outside" };
    if (!pt.ok) return { kind: "down", status: pt.status };
    var meta = await pt.json();
    var props = (meta && meta.properties) || {};
    var rel = props.relativeLocation && props.relativeLocation.properties;
    var place = rel && rel.city ? rel.city + (rel.state ? ", " + rel.state : "") : "";
    if (!props.forecastHourly) return { kind: "down", status: 0 };
    var fc = await get(props.forecastHourly, { headers: { Accept: "application/geo+json" } });
    if (!fc.ok) return { kind: "down", status: fc.status };
    var body = await fc.json();
    var fp = (body && body.properties) || {};
    var sum = summarize(fp.periods, 12, nowMs == null ? Date.now() : nowMs);
    if (!sum) return { kind: "down", status: 0 };
    return {
      kind: "ok", place: place, sum: sum, updated: fp.updateTime || fp.generatedAt || null,
      link: "https://forecast.weather.gov/MapClick.php?lat=" + lat.toFixed(4) + "&lon=" + lon.toFixed(4),
    };
  }

  var api = { covered: covered, windMph: windMph, summarize: summarize, format: format, forecastAt: forecastAt };
  if (typeof module === "object" && module.exports) module.exports = api;
  else { root.EXO = root.EXO || {}; root.EXO.routewx = api; }
})(typeof self !== "undefined" ? self : this);
