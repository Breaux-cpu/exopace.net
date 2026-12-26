/* NOAA Aviation Weather Center TAF (terminal aerodrome forecast) normalizer.
   Upstream: https://aviationweather.gov/api/data/taf?format=json&ids=... or &bbox=minLat,minLon,maxLat,maxLon
   Trap: format=geojson returns only the first time group, so this always uses format=json, which carries
   every FM / TEMPO / BECMG / PROB period in fcsts[]. Times are Unix seconds.
   Works in the browser (window.EXO_TAF) and in Node/Workers (module.exports). */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_TAF = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var SOURCE = "Source: NOAA Aviation Weather Center (aviationweather.gov)";
  var MAX = 400;
  var CAT_COLOR = { VFR: "#69f0ae", MVFR: "#82b1ff", IFR: "#ff8a80", LIFR: "#ff80ab" };

  function parseIds(raw) {
    if (raw == null) return null;
    var parts = String(raw).toUpperCase().split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    if (!parts.length || parts.length > 50) return null;
    for (var i = 0; i < parts.length; i++) if (!/^[A-Z0-9]{3,4}$/.test(parts[i])) return null;
    var seen = {};
    return parts.filter(function (p) { if (seen[p]) return false; seen[p] = 1; return true; });
  }
  /* bbox = minLat,minLon,maxLat,maxLon. Same span limits as /api/weather/metar (25 x 35 degrees). */
  function parseBox(raw) {
    var p = String(raw || "").split(",").map(Number);
    if (p.length !== 4 || p.some(function (n) { return !Number.isFinite(n); })) return null;
    var a = p[0], b = p[1], c = p[2], d = p[3];
    if (a > c) { var t = a; a = c; c = t; }
    if (b > d) { var u = b; b = d; d = u; }
    if (a < -90 || c > 90 || b < -180 || d > 180) return null;
    if (c - a > 25 || d - b > 35) return null;
    var r = function (n) { return Math.round(n * 10) / 10; };
    return [r(a), r(b), r(c), r(d)];
  }
  function visMiles(v) {
    if (v == null || v === "") return null;
    var s = String(v).trim().replace(/\+$/, "");
    if (s.indexOf("/") !== -1) {
      var m = s.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
      if (!m) return null;
      return (m[1] ? Number(m[1]) : 0) + Number(m[2]) / Number(m[3]);
    }
    var n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  function ceilingFt(f) {
    if (f.vertVis != null && f.vertVis !== "" && Number.isFinite(Number(f.vertVis))) return Number(f.vertVis);
    var clouds = Array.isArray(f.clouds) ? f.clouds : [];
    var low = null;
    clouds.forEach(function (c) {
      if (!c) return;
      var cov = String(c.cover || "").toUpperCase();
      if (cov !== "BKN" && cov !== "OVC" && cov !== "VV" && cov !== "OVX") return;
      if (c.base == null || c.base === "") return;
      var b = Number(c.base);
      if (!Number.isFinite(b)) return;
      if (low === null || b < low) low = b;
    });
    return low;
  }
  /* US flight category from ceiling (ft AGL) and visibility (statute miles). */
  function flightCategory(ceiling, vis) {
    if (ceiling == null && vis == null) return "";
    if ((ceiling != null && ceiling < 500) || (vis != null && vis < 1)) return "LIFR";
    if ((ceiling != null && ceiling < 1000) || (vis != null && vis < 3)) return "IFR";
    if ((ceiling != null && ceiling <= 3000) || (vis != null && vis <= 5)) return "MVFR";
    return "VFR";
  }
  function num(v) {
    if (v == null || v === "") return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function periodLabel(f) {
    var ch = f.fcstChange ? String(f.fcstChange).toUpperCase() : "";
    var prob = num(f.probability);
    if (prob != null && ch.indexOf("PROB") !== 0) ch = "PROB" + prob + (ch ? " " + ch : "");
    else if (prob != null && ch === "PROB") ch = "PROB" + prob;
    return ch || "BASE";
  }
  function normPeriod(f) {
    var ceiling = ceilingFt(f);
    var vis = visMiles(f.visib);
    var cat = flightCategory(ceiling, vis);
    return {
      from: num(f.timeFrom) || 0,
      to: num(f.timeTo) || 0,
      bec: num(f.timeBec),
      change: f.fcstChange ? String(f.fcstChange).toUpperCase() : null,
      probability: num(f.probability),
      label: periodLabel(f),
      wdir: f.wdir == null ? null : (f.wdir === "VRB" ? "VRB" : num(f.wdir)),
      wspd: num(f.wspd),
      wgst: num(f.wgst),
      wshear: f.wshearHgt != null ? { hgt: num(f.wshearHgt), dir: num(f.wshearDir), spd: num(f.wshearSpd) } : null,
      visib: f.visib == null ? null : String(f.visib),
      visMiles: vis,
      wx: f.wxString ? String(f.wxString) : "",
      clouds: (Array.isArray(f.clouds) ? f.clouds : []).slice(0, 6).map(function (c) {
        return { cover: String((c && c.cover) || ""), base: c && c.base != null ? num(c.base) : null, type: c && c.type ? String(c.type) : "" };
      }),
      ceilingFt: ceiling,
      cat: cat,
    };
  }
  function worstCat(periods) {
    var order = ["VFR", "MVFR", "IFR", "LIFR"];
    var worst = "";
    periods.forEach(function (p) {
      // TEMPO / PROB groups are conditional; the prevailing category ignores them.
      if (p.change && /TEMPO|PROB/.test(p.change)) return;
      if (p.probability != null) return;
      if (!p.cat) return;
      if (!worst || order.indexOf(p.cat) > order.indexOf(worst)) worst = p.cat;
    });
    return worst;
  }
  function normalizeOne(t) {
    if (!t || !t.icaoId) return null;
    var lat = Number(t.lat), lon = Number(t.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    var periods = (Array.isArray(t.fcsts) ? t.fcsts : []).map(normPeriod);
    return {
      id: String(t.icaoId).toUpperCase(),
      name: t.name ? String(t.name) : "",
      lat: lat,
      lon: lon,
      elev: num(t.elev),
      issueTime: t.issueTime ? String(t.issueTime) : "",
      from: num(t.validTimeFrom) || 0,
      to: num(t.validTimeTo) || 0,
      remarks: t.remarks ? String(t.remarks).trim() : "",
      raw: t.rawTAF ? String(t.rawTAF).replace(/\s+/g, " ").trim() : "",
      periods: periods,
      groups: periods.length,
      cat: worstCat(periods) || (periods[0] ? periods[0].cat : ""),
    };
  }
  function normalize(rows) {
    var list = Array.isArray(rows) ? rows : [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length && out.length < MAX; i++) {
      var n = normalizeOne(list[i]);
      if (!n || seen[n.id]) continue;
      seen[n.id] = 1;
      out.push(n);
    }
    out.sort(function (a, b) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; });
    return out;
  }
  return {
    SOURCE: SOURCE,
    MAX: MAX,
    CAT_COLOR: CAT_COLOR,
    parseIds: parseIds,
    parseBox: parseBox,
    visMiles: visMiles,
    ceilingFt: ceilingFt,
    flightCategory: flightCategory,
    normalize: normalize,
    normalizeOne: normPeriod && normalizeOne,
  };
});
