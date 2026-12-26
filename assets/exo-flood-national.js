/* NOAA/NWS National Water Prediction Service (NWPS) National Flood-Gauge Status parser.
   Uses NOAA riv_gauges MapServer layer 0 (observed action+) and layer 15 (full-period forecast).
   Shared between Cloudflare Pages Function (/api/flood-national) and /mission/ Flood UI.
   Verified traps handled:
   - Server-side status IN ('action','minor','moderate','major') stays well under 10,000-record cap
   - Layer 0 uses observed + obstime; Layer 15 uses forecast + fcsttime (missing field returns HTTP 200 error)
   - Never classify not_defined / obs_not_current / out_of_service as safe
   - Keep obstime/fcsttime timezone unassumed (raw string preserved) */
(function (root, factory) {
  var mod = factory();
  if (typeof module === "object" && module.exports) module.exports = mod;
  if (root) root.EXO_FLOOD_NATIONAL = mod;
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {
  var BASE_URL = "https://mapservices.weather.noaa.gov/eventdriven/rest/services/water/riv_gauges/MapServer";
  var ATTRIBUTION = "Source: NOAA/NWS National Water Prediction Service";
  var WHERE_FLOOD = "status IN ('action','minor','moderate','major')";
  var OBS_FIELDS = "gaugelid,location,state,status,observed,units,obstime,waterbody,url";
  var FCST_FIELDS = "gaugelid,location,state,status,forecast,units,fcsttime,waterbody,url";

  var RANK = { major: 0, moderate: 1, minor: 2, action: 3 };
  var COLOR = {
    major: "#EF4444",
    moderate: "#F97316",
    minor: "#E5A23C",
    action: "#7EB6D4",
    not_defined: "#94A3B8",
    obs_not_current: "#94A3B8",
    out_of_service: "#94A3B8",
  };

  function buildLayerUrl(layerId) {
    var isForecast = Number(layerId) === 15;
    var fields = isForecast ? FCST_FIELDS : OBS_FIELDS;
    var params = [
      "where=" + encodeURIComponent(WHERE_FLOOD),
      "outFields=" + encodeURIComponent(fields),
      "outSR=4326",
      "geometryPrecision=4",
      "f=geojson",
    ];
    return BASE_URL + "/" + (isForecast ? "15" : "0") + "/query?" + params.join("&");
  }

  function normStatus(raw) {
    var s = String(raw || "").trim().toLowerCase();
    if (s === "major" || s === "moderate" || s === "minor" || s === "action") return s;
    if (s === "not_defined" || s === "obs_not_current" || s === "out_of_service") return s;
    return "not_defined";
  }

  function parseStage(raw) {
    if (raw == null || raw === "") return null;
    var n = Number(raw);
    if (!Number.isFinite(n) || n <= -999) return null;
    return Math.round(n * 100) / 100;
  }

  function safeUrl(raw, lid) {
    var s = String(raw || "").trim();
    if (/^https?:\/\/water\.noaa\.gov\//i.test(s)) return s;
    if (lid) return "https://water.noaa.gov/gauges/" + encodeURIComponent(lid.toLowerCase());
    return "https://water.noaa.gov/";
  }

  function parseLayer(geo, isForecast) {
    if (!geo || typeof geo !== "object" || geo.error || !Array.isArray(geo.features)) return null;
    var out = [];
    var seen = {};
    var counts = { major: 0, moderate: 0, minor: 0, action: 0, total: 0 };

    for (var i = 0; i < geo.features.length; i++) {
      var f = geo.features[i];
      if (!f || typeof f !== "object") continue;
      var g = f.geometry;
      var p = f.properties && typeof f.properties === "object" ? f.properties : {};
      if (!g || g.type !== "Point" || !Array.isArray(g.coordinates) || g.coordinates.length < 2) continue;
      var lon = Number(g.coordinates[0]);
      var lat = Number(g.coordinates[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

      var status = normStatus(p.status);
      if (RANK[status] == null) continue;

      var lid = String(p.gaugelid || p.lid || "").trim().toUpperCase();
      var dedupe = lid || (lat.toFixed(4) + "," + lon.toFixed(4));
      if (seen[dedupe]) continue;
      seen[dedupe] = 1;

      var stage = parseStage(isForecast ? p.forecast : p.observed);
      var timeStr = String((isForecast ? p.fcsttime : p.obstime) || "").trim();
      var units = String(p.units || "ft").trim() || "ft";
      var location = String(p.location || p.waterbody || lid || "River Gauge").trim().slice(0, 120);
      var waterbody = String(p.waterbody || "").trim().slice(0, 100);
      var state = String(p.state || "").trim().toUpperCase().slice(0, 8);

      out.push({
        id: (isForecast ? "NWPS-FCST-" : "NWPS-OBS-") + (lid || String(out.length + 1)),
        lid: lid,
        location: location,
        waterbody: waterbody,
        state: state,
        status: status,
        stage: stage,
        units: units,
        time: timeStr,
        lat: Math.round(lat * 10000) / 10000,
        lon: Math.round(lon * 10000) / 10000,
        url: safeUrl(p.url, lid),
      });
      counts[status]++;
      counts.total++;
    }

    out.sort(function (a, b) {
      var ra = RANK[a.status] != null ? RANK[a.status] : 9;
      var rb = RANK[b.status] != null ? RANK[b.status] : 9;
      if (ra !== rb) return ra - rb;
      var as = a.stage == null ? -1 : a.stage;
      var bs = b.stage == null ? -1 : b.stage;
      if (bs !== as) return bs - as;
      return a.lid < b.lid ? -1 : (a.lid > b.lid ? 1 : 0);
    });

    return { gauges: out, counts: counts };
  }

  function normalize(obsGeo, fcstGeo, nowMs) {
    var now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    var obs = parseLayer(obsGeo, false);
    var fcst = parseLayer(fcstGeo, true);

    if (!obs && !fcst) {
      return {
        status: "unavailable",
        source: "NOAA NWPS",
        attribution: ATTRIBUTION,
        updatedAt: new Date(now).toISOString(),
        stale: false,
        partial: false,
        observedCounts: { major: 0, moderate: 0, minor: 0, action: 0, total: 0 },
        forecastCounts: { major: 0, moderate: 0, minor: 0, action: 0, total: 0 },
        observed: [],
        forecast: [],
      };
    }

    var obsCounts = obs ? obs.counts : { major: 0, moderate: 0, minor: 0, action: 0, total: 0 };
    var fcstCounts = fcst ? fcst.counts : { major: 0, moderate: 0, minor: 0, action: 0, total: 0 };
    var totalAny = obsCounts.total + fcstCounts.total;

    return {
      status: totalAny === 0 ? "quiet" : "ok",
      source: "NOAA NWPS",
      attribution: ATTRIBUTION,
      updatedAt: new Date(now).toISOString(),
      stale: false,
      partial: !(obs && fcst),
      observedCounts: obsCounts,
      forecastCounts: fcstCounts,
      observed: obs ? obs.gauges : [],
      forecast: fcst ? fcst.gauges : [],
    };
  }

  function summarize(data) {
    if (!data || data.status === "unavailable") {
      return { level: "unavailable", pill: "FLD —", short: "FLD —", summary: "NOAA NWPS national flood status unavailable." };
    }
    var oc = data.observedCounts || { major: 0, moderate: 0, minor: 0, action: 0, total: 0 };
    var fc = data.forecastCounts || { major: 0, moderate: 0, minor: 0, action: 0, total: 0 };
    var level = oc.major > 0 ? "major" : (oc.moderate > 0 ? "moderate" : (oc.minor > 0 ? "minor" : (oc.action > 0 ? "action" : "quiet")));
    var pill = "FLOOD " + oc.total;
    var shortLabel = "FLD " + oc.total;
    var parts = [];
    if (oc.major) parts.push(oc.major + " major");
    if (oc.moderate) parts.push(oc.moderate + " mod");
    if (oc.minor) parts.push(oc.minor + " minor");
    if (oc.action) parts.push(oc.action + " action");
    var obsLine = oc.total ? (oc.total + " observed (" + parts.join(", ") + ")") : "0 observed action+";
    var fcstLine = fc.total + " forecast";
    return {
      level: level,
      pill: pill,
      short: shortLabel,
      summary: obsLine + " · " + fcstLine + (data.partial ? " · partial feed" : "") + (data.stale ? " (cached)" : ""),
    };
  }

  return {
    BASE_URL: BASE_URL,
    ATTRIBUTION: ATTRIBUTION,
    WHERE_FLOOD: WHERE_FLOOD,
    COLOR: COLOR,
    RANK: RANK,
    buildLayerUrl: buildLayerUrl,
    normStatus: normStatus,
    parseLayer: parseLayer,
    normalize: normalize,
    summarize: summarize,
  };
});
